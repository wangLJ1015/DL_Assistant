// M9 的 Chrome 實機驗證（§9 M9 完成標準、§2 F9～F11、§3.7）。
//
//   pnpm build && pnpm verify:m9
//
// 追蹤清單、快照、券、通知直接寫進 storage，查價紀錄寫進 IndexedDB；商品 API 與 DLWatcher 由 CDP 回應假資料。
// 不發出任何對外請求。匯出檔真的下載到臨時資料夾，再讀回來檢查。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M9_SCREENSHOT=<資料夾> 另存畫面。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// 固定成「特價中、截止時間不明」：fixture 的截止日（11/26）會隨執行的日期變成過期，金額就不固定
Object.assign(PRODUCT.RJ01014447 as object, { discount_end_date: null });
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');
const SHOTS = process.env.M9_SCREENSHOT;

const results: { name: string; ok: boolean }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const note = (name: string, detail: string) => console.log(`ℹ ${name} — ${detail}`);

// ---- 假資料 ----
const NOW = Date.now();
const DAY = 86_400_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const workId = (n: number) => `RJ${String(3_000_000 + n).padStart(8, '0')}`;

const itemOf = (n: number, over: Record<string, unknown> = {}) => ({
  id: workId(n),
  site: 'home',
  title: `匯出作品 ${n}`,
  imageUrl: '',
  addedAt: at(-DAY - n * 1000),
  source: 'manual',
  autoAdded: false,
  baselineAt: at(-DAY),
  paused: false,
  ...over,
});
const snapshotOf = (n: number, over: Record<string, unknown> = {}) => ({
  id: workId(n),
  available: true,
  price: 1000,
  officialPrice: 2000,
  isDiscount: true,
  discountRate: 50,
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
  // v0.34 之前存的快照有這個欄位：要照樣讀得出來，但畫面不再用它
  priceTwd: 999,
  checkedAt: at(-3_600_000),
  ...over,
});
const logOf = (n: number, atMs: number, price: number) => ({
  id: workId(n),
  price,
  officialPrice: 2000,
  isDiscount: false,
  discountRate: 0,
  at: at(atMs),
  lastSeenAt: at(atMs + 1000),
});

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m9-'));
  const downloads = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m9-dl-'));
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
  const disarm = watchdog('verify-m9', 3 * 60_000, () => [child]);
  const apiRequests: string[] = [];
  const otherRequests: string[] = [];
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];

  try {
    note('Chrome', String((await cdp.send('Browser.getVersion')).product));
    const EXT = `chrome-extension://${String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id)}`;

    cdp.on((e) => {
      if (e.method === 'Runtime.exceptionThrown') {
        const d = (e.params.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        pageErrors.push(d.exception?.description ?? d.text ?? 'exception');
      }
      if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
        pageErrors.push(JSON.stringify(e.params.args).slice(0, 300));
      // CSP 違規不是例外、也不是 console.error，只出現在 Log（M9 審查）
      const entry = e.method === 'Log.entryAdded' ? (e.params.entry as { source: string; text: string }) : undefined;
      if (entry?.source === 'security') cspViolations.push(entry.text);
      if (e.method !== 'Fetch.requestPaused') return;
      const { url } = e.params.request as { url: string };
      const u = new URL(url);
      const reply = (method: string, params: Record<string, unknown>) =>
        void cdp.send(method, { requestId: e.params.requestId, ...params }, e.sessionId).catch(() => undefined);
      const fulfill = (type: string, body: string) =>
        reply('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: type }], body });
      if (u.protocol === 'chrome-extension:') return reply('Fetch.continueRequest', {});
      if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        const ids = (u.searchParams.get('product_id') ?? '').split(',');
        apiRequests.push(`dlsite ${ids.join()}`);
        const body = JSON.stringify(Object.fromEntries(ids.map((id) => [id, PRODUCT.RJ01014447])));
        return fulfill('application/json', Buffer.from(body).toString('base64'));
      }
      const m = /^\/product\/([A-Z]{2}\d+)\.json$/.exec(u.pathname);
      if (u.host === 'dlwatcher.com' && m) {
        apiRequests.push(`dlwatcher ${m[1]}`);
        const body = DLW.replace('"productId": "RJ01014447"', `"productId": "${m[1]}"`);
        return fulfill('application/json', Buffer.from(body).toString('base64'));
      }
      if (u.host === 'img.dlsite.jp') return fulfill('image/gif', 'R0lGODlhAQABAAAAACw=');
      otherRequests.push(url);
      reply('Fetch.failRequest', { errorReason: 'BlockedByClient' });
    });
    const intercept = (sessionId?: string) => cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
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

    const openTab = async (url: string, onTarget?: (targetId: string) => void) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      onTarget?.(targetId);
      const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      await intercept(sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Log.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url }, sessionId);
      return sessionId;
    };
    const until = (sid: string, expr: string, what: string, ms = 15_000) =>
      poll(async () => ((await evaluate(cdp, sid, `!!(${expr})`)) ? true : undefined), ms, what).then(
        () => true,
        (e: unknown) => {
          note('等不到', String(e));
          return false;
        },
      );

    const text = (sid: string, sel: string) =>
      evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`) as Promise<string>;
    const texts = (sid: string, sel: string) =>
      evaluate(cdp, sid, `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent)`) as Promise<string[]>;
    const click = (sid: string, sel: string) => evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)}).click()`);
    const shoot = async (sid: string, name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    // ---- 1. 沒有追蹤作品時：不顯示優惠摘要與通知 ----
    const popup = await openTab(`${EXT}/popup.html`);
    await until(popup, `document.querySelector('main')?.textContent.includes('還沒有追蹤任何作品')`, 'empty popup');
    record(
      '沒有追蹤作品、沒有通知時，popup 不顯示優惠摘要與最近的通知',
      (await texts(popup, '[data-testid="deals"], [data-testid="popup-recent"]')).length === 0,
    );

    // ---- 還不知道價格、都暫停時，不能說「目前沒有優惠」（F9，M9 審查）----
    const setLocal = (sid: string, data: unknown) =>
      evaluate(cdp, sid, `chrome.storage.local.set(${JSON.stringify(data)}).then(() => true)`);
    const dealsText = async (data: unknown, expected: string) => {
      await setLocal(popup, data);
      await until(popup, `document.querySelector('[data-testid="deals"]')?.textContent === ${JSON.stringify(expected)}`, expected, 5000);
      return text(popup, '[data-testid="deals"]');
    };
    const full = { isDiscount: false, discountRate: 0 };
    const said = [
      await dealsText({ items: [itemOf(1)] }, '還沒有價格資料'),
      await dealsText({ items: [itemOf(1, { paused: true })], snapshots: [snapshotOf(1)] }, '追蹤的作品都已暫停'),
      await dealsText({ items: [itemOf(1), itemOf(2)], snapshots: [snapshotOf(1, full)] }, '追蹤的作品目前沒有優惠1 件還沒有價格資料'),
      await dealsText({ items: [itemOf(1)], snapshots: [snapshotOf(1, full)] }, '追蹤的作品目前沒有優惠'),
    ];
    record(
      '沒有優惠時分清楚：還沒有價格、都暫停、真的沒有（F9）',
      said.join('|') === '還沒有價格資料|追蹤的作品都已暫停|追蹤的作品目前沒有優惠1 件還沒有價格資料|追蹤的作品目前沒有優惠',
      said.join(' | '),
    );

    // ---- 2. 優惠摘要與最近的通知（F9）----
    const seedLog = (entries: unknown[]) =>
      evaluate(
        cdp,
        popup,
        `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const tx = db.transaction('priceLog', 'readwrite'); for (const e of ${JSON.stringify(entries)}) tx.objectStore('priceLog').put(e); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`,
      );
    // 9：已經移除追蹤、但紀錄還在的作品
    await seedLog([
      logOf(1, -3 * DAY, 900),
      logOf(1, -2 * DAY, 1000),
      logOf(2, -2 * DAY, 1000),
      logOf(6, -DAY, 1000),
      logOf(9, -9 * DAY, 777),
    ]);
    const NOTICE = '11111111-2222-3333-4444-555555555555';
    const SECRET = '祕密的券名';
    const items = [
      itemOf(1),
      itemOf(2),
      itemOf(3, { paused: true }),
      itemOf(4),
      itemOf(5, { targetPrice: 1500 }),
      ...[6, 7, 8, 10].map((n) => itemOf(n)),
    ];
    await evaluate(
      cdp,
      popup,
      `chrome.storage.local.set(${JSON.stringify({
        items,
        snapshots: [
          snapshotOf(1),
          snapshotOf(2, { episode: { key: 'c', startedAt: at(-DAY) } }),
          snapshotOf(3),
          snapshotOf(4, { discountEnd: at(5 * 3_600_000) }),
          snapshotOf(5, { price: 1500, isDiscount: false, discountRate: 0 }),
          // 6：唯一的紀錄就是這段優惠的第一筆，不能標「追蹤以來最低」
          ...[6, 7, 8].map((n) => snapshotOf(n, { discountRate: 10, episode: { key: 'c', startedAt: at(-DAY) } })),
          snapshotOf(10, { discountEnd: at(-1000) }),
        ],
        coupons: [
          {
            key: SECRET,
            id: SECRET,
            name: SECRET,
            kind: 'rate',
            value: 10,
            multiUse: true,
            eligibility: { type: 'site_ids', siteIds: ['home'] },
            affectsPayment: false,
            minSpend: 0,
            minItems: 1,
            appliesToDiscounted: true,
            floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
            startsAt: at(-DAY),
            expiresAt: at(30 * DAY),
            conditionText: '',
            plannerUsable: true,
            syncedAt: at(-1000),
          },
        ],
        recentNotifications: [
          { notificationId: NOTICE, ids: [workId(1), workId(2)], rules: ['sale'], text: '2 個追蹤作品正在特價', at: at(-1000) },
          { notificationId: 'n2', ids: [], rules: ['dlwatcherPaused'], text: '第二則', at: at(-2000) },
          { notificationId: 'n3', ids: [workId(1)], rules: ['lowest'], text: '第三則', at: at(-3000) },
          { notificationId: 'n4', ids: [workId(1)], rules: ['sale'], text: '第四則', at: at(-4000) },
        ],
      })}).then(() => true)`,
    );
    await until(popup, `document.querySelector('[data-testid="deals"] h2')?.textContent.startsWith('7 件')`, 'deals');
    const deals = (await evaluate(
      cdp,
      popup,
      `[...document.querySelectorAll('[data-deal-id]')].map((e) => [Number(e.dataset.dealId.slice(-2)), e.textContent])`,
    )) as [number, string][];
    record(
      '優惠摘要：快截止的在最前面，其次低於目標價、折扣大的；最多 5 件，暫停與特價已截止的不算（F9）',
      deals.map(([n]) => n).join() === '4,5,1,2,6' &&
        deals[0]![1].includes('截止') &&
        deals[1]![1].includes('低於目標價') &&
        !deals[2]![1].includes('追蹤以來最低') &&
        deals[3]![1].includes('追蹤以來最低') &&
        !deals[4]![1].includes('追蹤以來最低') &&
        (await text(popup, '[data-testid="deals"]')).includes('不含暫停追蹤的 1 件') &&
        (await text(popup, '[data-testid="deals"]')).includes('還有 2 件'),
      deals.map(([n, t]) => `${n}:${t}`).join(' | '),
    );
    const recent = await texts(popup, '[data-testid="popup-recent"] li');
    record(
      '最近的通知：popup 顯示最新 3 則與「收不到通知」的說明（F9、§6.2）',
      recent.length === 3 &&
        recent[0]!.includes('2 個追蹤作品正在特價') &&
        recent[0]!.includes('在儀表板查看') &&
        !recent[1]!.includes('在儀表板查看') &&
        (await text(popup, '[data-testid="popup-recent"]')).includes('Windows 設定'),
      recent.join(' | '),
    );
    // F11：還沒有匯率時只寫日圓；匯率寫進 storage 後不用重新開啟就換算
    const popupMoney = `li[data-work-id="${workId(1)}"] [data-testid="price"] [data-testid="money"]`;
    const beforeRate = [await text(popup, popupMoney), await text(popup, '[data-testid="rate-note"]')];
    await setLocal(popup, { exchangeRate: { twdPerJpy: 0.2, at: at(-2 * DAY) } });
    await until(popup, `document.querySelector('[data-testid="rate-note"]')?.textContent.includes('0.2000')`, 'rate applied');
    const afterRate = [await text(popup, popupMoney), await text(popup, '[data-testid="rate-note"]')];
    record(
      '沒有匯率時只寫日圓並說明；有匯率後以台幣為主附日圓，超過 24 小時沒更新會標示（F11）',
      beforeRate[0] === '¥1,000' &&
        beforeRate[1]!.includes('還沒有匯率') &&
        afterRate[0] === 'NT$200（¥1,000）' &&
        afterRate[1]!.includes('超過 24 小時沒有更新'),
      [...beforeRate, ...afterRate].join(' | '),
    );
    await shoot(popup, 'popup');
    await evaluate(
      cdp,
      popup,
      `[...document.querySelectorAll('[data-testid="popup-recent"] button')].find((b) => b.textContent === '在儀表板查看').click()`,
    );
    const opened = await poll(
      async () =>
        ((await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; url: string }[] }).targetInfos.find((t) =>
          t.url.startsWith(`${EXT}/dashboard.html`),
        ),
      10_000,
      'dashboard opened from popup',
    ).catch(() => undefined);
    if (opened) await cdp.send('Target.closeTarget', { targetId: opened.targetId });
    record('「在儀表板查看」開啟這則通知涵蓋的作品', opened?.url === `${EXT}/dashboard.html?n=${NOTICE}`, opened?.url ?? '沒有開啟');

    // ---- 3. 台幣為主的金額（F11）----
    const lowest7 = { price: 1000, start: at(-90 * DAY), end: at(-80 * DAY) };
    const history7 = { id: workId(7), lowest: lowest7, sales: [], curve: [], regularPrice: 2000, fetchedAt: at(-1000) };
    await evaluate(
      cdp,
      popup,
      `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const tx = db.transaction('history', 'readwrite'); tx.objectStore('history').put(${JSON.stringify(history7)}); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`,
    );
    const dash = await openTab(`${EXT}/dashboard.html`);
    await until(dash, `document.querySelectorAll('tbody tr[data-work-id]').length === 9`, 'dashboard rows');
    const moneyOf = (id: string) => `tr[data-work-id="${id}"] [data-testid="money"]`;
    const dashOld = await text(dash, moneyOf(workId(1)));
    const NEW = 'RJ01014447';
    await evaluate(cdp, popup, `chrome.runtime.sendMessage({ type: 'track', id: '${NEW}', from: 'manual' })`);
    const priced = await until(
      dash,
      `document.querySelector(${JSON.stringify(moneyOf(NEW))})?.textContent === 'NT$288（¥1,386）'`,
      'TWD price from the API',
    );
    const dashNew = await text(dash, moneyOf(workId(1)));
    const dashNote = await text(dash, '[data-testid="rate-note"]');
    record(
      '查價時由商品 API 的 currency_price 更新匯率，儀表板所有作品一起換算（F11）',
      priced &&
        dashOld === 'NT$200（¥1,000）' &&
        dashNew === 'NT$208（¥1,000）' &&
        dashNote.includes('0.2075') &&
        !dashNote.includes('24 小時'),
      `${dashOld} → ${dashNew}；${dashNote}`,
    );
    await poll(async () => (apiRequests.includes(`dlwatcher ${NEW}`) ? true : undefined), 15_000, 'history request').catch(() => undefined);
    // 1：比自己的最低價高；2：這段優惠之前有紀錄；6：只有這段優惠的紀錄；7：DLWatcher 的史低和現價相同
    const distance = (id: string) => text(dash, `tr[data-work-id="${id}"] [data-testid="distance"]`);
    const distances = [await distance(workId(1)), await distance(workId(2)), await distance(workId(6)), await distance(workId(7))];
    record(
      '儀表板：沒有 DLWatcher 資料時寫「追蹤以來最低」，只有這段優惠的紀錄時不寫（§2 F7）',
      distances.join() === '+NT$21（¥100）,追蹤以來最低,—,與史低同價',
      distances.join(' | '),
    );
    await sleep(500);

    // 試算頁的作品清單與臨時查詢
    const LOOKED_UP = 'RJ02000001';
    const lookup = await openTab(`${EXT}/lookup.html?id=${LOOKED_UP}`);
    await until(lookup, `document.querySelector('[data-testid="lookup-price"] [data-testid="money"]')`, 'price in lookup');
    const lookupTwd = [
      await text(lookup, '[data-testid="lookup-price"] [data-testid="money"]'),
      await text(lookup, '[data-testid="lookup-lowest"] [data-testid="money"]'),
    ].join('，');
    await setLocal(popup, { lastCart: { ids: [1, 2, 6, 7].map(workId), at: at(-1000) } });
    const planner = await openTab(`${EXT}/planner.html`);
    await until(planner, `document.querySelector('[data-testid="add-cart"]')`, 'planner page');
    const beforePick = (await evaluate(
      cdp,
      planner,
      `[document.querySelectorAll('[data-testid="money"]').length, document.querySelectorAll('[data-testid="rate-note"]').length]`,
    )) as number[];
    record(
      '試算頁還沒選作品時就有金額，也要寫出用的匯率（F11，v0.36）',
      beforePick[0]! > 0 && beforePick[1] === 1,
      `${beforePick[0]} 個金額、${beforePick[1]} 個匯率說明`,
    );
    await click(planner, '[data-testid="add-cart"]');
    // 4 件 ¥1,000、10% 的券：不用券 ¥4,000、用券 ¥3,600
    await until(planner, `document.querySelector('[data-plan="best"] [data-testid="paid"]')?.textContent.includes('¥3,600')`, 'plan');
    const plannerTwd = await text(planner, `[data-testid="selected-works"] [data-work-id="${workId(1)}"] [data-testid="money"]`);
    const paid = await texts(planner, '[data-testid="paid"]');
    const bestOff = await text(planner, '[data-plan="best"] td:nth-child(2)');
    const planLow = [1, 2, 6, 7].map((n) => text(planner, `[data-work-id="${workId(n)}"] [data-testid="work-lowest"]`));
    const planLowest = await Promise.all(planLow);
    record(
      '試算頁：沒有 DLWatcher 資料時寫「現價是追蹤以來最低」，只有這段優惠的紀錄時不寫（§2 F15）',
      ['現價高 NT$21（¥100）', '現價是追蹤以來最低', '還沒有別的價格可以比', '（DLWatcher），現價就是史低'].every((t, i) =>
        planLowest[i]!.endsWith(t),
      ),
      planLowest.join(' | '),
    );
    record(
      '臨時查詢的現價與史低、試算頁的作品與三種買法都換算成台幣（F11）',
      lookupTwd === 'NT$288（¥1,386），NT$205（¥990）' &&
        plannerTwd === 'NT$208（¥1,000）' &&
        paid.join() === 'NT$830（¥4,000）,NT$747（¥3,600）,NT$747（¥3,600）' &&
        bestOff === '−NT$83（¥400）',
      `臨時查詢 ${lookupTwd}；試算頁 ${plannerTwd}；${paid.join(' / ')}；折扣 ${bestOff}`,
    );
    await shoot(lookup, 'lookup');
    await cdp.send('Page.bringToFront', {}, planner);
    await shoot(planner, 'planner');

    // 展開一列：目標價用日圓輸入，旁邊寫約多少台幣；走勢圖的縱軸也是台幣
    await cdp.send('Page.bringToFront', {}, dash);
    await click(dash, `tr[data-work-id="${NEW}"] button[aria-expanded]`);
    await until(dash, `document.querySelector('[data-testid="trend-chart"]')`, 'chart');
    await evaluate(cdp, dash, `document.querySelector('input[aria-label="${NEW} 目標價"]').focus()`);
    await cdp.send('Input.insertText', { text: '1200' }, dash);
    await until(dash, `document.querySelector('[data-testid="target-twd"]')`, 'target hint');
    const targetTwd = await text(dash, '[data-testid="target-twd"]');
    const trendTitle = await text(dash, '[data-testid="trend-panel"] h2');
    record(
      '目標價照樣用日圓輸入，旁邊寫約多少台幣；走勢圖寫明用目前的匯率換算（F11）',
      targetTwd === '約 NT$249' && trendTitle.includes('過去的價格也用目前的匯率換算'),
      `${targetTwd}；${trendTitle}`,
    );
    await sleep(300);
    await shoot(dash, 'dashboard');
    // 收合並捲回最上面：展開時頁面會往下捲，下面要用滑鼠點右上角的下載連結
    await click(dash, `tr[data-work-id="${NEW}"] button[aria-expanded]`);
    await evaluate(cdp, dash, 'window.scrollTo(0, 0)');
    await poll(async () => (apiRequests.includes(`dlwatcher ${LOOKED_UP}`) ? true : undefined), 15_000, 'lookup history').catch(
      () => undefined,
    );
    await sleep(500);

    // ---- 4. 匯出（F10、§3.7）----
    // 上面又開了別的分頁：背景分頁不會重畫，截圖與滑鼠點擊會等不到
    await cdp.send('Page.bringToFront', {}, dash);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await click(dash, '[data-testid="export"]');
    await until(dash, `document.querySelector('[data-testid="export-download"]')`, 'export panel');
    const panel = await text(dash, '[data-testid="export-panel"]');
    const link = (await evaluate(
      cdp,
      dash,
      `(() => { const a = document.querySelector('[data-testid="export-download"]'); return { href: a.href, name: a.download }; })()`,
    )) as { href: string; name: string };
    record(
      '匯出前提醒檔案含追蹤清單（可能含 R18 作品），連結是 blob: 網址（§3.3、§3.7）',
      panel.includes('可能含 R18 作品') &&
        panel.includes('10 件追蹤作品、6 筆查價紀錄') &&
        panel.includes('含 1 件已經移除的作品') &&
        /\d+\/\d+ \d{2}:\d{2} 產生/.test(panel) &&
        !panel.includes('不完整') &&
        !panel.includes('資料有更新') &&
        link.href.startsWith(`blob:${EXT}/`),
      panel,
    );
    await shoot(dash, 'export');
    const { result: box } = (await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => { const r = document.querySelector('[data-testid="export-download"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
        returnByValue: true,
      },
      dash,
    )) as { result: { value: { x: number; y: number } } };
    // 用真的滑鼠點擊，不用 el.click()
    for (const type of ['mousePressed', 'mouseReleased'])
      await cdp.send('Input.dispatchMouseEvent', { type, ...box.value, button: 'left', clickCount: 1 }, dash);
    const path = join(downloads, link.name);
    const saved = await poll(async () => (existsSync(path) ? readFileSync(path, 'utf8') : undefined), 15_000, 'downloaded file').catch(
      () => undefined,
    );
    const file = (saved ? JSON.parse(saved) : {}) as {
      format?: string;
      version?: number;
      items?: { id: string }[];
      priceLog?: { id: string }[];
    };
    record(
      '下載的 JSON 有全部追蹤作品與查價紀錄（F10）',
      file.format === 'dl-assistant-export' &&
        file.version === 1 &&
        file.items?.length === 10 &&
        file.priceLog?.length === 6 &&
        file.priceLog.some((e) => e.id === workId(9)) &&
        /^dl-assistant-export-\d{4}-\d{2}-\d{2}\.json$/.test(link.name),
      `${readdirSync(downloads).join()}，${saved?.length ?? 0} 字元`,
    );
    record(
      '匯出檔不含優惠券、設定與通知（§9 M9）',
      saved !== undefined &&
        Object.keys(file).join() === 'format,version,items,priceLog' &&
        !saved.includes(SECRET) &&
        !/coupon|settings|dlwatcherEnabled|notificationId|正在特價/i.test(saved),
    );
    await evaluate(
      cdp,
      dash,
      `[...document.querySelectorAll('[data-testid="export-panel"] button')].find((b) => b.textContent === '關閉').click()`,
    );
    await sleep(300);
    const revoked = await evaluate(cdp, dash, `fetch(${JSON.stringify(link.href)}).then(() => false, () => true)`);
    record('關閉之後釋放 blob: 網址', revoked === true);

    // ---- 5. 匯出面板的其他情況（M9 審查）----
    const key = async (name: string, code: number, extra: Record<string, unknown> = {}) => {
      for (const type of ['keyDown', 'keyUp'])
        await cdp.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...extra }, dash);
    };
    const onButton = `document.activeElement === document.querySelector('[data-testid="export"]')`;
    await evaluate(cdp, dash, `document.querySelector('[data-testid="export"]').focus()`);
    await key('Enter', 13, { text: '\r' });
    const opened2 = await until(dash, `document.querySelector('[data-testid="export-panel"]')`, 'export by keyboard');
    const kept = await evaluate(cdp, dash, onButton);
    await key('Escape', 27);
    const closedByEsc = await until(dash, `!document.querySelector('[data-testid="export-panel"]') && ${onButton}`, 'closed by Esc', 5000);
    record('匯出面板：鍵盤打開後焦點留在按鈕，Esc 關閉', opened2 && kept === true && closedByEsc);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: false }, dash);
    await click(dash, '[data-testid="export"]');
    await until(dash, `document.querySelector('[data-testid="export-panel"]')`, 'narrow panel');
    const left = (await evaluate(
      cdp,
      dash,
      `document.querySelector('[data-testid="export-panel"]').getBoundingClientRect().left`,
    )) as number;
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, dash);
    record('匯出面板：視窗寬 320px 時左側沒有被切掉', left >= 0, `left ${left}`);

    await setLocal(popup, { items: [itemOf(1), { ...itemOf(2), extra: 1 }] });
    record(
      '匯出面板：開著時資料變了會說明',
      await until(dash, `document.querySelector('[data-testid="export-changed"]')`, 'changed note', 5000),
    );
    await seedLog([{ ...logOf(1, -5 * DAY, 900), extra: 1 }]);
    await click(dash, '[data-testid="export"]');
    await until(dash, `document.querySelector('[data-testid="export-incomplete"]')`, 'incomplete note', 5000);
    const incomplete = await text(dash, '[data-testid="export-panel"]');
    await setLocal(popup, { items: { bad: 1 } });
    const errorsBefore = pageErrors.length;
    await click(dash, '[data-testid="export"]');
    await until(dash, `document.querySelector('[data-testid="export-panel"]')?.textContent.includes('沒有匯出')`, 'failed export', 5000);
    const failedPanel = await text(dash, '[data-testid="export-panel"]');
    // 這個 console.error 是預期的
    const expectedErrors = pageErrors.splice(errorsBefore).filter((x) => !x.includes('匯出失敗'));
    pageErrors.push(...expectedErrors);
    record(
      '匯出：有幾筆讀不出來時寫明缺了多少；追蹤清單整份壞掉時不匯出（§3.7）',
      incomplete.includes('1 件追蹤作品、6 筆查價紀錄。') &&
        incomplete.includes('這份檔案不完整：1 件追蹤作品、1 筆查價紀錄的資料損壞') &&
        failedPanel.includes('沒有匯出') &&
        !(await evaluate(cdp, dash, `!!document.querySelector('[data-testid="export-download"]')`)),
      incomplete,
    );

    record(
      '沒有對外請求：只有新加入和臨時查詢的那兩件查了商品 API 與 DLWatcher（假回應）',
      otherRequests.length === 0 &&
        [...apiRequests].sort().join() === `dlsite ${NEW},dlsite ${LOOKED_UP},dlwatcher ${NEW},dlwatcher ${LOOKED_UP}`,
      `${apiRequests.join(' | ')}；其他 ${otherRequests.join(' | ') || 0}`,
    );
    record('頁面沒有拋出例外或 console.error', pageErrors.length === 0, pageErrors[0]?.slice(0, 200) ?? 'none');
    // 對照組：故意違規一次（被 CSP 擋下，不會連出去），確認這項檢查真的看得到
    const violations = [...cspViolations];
    await evaluate(cdp, dash, `fetch('https://example.invalid/').then(() => 0, () => 0)`);
    const seen = await poll(async () => (cspViolations.length > violations.length ? true : undefined), 5000, 'CSP control').catch(
      () => false,
    );
    record(
      '沒有 CSP 違規（對照組：故意違規時抓得到）',
      violations.length === 0 && seen === true && otherRequests.length === 0,
      violations[0]?.slice(0, 200) ?? 'none',
    );
  } finally {
    await closeChrome(child, cdp);
    await sleep(500);
    rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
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
