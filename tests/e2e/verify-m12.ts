// M12 的 Chrome 實機驗證（§2 F7、F15：清單的搜尋、篩選、排序，試算頁的封面圖與資訊卡）。
//
//   pnpm build && pnpm verify:m12
//
// 追蹤清單、購物車、查價紀錄直接寫進 storage 與 IndexedDB；商品 API、DLWatcher 與封面圖由 CDP 回應假資料，不連網。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M12_SCREENSHOT=<資料夾> 另存畫面。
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
const SHOTS = process.env.M12_SCREENSHOT;

const results: { name: string; ok: boolean }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const note = (name: string, detail: string) => console.log(`ℹ ${name} — ${detail}`);

// ---- 假資料 ----
const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const REAL = 'RJ01014447'; // 走假的商品 API（regist_date 是 2023-01-16）與 DLWatcher
const UNTRACKED = 'RJ05000099';
const workId = (n: number) => `RJ${String(5_000_000 + n).padStart(8, '0')}`;

interface Fake {
  title: string;
  price?: number;
  rate?: number;
  /** 日本時間的發行日。 */
  released?: string;
  /** 自己的紀錄裡以前的價格；現價不高於它就是「追蹤以來最低」。 */
  before?: number;
  noImage?: true;
}
const FAKES: Fake[] = [
  { title: '雨の日の図書館で囁く声', price: 1100, rate: 50, released: '2026-10-03', before: 2200 },
  { title: '夜更かしラジオ 第三夜', price: 1760, rate: 20, released: '2025-02-14', before: 880 },
  { title: '猫カフェ店員の休日', price: 770, rate: 0, released: '2024-06-01', before: 990 },
  { title: '星降る丘のピクニック', price: 330, rate: 70, before: 300 },
  { title: '海辺の小さな宿', released: '2021-08-20' },
  { title: '古時計と魔法使い ～恋する歌声～', price: 2420, rate: 10, released: '2026-12-01', before: 2300, noImage: true },
];
const itemOf = (f: Fake, i: number) => ({
  id: workId(i + 1),
  site: 'home',
  title: f.title,
  imageUrl: f.noImage ? '' : `https://img.dlsite.jp/modpub/images2/work/doujin/RJ05001000/${workId(i + 1)}_img_main.jpg`,
  addedAt: at(-10 * DAY - i * HOUR),
  source: 'cart',
  autoAdded: true,
  baselineAt: at(-10 * DAY),
  paused: false,
});
const snapshotOf = (f: Fake, i: number) => ({
  id: workId(i + 1),
  available: true,
  price: f.price!,
  officialPrice: Math.round(f.price! / (1 - f.rate! / 100)),
  isDiscount: f.rate! > 0,
  discountRate: f.rate!,
  ...(f.rate! > 0 ? { discountEnd: at(5 * DAY + ((i * 5) % 7) * HOUR), episode: { key: `e${i}`, startedAt: at(-2 * DAY) } } : {}),
  ...(f.released ? { releasedAt: new Date(`${f.released}T00:00:00+09:00`).toISOString() } : {}),
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
  checkedAt: at(-HOUR),
});
const logOf = (id: string, price: number, from: number, to: number) => ({
  id,
  price,
  officialPrice: 2200,
  isDiscount: false,
  discountRate: 0,
  at: at(from * DAY),
  lastSeenAt: at(to * DAY),
});
/** 每件作品不同顏色的封面。 */
const cover = (path: string) => {
  const n = [...path].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="420"><rect width="560" height="420" fill="hsl(${n} 45% 62%)"/><circle cx="400" cy="150" r="80" fill="hsl(${(n + 40) % 360} 60% 78%)"/><path d="M0 420 190 200 330 340 420 260 560 420Z" fill="hsl(${n} 40% 38%)"/></svg>`,
  ).toString('base64');
};

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m12-'));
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
  const disarm = watchdog('verify-m12', 3 * 60_000, () => [child]);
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
      if (u.host === 'img.dlsite.jp') return fulfill('image/svg+xml', cover(u.pathname));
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
    const count = (sid: string, sel: string) =>
      evaluate(cdp, sid, `document.querySelectorAll(${JSON.stringify(sel)}).length`) as Promise<number>;
    const setLocal = (sid: string, data: unknown) =>
      evaluate(cdp, sid, `chrome.storage.local.set(${JSON.stringify(data)}).then(() => true)`);
    const width = (sid: string, w: number, h = 900) =>
      cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sid);
    const setValue = (sid: string, sel: string, value: string) =>
      evaluate(
        cdp,
        sid,
        `(() => { const e = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`,
      );
    const QUERY = '[data-testid="filter-query"]';
    const ORDER = '[data-testid="sort-order"]';
    const LOWEST = '[data-testid="filter-lowest"]';
    const TOGGLE = '[data-testid="filter-toggle"]';
    const PANEL = '[data-testid="filter-panel"]';
    const clickOn = (sid: string, sel: string) => evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)}).click()`);
    /** 打開漏斗，按「只看現價是史低」，再把漏斗關掉（v0.44）。 */
    const toggleLowest = async (sid: string) => {
      for (const sel of [TOGGLE, LOWEST, TOGGLE]) await clickOn(sid, sel);
    };
    const status = (sid: string) => text(sid, '[data-testid="filter-status"]');
    /** 目前列出的作品：假資料用編號 1～6 表示，R 是走假 API 的那件，U 是沒追蹤的。 */
    const label = (id: string) => (id === REAL ? 'R' : id === UNTRACKED ? 'U' : String(Number(id.slice(-2))));
    const listed = async (sid: string) =>
      (
        (await evaluate(
          cdp,
          sid,
          `[...document.querySelectorAll('tbody tr[data-work-id], [data-pick]')].map((e) => e.dataset.workId ?? e.dataset.pick)`,
        )) as string[]
      )
        .map(label)
        .join('');
    const centerOf = (sid: string, sel: string) =>
      evaluate(
        cdp,
        sid,
        `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      ) as Promise<{ x: number; y: number }>;
    const coverOf = (id: string) => `label:has([data-pick="${id}"])`;
    const moveTo = async (sid: string, sel: string) =>
      cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await centerOf(sid, sel)) }, sid);
    const press = async (sid: string, sel: string) => {
      const p = await centerOf(sid, sel);
      for (const type of ['mousePressed', 'mouseReleased'])
        await cdp.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }, sid);
    };
    const key = async (sid: string, name: string, code: number) => {
      for (const type of ['keyDown', 'keyUp'])
        await cdp.send(
          'Input.dispatchKeyEvent',
          {
            type,
            key: name,
            code: name === ' ' ? 'Space' : name,
            windowsVirtualKeyCode: code,
            ...(name === ' ' && type === 'keyDown' ? { text: ' ' } : {}),
          },
          sid,
        );
    };
    const shoot = async (sid: string, name: string, full = true) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await cdp.send('Page.bringToFront', {}, sid);
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    // ---- 播種 ----
    const popup = await openTab(`${EXT}/popup.html`);
    await until(popup, `document.querySelector('main')`, 'popup');
    const logs = FAKES.flatMap((f, i) =>
      f.before === undefined ? [] : [logOf(workId(i + 1), f.before, -10, -3), logOf(workId(i + 1), f.price!, -2, 0)],
    );
    await evaluate(
      cdp,
      popup,
      `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const tx = db.transaction('priceLog', 'readwrite'); for (const e of ${JSON.stringify(logs)}) tx.objectStore('priceLog').put(e); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`,
    );
    await setLocal(popup, {
      items: FAKES.map(itemOf),
      snapshots: FAKES.flatMap((f, i) => (f.price === undefined ? [] : [snapshotOf(f, i)])),
      lastCart: { ids: [workId(3), UNTRACKED, workId(1)], at: at(-HOUR) },
      settings: undefined,
    });

    // ---- 1. 發行日期：從商品 API 取得，存進快照 ----
    await evaluate(
      cdp,
      popup,
      `(() => { const i = document.querySelector('input[aria-label="作品編號"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${REAL}'); i.dispatchEvent(new Event('input', { bubbles: true })); [...document.querySelectorAll('button')].find((b) => b.textContent === '加入追蹤').click(); })()`,
    );
    const saved = await poll(
      () =>
        evaluate(
          cdp,
          popup,
          `chrome.storage.local.get('snapshots').then((r) => r.snapshots.find((s) => s.id === '${REAL}')?.releasedAt)`,
        ) as Promise<string | undefined>,
      20_000,
      'release date',
    ).catch(() => '');
    const dash = await openTab(`${EXT}/dashboard.html`);
    await width(dash, 1280);
    await until(dash, `document.querySelectorAll('tbody tr[data-work-id]').length === 7`, 'dashboard rows');
    const shownDate = await text(dash, `tr[data-work-id="${REAL}"] [data-testid="released"]`);
    record(
      '查價時從商品 API 取得發行日期，儀表板以日本的日期顯示（和 DLsite 的販売日相同）',
      saved === '2023-01-15T15:00:00.000Z' && shownDate === '2023-01-16 發行',
      `${saved} → ${shownDate}`,
    );

    // ---- 2. 排序：4、5 沒有發行日期或價格，一律排最後 ----
    const EXPECTED: Record<string, string> = {
      'added-desc': 'R123456',
      'added-asc': '654321R',
      'price-desc': '62R1345',
      'price-asc': '431R265',
      'discount-desc': '41R2635',
      'discount-asc': '362R145',
      'released-desc': '6123R45',
      'released-asc': 'R321645',
    };
    const sorted = async (sid: string, expected: Record<string, string>) => {
      const wrong: string[] = [];
      for (const [order, want] of Object.entries(expected)) {
        await setValue(sid, ORDER, order);
        const got = await listed(sid);
        if (got !== want) wrong.push(`${order} ${got}（應為 ${want}）`);
      }
      return wrong;
    };
    const wrongDash = await sorted(dash, EXPECTED);
    const missingNote = await status(dash);
    record(
      '儀表板可以依加入時間、價格、折扣、發行日期排序，高到低與低到高都對；沒有資料的排在最後並說明',
      wrongDash.length === 0 && missingNote.includes('2 件沒有發行日期'),
      wrongDash.join('；') || missingNote,
    );

    // ---- 2b. 表格標題的排序按鈕（v0.41）----
    await setValue(dash, ORDER, 'added-desc');
    const header = (k: string) => `th[data-sort-key="${k}"] button`;
    const marks = (await evaluate(
      cdp,
      dash,
      `[...document.querySelectorAll('thead th')].map((th) => { const box = [...th.querySelectorAll('svg path')].map((p) => p.getBoundingClientRect()); const [up, down] = box; return { label: th.textContent.trim(), ok: box.length === 2 && up.bottom < down.top && Math.abs(up.x - down.x) < 0.1 && box.every((b) => b.width > 5 && Math.abs(b.height / b.width - Math.sqrt(3) / 2) < 0.02) && up.left >= th.querySelector('button').getBoundingClientRect().left }; })`,
    )) as { label: string; ok: boolean }[];
    record(
      '現價、原價、折扣、史低、距史低、折扣截止旁邊有上下排成一直行的兩個正三角形，其他欄沒有（§2 F7）',
      marks
        .filter((m) => m.ok)
        .map((m) => m.label)
        .join() === '現價,原價,折扣,史低,距史低,折扣截止' && marks.length === 9,
      marks.map((m) => `${m.label}${m.ok ? '▲▼' : ''}`).join('、'),
    );
    const COLUMNS: Record<string, [string, string]> = {
      price: [EXPECTED['price-asc']!, EXPECTED['price-desc']!],
      official: ['34R1265', '612R435'],
      discount: [EXPECTED['discount-asc']!, EXPECTED['discount-desc']!],
      lowest: ['432R165', '61R2345'],
      distance: ['1346R25', '2R64135'],
      ending: ['1462R35', '2641R35'],
    };
    const stateOf = (k: string) =>
      evaluate(
        cdp,
        dash,
        `(() => { const th = document.querySelector('th[data-sort-key="${k}"]'); const lit = [...th.querySelectorAll('path')].map((p) => getComputedStyle(p).opacity === '1').join(); return [th.ariaSort ?? 'none', document.querySelector('${ORDER}').value, document.querySelectorAll('th[aria-sort]').length, lit].join('|'); })()`,
      ) as Promise<string>;
    const wrongColumns: string[] = [];
    await cdp.send('Page.bringToFront', {}, dash);
    for (const [k, [asc, desc]] of Object.entries(COLUMNS)) {
      for (const [want, state] of [
        [asc, `ascending|${k}-asc|1|true,false`],
        [desc, `descending|${k}-desc|1|false,true`],
        [EXPECTED['added-desc']!, 'none|added-desc|0|true,true'],
      ] as const) {
        await press(dash, header(k));
        await sleep(50);
        const [got, now] = [await listed(dash), await stateOf(k)];
        if (got !== want || now !== state) wrongColumns.push(`${k} ${got} ${now}（應為 ${want} ${state}）`);
        if (k === 'distance' && want === asc) await shoot(dash, 'dashboard-sorted');
      }
    }
    record(
      '按標題的按鈕：低到高 → 高到低 → 回到預設，六欄都對；沒有值的排最後，上方的排序選單跟著變',
      wrongColumns.length === 0,
      wrongColumns.join('；'),
    );
    await press(dash, header('official'));
    await press(dash, header('ending'));
    await sleep(50);
    const switched = await stateOf('ending');
    const endingNote = await status(dash);
    await evaluate(cdp, dash, `document.querySelector('${header('lowest')}').focus()`);
    await key(dash, ' ', 32);
    await sleep(50);
    const byKey = await stateOf('lowest');
    await setValue(dash, ORDER, 'price-desc');
    record(
      '換一欄時從低到高開始；用鍵盤也能按；從選單選時標題的三角形跟著亮，並說明排在最後的件數',
      switched === 'ascending|ending-asc|1|true,false' &&
        endingNote.includes('3 件沒有折扣截止時間，排在最後') &&
        byKey === 'ascending|lowest-asc|1|true,false' &&
        (await stateOf('price')) === 'descending|price-desc|1|false,true',
      `${switched}；${endingNote}；${byKey}`,
    );

    // ---- 3. 搜尋與「只看史低」 ----
    await setValue(dash, ORDER, 'added-desc');
    const search = async (sid: string, cases: [string, string, boolean][]) => {
      const wrong: string[] = [];
      for (const [q, want, similar] of cases) {
        await setValue(sid, QUERY, q);
        const [got, note] = [await listed(sid), await status(sid)];
        if (got !== want || note.includes('列出相近的') !== similar)
          wrong.push(`「${q}」${got || '沒有'}（應為 ${want || '沒有'}）${note}`);
      }
      return wrong;
    };
    const CASES: [string, string, boolean][] = [
      ['ラジオ', '2', false],
      ['らじお', '2', false],
      ['貓', '3', false],
      ['戀 歌聲', '6', false],
      ['図書館 雨', '1', false],
      ['夜更かしラヂオ', '2', true],
      ['猫店員', '3', true],
      ['RJ05', '123456', false],
      ['宇宙戦艦', '', false],
    ];
    const wrongSearch = await search(dash, CASES);
    const emptyShown = (await count(dash, '[data-testid="no-match"]')) === 1;
    await clickOn(dash, '[data-testid="no-match"] button');
    record(
      '搜尋作品名稱：片假名、繁體字、多個關鍵字、打錯字都找得到；找不到時可以清除篩選',
      wrongSearch.length === 0 && emptyShown && (await listed(dash)) === 'R123456',
      wrongSearch.join('；'),
    );
    await toggleLowest(dash);
    const lowestRows = await listed(dash);
    const distances = (await evaluate(
      cdp,
      dash,
      `[...document.querySelectorAll('[data-testid="distance"]')].map((e) => e.textContent)`,
    )) as string[];
    record(
      '「只看現價是史低」留下的，正好是「距史低」寫著最低的那幾件',
      lowestRows === '13' && distances.length === 2 && distances.every((d) => d === '追蹤以來最低'),
      `${lowestRows}：${distances.join('、')}；${await status(dash)}`,
    );
    await setValue(dash, QUERY, 'ラジオ');
    const both = await listed(dash);
    await setValue(dash, QUERY, '');
    await setValue(dash, ORDER, 'price-asc');
    record('搜尋、史低、排序可以一起用', both === '' && (await listed(dash)) === '31', await listed(dash));
    await shoot(dash, 'dashboard-filter');
    await toggleLowest(dash);

    // ---- 3b. 漏斗（v0.44）----
    await setValue(dash, ORDER, 'added-desc');
    await cdp.send('Page.bringToFront', {}, dash);
    const TAG = '[data-testid="active-filters"]';
    const menu = (sid: string) =>
      evaluate(
        cdp,
        sid,
        `(() => { const b = document.querySelector('${TOGGLE}'); const p = document.querySelector('${PANEL}'); return { expanded: b.getAttribute('aria-expanded'), panel: !!p, controls: !!p && b.getAttribute('aria-controls') === p.id, focused: document.activeElement === b, inPanel: !!p?.contains(document.activeElement), button: b.textContent.trim(), tags: [...document.querySelectorAll('${TAG} button')].map((e) => e.querySelector('span').textContent) }; })()`,
      ) as Promise<{
        expanded: string;
        panel: boolean;
        controls: boolean;
        focused: boolean;
        inPanel: boolean;
        button: string;
        tags: string[];
      }>;
    const closed = await menu(dash);
    const outside = (await evaluate(
      cdp,
      dash,
      `[!document.querySelector('${LOWEST}'), !!document.querySelector('${QUERY}'), !!document.querySelector('${ORDER}'), !!document.querySelector('${TOGGLE} svg')]`,
    )) as boolean[];
    // 鍵盤：從搜尋按 Tab 到漏斗，空白鍵打開，再按 Tab 進到面板裡
    await evaluate(cdp, dash, `document.querySelector('${QUERY}').focus()`);
    await key(dash, 'Tab', 9);
    const reached = await menu(dash);
    await key(dash, ' ', 32);
    const opened = await menu(dash);
    const groups = (await evaluate(cdp, dash, `[...document.querySelectorAll('${PANEL} legend')].map((e) => e.textContent)`)) as string[];
    await key(dash, 'Tab', 9);
    const inside = await menu(dash);
    await key(dash, ' ', 32);
    const keyRows = await listed(dash);
    await key(dash, 'Escape', 27);
    const escapedMenu = await menu(dash);
    record(
      '漏斗：搜尋與排序在外面，史低收在裡面；沒有合購的作品時沒有「合購優惠」那一組',
      !closed.panel && closed.expanded === 'false' && closed.tags.length === 0 && outside.every(Boolean) && groups.join() === '價格',
      `${JSON.stringify(closed)}；展開後的分組：${groups.join('、')}`,
    );
    record(
      '漏斗可以只用鍵盤：Tab 移到、空白鍵打開、勾選，Esc 關掉後焦點回到按鈕',
      reached.focused &&
        opened.expanded === 'true' &&
        opened.controls &&
        inside.inPanel &&
        keyRows === '13' &&
        !escapedMenu.panel &&
        escapedMenu.focused,
      JSON.stringify({ opened, inside, escapedMenu }),
    );
    await shoot(dash, 'dashboard-collapsed');
    await key(dash, 'Tab', 9);
    await key(dash, 'Tab', 9);
    await key(dash, ' ', 32);
    await sleep(50);
    const tagCleared = await menu(dash);
    record(
      '收合時看得出套用了什麼，按標籤就清掉那一項，焦點回到漏斗按鈕',
      escapedMenu.button === '篩選（已套用 1 項）' &&
        escapedMenu.tags.join() === '現價是史低' &&
        tagCleared.tags.length === 0 &&
        tagCleared.button === '篩選' &&
        tagCleared.focused &&
        (await listed(dash)) === 'R123456',
      `${escapedMenu.button}；${escapedMenu.tags.join('、')} → ${tagCleared.button}`,
    );
    await press(dash, TOGGLE);
    const byMouse = await menu(dash);
    await press(dash, `${PANEL} legend`);
    const stays = await menu(dash);
    await press(dash, 'h1');
    const byOutside = await menu(dash);
    await press(dash, TOGGLE);
    await press(dash, TOGGLE);
    const byToggle = await menu(dash);
    await press(dash, TOGGLE);
    await evaluate(cdp, dash, `document.querySelector('${LOWEST}').focus()`);
    await key(dash, 'Tab', 9);
    const byTab = await menu(dash);
    record(
      '漏斗：點面板裡不會關，點別的地方、再按一次按鈕、用 Tab 離開都會關',
      byMouse.panel && stays.panel && ![byOutside, byToggle, byTab].some((m) => m.panel),
      JSON.stringify([byMouse, stays, byOutside, byToggle, byTab].map((m) => m.panel)),
    );

    // ---- 4. 試算頁的封面圖 ----
    const page = await openTab(`${EXT}/planner.html`);
    await width(page, 1280);
    await cdp.send('Page.bringToFront', {}, page);
    await until(page, `document.querySelectorAll('[data-pick]').length === 8`, 'covers');
    await until(
      page,
      `[...document.querySelectorAll('[data-testid="cover-grid"] img')].every((i) => i.complete && i.naturalWidth > 0)`,
      'images',
    );
    const looks = (await evaluate(
      cdp,
      page,
      `(() => { const grid = document.querySelector('[data-testid="cover-grid"]'); const size = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }; const visible = [...grid.querySelectorAll('li')].map((li) => [...li.querySelectorAll('span')].filter((s) => !s.closest('.sr-only') && s.children.length === 0 && s.textContent && s.getBoundingClientRect().width > 1).map((s) => s.textContent).join('')); return { images: grid.querySelectorAll('img').length, first: size(grid.querySelector('label')), sameRow: new Set([...grid.querySelectorAll('li')].map((l) => l.getBoundingClientRect().top)).size, text: visible.filter(Boolean) }; })()`,
    )) as { images: number; first: [number, number]; sameRow: number; text: string[] };
    record(
      '選作品改成封面圖：只有圖，沒有封面的那幾件才寫名稱',
      looks.images === 6 &&
        looks.text.length === 2 &&
        looks.text.includes(FAKES[5]!.title) &&
        looks.text.includes(UNTRACKED) &&
        looks.first[0] >= 100,
      `${looks.images} 張圖、每張 ${looks.first.join('×')}、寫名稱的：${looks.text.join('、')}`,
    );

    // ---- 5. 滑鼠移上去顯示作品資訊 ----
    const INFO = '[data-testid="work-info"]';
    const none = await count(page, INFO);
    await moveTo(page, coverOf(workId(1)));
    await until(page, `document.querySelector('${INFO}')`, 'info card', 3000);
    const info1 = await text(page, INFO);
    const place = (await evaluate(
      cdp,
      page,
      `(() => { const c = document.querySelector('${INFO}').getBoundingClientRect(); const a = document.querySelector('${coverOf(workId(1))}').getBoundingClientRect(); const under = document.elementFromPoint(c.x + c.width / 2, c.y + 20); return { inside: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, apart: c.top >= a.bottom || c.bottom <= a.top, through: !under?.closest('${INFO}') }; })()`,
    )) as { inside: boolean; apart: boolean; through: boolean };
    await shoot(page, 'planner-hover', false);
    record(
      '滑鼠移到封面上顯示名稱、編號、發行日期、現價、原價、折扣、截止時間與史低，不擋住封面',
      none === 0 &&
        [
          FAKES[0]!.title,
          workId(1),
          '2026-10-03 發行',
          '¥1,100',
          '¥2,200',
          '50% OFF',
          '特價到',
          '現價是追蹤以來最低',
          '購物車',
          '追蹤中',
        ].every((t) => info1.includes(t)) &&
        Object.values(place).every(Boolean),
      `${info1} ${JSON.stringify(place)}`,
    );
    await moveTo(page, coverOf(workId(4)));
    await until(page, `document.querySelector('${INFO}')?.textContent.includes('${FAKES[3]!.title}')`, 'next card', 3000);
    const info4 = await text(page, INFO);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }, page);
    const gone = await until(page, `!document.querySelector('${INFO}')`, 'card closed', 3000);
    record('移到別張就換成那一件，移開就消失', info4.includes('現價高') && !info4.includes('發行') && gone, info4);

    // 鍵盤：從搜尋旁的排序選單按 Tab 進到封面
    await evaluate(cdp, page, `document.querySelector('${ORDER}').focus()`);
    await key(page, 'Tab', 9);
    const byKeyboard = await until(page, `document.querySelector('${INFO}')`, 'card by keyboard', 3000);
    const focused = (await evaluate(cdp, page, 'document.activeElement.dataset.pick')) as string;
    await key(page, 'Escape', 27);
    const escaped = await until(page, `!document.querySelector('${INFO}')`, 'escape', 3000);
    await key(page, ' ', 32);
    const checkedByKey = await until(page, `document.querySelector('[data-pick="${focused}"]').checked`, 'space', 3000);
    await key(page, ' ', 32);
    record('鍵盤移到封面也會顯示，Esc 關掉，空白鍵選取', byKeyboard && escaped && checkedByKey, label(focused));

    // ---- 6. 點封面選作品 → 試算作品 → 試算結果 ----
    await press(page, coverOf(workId(1)));
    await press(page, coverOf(workId(3)));
    await until(page, `document.querySelector('[data-plan="best"] [data-testid="paid"]')?.textContent.includes('¥1,870')`, 'plan');
    const flow = (await evaluate(
      cdp,
      page,
      `(() => { const y = (s) => document.querySelector(s)?.getBoundingClientRect().top ?? -1; return { order: y('[data-testid="cover-grid"]') < y('[data-testid="selected-works"]') && y('[data-testid="selected-works"]') < y('[data-testid="plan-result"]'), picked: document.querySelector('[data-testid="picked-count"]').textContent, works: document.querySelectorAll('[data-testid="selected-works"] li').length }; })()`,
    )) as { order: boolean; picked: string; works: number };
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }, page);
    await shoot(page, 'planner');
    await press(page, coverOf(workId(3)));
    const unpicked = await until(page, `document.querySelectorAll('[data-testid="selected-works"] li').length === 1`, 'unpick', 3000);
    record(
      '點封面就選取並試算，由上到下是封面、試算作品、試算結果；再點一次取消',
      flow.order && flow.picked.includes('2／15') && flow.works === 2 && unpicked,
      JSON.stringify(flow),
    );

    // ---- 7. 試算頁的來源、搜尋、篩選、排序 ----
    const source = async (value: string) => {
      await clickOn(page, `[data-testid="pick-source"] input[value="${value}"]`);
      return listed(page);
    };
    const [cart, tracked, all] = [await source('cart'), await source('tracked'), await source('all')];
    record(
      '可以只看購物車或追蹤清單；「全部」不重複',
      cart === '13U' && tracked === 'R123456' && all === 'R123456U',
      `購物車 ${cart}、追蹤清單 ${tracked}、全部 ${all}`,
    );
    // 沒追蹤的 U 沒有任何資料：一律在有資料的後面；同樣沒有資料的維持「全部」原本的順序（購物車在前）
    const realWrong = await sorted(page, {
      'added-desc': 'R123456U',
      'added-asc': '654321RU',
      'price-desc': '62R134U5',
      'price-asc': '431R26U5',
      'discount-desc': '41R263U5',
      'discount-asc': '362R14U5',
      'released-desc': '6123RU45',
      'released-asc': 'R3216U45',
    });
    await setValue(page, ORDER, 'added-desc');
    const wrongPick = await search(
      page,
      CASES.map(([q, want, similar]) => [q, q === 'RJ05' ? `${want}U` : want, similar] as [string, string, boolean]),
    );
    await setValue(page, QUERY, '');
    await toggleLowest(page);
    const pickLowest = await listed(page);
    await source('cart');
    const cartLowest = await listed(page);
    await toggleLowest(page);
    await setValue(page, ORDER, 'price-desc');
    const cartByPrice = await listed(page);
    record(
      '試算頁的搜尋、「只看史低」與排序和儀表板相同，也能用在購物車',
      realWrong.length === 0 && wrongPick.length === 0 && pickLowest === '13' && cartLowest === '13' && cartByPrice === '13U',
      [...realWrong, ...wrongPick].join('；') || `史低 ${pickLowest}；購物車依價格 ${cartByPrice}`,
    );

    // ---- 篩選放寬後，資訊卡不會自己跑出來 ----
    await source('all');
    await setValue(page, ORDER, 'added-desc');
    await moveTo(page, coverOf(workId(4)));
    await until(page, `document.querySelector('${INFO}')`, 'card before filtering', 3000);
    await setValue(page, QUERY, 'ラジオ');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }, page);
    await setValue(page, QUERY, '');
    await sleep(300);
    record('滑鼠停著的封面被篩掉，之後清空搜尋時資訊卡不會殘留', (await listed(page)).includes('4') && (await count(page, INFO)) === 0);

    // ---- 觸控：點一下選取並顯示，點別的地方關掉 ----
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }, page);
    const tap = async (p: { x: number; y: number }) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }, page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, page);
      await sleep(400);
    };
    const isPicked = () => evaluate(cdp, page, `document.querySelector('[data-pick="${workId(2)}"]').checked`) as Promise<boolean>;
    const before = await isPicked();
    await tap(await centerOf(page, coverOf(workId(2))));
    const touchCard = await text(page, INFO);
    const after = await isPicked();
    await tap({ x: 5, y: 5 });
    const touchClosed = (await count(page, INFO)) === 0;
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }, page);
    record(
      '觸控點封面就選取並顯示資訊，點別的地方關掉',
      !before && after && touchCard.includes(FAKES[1]!.title) && touchClosed,
      `選取 ${before}→${after}；${touchCard.slice(0, 30)}；關掉=${touchClosed}`,
    );

    // ---- 用編號加入時清掉篩選，才看得到那一件 ----
    await setValue(page, QUERY, 'ラジオ');
    await setValue(page, '[data-testid="pick-manual"] input', 'RJ05000088');
    await clickOn(page, '[data-testid="add-manual"]');
    const manualShown = await until(page, `document.querySelector('[data-pick="RJ05000088"]')?.checked`, 'manual work', 5000);
    record('有搜尋條件時用編號加入，封面區看得到那一件', manualShown && (await listed(page)) === 'R123456U88', await listed(page));

    // ---- 特價截止、還沒重新查價：三個地方說法一致 ----
    await setLocal(popup, {
      snapshots: FAKES.flatMap((f, i) =>
        f.price === undefined ? [] : [{ ...snapshotOf(f, i), ...(i === 0 ? { discountEnd: at(-HOUR / 2) } : {}) }],
      ),
    });
    await evaluate(cdp, page, `(() => { const e = document.querySelector('[data-pick="${workId(1)}"]'); if (!e.checked) e.click(); })()`);
    await until(page, `document.querySelector('[data-testid="sale-ended"]')`, 'sale ended', 5000);
    await moveTo(page, coverOf(workId(1)));
    await until(page, `document.querySelector('${INFO}')?.textContent.includes('特價已截止')`, 'ended card', 3000);
    const endedTexts = [
      (await evaluate(
        cdp,
        page,
        `document.querySelector('[data-testid="sale-ended"]').closest('li').querySelector('[data-testid="work-lowest"]').textContent`,
      )) as string,
      await text(page, INFO),
      (await evaluate(cdp, page, `document.querySelector('${coverOf(workId(1))} .sr-only:not(input)').textContent`)) as string,
    ];
    const endedRow = await text(dash, `tr[data-work-id="${workId(1)}"]`);
    record(
      '特價截止、還沒重新查價時，試算作品、資訊卡、螢幕閱讀器的文字與儀表板都不說現價最低',
      [...endedTexts, endedRow].every((t) => t !== '' && !/最低|就是史低|同價/.test(t)),
      endedTexts.join(' | '),
    );
    const spoken = (await evaluate(cdp, page, `document.querySelector('${coverOf(workId(2))} .sr-only:not(input)').textContent`)) as string;
    record(
      '螢幕閱讀器聽得到名稱、價格、折扣與史低',
      [FAKES[1]!.title, '¥1,760', '20% OFF', '史低', '現價高'].every((t) => spoken.includes(t)),
      spoken,
    );

    // ---- 8. 1,000 件（追蹤上限）時還是順 ----
    await setLocal(popup, {
      items: Array.from({ length: 1000 }, (_, i) => ({ ...itemOf(FAKES[i % 6]!, i), title: `${FAKES[i % 6]!.title} ${i}` })),
      snapshots: Array.from({ length: 1000 }, (_, i) => ({
        ...snapshotOf({ price: 500 + i, rate: 10, released: '2025-01-01', ...FAKES[i % 6 === 4 ? 0 : i % 6] } as Fake, i),
        bulkbuyKey: 'set-all',
      })),
      // 每一件都有合購標示（v0.44）：封面與表格都比平常多畫一個元素
      bulkbuyCampaigns: [
        {
          key: 'set-all',
          offer: { minItems: 4, discountRate: 70, startsAt: at(-DAY), endsAt: at(7 * DAY), title: '4本以上70%OFFセット割【2026年12月】' },
          checkedAt: at(-HOUR),
          failures: 0,
        },
      ],
    });
    await source('all');
    await until(page, `document.querySelectorAll('[data-pick]').length >= 1000`, '1000 covers', 20_000);
    const marked = await count(page, '[data-testid="cover-bulkbuy"]');
    await sleep(500);
    const measure = (sid: string) =>
      evaluate(
        cdp,
        sid,
        `(async () => {
          const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
          const time = async (f) => { const t = performance.now(); f(); await paint(); return Math.round(performance.now() - t); };
          const set = (sel, v, ev) => { const e = document.querySelector(sel); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, v); e.dispatchEvent(new Event(ev, { bubbles: true })); };
          const count = () => document.querySelectorAll('tbody tr[data-work-id], [data-pick]').length;
          const cover = document.querySelectorAll('[data-pick]')[5]?.closest('label');
          const hover = cover ? await time(() => cover.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))) : 0;
          const card = !cover || !!document.querySelector('${INFO}');
          const search = await time(() => set('${QUERY}', 'ラヂオ第三', 'input'));
          const found = count();
          const clear = await time(() => set('${QUERY}', '', 'input'));
          const sort = await time(() => set('${ORDER}', 'released-asc', 'change'));
          return { hover, card, search, found, clear, sort };
        })()`,
      ) as Promise<{ hover: number; card: boolean; search: number; found: number; clear: number; sort: number }>;
    const cost = await measure(page);
    // 鍵盤焦點在封面上時捲動封面區：封面捲出去，資訊卡就藏起來（滑鼠先移開，不然會換成滑鼠下的那張）
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }, page);
    await evaluate(cdp, page, `document.querySelector('${ORDER}').focus()`);
    await key(page, 'Tab', 9);
    await until(page, `document.querySelector('${INFO}')`, 'card by keyboard', 3000);
    const cardVisible = () => evaluate(cdp, page, `getComputedStyle(document.querySelector('${INFO}')).visibility`) as Promise<string>;
    const scrollGrid = (top: number) => evaluate(cdp, page, `document.querySelector('[data-testid="cover-grid"]').scrollTop = ${top}`);
    const seen = [await cardVisible()];
    for (const top of [1500, 0]) {
      await scrollGrid(top);
      await sleep(300);
      seen.push(await cardVisible());
    }
    record('用鍵盤看資訊時捲動封面區，封面捲出去資訊卡就藏起來，捲回來再出現', seen.join() === 'visible,hidden,visible', seen.join(' → '));
    await cdp.send('Page.bringToFront', {}, dash);
    await until(dash, `document.querySelectorAll('tbody tr[data-work-id]').length >= 1000`, '1000 rows', 20_000);
    await sleep(500);
    const dashCost = await measure(dash);
    record(
      '追蹤 1,000 件（上限）、每件都有合購標示：試算頁搜尋與排序 0.6 秒內、清除 1.2 秒內；儀表板 1.5 秒內、清除 3 秒內',
      cost.card &&
        marked >= 1000 &&
        cost.hover < 200 &&
        Math.max(cost.search, cost.sort) < 600 &&
        cost.clear < 1200 &&
        Math.max(dashCost.search, dashCost.sort) < 1500 &&
        dashCost.clear < 3000 &&
        [cost, dashCost].every((c) => c.found > 100 && c.found < 200),
      `毫秒：試算頁 ${JSON.stringify(cost)}；儀表板 ${JSON.stringify(dashCost)}`,
    );

    // ---- 9. 視窗變窄 ----
    await setLocal(popup, {
      items: FAKES.map(itemOf),
      snapshots: FAKES.flatMap((f, i) => (f.price === undefined ? [] : [snapshotOf(f, i)])),
    });
    await until(page, `document.querySelectorAll('[data-pick]').length < 20`, 'fewer covers');
    const narrow: string[] = [];
    let narrowOk = true;
    for (const w of [1280, 768, 640, 375]) {
      for (const [name, sid] of [
        ['試算頁', page],
        ['儀表板', dash],
      ] as const) {
        await cdp.send('Page.bringToFront', {}, sid);
        await width(sid, w, 700);
        await sleep(200);
        const extra = (await evaluate(cdp, sid, 'document.documentElement.scrollWidth - document.documentElement.clientWidth')) as number;
        let fits = true;
        // 漏斗的面板整個在畫面裡，打開時整頁也不會左右捲
        await clickOn(sid, TOGGLE);
        const panelFits = (await evaluate(
          cdp,
          sid,
          `(() => { const p = document.querySelector('${PANEL}').getBoundingClientRect(); const b = document.querySelector('${TOGGLE}').getBoundingClientRect(); const d = document.documentElement; return p.left >= 0 && p.right <= d.clientWidth && p.top >= b.bottom && d.scrollWidth <= d.clientWidth; })()`,
        )) as boolean;
        await clickOn(sid, TOGGLE);
        if (sid === page) {
          // 最右邊那張的資訊卡也要整張在畫面裡
          const last = (await evaluate(
            cdp,
            sid,
            `(() => { const all = [...document.querySelectorAll('[data-pick]')]; const right = Math.max(...all.map((i) => i.closest('label').getBoundingClientRect().right)); const e = all.find((i) => i.closest('label').getBoundingClientRect().right === right); e.closest('label').scrollIntoView({ block: 'center' }); return e.dataset.pick; })()`,
          )) as string;
          await moveTo(sid, coverOf(last));
          fits =
            (await until(sid, `document.querySelector('${INFO}')`, 'card', 3000)) &&
            ((await evaluate(
              cdp,
              sid,
              `(() => { const c = document.querySelector('${INFO}').getBoundingClientRect(); return c.left >= 0 && c.top >= 0 && c.right <= document.documentElement.clientWidth && c.bottom <= innerHeight; })()`,
            )) as boolean);
          if (w !== 1280) await shoot(sid, `planner-${w}`, false);
        }
        narrowOk &&= extra <= 0 && fits && panelFits;
        narrow.push(`${name} ${w}px ${extra <= 0 && fits && panelFits ? 'OK' : `超出 ${extra}、資訊卡 ${fits}、篩選面板 ${panelFits}`}`);
      }
    }
    record('視窗寬 1280～375 時整頁不會左右捲，資訊卡與篩選面板都在畫面裡', narrowOk, narrow.join('、'));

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
