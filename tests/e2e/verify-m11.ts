// M11 的 Chrome 實機驗證（§2 F7「外觀」：儀表板的版面與深淺色模式）。
//
//   pnpm build && pnpm verify:m11
//
// 追蹤清單、券、通知、查價紀錄直接寫進 storage 與 IndexedDB；商品 API 與 DLWatcher 由 CDP 回應假資料，不連網。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M11_SCREENSHOT=<資料夾> 另存畫面。
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// 固定成「特價中、截止時間不明」：fixture 的截止日會隨執行的日期變成過期
Object.assign(PRODUCT.RJ01014447 as object, { discount_end_date: null });
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');
const SHOTS = process.env.M11_SCREENSHOT;

const results: { name: string; ok: boolean }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const note = (name: string, detail: string) => console.log(`ℹ ${name} — ${detail}`);

// ---- 假資料：每一種狀態各一件 ----
const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const workId = (n: number) => `RJ${String(4_000_000 + n).padStart(8, '0')}`;
const REAL = 'RJ01014447'; // 走假的商品 API 與 DLWatcher，有完整的走勢
const TITLES = [
  '雨の日の図書館で囁く声',
  '夜更かしラジオ 第三夜',
  '猫カフェ店員の休日',
  '星降る丘のピクニック',
  '海辺の小さな宿',
  '古時計と魔法使い',
];

const itemOf = (n: number, over: Record<string, unknown> = {}) => ({
  id: workId(n),
  site: 'home',
  title: TITLES[n - 1]!,
  imageUrl: '',
  addedAt: at(-30 * DAY - n * 1000),
  source: 'manual',
  autoAdded: false,
  baselineAt: at(-30 * DAY),
  paused: false,
  ...over,
});
const snapshotOf = (n: number, over: Record<string, unknown> = {}) => ({
  id: workId(n),
  available: true,
  price: 1100,
  officialPrice: 2200,
  isDiscount: true,
  discountRate: 50,
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
  checkedAt: at(-HOUR),
  ...over,
});
const full = { isDiscount: false, discountRate: 0 };
const logOf = (n: number, atMs: number, price: number, days = 5) => ({
  id: workId(n),
  price,
  officialPrice: 2200,
  isDiscount: price < 2200,
  discountRate: Math.round((1 - price / 2200) * 100),
  at: at(atMs),
  lastSeenAt: at(atMs + days * DAY),
});
const couponOf = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  name: key,
  kind: 'rate',
  value: 15,
  multiUse: true,
  eligibility: { type: 'site_ids', siteIds: ['home'] },
  affectsPayment: false,
  minSpend: 0,
  minItems: 1,
  appliesToDiscounted: true,
  floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
  startsAt: at(-DAY),
  expiresAt: at(10 * DAY),
  conditionText: '1回のご注文につき1枚のみ使用できます。',
  plannerUsable: true,
  syncedAt: at(-HOUR),
  ...over,
});

const DARK_PAGE = 'rgb(15, 18, 22)';
const LIGHT_PAGE = 'rgb(244, 245, 247)';

/** 頁面上看得到的文字，和實際底色的對比不到 4.5 的列出來。停用中的控制項不算。 */
const LOW_CONTRAST = `(() => {
  const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m[3] ?? 1 }; };
  const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const background = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a === 1) return c.rgb; if (c.a > 0) return null; } return [255, 255, 255]; };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const bad = []; let seen = 0;
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement; const text = walker.currentNode.textContent.trim();
    if (!text || el.closest('script, style, :disabled')) continue;
    const box = el.getBoundingClientRect(); if (box.width <= 1 || box.height <= 1) continue;
    const bg = background(el); const fg = parse(getComputedStyle(el).color).rgb;
    seen++;
    const [hi, lo] = bg ? [lum(bg), lum(fg)].sort((a, b) => b - a) : [0, 0];
    const ratio = (hi + 0.05) / (lo + 0.05);
    if (ratio < 4.5) bad.push(text.slice(0, 20) + ' ' + ratio.toFixed(2));
  }
  return { seen, bad };
})()`;

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m11-'));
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
  const disarm = watchdog('verify-m11', 3 * 60_000, () => [child]);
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
        const body = JSON.stringify(Object.fromEntries(ids.map((id) => [id, PRODUCT.RJ01014447])));
        return fulfill('application/json', Buffer.from(body).toString('base64'));
      }
      const m = /^\/product\/([A-Z]{2}\d+)\.json$/.exec(u.pathname);
      if (u.host === 'dlwatcher.com' && m) {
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

    const openTab = async (url: string) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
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
    const setLocal = (sid: string, data: unknown) =>
      evaluate(cdp, sid, `chrome.storage.local.set(${JSON.stringify(data)}).then(() => true)`);
    const systemScheme = (sid: string, value: 'light' | 'dark') =>
      cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }, sid);
    const width = (sid: string, w: number) =>
      cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false }, sid);
    const pageColor = (sid: string) => evaluate(cdp, sid, 'getComputedStyle(document.body).backgroundColor') as Promise<string>;
    const chosen = (sid: string) => evaluate(cdp, sid, `document.querySelector('[data-testid="theme-switch"] input:checked')?.value`);
    const stored = (sid: string) => evaluate(cdp, sid, `chrome.storage.local.get('settings').then((r) => r.settings?.theme ?? null)`);
    /** 用真的滑鼠點外觀切換。 */
    const pick = async (sid: string, theme: string) => {
      await cdp.send('Page.bringToFront', {}, sid);
      const p = (await evaluate(
        cdp,
        sid,
        `(() => { window.scrollTo(0, 0); const r = document.querySelector('[data-testid="theme-switch"] input[value="${theme}"]').closest('label').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      )) as { x: number; y: number };
      for (const type of ['mousePressed', 'mouseReleased'])
        await cdp.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }, sid);
    };
    /** 走勢圖上某個顏色的像素數。 */
    const pixels = (sid: string, [r, g, b]: [number, number, number]) =>
      evaluate(
        cdp,
        sid,
        `(() => { const c = document.querySelector('[data-testid="trend-chart"]'); if (!c?.width) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] === ${r} && d[i + 1] === ${g} && d[i + 2] === ${b} && d[i + 3] === 255) n++; return n; })()`,
      ) as Promise<number>;
    const expand = async (sid: string, id: string) => {
      await evaluate(cdp, sid, `document.querySelector('tr[data-work-id="${id}"] button[aria-expanded="false"]').click()`);
      await until(sid, `document.querySelector('[data-testid="trend-chart"]')?.width > 0`, 'trend chart');
      await sleep(200);
    };
    const shoot = async (sid: string, name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await cdp.send('Page.bringToFront', {}, sid);
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    // ---- 播種 ----
    const popup = await openTab(`${EXT}/popup.html`);
    await until(popup, `document.querySelector('main')`, 'popup');
    const logs = [
      logOf(1, -30 * DAY, 2200, 9),
      logOf(1, -20 * DAY, 1540, 7),
      logOf(1, -12 * DAY, 2200, 6),
      logOf(1, -2 * DAY, 1100, 2),
      logOf(2, -30 * DAY, 880, 5),
      logOf(2, -20 * DAY, 1760, 19),
      logOf(3, -30 * DAY, 2200, 30),
      logOf(4, -30 * DAY, 1100, 3),
    ];
    await evaluate(
      cdp,
      popup,
      `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const tx = db.transaction('priceLog', 'readwrite'); for (const e of ${JSON.stringify(logs)}) tx.objectStore('priceLog').put(e); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`,
    );
    const notice = (n: number, rules: string[], body: string) => ({
      notificationId: `n${n}`,
      ids: rules[0] === 'dlwatcherPaused' ? [] : [workId(1)],
      rules,
      text: body,
      at: at(-n * DAY),
    });
    await setLocal(popup, {
      items: [
        itemOf(1, { targetPrice: 1200 }),
        itemOf(2),
        itemOf(3),
        itemOf(4, { paused: true }),
        itemOf(5, { notFoundCount: 4 }),
        itemOf(6),
      ],
      snapshots: [
        snapshotOf(1, { discountEnd: at(6 * HOUR), episode: { key: 'a', startedAt: at(-2 * DAY) } }),
        snapshotOf(2, { price: 1760, discountRate: 20, discountEnd: at(5 * DAY), episode: { key: 'b', startedAt: at(-20 * DAY) } }),
        snapshotOf(3, { price: 2200, ...full }),
        snapshotOf(4),
        snapshotOf(5, { available: false }),
      ],
      coupons: [
        couponOf('春の感謝祭クーポン'),
        couponOf('同人限定 400円OFF', { kind: 'price', value: 400, minSpend: 2000, multiUse: false, expiresAt: at(3 * DAY) }),
        couponOf('用不到的券', { plannerUsable: false, unusableReason: '看不懂使用條件', expiresAt: at(5 * DAY) }),
      ],
      couponSync: { lastSuccessAt: at(-HOUR), lastResultAt: at(-HOUR), lastResult: 'ok', invalidCount: 0 },
      recentNotifications: [
        notice(1, ['sale', 'target'], `${TITLES[0]}\nNT$224（¥1,100，原價 ¥2,200，50% OFF）\n追蹤以來最低`),
        notice(3, ['couponExpiring'], '1 張優惠券即將到期\n同人限定 400円OFF'),
        notice(8, ['dlwatcherPaused'], 'DLWatcher 似乎已停止服務，已改用自己的紀錄'),
      ],
    });
    await evaluate(cdp, popup, `chrome.runtime.sendMessage({ type: 'track', id: '${REAL}', from: 'manual' })`);
    await poll(
      async () =>
        (await evaluate(
          cdp,
          popup,
          `new Promise((res) => { const r = indexedDB.open('dl-assistant'); r.onsuccess = () => { const g = r.result.transaction('history').objectStore('history').count(); g.onsuccess = () => { r.result.close(); res(g.result > 0); }; }; })`,
        ))
          ? true
          : undefined,
      20_000,
      'DLWatcher history',
    );

    // ---- 1. 預設跟隨系統 ----
    const dash = await openTab(`${EXT}/dashboard.html`);
    await width(dash, 1280);
    await systemScheme(dash, 'light');
    await until(dash, `document.querySelectorAll('tbody tr[data-work-id]').length === 7`, 'rows');
    const follow = [await chosen(dash), await pageColor(dash)];
    await expand(dash, REAL);
    const lightLine = await pixels(dash, [124, 58, 237]);
    await systemScheme(dash, 'dark');
    await sleep(300);
    follow.push(await pageColor(dash));
    // 圖表換色要重建，電腦忙的時候會慢一點：等到畫好再數
    await poll(async () => ((await pixels(dash, [152, 135, 239])) > 100 ? true : undefined), 5000, 'dark chart').catch(() => undefined);
    const darkLine = [await pixels(dash, [152, 135, 239]), await pixels(dash, [124, 58, 237])];
    record(
      '預設跟隨系統：系統切換深淺色時，頁面馬上跟著變（§2 F7）',
      follow.join() === ['system', LIGHT_PAGE, DARK_PAGE].join(),
      follow.join(' → '),
    );
    record(
      '展開中的走勢圖跟著換成目前模式的顏色',
      lightLine > 100 && darkLine[0]! > 100 && darkLine[1] === 0,
      `淺色線 ${lightLine} px；切到深色後 深色線 ${darkLine[0]} px、殘留淺色線 ${darkLine[1]} px`,
    );

    // ---- 2. 自己選：蓋過系統、存下來、其他分頁跟著變 ----
    const other = await openTab(`${EXT}/dashboard.html`);
    await systemScheme(other, 'light');
    await until(other, `document.querySelector('[data-testid="theme-switch"]')`, 'second dashboard');
    await pick(dash, 'light');
    const lightOnDark = await until(
      dash,
      `getComputedStyle(document.body).backgroundColor === '${LIGHT_PAGE}'`,
      'light on a dark system',
      5000,
    );
    await pick(dash, 'dark');
    await systemScheme(dash, 'light');
    const darkOnLight = await until(
      dash,
      `getComputedStyle(document.body).backgroundColor === '${DARK_PAGE}'`,
      'dark on a light system',
      5000,
    );
    const synced = await until(other, `getComputedStyle(document.body).backgroundColor === '${DARK_PAGE}'`, 'other tab follows', 5000);
    record(
      '選「淺色」「深色」蓋過系統設定，存進 settings，另一個儀表板分頁跟著變',
      lightOnDark && darkOnLight && synced && (await stored(dash)) === 'dark' && (await chosen(other)) === 'dark',
      `storage=${String(await stored(dash))}`,
    );

    // ---- 3. 鍵盤 ----
    await cdp.send('Page.bringToFront', {}, dash);
    await evaluate(cdp, dash, `document.querySelector('[data-testid="theme-switch"] input:checked').focus()`);
    const keyed: unknown[] = [];
    for (const key of ['ArrowRight', 'ArrowLeft']) {
      const code = key === 'ArrowRight' ? 39 : 37;
      for (const type of ['rawKeyDown', 'keyUp'])
        await cdp.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code }, dash);
      await sleep(200);
      keyed.push(await chosen(dash));
    }
    record('外觀切換可以用方向鍵操作', keyed.join() === 'system,dark', keyed.join(' → '));

    // ---- 4. 兩種模式的文字都看得清楚 ----
    const filtered = await openTab(`${EXT}/dashboard.html?n=n1`);
    await until(filtered, `document.querySelector('[data-testid="filter-banner"]')`, 'filter banner');
    const audits: string[] = [];
    let auditOk = true;
    for (const mode of ['dark', 'light'] as const) {
      await pick(dash, mode);
      await until(dash, `getComputedStyle(document.body).backgroundColor === '${mode === 'dark' ? DARK_PAGE : LIGHT_PAGE}'`, mode, 5000);
      await sleep(400); // 等顏色的漸變跑完
      await shoot(dash, `dashboard-${mode}`);
      await evaluate(cdp, dash, `document.querySelector('[data-testid="export"]').click()`);
      await until(dash, `document.querySelector('[data-testid="export-panel"]')`, 'export panel', 5000);
      for (const [where, sid] of [
        ['展開走勢與匯出', dash],
        ['通知篩選', filtered],
      ] as const) {
        await until(sid, `document.documentElement.dataset.theme === '${mode}'`, mode, 5000);
        // 背景分頁的顏色漸變不會跑，量到的會是切換前的顏色
        await cdp.send('Page.bringToFront', {}, sid);
        await sleep(400);
        const a = (await evaluate(cdp, sid, LOW_CONTRAST)) as { seen: number; bad: string[] };
        auditOk &&= a.seen > 40 && a.bad.length === 0;
        audits.push(`${mode} ${where} ${a.seen} 段${a.bad.length ? `，不足：${a.bad.slice(0, 8).join(' / ')}` : ''}`);
      }
      await evaluate(cdp, dash, `[...document.querySelectorAll('[data-testid="export-panel"] button')].at(-1).click()`);
    }
    record('淺色與深色的文字和底色的對比都至少 4.5:1（展開走勢、匯出面板、通知篩選）', auditOk, audits.join('；'));

    // 自己的紀錄（青色）和 DLWatcher（紫色）用不同顏色
    await expand(dash, workId(1));
    const own = await pixels(dash, [13, 148, 136]);
    await pick(dash, 'dark');
    await sleep(400);
    const ownDark = await pixels(dash, [0, 168, 136]);
    record('自己的查價紀錄用另一個顏色畫，兩種模式都有', own > 100 && ownDark > 100, `淺色 ${own} px、深色 ${ownDark} px`);
    await shoot(dash, 'dashboard-dark-own');

    // ---- 5. 摘要數字 ----
    const summary = await Promise.all(['tracked', 'deals', 'lowest', 'ending'].map((id) => text(dash, `[data-testid="summary-${id}"] dd`)));
    record(
      '摘要數字：追蹤中、有優惠、史低特價、即將截止（判斷同 popup 的優惠摘要）',
      summary.map((s) => parseInt(s, 10)).join() === '6,3,1,1' &&
        summary[0]!.includes('另有 1 件暫停') &&
        summary[0]!.includes('其中 2 件沒有現價'),
      summary.join(' | '),
    );

    // ---- 6. 重新開啟：不閃另一種顏色 ----
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId: fresh } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await intercept(fresh);
    await systemScheme(fresh, 'light');
    await cdp.send('Page.enable', {}, fresh);
    await cdp.send(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source: `window.__frames = []; const tick = () => { if (document.body) window.__frames.push([Math.round(performance.now()), getComputedStyle(document.body).backgroundColor, !!document.querySelector('main')]); if (performance.now() < 2000) requestAnimationFrame(tick); }; requestAnimationFrame(tick);`,
      },
      fresh,
    );
    await cdp.send('Page.bringToFront', {}, fresh);
    await cdp.send('Page.navigate', { url: `${EXT}/dashboard.html` }, fresh);
    await until(fresh, `document.querySelector('main')`, 'reopened dashboard');
    await sleep(500);
    const frames = (await evaluate(cdp, fresh, 'window.__frames')) as [number, string, boolean][];
    const wrong = frames.filter(([, color]) => color !== DARK_PAGE);
    note('重新開啟時的影格', `共 ${frames.length} 格，底色不對的 ${wrong.length} 格（${wrong.map(([t]) => `${t}ms`).join('、') || '無'}）`);
    record(
      '重新開啟時沿用上次選的模式，內容不會先以另一種顏色出現',
      frames.length > 0 && !wrong.some(([, , hasContent]) => hasContent) && (await chosen(fresh)) === 'dark',
    );

    // ---- 7. 沒有存成功：恢復原狀並說明 ----
    await evaluate(cdp, fresh, `chrome.runtime.sendMessage = () => Promise.resolve({ ok: false, reason: 'failed' }); true`);
    await pick(fresh, 'light');
    const reverted = await until(
      fresh,
      `document.querySelector('[role="alert"]')?.textContent.includes('操作失敗')`,
      'error message',
      5000,
    );
    record(
      '沒有存成功時恢復成原本的模式，並顯示原因',
      reverted && (await chosen(fresh)) === 'dark' && (await pageColor(fresh)) === DARK_PAGE && (await stored(fresh)) === 'dark',
      await text(fresh, '[role="alert"]'),
    );

    const alertAudit = (await evaluate(cdp, fresh, LOW_CONTRAST)) as { seen: number; bad: string[] };
    record('錯誤訊息的橫幅也看得清楚（深色）', alertAudit.bad.length === 0, alertAudit.bad.join(' / '));

    // ---- 匯率只有取得時間變了：走勢圖不重建 ----
    const resets = async (rate: Record<string, unknown>) => {
      await evaluate(
        cdp,
        dash,
        `(() => { const c = document.querySelector('[data-testid="trend-chart"]'); const p = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width'); window.__resets = 0; Object.defineProperty(c, 'width', { configurable: true, get() { return p.get.call(this); }, set(v) { window.__resets++; p.set.call(this, v); } }); })()`,
      );
      await setLocal(popup, { exchangeRate: rate });
      await sleep(500);
      return (await evaluate(cdp, dash, 'window.__resets')) as number;
    };
    await cdp.send('Page.bringToFront', {}, dash);
    const rateNow = (await evaluate(cdp, popup, `chrome.storage.local.get('exchangeRate').then((r) => r.exchangeRate)`)) as {
      twdPerJpy: number;
    };
    const sameRate = await resets({ ...rateNow, at: at(1000) });
    const newRate = await resets({ twdPerJpy: 0.21, at: at(2000) });
    record('匯率的數值沒變就不重建走勢圖，變了才重建', sameRate === 0 && newRate > 0, `沒變 ${sameRate} 次、變了 ${newRate} 次`);

    // ---- 頁面開著時特價截止：摘要要跟著時間變（v0.36）----
    const clock = await openTab('about:blank');
    await cdp.send('Page.enable', {}, clock);
    // 每分鐘更新一次的計時器改成 0.3 秒，不用真的等一分鐘
    await cdp.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: 'const real = setInterval; window.setInterval = (f, ms, ...a) => real(f, ms === 60000 ? 300 : ms, ...a);' },
      clock,
    );
    const { snapshots: saved } = (await evaluate(cdp, popup, `chrome.storage.local.get('snapshots')`)) as {
      snapshots: { id: string }[];
    };
    await setLocal(popup, {
      snapshots: saved.map((s) => (s.id === workId(1) ? { ...s, discountEnd: new Date(Date.now() + 4000).toISOString() } : s)),
    });
    await cdp.send('Page.navigate', { url: `${EXT}/dashboard.html` }, clock);
    await until(clock, `document.querySelector('[data-testid="summary-ending"]')`, 'summary');
    const counts = async () =>
      (await Promise.all(['tracked', 'deals', 'lowest', 'ending'].map((id) => text(clock, `[data-testid="summary-${id}"] dd`))))
        .map((s) => parseInt(s, 10))
        .join();
    const beforeEnd = await counts();
    await sleep(5500);
    const afterEnd = await counts();
    record('頁面開著時特價截止，摘要數字跟著時間更新', beforeEnd === '6,3,1,1' && afterEnd === '6,2,0,0', `${beforeEnd} → ${afterEnd}`);

    // ---- 試算頁和儀表板用同一個設定（v0.37）----
    const planner = await openTab(`${EXT}/planner.html`);
    await systemScheme(planner, 'light');
    await until(planner, `document.querySelector('[data-pick]')`, 'planner');
    await evaluate(
      cdp,
      planner,
      `(() => { for (const id of ${JSON.stringify([workId(1), workId(2), workId(3), workId(5)])}) document.querySelector('[data-pick="' + id + '"]').click(); document.querySelector('[data-testid="add-manual"]').click(); })()`,
    );
    await until(planner, `document.querySelector('[data-plan="best"]')`, 'plan');
    const followed: string[] = [];
    let followOk = true;
    for (const mode of ['light', 'dark'] as const) {
      await pick(dash, mode);
      const same = await until(planner, `document.documentElement.dataset.theme === '${mode}'`, `planner ${mode}`, 5000);
      await cdp.send('Page.bringToFront', {}, planner);
      // 資訊卡也要看：滑鼠移到第一張封面
      await evaluate(cdp, planner, 'window.scrollTo(0, 0)');
      const p = (await evaluate(
        cdp,
        planner,
        `(() => { const r = document.querySelector('[data-pick="${workId(2)}"]').closest('label').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      )) as { x: number; y: number };
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }, planner);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p }, planner);
      const card = await until(planner, `document.querySelector('[data-testid="work-info"]')`, 'work info', 3000);
      await sleep(400);
      const a = (await evaluate(cdp, planner, LOW_CONTRAST)) as { seen: number; bad: string[] };
      const color = await pageColor(planner);
      followOk &&= same && card && a.seen > 60 && a.bad.length === 0 && color === (mode === 'dark' ? DARK_PAGE : LIGHT_PAGE);
      followed.push(`${mode} ${color} ${a.seen} 段${a.bad.length ? `，不足：${a.bad.slice(0, 8).join(' / ')}` : ''}`);
      await shoot(planner, `planner-${mode}`);
    }
    record('儀表板改了深淺色，開著的試算頁跟著變，文字都看得清楚（含資訊卡）', followOk, followed.join('；'));
    await pick(planner, 'light');
    record(
      '在試算頁也能切換，儀表板跟著變',
      (await until(dash, `document.documentElement.dataset.theme === 'light'`, 'dashboard follows', 5000)) &&
        (await stored(dash)) === 'light',
    );

    // ---- 設定頁也用同一個設定（v0.40）----
    const options = await openTab(`${EXT}/options.html`);
    await systemScheme(options, 'light');
    await until(options, `document.querySelector('[data-testid="check-interval"]')`, 'options');
    const optionsLook: string[] = [];
    let optionsOk = true;
    for (const mode of ['light', 'dark'] as const) {
      await pick(dash, mode);
      const same = await until(options, `document.documentElement.dataset.theme === '${mode}'`, `options ${mode}`, 5000);
      await cdp.send('Page.bringToFront', {}, options);
      await sleep(400);
      const a = (await evaluate(cdp, options, LOW_CONTRAST)) as { seen: number; bad: string[] };
      const color = await pageColor(options);
      optionsOk &&= same && a.seen > 30 && a.bad.length === 0 && color === (mode === 'dark' ? DARK_PAGE : LIGHT_PAGE);
      optionsLook.push(`${mode} ${color} ${a.seen} 段${a.bad.length ? `，不足：${a.bad.slice(0, 8).join(' / ')}` : ''}`);
      await shoot(options, `options-${mode}`);
    }
    record('儀表板改了深淺色，開著的設定頁跟著變，文字都看得清楚', optionsOk, optionsLook.join('；'));
    await pick(options, 'light');
    const fromOptions = await until(dash, `document.documentElement.dataset.theme === 'light'`, 'dashboard follows options', 5000);
    await pick(options, 'dark');
    record(
      '在設定頁也能切換，儀表板跟著變；其他設定不受影響',
      fromOptions &&
        (await until(dash, `document.documentElement.dataset.theme === 'dark'`, 'back to dark', 5000)) &&
        (await stored(dash)) === 'dark' &&
        !(await evaluate(cdp, options, `!!document.querySelector('[data-testid="settings-error"]')`)),
    );

    // ---- 8. 其他頁面維持淺色 ----
    const lookup = await openTab(`${EXT}/lookup.html?id=${REAL}`);
    for (const sid of [popup, lookup]) await systemScheme(sid, 'dark');
    await until(lookup, `document.querySelector('[data-testid="money"]')`, 'lookup');
    const others: string[] = [];
    let othersOk = true;
    for (const [name, sid] of [
      ['popup', popup],
      ['臨時查詢', lookup],
    ] as const) {
      const look = (await evaluate(
        cdp,
        sid,
        `({ scheme: getComputedStyle(document.documentElement).colorScheme, theme: document.documentElement.dataset.theme ?? '', yen: getComputedStyle(document.querySelector('[data-testid="money"] .text-ink-muted, [data-testid="rate-note"]')).color })`,
      )) as { scheme: string; theme: string; yen: string };
      othersOk &&= look.scheme !== 'dark' && look.theme === '' && look.yen === 'rgb(92, 101, 115)';
      others.push(`${name} ${JSON.stringify(look)}`);
    }
    record('popup 與臨時查詢共用元件，但維持淺色（儀表板選深色、系統也是深色時）', othersOk, others.join('；'));

    // ---- 9. 視窗變窄時不會整頁左右捲 ----
    const overflow: string[] = [];
    let overflowOk = true;
    // 背景分頁不會重繪，Chart.js 就不會跟著視窗縮圖
    await cdp.send('Page.bringToFront', {}, dash);
    for (const w of [1280, 1024, 768, 375]) {
      await width(dash, w);
      await sleep(300);
      const extra = (await evaluate(cdp, dash, 'document.documentElement.scrollWidth - innerWidth')) as number;
      // 表格捲在最左邊時，「走勢」按鈕與展開的走勢圖也要在畫面裡
      const seen = (await evaluate(
        cdp,
        dash,
        `(() => { const inside = (e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth; }; return [...document.querySelectorAll('tbody button[aria-expanded]')].every(inside) && (innerWidth < 1024 || document.querySelector('.overflow-x-auto').scrollWidth <= document.querySelector('.overflow-x-auto').clientWidth) && inside(document.querySelector('[data-testid="trend-panel"]')) && inside(document.querySelector('[data-testid="trend-chart"]')); })()`,
      )) as boolean;
      overflowOk &&= extra <= 0 && seen;
      overflow.push(`${w}px：${seen ? '都看得到' : '按鈕或走勢圖被切掉'}`);
      if (w === 768 || w === 375) await shoot(dash, `dashboard-${w}`);
    }
    record('視窗寬 1280～375 時整頁不會左右捲，「走勢」按鈕與走勢圖都在畫面裡；1024 以上連表格也不用捲', overflowOk, overflow.join('、'));

    record(
      '頁面沒有拋錯、沒有 CSP 違規',
      pageErrors.length === 0 && cspViolations.length === 0,
      [...pageErrors, ...cspViolations].slice(0, 2).join(' | '),
    );
    record('沒有任何預期外的對外請求', otherRequests.length === 0, otherRequests.slice(0, 3).join(' | '));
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
