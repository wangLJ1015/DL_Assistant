// M5 的 Chrome 實機驗證（§9 M5 完成標準、§6.2、§2 F7）。
//
//   pnpm build && pnpm verify:m5
//
// 商品 API 與 DLWatcher 全部由 CDP 回應假的資料（同 verify-m3），不發出任何對外請求。
// 驗證：儀表板表格、單一作品走勢圖、等待建議、最近的通知，以及 dashboard.html?n= 的篩選
// （存在的 ID 才篩選；不存在的 ID 不篩選、不報錯）。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M5_SCREENSHOT=<png 路徑> 另存一張儀表板的畫面。
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { attachServiceWorker, Cdp, closeChrome, evaluate, poll, sleep, watchdog } from './cdp.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const EXT_DIR = join(ROOT, '.output/chrome-mv3');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/product-info-RJ01014447-RJ99999999.json'), 'utf8')) as Record<
  string,
  unknown
>;
// 沒有合購活動：fixture 裡的代號會多觸發一次作品資料 API（verify-m13.ts 驗證）
Object.assign(PRODUCT.RJ01014447 as object, { bulkbuy_key: null });
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');

const results: { name: string; ok: boolean; detail: string }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function note(name: string, detail: string) {
  console.log(`ℹ ${name} — ${detail}`);
}

const productFor = (ids: string[]) => JSON.stringify(Object.fromEntries(ids.map((id) => [id, PRODUCT.RJ01014447])));
const dlwFor = (id: string) => DLW.replace('"productId": "RJ01014447"', `"productId": "${id}"`);

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m5-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-component-update',
    '--disable-background-networking',
    '--disable-features=MediaRouter,OptimizationHints',
    'about:blank',
  ];
  if (process.env.HEADLESS !== '0') args.unshift('--headless=new');
  const child = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stdio[2]!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const cdp = new Cdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const disarm = watchdog('verify-m5', 6 * 60_000, () => [child]);
  const realRequests: string[] = [];

  try {
    note('Chrome', String((await cdp.send('Browser.getVersion')).product));
    const extId = String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id);
    const EXT = `chrome-extension://${extId}`;

    const onPaused = (e: { params: Record<string, unknown>; sessionId?: string }) => {
      const req = e.params.request as { url: string };
      const u = new URL(req.url);
      const fulfill = (status: number, type: string, bodyB64: string) =>
        void cdp
          .send(
            'Fetch.fulfillRequest',
            {
              requestId: e.params.requestId,
              responseCode: status,
              responseHeaders: [{ name: 'Content-Type', value: type }],
              body: bodyB64,
            },
            e.sessionId,
          )
          .catch(() => undefined);
      const json = (body: string) => fulfill(200, 'application/json', Buffer.from(body).toString('base64'));
      if (u.protocol === 'chrome-extension:') {
        void cdp.send('Fetch.continueRequest', { requestId: e.params.requestId }, e.sessionId).catch(() => undefined);
      } else if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        json(productFor((u.searchParams.get('product_id') ?? '').split(',')));
      } else if (u.host === 'dlwatcher.com' && /^\/product\/[A-Z]{2}\d+\.json$/.test(u.pathname)) {
        json(dlwFor(u.pathname.slice('/product/'.length, -'.json'.length)));
      } else if (u.host === 'img.dlsite.jp') {
        fulfill(200, 'image/gif', 'R0lGODlhAQABAAAAACw='); // 1×1 GIF，不連 DLsite
      } else {
        realRequests.push(req.url);
        void cdp
          .send('Fetch.failRequest', { requestId: e.params.requestId, errorReason: 'BlockedByClient' }, e.sessionId)
          .catch(() => undefined);
      }
    };
    cdp.on((e) => {
      if (e.method === 'Fetch.requestPaused') onPaused(e);
    });
    // 頁面拋出的未捕捉例外（Runtime.enable 後才會收到）：用來確認走勢圖的 Chart.js 沒有拋錯。
    const pageErrors: { sid?: string; text: string }[] = [];
    cdp.on((e) => {
      if (e.method !== 'Runtime.exceptionThrown') return;
      const d = (e.params.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
      pageErrors.push({ sid: e.sessionId, text: d.exception?.description ?? d.text ?? 'exception' });
    });
    const intercept = (sessionId?: string) => cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);

    // service worker 每次重新啟動都是新的 target：自動附加並攔截
    cdp.on((e) => {
      if (e.method !== 'Target.targetCreated') return;
      const info = e.params.targetInfo as { targetId: string; type: string; url: string };
      if (info.type !== 'service_worker' || info.url !== `${EXT}/background.js`) return;
      void cdp
        .send('Target.attachToTarget', { targetId: info.targetId, flatten: true })
        .then(({ sessionId }) => intercept(String(sessionId)))
        .catch(() => undefined);
    });
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await attachServiceWorker(cdp, EXT, { onAttach: intercept });

    const openTab = async (url: string) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      await intercept(sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url }, sessionId);
      return sessionId;
    };

    // ---- 以 popup 當驅動：加入兩件作品，等 DLWatcher 史低寫進 IndexedDB ----
    const driver = await openTab(`${EXT}/popup.html`);
    await poll(async () => ((await evaluate(cdp, driver, `!!document.querySelector('input')`)) ? true : undefined), 15_000, 'popup');
    const send = (msg: unknown) => evaluate(cdp, driver, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`);
    const histories = () =>
      evaluate(
        cdp,
        driver,
        `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const g = db.transaction('history').objectStore('history').getAll(); g.onsuccess = () => { res(g.result.map((h) => h.id)); db.close(); }; }; })`,
      ) as Promise<string[]>;

    // ---- 0. popup 的「開啟儀表板」按鈕（清單還是空的時候測：新分頁沒有攔截請求，不能有作品圖片可以載入）----
    await evaluate(cdp, driver, `[...document.querySelectorAll('button')].find((b) => b.textContent === '開啟儀表板')?.click(); true`);
    const opened = await poll(
      async () => {
        const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; url: string }[] };
        return targetInfos.find((t) => t.url === `${EXT}/dashboard.html`);
      },
      10_000,
      'dashboard tab opened from popup',
    ).catch(() => undefined);
    if (opened) await cdp.send('Target.closeTarget', { targetId: opened.targetId });
    record('popup 的「開啟儀表板」按鈕開啟 dashboard.html（§2 F7）', opened !== undefined, opened ? 'dashboard.html' : '沒有開啟');

    // WORKS：通知涵蓋的兩件；EXTRA：追蹤但不在通知裡的第三件（驗 ?n= 真的排除它）。
    const WORKS = ['RJ01014447', 'RJ01014448'];
    const EXTRA = 'RJ01014449';
    const ALL = [...WORKS, EXTRA];
    for (const id of ALL) await send({ type: 'track', id, from: 'manual' });
    await poll(
      async () => ((await histories()).filter((id) => ALL.includes(id)).length === 3 ? true : undefined),
      40_000,
      'history for all three works',
    );

    // ---- 播下一則「最近的通知」（涵蓋這兩件作品）----
    const NOTIF_ID = '11111111-2222-3333-4444-555555555555';
    await evaluate(
      cdp,
      driver,
      `chrome.storage.local.set({ recentNotifications: [{ notificationId: '${NOTIF_ID}', ids: ${JSON.stringify(WORKS)}, rules: ['sale'], text: '2 個追蹤作品正在特價', at: new Date().toISOString() }] })`,
    );

    const workIds = (sid: string) =>
      evaluate(cdp, sid, `[...document.querySelectorAll('tbody tr[data-work-id]')].map((r) => r.getAttribute('data-work-id'))`) as Promise<
        string[]
      >;
    const rowCount = async (sid: string) => (await workIds(sid)).length;
    const hasEl = (sid: string, sel: string) => evaluate(cdp, sid, `!!document.querySelector(${JSON.stringify(sel)})`) as Promise<boolean>;

    // ---- 1. 儀表板表格、等待建議、最近的通知 ----
    const dash = await openTab(`${EXT}/dashboard.html`);
    // 儀表板預設跟隨系統的深淺色（v0.35）：固定成淺色，下面才能數線條的顏色
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, dash);
    await poll(async () => ((await rowCount(dash)) === 3 ? true : undefined), 15_000, 'dashboard rows');
    const waits = (await evaluate(cdp, dash, `document.querySelectorAll('[data-testid="wait-suggest"]').length`)) as number;
    record('儀表板表格列出所有追蹤作品（§2 F7）', (await rowCount(dash)) === 3, `rows=${await rowCount(dash)}`);
    record('等待建議「通常還會更便宜」（§6.2：現價 ¥1,386 > 史低 ¥990、一年 281 天打折）', waits === 3, `wait-suggest=${waits}`);
    record('最近的通知顯示在儀表板（§6.2）', await hasEl(dash, '[data-testid="recent-notifications"]'), '');

    // ---- 2. 單一作品的走勢圖（Chart.js 不拋錯）----
    await evaluate(cdp, dash, `[...document.querySelectorAll('button')].find((b) => b.textContent === '走勢')?.click(); true`);
    const chart = await poll(
      async () => ((await hasEl(dash, '[data-testid="trend-chart"]')) ? true : undefined),
      10_000,
      'trend chart',
    ).catch(() => false);
    await sleep(500); // 讓 useEffect 的 new Chart() 跑完，未捕捉例外才會浮現
    const chartErrors = pageErrors.filter((p) => p.sid === dash);
    // canvas 元素本身不代表有畫：數 DLWatcher 走勢的線條顏色（#7c3aed）的像素
    const linePixels = (await evaluate(
      cdp,
      dash,
      `(() => { const c = document.querySelector('[data-testid="trend-chart"]'); if (!c || !c.width || !c.height) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] === 124 && d[i + 1] === 58 && d[i + 2] === 237 && d[i + 3] === 255) n++; return n; })()`,
    )) as number;
    if (process.env.M5_SCREENSHOT) {
      const shot = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, dash)) as { data: string };
      writeFileSync(process.env.M5_SCREENSHOT, Buffer.from(shot.data, 'base64'));
    }
    record(
      '點「走勢」畫出 Chart.js 走勢圖且不拋錯（§7）',
      chart === true && chartErrors.length === 0 && linePixels > 100,
      chartErrors.length ? chartErrors[0]!.text.slice(0, 120) : `線條像素=${linePixels}`,
    );

    // ---- 3. dashboard.html?n= 帶存在的通知 ID → 只篩選涵蓋的作品、排除未涵蓋的 ----
    const dashN = await openTab(`${EXT}/dashboard.html?n=${NOTIF_ID}`);
    await poll(async () => ((await hasEl(dashN, '[data-testid="filter-banner"]')) ? true : undefined), 15_000, 'filter banner').catch(
      () => undefined,
    );
    const filteredIds = await workIds(dashN);
    record(
      'dashboard.html?n=<存在的 ID> 只顯示通知涵蓋的作品、排除未涵蓋的（§6.2）',
      (await hasEl(dashN, '[data-testid="filter-banner"]')) &&
        filteredIds.length === 2 &&
        WORKS.every((id) => filteredIds.includes(id)) &&
        !filteredIds.includes(EXTRA),
      `shown=${JSON.stringify(filteredIds)} 應排除 ${EXTRA}`,
    );

    // ---- 4. dashboard.html?n= 帶不存在的 ID → 不篩選（顯示全部 3 件）、不報錯 ----
    const dashBad = await openTab(`${EXT}/dashboard.html?n=does-not-exist`);
    await poll(async () => ((await rowCount(dashBad)) === 3 ? true : undefined), 15_000, 'unfiltered rows').catch(() => undefined);
    const badBanner = await hasEl(dashBad, '[data-testid="filter-banner"]');
    const badRows = await rowCount(dashBad);
    const badRendered = await hasEl(dashBad, 'table');
    record(
      'dashboard.html?n=<不存在的 ID> 不篩選、不報錯（§9 M5 完成標準）',
      !badBanner && badRows === 3 && badRendered,
      `banner=${badBanner} rows=${badRows} table=${badRendered}`,
    );

    // ---- 5. 清單很長時，走勢圖要出現在展開的那一列下面、而且看得到（使用者回報：圖畫在整張表格下面，像是沒有圖）----
    // 直接複製 storage 裡的作品，不經過 track：每件都等 DLWatcher 的請求間隔太久。
    // WORKS[1] 在最上面、WORKS[0]（有 DLWatcher 走勢）排到最下面，中間的複本沒有任何價格資料
    await evaluate(
      cdp,
      driver,
      `chrome.storage.local.get('items').then(({ items }) => {
        const at = (item, minutes) => ({ ...item, addedAt: new Date(Date.parse(item.addedAt) - minutes * 60000).toISOString() });
        const src = items.find((i) => i.id === '${EXTRA}');
        const copies = Array.from({ length: 12 }, (_, i) => at({ ...src, id: 'RJ020200' + String(i).padStart(2, '0'), title: '長清單 ' + i }, i + 1));
        const out = items.map((i) => (i.id === '${WORKS[0]}' ? at(i, 600) : i));
        return chrome.storage.local.set({ items: [...out, ...copies] });
      })`,
    );
    const long = await openTab(`${EXT}/dashboard.html`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 813, deviceScaleFactor: 1, mobile: false }, long);
    await poll(async () => ((await rowCount(long)) >= 15 ? true : undefined), 15_000, 'long list rows');
    /** 點某一件的「走勢」，回報圖是不是緊接在那一列下面、整張圖有沒有在視窗裡。 */
    const expand = async (id: string) => {
      await evaluate(cdp, long, `document.querySelector('tr[data-work-id="${id}"] button[aria-expanded="false"]').click(); true`);
      await sleep(500);
      return (await evaluate(
        cdp,
        long,
        `(() => { const row = document.querySelector('tr[data-work-id="${id}"]'); const p = document.querySelector('[data-testid="trend-panel"]'); if (!p) return { panel: false }; const b = p.getBoundingClientRect(); const t = row.getBoundingClientRect(); return { panel: true, inRow: row.nextElementSibling?.contains(p) === true, visible: b.top >= 0 && b.bottom <= innerHeight, rowVisible: t.top >= 0, top: Math.round(b.top), bottom: Math.round(b.bottom), innerHeight, overflow: document.documentElement.scrollWidth - innerWidth }; })()`,
      )) as { panel: boolean; inRow?: boolean; visible?: boolean; rowVisible?: boolean };
    };
    const firstOpen = await expand(WORKS[1]!);
    if (process.env.M5_SCREENSHOT) {
      await cdp.send('Page.bringToFront', {}, long);
      const shot = (await cdp.send('Page.captureScreenshot', { format: 'png' }, long)) as { data: string };
      writeFileSync(process.env.M5_SCREENSHOT.replace(/\.png$/, '-long.png'), Buffer.from(shot.data, 'base64'));
    }
    record(
      '清單很長時，走勢圖緊接在展開的那一列下面，不用捲動就看得到（§2 F7）',
      firstOpen.inRow === true && firstOpen.visible === true && firstOpen.rowVisible === true,
      JSON.stringify(firstOpen),
    );
    note(
      'scrollIntoView() 的回傳值',
      String(await evaluate(cdp, long, `Object.prototype.toString.call(document.body.scrollIntoView({ block: 'nearest' }))`)),
    );
    // 視窗底部的那一列：展開後自動捲到看得到圖
    const lastId = (await workIds(long)).at(-1)!;
    const lastOpen = await expand(lastId);
    record(
      '展開最下面的一列，畫面會捲到看得到走勢圖（§2 F7）',
      lastId === WORKS[0] && lastOpen.inRow === true && lastOpen.visible === true && lastOpen.rowVisible === true,
      JSON.stringify(lastOpen),
    );
    // 沒有任何價格資料：說明原因，不留一塊空白的圖
    const emptyOpen = await expand('RJ02020005');
    record(
      '還沒有走勢資料的作品顯示說明，不是空白的圖（§2 F7）',
      emptyOpen.inRow === true && (await hasEl(long, '[data-testid="trend-empty"]')) && !(await hasEl(long, '[data-testid="trend-chart"]')),
      JSON.stringify(emptyOpen),
    );

    // 查價途中佇列一直在動：儀表板會重讀資料，但走勢沒變就不重建圖表（設定 canvas.width 會清空畫布，用它來數）
    await expand(WORKS[0]!);
    const resets = async (action: () => Promise<unknown>) => {
      await evaluate(
        cdp,
        long,
        `(() => { const c = document.querySelector('[data-testid="trend-chart"]'); const p = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width'); window.__resets = 0; Object.defineProperty(c, 'width', { configurable: true, get() { return p.get.call(this); }, set(v) { window.__resets++; p.set.call(this, v); } }); return true; })()`,
      );
      await action();
      await sleep(500);
      return (await evaluate(cdp, long, 'window.__resets')) as number;
    };
    let reloads = 0;
    const byQueue = await resets(async () => {
      for (let i = 1; i <= 5; i++) {
        await evaluate(
          cdp,
          driver,
          `chrome.storage.local.get('queues').then(({ queues }) => chrome.storage.local.set({ queues: { ...queues, productInfo: { ...queues.productInfo, nextAt: new Date(Date.now() + ${i}).toISOString() } } })).then(() => true)`,
        );
        reloads++;
        await sleep(150);
      }
    });
    // 對照組：DLWatcher 關掉後走勢真的換了，圖表要重建，也證明上面數得到
    const byContent = await resets(() => send({ type: 'setSettings', partial: { dlwatcherEnabled: false } }));
    record(
      '查價佇列變動時不重建走勢圖；走勢內容改變時才重建（§2 F7）',
      byQueue === 0 && byContent > 0,
      `佇列寫入 ${reloads} 次 → 重設畫布 ${byQueue} 次；走勢換成自己的紀錄 → ${byContent} 次`,
    );

    const longErrors = pageErrors.filter((p) => p.sid === long);
    record('在不同列之間切換走勢圖，頁面不拋錯', longErrors.length === 0, longErrors[0]?.text.slice(0, 160) ?? 'none');

    record(
      '沒有需要擋下的對外請求（商品 API、DLWatcher 全部由 CDP 回應）',
      realRequests.length === 0,
      realRequests.slice(0, 3).join(' | ') || 'none',
    );
  } finally {
    await closeChrome(child, cdp);
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  disarm();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) {
    if (stderr) console.log(`--- chrome stderr (tail) ---\n${stderr.slice(-2000)}`);
    process.exit(1);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
