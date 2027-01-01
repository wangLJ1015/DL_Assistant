// M8 的 Chrome 實機驗證（§9 M8 完成標準、§2 F15、F16、§12）。
//
//   pnpm build && pnpm verify:m8
//
// 追蹤清單、券、購物車直接寫進 storage（同步本身由 verify-m7 驗證）；沒有追蹤的作品由 CDP 回應假的商品 API 與 DLWatcher。
// 不發出任何對外請求。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M8_SCREENSHOT=<資料夾> 另存畫面。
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
// 固定成「特價中、截止時間不明」：fixture 的截止日（11/26）會隨執行的日期變成過期，金額就不固定
Object.assign(PRODUCT.RJ01014447 as object, { discount_end_date: null });
// 不給匯率：這支腳本核對的是日圓金額，也順便確認還沒有匯率時只顯示日圓（台幣在 verify-m9.ts，F11）
delete (PRODUCT.RJ01014447 as Record<string, unknown>).currency_price;
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');
const SHOTS = process.env.M8_SCREENSHOT;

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

interface FakeWork {
  id: string;
  price: number;
  genres?: string[];
  onSale?: boolean;
  bulkbuyKey?: string;
}
const itemOf = (w: FakeWork, i: number) => ({
  id: w.id,
  site: 'home',
  title: `試算作品 ${w.id.slice(-2)}`,
  imageUrl: '',
  addedAt: at(-DAY - i * 1000),
  source: 'cart',
  autoAdded: true,
  baselineAt: at(-DAY),
  paused: false,
});
const snapshotOf = (w: FakeWork) => ({
  id: w.id,
  available: true,
  price: w.price,
  officialPrice: w.onSale ? w.price * 2 : w.price,
  isDiscount: w.onSale === true,
  discountRate: w.onSale ? 50 : 0,
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: w.genres ?? [], noReduction: false },
  ...(w.bulkbuyKey ? { bulkbuyKey: w.bulkbuyKey } : {}),
  checkedAt: at(-3_600_000),
});
const coupon = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  name: `券 ${key}`,
  kind: 'rate',
  value: 10,
  multiUse: true,
  eligibility: { type: 'site_ids', siteIds: ['home'] },
  affectsPayment: false,
  minSpend: 0,
  minItems: 1,
  appliesToDiscounted: true,
  floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
  startsAt: at(-10 * DAY),
  expiresAt: at(30 * DAY),
  conditionText: '',
  plannerUsable: true,
  syncedAt: at(-3_600_000),
  ...over,
});
const genre = (...genres: string[]) => ({ type: 'custom_genre', genres });

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m8-'));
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
  const disarm = watchdog('verify-m8', 3 * 60_000, () => [child]);
  const apiRequests: string[] = [];
  /** true：商品 API 連不上。 */
  let apiDown = false;
  const otherRequests: string[] = [];
  const pageErrors: string[] = [];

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
      // CSP 違規只出現在 Log，不是例外也不是 console.error（M9 審查）
      const entry = e.method === 'Log.entryAdded' ? (e.params.entry as { source: string; text: string }) : undefined;
      if (entry?.source === 'security') pageErrors.push(entry.text);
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
        if (apiDown) return reply('Fetch.failRequest', { errorReason: 'ConnectionFailed' });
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

    // ---- popup 的「購買試算」按鈕（空的 storage，新分頁不會載入任何圖片）----
    const driver = await openTab(`${EXT}/popup.html`);
    await until(driver, `document.querySelector('main')`, 'popup');
    await evaluate(cdp, driver, `[...document.querySelectorAll('button')].find((b) => b.textContent === '購買試算').click()`);
    const opened = await poll(
      async () =>
        ((await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; url: string }[] }).targetInfos.find(
          (t) => t.url === `${EXT}/planner.html`,
        ),
      10_000,
      'planner opened from popup',
    ).catch(() => undefined);
    if (opened) await cdp.send('Target.closeTarget', { targetId: opened.targetId });
    record('popup 的「購買試算」按鈕開啟 planner.html', opened !== undefined);

    const store = (patch: Record<string, unknown>) =>
      evaluate(cdp, driver, `chrome.storage.local.set(${JSON.stringify(patch)}).then(() => true)`);
    const read = (key: string) =>
      evaluate(cdp, driver, `chrome.storage.local.get('${key}').then((r) => JSON.stringify(r['${key}'] ?? null))`);
    /** 換一組作品與券，開新的試算頁。上一頁先關掉：它也會跟著 storage 重算，會影響計時。 */
    let current: string | undefined;
    const scenario = async (works: FakeWork[], coupons: unknown[], cartAt = at(-2 * 3_600_000), syncedAt = at(-3_600_000)) => {
      if (current) await cdp.send('Target.closeTarget', { targetId: current });
      await store({
        items: works.map(itemOf),
        snapshots: works.map(snapshotOf),
        coupons,
        couponSync: { lastSuccessAt: syncedAt, lastResultAt: syncedAt, lastResult: 'ok', invalidCount: 0 },
        lastCart: { ids: works.map((w) => w.id), at: cartAt },
      });
      const sid = await openTab(`${EXT}/planner.html`, (id) => (current = id));
      await until(sid, `document.querySelector('[data-testid="pick-cart"]')`, 'planner page');
      return sid;
    };
    const click = (sid: string, sel: string) => evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)}).click()`);
    const text = (sid: string, sel: string) =>
      evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`) as Promise<string>;
    const has = (sid: string, sel: string) => evaluate(cdp, sid, `!!document.querySelector(${JSON.stringify(sel)})`) as Promise<boolean>;
    const DONE = `document.querySelector('[data-testid="plan-result"]')?.getAttribute('aria-busy') === 'false'`;
    interface Outcome {
      paid: string[];
      orders: { coupon: string; ids: string[] }[];
    }
    const outcome = (sid: string) =>
      evaluate(
        cdp,
        sid,
        `({ paid: [...document.querySelectorAll('[data-testid="paid"]')].map((e) => e.textContent), orders: [...document.querySelectorAll('[data-testid="order"]')].map((o) => ({ coupon: o.dataset.coupon, ids: [...o.querySelectorAll('li .font-mono')].map((e) => e.textContent) })) })`,
      ) as Promise<Outcome>;
    const paidBest = `document.querySelector('[data-plan="best"] [data-testid="paid"]')?.textContent`;
    const shoot = async (sid: string, name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    // ---- 1. §12.3 的例子：購物車 10 件、3 張可重複使用的券，另外放一張過期（不顯示）、一張還沒開始、一張不能試算的 ----
    const example: FakeWork[] = [
      { id: workId(1), price: 1000, genres: ['a'], onSale: true },
      { id: workId(2), price: 850, genres: ['b'], onSale: true },
      { id: workId(3), price: 500 },
      { id: workId(4), price: 1200, genres: ['a'], onSale: true, bulkbuyKey: 'set1' },
      { id: workId(5), price: 800, genres: ['b'], onSale: true },
      { id: workId(6), price: 600 },
      { id: workId(7), price: 1320, genres: ['a'], onSale: true },
      { id: workId(8), price: 500 },
      { id: workId(9), price: 600 },
      { id: workId(10), price: 780, onSale: true },
    ];
    const abc = [
      coupon('A', { value: 30, eligibility: genre('a') }),
      coupon('B', { value: 20, eligibility: genre('b'), expiresAt: at(3 * DAY) }),
      coupon('C', { value: 15, appliesToDiscounted: false, maxItemPrice: 2749 }),
    ];
    const page = await scenario(example, [
      ...abc,
      coupon('OLD', { value: 90, expiresAt: at(-1000) }),
      coupon('SOON', { value: 90, startsAt: at(DAY) }),
      coupon('ODD', { value: 90, plannerUsable: false, unusableReason: '條件無法解析' }),
    ]);
    record(
      '還沒選作品時不顯示結果；購物車標示讀取時間（F15）',
      !(await has(page, '[data-testid="plan-result"]')) &&
        /\d{4}-\d{2}-\d{2} \d{2}:\d{2} 打開購物車頁時讀到的 10 件/.test(await text(page, '[data-testid="pick-cart"]')),
    );
    await click(page, '[data-testid="add-cart"]');
    await until(page, DONE, 'plan for the example');
    const ex = await outcome(page);
    record(
      '§12.3 的例子：不用券 ¥8,150、一張券 ¥7,094、最佳方案 ¥6,434（F16）',
      JSON.stringify(ex.paid) === JSON.stringify(['¥8,150', '¥7,094', '¥6,434']),
      ex.paid.join('／'),
    );
    const orderOf = (key: string) => ex.orders.find((o) => o.coupon === key)?.ids ?? [];
    const idsOf = (...n: number[]) => n.map(workId);
    record(
      '分成 3 筆，每一筆的作品與券正確，不適用任何券的 p10 併在其中一筆（F15）',
      ex.orders.length === 3 &&
        idsOf(1, 4, 7).every((id) => orderOf('A').includes(id)) &&
        idsOf(2, 5).every((id) => orderOf('B').includes(id)) &&
        idsOf(3, 6, 8, 9).every((id) => orderOf('C').includes(id)) &&
        ex.orders.flatMap((o) => o.ids).filter((id) => id === workId(10)).length === 1 &&
        ex.orders.flatMap((o) => o.ids).length === 10,
      ex.orders.map((o) => `${o.coupon}:${o.ids.map((id) => id.slice(-2)).join(',')}`).join(' '),
    );
    const statusOf = (sid: string, key: string) => text(sid, `[data-coupon-key="${key}"] [data-testid="coupon-plan-status"]`);
    const reasons = [await statusOf(page, 'SOON'), await statusOf(page, 'ODD')];
    record(
      '尚未開始、不能試算的券沒有列入，並寫出原因；過期的不列出來（§12.1）',
      reasons[0] === '尚未開始，未列入' &&
        reasons[1] === '不能試算：條件無法解析' &&
        !(await has(page, '[data-coupon-key="OLD"]')) &&
        (await text(page, '[data-testid="coupon-status"]')).includes('持有 5 張券'),
      reasons.join('／'),
    );
    record(
      '標示用哪一次同步的券計算；7 天內到期的券置頂；有組合折扣的作品會提示（§12.1、§12.4）',
      /依 \d{4}-\d{2}-\d{2} \d{2}:\d{2} 同步的券計算/.test(await text(page, '[data-testid="coupon-basis"]')) &&
        !(await has(page, '[data-testid="sync-stale"]')) &&
        (await text(page, '[data-testid="planner-expiring"]')).includes('1 張券 7 天內到期') &&
        (await text(page, '[data-testid="warn-bundle"]')).includes('試算作品 04'),
    );
    await shoot(page, 'example');

    // ---- 2.「留著不用」：寫進設定、馬上重算 ----
    await click(page, '[data-coupon-key="A"] [data-testid="reserve"]');
    await until(page, `${paidBest} === '¥7,490'`, 'plan without coupon A');
    const settings = JSON.parse(String(await read('settings'))) as { reservedCouponKeys: string[] };
    record(
      '勾選「留著不用」後重算，不再用那張券；設定由 background 寫入（F16）',
      (await outcome(page)).paid[2] === '¥7,490' &&
        (await statusOf(page, 'A')) === '留著不用，未列入' &&
        JSON.stringify(settings.reservedCouponKeys) === '["A"]',
      `${(await outcome(page)).paid.join('／')}，reserved=${JSON.stringify(settings.reservedCouponKeys)}`,
    );
    await click(page, '[data-coupon-key="A"] [data-testid="reserve"]');
    record('取消「留著不用」後回到原本的結果', await until(page, `${paidBest} === '¥6,434'`, 'plan with coupon A again'));

    // ---- 3. 手動輸入沒有追蹤的作品 ----
    const EXTRA = 'RJ01014447';
    const typeId = async (sid: string, value: string) => {
      await evaluate(
        cdp,
        sid,
        `(() => { const i = document.querySelector('input[aria-label="作品編號"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await click(sid, '[data-testid="add-manual"]');
    };
    await typeId(page, 'not an id');
    const rejected = (await text(page, '[data-testid="pick-manual"]')).includes('請輸入作品編號');
    await typeId(page, EXTRA.toLowerCase());
    // 商品 API 的假回應：¥1,386、特價中；A、B 都不適用，C 不能用在特價
    await until(
      page,
      `document.querySelector('[data-plan="none"] [data-testid="paid"]')?.textContent === '¥9,536' && ${DONE}`,
      'manual work',
    );
    const items = JSON.parse(String(await read('items'))) as { id: string }[];
    record(
      '手動輸入沒有追蹤的作品：查一次現價就算進去，不加入追蹤（F15、§3.5）',
      rejected &&
        (await outcome(page)).paid[2] === '¥7,820' &&
        items.length === 10 &&
        !items.some((i) => i.id === EXTRA) &&
        apiRequests.filter((r) => r === `dlsite ${EXTRA}`).length === 1,
      `${(await outcome(page)).paid.join('／')}，請求=${apiRequests.join(' | ')}`,
    );
    const row = `[data-testid="selected-works"] [data-work-id="${EXTRA}"]`;
    const lowest = await text(page, `${row} [data-testid="work-lowest"]`);
    const waits = await has(page, `${row} [data-testid="wait-suggest"]`);
    await shoot(page, 'manual');
    await click(page, `${row} [data-testid="exclude-work"]`);
    const excluded = await until(page, `${paidBest} === '¥6,434'`, 'plan after excluding');
    record(
      '現價和史低並列，建議等特價，按「排除這件再算一次」就重算（§12.4）',
      lowest.includes('史低 ¥990（DLWatcher）') && lowest.includes('現價高 ¥396') && waits && excluded,
      lowest,
    );

    // ---- 4. 沒寫清楚能不能用在特價中的券：預設不用並警告，勾選設定後才用 ----
    const vague = await scenario(
      [{ id: workId(20), price: 1000, onSale: true }],
      [coupon('Q', { appliesToDiscounted: null, name: '沒寫清楚' })],
      at(0),
      at(-2 * DAY),
    );
    await click(vague, '[data-testid="add-cart"]');
    await until(vague, DONE, 'vague coupon plan');
    const before = (await outcome(vague)).paid[2];
    const warned = await text(vague, '[data-testid="warn-unknown"]');
    const stale = await has(vague, '[data-testid="sync-stale"]');
    await click(vague, '[data-testid="opt-unknown"]');
    const after = await until(vague, `${paidBest} === '¥900'`, 'vague coupon allowed');
    record(
      '券沒寫能不能用在特價中的作品：預設不用並警告，勾選設定後才算進去（§12.2）',
      before === '¥1,000' &&
        warned.includes('沒寫清楚') &&
        after &&
        (await text(vague, '[data-testid="warn-unknown"]')).includes('結帳前請確認'),
      `${before} → ${(await outcome(vague)).paid[2]}`,
    );
    record('超過 24 小時沒有同步時提示先同步（§12.1）', stale);
    await click(vague, '[data-testid="opt-unknown"]');

    // ---- 4b. 中文介面的券文（使用者回報，v0.40）：以前同步時存成「不明」的，不用重新同步就算進去 ----
    const zh = await scenario(
      [{ id: workId(22), price: 2079, onSale: true }],
      [
        coupon('Z15', { value: 15, appliesToDiscounted: null, maxItemPrice: 2749, conditionText: '本優惠券也可用於正在打折的作品。' }),
        coupon('Z18', { value: 18, appliesToDiscounted: null, conditionText: '本優惠券還可用於打折中的作品。' }),
      ],
    );
    await click(zh, '[data-testid="add-cart"]');
    const zhUsed = await until(zh, `${paidBest} === '¥1,705'`, 'Chinese coupon used');
    record(
      '中文券文寫「可用於打折中的作品」：特價中的作品用得到，也不再警告（§5.3）',
      zhUsed && (await outcome(zh)).orders[0]?.coupon === 'Z18' && !(await has(zh, '[data-testid="warn-unknown"]')),
      `${(await outcome(zh)).paid[2]}`,
    );

    // ---- 4c. 試算 → 儀表板 → 試算、試算 → 儀表板 → 設定 → 試算：同一個分頁，選好的作品還在（v0.40） ----
    const pageCount = async () =>
      ((await cdp.send('Target.getTargets')) as { targetInfos: { type: string }[] }).targetInfos.filter((t) => t.type === 'page').length;
    const go = async (label: string, path: string, ready: string) => {
      await evaluate(cdp, zh, `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '${label}').click()`);
      return until(zh, `location.pathname === '/${path}.html' && document.querySelector('${ready}')`, `→ ${path}`);
    };
    const EXPORT = '[data-testid="export"]';
    const PICK = '[data-testid="pick-cart"]';
    await typeId(zh, EXTRA);
    await until(zh, `${paidBest} === '¥2,842'`, 'tracked and untracked work');
    const pagesBefore = await pageCount();
    const asked = apiRequests.length;
    const round1 = (await go('開啟儀表板', 'dashboard', EXPORT)) && (await go('購買試算', 'planner', PICK));
    const kept1 = await until(zh, `${paidBest} === '¥2,842'`, 'selection kept after the dashboard');
    const round2 =
      (await go('開啟儀表板', 'dashboard', EXPORT)) &&
      (await go('設定', 'options', '[data-testid="check-interval"]')) &&
      (await go('開啟購買試算', 'planner', PICK));
    const kept2 = await until(zh, `${paidBest} === '¥2,842'`, 'selection kept after the settings page');
    const pagesAfter = await pageCount();
    record(
      '試算、儀表板、設定互相切換都在同一個分頁；選好的作品（含沒有追蹤的）還在，也沒有多送請求（§2 F15）',
      round1 && kept1 && round2 && kept2 && pagesAfter === pagesBefore && apiRequests.length === asked,
      `分頁 ${pagesBefore} → ${pagesAfter}，請求 ${asked} → ${apiRequests.length}`,
    );

    // ---- 5. 頁面開著的時候券到期 ----
    const soonMs = Date.now() + 6000 - NOW;
    const expiring = await scenario([{ id: workId(21), price: 1000 }], [coupon('E', { value: 50, expiresAt: at(soonMs) })]);
    await click(expiring, '[data-testid="add-cart"]');
    const usedFirst = await until(expiring, `${paidBest} === '¥500'`, 'coupon still valid', 5000);
    const droppedLater = await until(expiring, `${paidBest} === '¥1,000'`, 'coupon expired while open', 12_000);
    record(
      '頁面開著時券到期，會自動重算並不再用它（§12.1）',
      usedFirst &&
        droppedLater &&
        Date.now() >= NOW + soonMs &&
        (await until(expiring, `!document.querySelector('[data-coupon-key="E"]')`, 'row gone', 3000)),
    );
    // 背景程式啟動時把過期的券從 storage 刪掉（v0.40）。先停掉 service worker，再用一則訊息叫醒它
    await store({ coupons: [coupon('E', { expiresAt: at(soonMs) }), coupon('KEEP')], settings: { reservedCouponKeys: ['E', 'KEEP'] } });
    await cdp.send('ServiceWorker.enable', {}, driver).catch(() => undefined);
    await cdp.send('ServiceWorker.stopAllWorkers', {}, driver);
    await poll(
      async () =>
        ((await cdp.send('Target.getTargets')) as { targetInfos: { type: string; url: string }[] }).targetInfos.some(
          (t) => t.type === 'service_worker' && t.url.startsWith(EXT),
        )
          ? undefined
          : true,
      10_000,
      'service worker to stop',
    );
    const untouched = String(await read('coupons')).includes('"E"');
    // 用已經不存在的券送訊息：只是叫醒背景程式，不會改到設定
    await evaluate(cdp, driver, `chrome.runtime.sendMessage({ type: 'setCouponReserved', key: 'none', reserved: true }).then(() => true)`);
    const left = await poll(
      async () => {
        const keys = (JSON.parse(String(await read('coupons'))) as { key: string }[]).map((c) => c.key);
        return keys.includes('E') ? undefined : keys;
      },
      5000,
      'expired coupon deleted',
    ).catch(() => []);
    const marks = (JSON.parse(String(await read('settings'))) as { reservedCouponKeys: string[] }).reservedCouponKeys;
    record(
      '背景程式啟動時刪掉過期的券與它的「留著不用」，沒到期的不動（§5.4）',
      untouched && left.join() === 'KEEP' && marks.join() === 'KEEP',
      `券=${left.join()}，留著不用=${marks.join()}`,
    );
    await store({ settings: { reservedCouponKeys: [] } });

    // ---- 6. 上限 15 件 ----
    const many = await scenario(
      Array.from({ length: 17 }, (_, i) => ({ id: workId(30 + i), price: 100 })),
      [],
    );
    await click(many, '[data-testid="add-cart"]');
    await until(many, DONE, 'plan for 15 of 17');
    const blocked = await evaluate(cdp, many, `document.querySelector('[data-pick="${workId(46)}"]').ariaDisabled === 'true'`);
    // 選滿之後，沒選的還是移得到（看得到資訊），但按了不會選取
    const reachable = await evaluate(
      cdp,
      many,
      `(() => { const e = document.querySelector('[data-pick="${workId(46)}"]'); e.focus(); const ok = document.activeElement === e; e.click(); return ok && !e.checked; })()`,
    );
    record(
      '最多 15 件：多的沒有加入並說明（F15）',
      (await outcome(many)).paid[0] === '¥1,500' &&
        (await text(many, '[data-testid="planner-error"]')).includes('有 2 件沒有加入') &&
        blocked === true &&
        reachable === true,
      await text(many, '[data-testid="picked-count"]'),
    );

    // ---- 7. k′ > 8 的反例：13 件（在 worker 裡算），8 張 ¥50～57＋1 張 ¥5,000 一次性券 ----
    const once = { multiUse: false };
    const counter = await scenario(
      Array.from({ length: 13 }, (_, i) => ({ id: workId(50 + i), price: 1000 })),
      [
        ...Array.from({ length: 8 }, (_, i) => coupon(`S${i}`, { ...once, kind: 'price', value: 50 + i, expiresAt: at(DAY) })),
        coupon('BIG', { ...once, kind: 'price', value: 5000, expiresAt: at(20 * DAY) }),
      ],
    );
    await click(counter, '[data-testid="add-cart"]');
    await until(counter, DONE, 'truncated plan');
    const big = await outcome(counter);
    const dropped = (
      (await evaluate(
        cdp,
        counter,
        `[...document.querySelectorAll('[data-testid="coupon-plan-status"]')].map((e) => e.textContent)`,
      )) as string[]
    ).filter((t) => t.startsWith('次數有限的券較多，沒有考慮')).length;
    record(
      '一次性券超過 8 張：選到效益最大的 ¥5,000 券，標示有 1 張沒有考慮（§9 M8、§12.2）',
      big.paid[2] === '¥7,622' &&
        big.orders.some((o) => o.coupon === 'BIG') &&
        dropped === 1 &&
        (await has(counter, '[data-testid="warn-truncated"]')),
      `${big.paid[2]}，沒有考慮 ${dropped} 張`,
    );

    // ---- 8. n = 15 的計算時間（在 Web Worker 裡），計算時頁面不能卡住。資料與預期金額和 tests/planner.test.ts 相同 ----
    const works15 = Array.from({ length: 15 }, (_, i) => ({
      id: workId(70 + i),
      price: 700 + i * 110,
      genres: [`g${i % 4}`, `h${i % 3}`],
    }));
    const reusable = Array.from({ length: 6 }, (_, i) =>
      coupon(`R${i}`, { value: 10 + i * 4, eligibility: genre(i < 4 ? `g${i}` : `h${i - 4}`), expiresAt: at(26 * DAY) }),
    );
    const oneTime = Array.from({ length: 8 }, (_, i) =>
      coupon(`L${i}`, { ...once, kind: 'price', value: 300 + i * 40, expiresAt: at((16 + i) * DAY) }),
    );
    for (const [k, off] of [
      [0, 5292],
      [4, 6052],
      [8, 6982],
    ] as const) {
      const big15 = await scenario(works15, [...reusable, ...oneTime.slice(0, k)]);
      // 前 14 件先選好，最後一件用點的：量「點下去 → 結果出來」，同時每 5 毫秒記一次主執行緒有沒有被卡住
      const r = (await evaluate(
        cdp,
        big15,
        `(async () => {
          const pick = (id) => document.querySelector('[data-pick="' + id + '"]').click();
          const wait = (ok) => new Promise((res) => { const t = setInterval(() => { if (ok()) { clearInterval(t); res(); } }, 5); });
          const nativeWorker = window.Worker;
          let spawned = 0;
          window.Worker = class extends nativeWorker { constructor(...a) { super(...a); spawned++; } };
          for (const id of ${JSON.stringify(works15.slice(0, 14).map((w) => w.id))}) { pick(id); await new Promise((r) => setTimeout(r, 0)); }
          const done = () => ${DONE};
          await wait(done);
          const before = spawned;
          const times = [];
          let gap = 0;
          for (let round = 0; round < 3; round++) {
            if (round > 0) { pick('${works15[14]!.id}'); await new Promise((r) => setTimeout(r, 50)); await wait(done); }
            let last = performance.now();
            const beat = setInterval(() => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; }, 5);
            const t0 = performance.now();
            pick('${works15[14]!.id}');
            await new Promise((r) => setTimeout(r, 0));
            await wait(done);
            times.push(Math.round(performance.now() - t0));
            clearInterval(beat);
          }
          return { times, gap: Math.round(gap), spawned: spawned - before, paid: ${paidBest} };
        })()`,
      )) as { times: number[]; gap: number; spawned: number; paid: string };
      const total = works15.reduce((a, w) => a + w.price, 0);
      record(
        `n = 15、k′ = ${k}：在 Web Worker 算出正確的金額，頁面沒有卡住（§9 M8、§12.2）`,
        r.paid === `¥${(total - off).toLocaleString('ja-JP')}` && r.spawned >= 3 && r.gap < 200 && Math.max(...r.times) < 10_000,
        `點下去到結果 ${r.times.join('、')} ms，主執行緒最長停頓 ${r.gap} ms，${r.paid}`,
      );
      if (k === 8) await shoot(big15, 'fifteen');
    }

    const manualRequests = apiRequests.splice(0);

    // ---- 9. 單價上限只限同人作品（§10.1）：VJ 照樣折扣並提醒，RJ 不適用 ----
    const cap = await scenario(
      [
        { id: 'VJ01234567', price: 8000 },
        { id: workId(90), price: 3000 },
      ],
      [coupon('CAP', { value: 15, maxItemPrice: 2749 })],
    );
    await click(cap, '[data-testid="add-cart"]');
    await until(cap, DONE, 'price cap plan');
    const capWarn = await text(cap, '[data-testid="warn-cap"]');
    record(
      '單價上限只限同人作品：¥8,000 的 VJ 折 ¥1,200 並提醒確認，¥3,000 的 RJ 不折（§10.1、§10.2 p）',
      (await outcome(cap)).paid[2] === '¥9,800' && capWarn.includes('試算作品 67') && !capWarn.includes('試算作品 90'),
      `${(await outcome(cap)).paid.join('／')}，${capWarn}`,
    );

    // ---- 10. 頁面開著時同步滿 24 小時、券進入 7 天內到期 ----
    const turnAt = Date.now() + 5000;
    const aging = await scenario(
      [{ id: workId(91), price: 1000 }],
      [coupon('W', { expiresAt: new Date(turnAt + 7 * DAY).toISOString() })],
      at(0),
      new Date(turnAt - DAY).toISOString(),
    );
    const early = (await has(aging, '[data-testid="planner-expiring"]')) || Date.now() >= turnAt;
    await sleep(Math.max(0, turnAt - Date.now()) + 500);
    await click(aging, '[data-testid="add-cart"]');
    await until(aging, DONE, 'aging page');
    record(
      '頁面開著時同步滿 24 小時、券剩 7 天：不用重新整理就會提醒（§12.1、§12.4）',
      !early && (await has(aging, '[data-testid="sync-stale"]')) && (await has(aging, '[data-testid="planner-expiring"]')),
    );

    // ---- 11. 重新查價：追蹤中的重查，暫停的不查並說明 ----
    const refresh = await scenario(
      [
        { id: workId(92), price: 1000 },
        { id: workId(93), price: 500 },
      ],
      [],
    );
    await evaluate(
      cdp,
      driver,
      `chrome.storage.local.get('items').then(({ items }) => chrome.storage.local.set({ items: items.map((i) => (i.id === '${workId(93)}' ? { ...i, paused: true } : i)) })).then(() => true)`,
    );
    await click(refresh, '[data-testid="add-cart"]');
    await until(refresh, DONE, 'before refresh');
    await click(refresh, '[data-testid="refresh-prices"]');
    const updated = await until(refresh, `${paidBest} === '¥1,886'`, 'tracked work refreshed');
    const refreshNote = await text(refresh, '[data-testid="refresh-notice"]');
    record(
      '重新查價：追蹤中的重查，暫停的不送請求並說明原因（§2 F15）',
      updated && refreshNote.includes('有 1 件暫停追蹤中') && !apiRequests.some((r) => r.includes(workId(93))),
      `${refreshNote} 請求=${apiRequests.join(' | ')}`,
    );

    // ---- 12. 重新查價：沒有追蹤的作品，10 分鐘內沿用並說明，之後真的重查；失敗時留著原本的價格 ----
    const other = await scenario([], []);
    await typeId(other, EXTRA);
    await until(other, `${paidBest} === '¥1,386'`, 'untracked work');
    Object.assign(PRODUCT.RJ01014447 as object, { price: 1980 });
    const productRequests = () => apiRequests.filter((r) => r === `dlsite ${EXTRA}`).length;
    const requestsBefore = productRequests();
    // 第 3 步查的還在快取裡：把查價時間改成現在
    const ageCache = (ms: number) =>
      evaluate(
        cdp,
        driver,
        `chrome.storage.session.get('lookupCache').then(({ lookupCache }) => chrome.storage.session.set({ lookupCache: lookupCache.map((e) => ({ ...e, fetchedAt: '${new Date(Date.now() - ms).toISOString()}' })) })).then(() => true)`,
      );
    await ageCache(0);
    await click(other, '[data-testid="refresh-prices"]');
    const reused = await until(
      other,
      `document.querySelector('[data-testid="refresh-notice"]')?.textContent.includes('10 分鐘內查過')`,
      'notice',
    );
    await until(other, `!document.querySelector('[data-testid="refresh-prices"]').disabled`, 'first refresh done');
    const noRequest = productRequests() === requestsBefore;
    await ageCache(11 * 60_000);
    await click(other, '[data-testid="refresh-prices"]');
    const requeried = await until(other, `${paidBest} === '¥1,980'`, 'untracked work asked again');
    record(
      '重新查價：沒有追蹤的作品 10 分鐘內沿用並說明，超過就真的重查（§3.5）',
      reused && noRequest && requeried && productRequests() === requestsBefore + 1,
      await text(other, `${row} [data-testid="work-price"]`),
    );
    await ageCache(11 * 60_000);
    apiDown = true;
    await click(other, '[data-testid="refresh-prices"]');
    const failedText = await until(
      other,
      `document.querySelector('${row} [data-testid="price-error"]')?.textContent.includes('請稍後再試')`,
      'refresh failure shown',
    );
    record('重新查價失敗：說明原因，原本的價格照樣計算', failedText && (await outcome(other)).paid[2] === '¥1,980');

    // ---- 13. 查詢失敗之後價格才寫進來：不再顯示舊的錯誤 ----
    const late = await scenario([{ id: workId(94), price: 1000 }], []);
    await evaluate(cdp, driver, 'chrome.storage.local.set({ snapshots: [] }).then(() => true)');
    await until(late, `!document.querySelector('[data-pick="${workId(94)}"]').closest('li').textContent.includes('¥')`, 'no snapshot');
    await click(late, '[data-testid="add-cart"]');
    const failedFirst = await until(
      late,
      `document.querySelector('[data-testid="work-price"]')?.textContent.includes('沒有算進去')`,
      'lookup failed',
    );
    await store({ snapshots: [{ ...snapshotOf({ id: workId(94), price: 1000 }), checkedAt: new Date().toISOString() }] });
    const priced = await until(late, `${paidBest} === '¥1,000'`, 'snapshot arrived');
    record(
      '查詢失敗之後才查到價格：算進去，不再顯示舊的錯誤',
      failedFirst && priced && !(await has(late, '[data-testid="price-error"]')),
      await text(late, '[data-testid="work-price"]'),
    );
    const refreshRequests = apiRequests;

    record(
      '沒有對外請求：試算本身只有那一件沒追蹤的作品查了商品 API 與 DLWatcher（假回應）',
      otherRequests.length === 0 && manualRequests.every((r) => r.endsWith(` ${EXTRA}`)) && manualRequests.length === 2,
      `${manualRequests.join(' | ')}；重新查價另外 ${refreshRequests.join(' | ')}；其他 ${otherRequests.length}`,
    );
    record('試算頁沒有拋出例外或 console.error（含 CSP 違規）', pageErrors.length === 0, pageErrors[0]?.slice(0, 200) ?? 'none');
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
