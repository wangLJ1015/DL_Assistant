// M7 的 Chrome 實機驗證（§9 M7 完成標準、§2 F14、§5.4、§6 couponExpiring、§10.3 標為 M7 的項目）。
//
//   pnpm build && pnpm verify:m7
//
// DLsite 頁面、優惠券 API、商品 API、DLWatcher 全部由 CDP 回應假資料，不連網；--host-resolver-rules 讓所有網域都解析失敗。
// 優惠券 API 的假回應依 §5.4 的欄位表寫，不是真的帳號回應：登入後的實際內容、和「クーポン管理」是否一致，這支腳本驗證不到。
// 時間限制（6 小時、1 小時、1 分鐘）用擴充功能頁面改寫 storage 裡的時間來測，不等真的時間。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M7_SCREENSHOT=<資料夾> 另存儀表板與 popup 的畫面。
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
  Record<string, unknown>
>;
// 沒有合購活動：fixture 裡的代號會多觸發一次作品資料 API（verify-m13.ts 驗證）
Object.assign(PRODUCT.RJ01014447 as object, { bulkbuy_key: null });
const WORK = 'RJ01014447';

const results: { name: string; ok: boolean; detail: string }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function note(name: string, detail: string) {
  console.log(`ℹ ${name} — ${detail}`);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** DLsite 的時間格式：JST、沒有時區。 */
const jst = (ms: number) => new Date(ms + 9 * HOUR).toISOString().slice(0, 19).replace('T', ' ');
const NOW = Date.now();

// ---- 假的優惠券回應 ----
const coupon = (id: string, over: Record<string, unknown> = {}) => ({
  coupon_id: id,
  coupon_name: `クーポン ${id}`,
  discount_type: 'rate',
  discount: '30',
  is_multiple_use: true,
  is_affect_to_payment: false,
  limit_date: null,
  condition_type: 'site_ids',
  conditions: { site_ids: ['home', 'maniax'], maximum_applicable_price: null, price_sum: 0, post_condition: null },
  condition_info: '',
  start_date: jst(NOW - 10 * DAY),
  end_date: jst(NOW + 30 * DAY),
  encrypted_code: 'SECRET-ENCRYPTED-CODE',
  ...over,
});
const HOSTILE = `<p>割引中の作品にも<br>適用出来ます。</p><script>window.__xss=1;alert(1)</script><style>p{}</style><img src="https://evil.example/x.png" onerror="window.__xss=2"><a href="javascript:window.__xss=3">※一部対象外</a><iframe src="https://evil.example/f"></iframe>`;
const FULL = [
  coupon('hostile', { coupon_name: '<img src=x onerror=alert(1)>【同人】30%OFF', condition_info: HOSTILE }),
  coupon('same'),
  coupon('same'),
  coupon('unknown-type', { discount_type: 'point' }),
  coupon('soon', {
    coupon_name: '期限間近クーポン',
    discount_type: 'price',
    discount: '400',
    limit_date: Math.floor((NOW + 3 * DAY) / 1000),
    limited_usage_count: 3,
    limited_usage_limit: 3,
  }),
  coupon('broken', { end_date: 'SECRET-BROKEN-DATE' }),
];

// ---- 假頁面：DOM clobbering 的陷阱（verify-m2 的兩個，加上優惠券同步用得到的全域），並記錄頁面看得到的事 ----
const CLOBBER = ['browser', 'chrome', 'ServiceWorkerGlobalScope', '__zod_globalConfig', '__zod_globalRegistry', 'process']
  .map((id) => `<form id="${id}"><input name="runtime"><input name="env"></form>`)
  .join('');
const PAGE =
  `<!doctype html><meta charset="utf-8"><title>fake</title><body>${CLOBBER}` +
  `<script>window.__seen = { messages: 0, mutations: 0, fetches: 0 };` +
  `addEventListener('message', () => __seen.messages++);` +
  `addEventListener('load', () => new MutationObserver((l) => { __seen.mutations += l.length; }).observe(document, { subtree: true, childList: true, attributes: true }));` +
  `const f = window.fetch; window.fetch = (...a) => { __seen.fetches++; return f(...a); };</script><p>page</p>`;

type CouponReply = { status: number; type: string; body: string; location?: string; delayMs?: number };
const json = (v: unknown): CouponReply => ({ status: 200, type: 'application/json', body: JSON.stringify(v) });
const LOGIN: CouponReply = { status: 302, type: 'text/html', body: '', location: 'https://www.dlsite.com/home/login' };

interface StoredCoupon {
  key: string;
  id: string;
  name: string;
  conditionText: string;
  appliesToDiscounted: boolean | null;
  plannerUsable: boolean;
}
type Sync = { lastResult?: string; lastSuccessAt?: string; lastAttemptAt?: string; lastResultAt?: string; invalidCount: number };

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m7-'));
  const args = [
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--host-resolver-rules=MAP * ~NOTFOUND',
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
  const disarm = watchdog('verify-m7', 3 * 60_000, () => [child]);

  let couponReply: CouponReply = json(FULL);
  let couponRequests: { method: string; url: string; headers: Record<string, string>; session?: string }[] = [];
  const unexpected: string[] = [];

  try {
    note('Chrome', String((await cdp.send('Browser.getVersion')).product));
    const extId = String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id);
    const EXT = `chrome-extension://${extId}`;

    cdp.on((e) => {
      if (e.method !== 'Fetch.requestPaused') return;
      const req = e.params.request as { url: string; method: string; headers: Record<string, string> };
      const u = new URL(req.url);
      const requestId = e.params.requestId;
      const reply = (r: CouponReply) =>
        void sleep(r.delayMs ?? 0)
          .then(() =>
            cdp.send(
              'Fetch.fulfillRequest',
              {
                requestId,
                responseCode: r.status,
                responseHeaders: [
                  { name: 'Content-Type', value: r.type },
                  ...(r.location ? [{ name: 'Location', value: r.location }] : []),
                ],
                body: Buffer.from(r.body).toString('base64'),
              },
              e.sessionId,
            ),
          )
          .catch(() => undefined);
      if (u.protocol === 'chrome-extension:') {
        void cdp.send('Fetch.continueRequest', { requestId }, e.sessionId).catch(() => undefined);
      } else if (u.host === 'www.dlsite.com' && u.pathname === '/home/mypage/coupon/list/ajax') {
        couponRequests.push({ method: req.method, url: req.url, headers: req.headers, session: e.sessionId });
        reply(couponReply);
      } else if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        reply(json(PRODUCT));
      } else if (u.host === 'www.dlsite.com' && /^\/(home|maniax)\/(p\d)?$/.test(u.pathname)) {
        reply({ status: 200, type: 'text/html; charset=utf-8', body: PAGE });
      } else if (u.pathname === '/favicon.ico' || u.host === 'img.dlsite.jp' || u.host === 'dlwatcher.com') {
        reply({ status: 404, type: 'text/plain', body: '' });
      } else {
        unexpected.push(req.url);
        void cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, e.sessionId).catch(() => undefined);
      }
    });
    const intercept = (sessionId: string) => cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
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

    // ---- 工具 ----
    const targets = new Map<string, string>();
    /** 每個分頁裡 content script 的 isolated world。 */
    const isolated = new Map<string, number>();
    cdp.on((e) => {
      if (e.method !== 'Runtime.executionContextCreated' || !e.sessionId) return;
      const c = e.params.context as { id: number; origin: string; auxData?: { type?: string } };
      if (c.auxData?.type === 'isolated' && c.origin === EXT) isolated.set(e.sessionId, c.id);
    });
    const openTab = async (url: string) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      const { sessionId: s } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      targets.set(s, targetId);
      await intercept(s);
      await cdp.send('Runtime.enable', {}, s);
      await cdp.send('Page.enable', {}, s);
      await cdp.send('Page.navigate', { url }, s);
      return s;
    };
    const closeTab = (s: string) => cdp.send('Target.closeTarget', { targetId: targets.get(s)! });
    const waitFor = (s: string, expr: string, ms = 10_000) =>
      poll(async () => ((await evaluate(cdp, s, expr)) ? true : undefined), ms, expr).catch(() => false);
    const shot = async (s: string, name: string) => {
      if (!process.env.M7_SCREENSHOT) return;
      await cdp.send('Page.bringToFront', {}, s); // 背景分頁不會畫面更新，截圖會一直等
      const r = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, s)) as { data: string };
      writeFileSync(join(process.env.M7_SCREENSHOT, `${name}.png`), Buffer.from(r.data, 'base64'));
    };

    const driver = await openTab(`${EXT}/popup.html`);
    if (!(await waitFor(driver, `!!document.querySelector('[data-testid="coupon-panel"]')`, 15_000))) throw new Error('popup did not load');
    const send = (msg: unknown) =>
      evaluate(cdp, driver, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`) as Promise<{ ok: boolean; reason?: string }>;
    const local = () => evaluate(cdp, driver, `chrome.storage.local.get(null)`) as Promise<Record<string, unknown>>;
    const stored = async () => ((await local()).coupons ?? []) as StoredCoupon[];
    const syncState = async () => ((await local()).couponSync ?? { invalidCount: 0 }) as Sync;
    /** 把同步狀態的時間往回撥，等於過了 `ms`；同時清掉「立即同步」的冷卻。 */
    const rewind = (ms: number) =>
      evaluate(
        cdp,
        driver,
        `(async () => { const { couponSync: c } = await chrome.storage.local.get('couponSync'); for (const k of ['lastSuccessAt', 'lastAttemptAt', 'lastResultAt']) if (c?.[k]) c[k] = new Date(Date.parse(c[k]) - ${ms}).toISOString(); if (c) await chrome.storage.local.set({ couponSync: c }); await chrome.storage.local.remove('lastManualSyncAt'); await chrome.storage.session.remove(['couponSyncLock', 'pendingManual']); return true; })()`,
      );
    /** 等到有比 `since` 新的同步結果。 */
    const waitResult = (since: string | undefined, ms = 15_000) =>
      poll(
        async () => {
          const s = await syncState();
          return s.lastResultAt && s.lastResultAt !== since ? s : undefined;
        },
        ms,
        'coupon sync result',
      ).catch(() => undefined);
    /** 重新載入分頁，等它同步完。 */
    const syncByReload = async (s: string, reply: CouponReply) => {
      couponReply = reply;
      const since = (await syncState()).lastResultAt;
      couponRequests = [];
      await cdp.send('Page.reload', {}, s);
      return waitResult(since);
    };
    /** 頁面載入完，而且夠久，該出現的請求都出現了。 */
    const settle = async (s: string) => {
      await waitFor(s, `document.readyState === 'complete' && !!window.__seen`);
      await sleep(1000);
    };

    // 先追蹤一件作品：到期提醒要有「適用的追蹤作品」
    await send({ type: 'track', id: WORK, from: 'manual' });
    await poll(async () => (((await local()).snapshots as unknown[] | undefined)?.length ? true : undefined), 20_000, 'snapshot');

    // ---- 1. 開任一 DLsite 頁面 → 自動同步 ----
    const page = await openTab('https://www.dlsite.com/home/');
    const first = await waitResult(undefined);
    const got = await stored();
    record(
      '開啟 DLsite 頁面自動同步：只送一次 GET /home/mypage/coupon/list/ajax，沒有參數（§5.4）',
      couponRequests.length === 1 &&
        couponRequests[0]!.method === 'GET' &&
        couponRequests[0]!.url === 'https://www.dlsite.com/home/mypage/coupon/list/ajax' &&
        couponRequests[0]!.session === page,
      couponRequests.map((r) => `${r.method} ${r.url}`).join(', '),
    );
    record(
      '同步結果和回應一致：6 張裡 5 張有效（同編號的兩張都保留、不認得的種類也保留），1 張壞掉的計入張數（§5.4）',
      first?.lastResult === 'ok' &&
        first.invalidCount === 1 &&
        got.map((c) => c.id).join() === 'hostile,same,same,unknown-type,soon' &&
        new Set(got.map((c) => c.key)).size === 5 &&
        got.find((c) => c.id === 'unknown-type')?.plannerUsable === false,
      `${JSON.stringify(first)}；${got.map((c) => c.id).join()}`,
    );
    const hostile = got.find((c) => c.id === 'hostile');
    record(
      'condition_info 的 HTML 轉成純文字：腳本、樣式、iframe 的內容都不在，標籤間的文字沒有黏在一起，也判斷得出特價可用（§3.2.1、§5.3）',
      hostile?.conditionText === '割引中の作品にも 適用出来ます。 ※一部対象外' && hostile.appliesToDiscounted === true,
      JSON.stringify(hostile?.conditionText),
    );
    const everything = JSON.stringify([await local(), await evaluate(cdp, driver, `chrome.storage.session.get(null)`)]);
    record('encrypted_code 與無法解析的原始值都沒有存進 storage（§3.3）', !everything.includes('SECRET'));

    // ---- 2. 頁面看得到什麼 ----
    await sleep(300);
    const seen = (await evaluate(
      cdp,
      page,
      `({ ...__seen, xss: window.__xss ?? null, timing: performance.getEntriesByType('resource').filter((r) => r.name.includes('coupon')).length })`,
    )) as { messages: number; mutations: number; fetches: number; xss: unknown; timing: number };
    record(
      '頁面看不到同步：沒有改動 DOM、沒有 postMessage、沒有經過頁面改寫過的 fetch，優惠券裡的 HTML 沒有執行（§3.2.4）',
      seen.messages === 0 && seen.mutations === 0 && seen.fetches === 0 && seen.xss === null,
      JSON.stringify(seen),
    );
    // 對照組：頁面自己發的 fetch（同樣由 CDP 回應）會出現，才能說「不會」不是假回應造成的
    const control = (await evaluate(
      cdp,
      page,
      `fetch('/maniax/product/info/ajax?product_id=${WORK}&cdn_cache_min=1').then((r) => r.text()).then(() => new Promise((r) => setTimeout(r, 200))).then(() => performance.getEntriesByType('resource').filter((r) => r.name.includes('product/info')).length)`,
    )) as number;
    note(
      'content script 的 fetch 會不會出現在頁面的 Resource Timing（§10.3）',
      `${seen.timing > 0 ? `會（${seen.timing} 筆）` : '不會'}；對照組：頁面自己的 fetch ${control} 筆`,
    );

    // ---- 3. 到期提醒 ----
    const recent = (await poll(
      async () => {
        const r = ((await local()).recentNotifications ?? []) as { rules: string[]; text: string; notificationId: string }[];
        return r.find((n) => n.rules.includes('couponExpiring'));
      },
      5_000,
      'couponExpiring',
    ).catch(() => undefined)) as { text: string; notificationId: string } | undefined;
    // 先寫 storage 再送通知（§4.2）：稍等一下才查得到
    const shown = await waitFor(
      driver,
      `chrome.notifications.getAll().then((n) => ${JSON.stringify(recent?.notificationId ?? '')} in n)`,
      5_000,
    );
    record(
      '7 天內到期、有適用追蹤作品的券會通知（§6 couponExpiring）',
      !!recent && recent.text.includes('期限間近クーポン') && recent.text.includes('次數 3／3（用完與否不明）') && shown === true,
      `${JSON.stringify(recent?.text)}；通知中心=${shown}`,
    );

    // ---- 4. 6 小時內不再同步；過了才同步 ----
    couponRequests = [];
    await cdp.send('Page.reload', {}, page);
    const page2 = await openTab('https://www.dlsite.com/maniax/');
    await Promise.all([settle(page), settle(page2)]);
    record('6 小時內開其他頁面、重新整理都不再請求（§5.4）', couponRequests.length === 0, `請求 ${couponRequests.length} 次`);

    // ---- 5. 儀表板顯示的券 ----
    const dash = await openTab(`${EXT}/dashboard.html`);
    await waitFor(dash, `document.querySelectorAll('[data-testid="coupon"]').length === 5`);
    const list = (await evaluate(
      cdp,
      dash,
      `({ rows: [...document.querySelectorAll('[data-testid="coupon"]')].map((r) => r.textContent), status: document.querySelector('[data-testid="coupon-status"]').textContent, injected: document.querySelectorAll('[data-testid="coupon-panel"] img, [data-testid="coupon-panel"] a, [data-testid="coupon-panel"] script').length })`,
    )) as { rows: string[]; status: string; injected: number };
    record(
      '儀表板列出每一張券，券名裡的 HTML 只當文字顯示，也沒有任何連結（§3.2.1、§3.4）',
      list.rows.length === 5 &&
        list.rows.some((r) => r.includes('<img src=x onerror=alert(1)>')) &&
        list.rows[0]!.includes('期限間近クーポン') &&
        list.rows[0]!.includes('特價中能不能用：不明') &&
        list.rows[0]!.includes('次數 3／3（用完與否不明）') &&
        list.rows.some((r) => r.includes('特價中的作品也能用')) &&
        list.injected === 0 &&
        list.status.includes('持有 5 張券') &&
        list.status.includes('有 1 張券無法解析'),
      `${list.status}｜${list.rows[0]}`,
    );
    const invalidFields = String(
      await evaluate(cdp, dash, `document.querySelector('[data-testid="coupon-invalid-fields"]')?.textContent ?? ''`),
    );
    record(
      '儀表板寫出哪個欄位解析失敗，不含原始值（§5.4）',
      invalidFields.includes('end_date（invalid_date）1 張') && !invalidFields.includes('SECRET'),
      invalidFields,
    );
    await shot(dash, 'dashboard-coupons');
    await shot(driver, 'popup-coupons');

    // ---- 6. 「立即同步」：連按只發一次請求，而且不受 6 小時限制 ----
    couponReply = { ...json([coupon('manual')]), delayMs: 500 };
    couponRequests = [];
    let since = (await syncState()).lastResultAt;
    const press = `document.querySelector('[data-testid="coupon-sync-now"]').click(); true`;
    await Promise.all([evaluate(cdp, driver, `${press}; ${press}`), evaluate(cdp, dash, press)]);
    const more = await Promise.all([send({ type: 'syncCouponsNow' }), send({ type: 'syncCouponsNow' })]);
    const manual = await waitResult(since);
    const again = await send({ type: 'syncCouponsNow' });
    await sleep(500);
    record(
      '連按「立即同步」（popup、儀表板、直接送訊息）只發一次請求，1 分鐘內再按也被拒絕（§9 M7 完成標準）',
      couponRequests.length === 1 &&
        manual?.lastResult === 'ok' &&
        (await stored()).map((c) => c.id).join() === 'manual' &&
        more.every((r) => r.reason === 'syncing') &&
        again.reason === 'syncing',
      `請求 ${couponRequests.length} 次；${JSON.stringify([...more, again])}`,
    );
    record(
      '同步完成後 popup 自動更新張數',
      (await waitFor(driver, `document.querySelector('[data-testid="coupon-status"]').textContent.includes('持有 1 張券')`)) === true,
    );

    // ---- 7. syncToken：從真的 content script 環境送 ----
    await rewind(7 * HOUR);
    const inPage = (s: string, msg: unknown) =>
      evaluate(cdp, s, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`, isolated.get(s)) as Promise<{
        ok?: boolean;
        reason?: string;
        sync?: boolean;
        token?: string;
      }>;
    const grant = await inPage(page, { type: 'shouldSyncCoupons' });
    const other = await inPage(page2, { type: 'shouldSyncCoupons' });
    const result = { type: 'couponSyncResult', token: grant.token, result: { status: 'ok', coupons: [], total: 0, invalid: [] } };
    const stolen = await inPage(page2, result);
    const accepted = await inPage(page, result);
    const replay = await inPage(page, result);
    record(
      '同步鎖與 syncToken：別的分頁拿不到、不能用別的分頁的 token、同一個 token 第二次被拒絕（§9 M7 完成標準）',
      grant.sync === true && other.sync === false && stolen.reason === 'badToken' && accepted.ok === true && replay.reason === 'badToken',
      JSON.stringify({ other, stolen, accepted, replay }),
    );

    // ---- 8. pendingManual：有效時可以略過 6 小時，過期、別的分頁不行 ----
    await rewind(7 * HOUR);
    await syncByReload(page, json([coupon('kept'), coupon('kept2')]));
    const tabIds = (await evaluate(
      cdp,
      driver,
      `chrome.tabs.query({ url: 'https://www.dlsite.com/*' }).then((t) => t.map((x) => [x.url, x.id]))`,
    )) as [string, number][];
    const tabId = tabIds.find(([u]) => u === 'https://www.dlsite.com/home/')![1];
    const pend = (id: number, ms: number) =>
      evaluate(
        cdp,
        driver,
        `chrome.storage.session.set({ pendingManual: { tabId: ${id}, expiresAt: new Date(Date.now() + ${ms}).toISOString() } }).then(() => true)`,
      );
    await pend(tabId, -1);
    const expired = await inPage(page, { type: 'shouldSyncCoupons' });
    await pend(tabId, 30_000);
    const wrongTab = await inPage(page2, { type: 'shouldSyncCoupons' });
    const valid = await inPage(page, { type: 'shouldSyncCoupons' });
    record(
      'pendingManual 過期後不能略過 6 小時的限制；有效時只對記下的分頁有效（§9 M7 完成標準）',
      expired.sync === false && wrongTab.sync === false && valid.sync === true,
      JSON.stringify({ expired: expired.sync, wrongTab: wrongTab.sync, valid: valid.sync }),
    );
    // 擴充功能頁面送的 syncNow：Chrome 159 的 sender 同樣沒有 tab，content script 分不出來，也會照一般流程問一次；
    // 但沒有 pendingManual，不能略過 6 小時（§3.2.4、§5.4）
    await rewind(0);
    couponRequests = [];
    const direct = (await evaluate(
      cdp,
      driver,
      `chrome.tabs.sendMessage(${tabId}, { type: 'syncNow' }).then((r) => r?.ok === true, () => false)`,
    )) as boolean;
    await sleep(800);
    record(
      '不是由「立即同步」產生的 syncNow 不能略過 6 小時的限制（§5.4）',
      direct === true && couponRequests.length === 0,
      `content script 有回應=${direct}；請求 ${couponRequests.length} 次`,
    );

    // ---- 9. 讀不到券的各種情況：本機的券都保留 ----
    const cases: [string, CouponReply, string, string][] = [
      ['[]', json([]), 'empty', '這次同步沒有讀到任何券'],
      ['全部解析失敗', json([coupon('x', { end_date: 'bad' }), { a: 1 }]), 'unreadable', '讀到 2 張券，但全部無法解析'],
      ['HTTP 500', { status: 500, type: 'text/html', body: 'error' }, 'failed', '同步失敗'],
      ['200 但回 HTML', { status: 200, type: 'text/html', body: '<!doctype html>login' }, 'unparsable', '無法讀取'],
      ['未登入（重新導向）', LOGIN, 'notLoggedIn', '未登入'],
    ];
    const outcomes: string[] = [];
    let allKept = true;
    for (const [label, reply, want, text] of cases) {
      await rewind(7 * HOUR);
      const r = await syncByReload(page, reply);
      const kept = (await stored()).map((c) => c.id).join() === 'kept,kept2';
      const told = await waitFor(
        driver,
        `document.querySelector('[data-testid="coupon-status"]').textContent.includes(${JSON.stringify(text)})`,
      );
      const ok = r?.lastResult === want && kept && told === true && couponRequests.length === 1;
      allKept &&= ok;
      outcomes.push(`${label} → ${r?.lastResult}${ok ? '' : ` ✗(kept=${kept}, told=${told}, 請求=${couponRequests.length})`}`);
    }
    record(
      '[]、全部解析失敗、未登入、HTTP 錯誤、不是 JSON：本機的券都保留，popup 說明原因（§9 M7 完成標準）',
      allKept,
      outcomes.join('；'),
    );

    // ---- 10. 未登入：1 小時內不重試 ----
    await rewind(59 * MIN);
    couponRequests = [];
    await cdp.send('Page.reload', {}, page);
    await settle(page);
    const within = couponRequests.length;
    await rewind(2 * MIN);
    const retry = await syncByReload(page, LOGIN);
    record(
      '未登入後 1 小時內不重試，過了 1 小時才再試一次（§9 M7 完成標準）',
      within === 0 && couponRequests.length === 1 && retry?.lastResult === 'notLoggedIn',
      `59 分鐘時 ${within} 次；61 分鐘時 ${couponRequests.length} 次`,
    );

    // ---- 11. service worker 停止時也能同步（冷啟動） ----
    await rewind(7 * HOUR);
    await cdp.send('ServiceWorker.enable', {}, driver).catch(() => undefined);
    await cdp.send('ServiceWorker.stopAllWorkers', {}, driver);
    await poll(
      async () => {
        const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { type: string; url: string }[] };
        return targetInfos.some((t) => t.type === 'service_worker' && t.url.startsWith(EXT)) ? undefined : true;
      },
      10_000,
      'service worker to stop',
    );
    const cold = await syncByReload(page, json([]));
    record('service worker 停止時開頁面也能同步', cold?.lastResult === 'empty', JSON.stringify(cold?.lastResult));

    // ---- 12. 讀到 [] 之後由使用者清空 ----
    const canClear = await waitFor(dash, `!!document.querySelector('[data-testid="coupon-clear"]')`);
    await evaluate(cdp, dash, `document.querySelector('[data-testid="coupon-clear"]')?.click(); true`);
    const cleared = await waitFor(dash, `document.querySelector('[data-testid="coupon-status"]').textContent.includes('持有 0 張券')`);
    record(
      '讀到 [] 時可以按「清空本機的券」，清空後不能再清一次（clearCoupons）',
      canClear === true &&
        cleared === true &&
        (await stored()).length === 0 &&
        (await send({ type: 'clearCoupons' })).reason === 'notEmpty',
    );

    // ---- 13. 沒有 DLsite 分頁時按「立即同步」 ----
    await rewind(0);
    await Promise.all([closeTab(page), closeTab(page2)]);
    couponRequests = [];
    await sleep(300);
    await evaluate(cdp, driver, press);
    const noTab = await waitFor(driver, `document.querySelector('[data-testid="coupon-error"]')?.textContent.includes('DLsite') === true`);
    const noTabText = await evaluate(cdp, driver, `document.querySelector('[data-testid="coupon-error"]')?.textContent ?? ''`);
    // 冷卻有還回去：開了頁面馬上可以再按
    couponReply = json([coupon('after')]);
    const page3 = await openTab('https://www.dlsite.com/home/p3');
    await settle(page3);
    since = (await syncState()).lastResultAt;
    await evaluate(cdp, driver, press);
    const afterOpen = await waitResult(since);
    record(
      '沒有開著的 DLsite 分頁時說明原因、不發請求；開了頁面可以馬上再按（F14）',
      noTab === true && afterOpen?.lastResult === 'ok' && couponRequests.length === 1,
      `${String(noTabText)}；之後請求 ${couponRequests.length} 次`,
    );

    // ---- 14. 不回應的分頁：不會卡住，改用其他分頁（v0.23，M7 審查） ----
    const dashText = (id: string) =>
      evaluate(cdp, driver, `document.querySelector('[data-testid="${id}"]')?.textContent ?? ''`) as Promise<string>;
    const pressAndWait = async () => {
      await rewind(0);
      couponRequests = [];
      couponReply = json([coupon('healthy')]);
      since = (await syncState()).lastResultAt;
      const t = Date.now();
      await evaluate(cdp, driver, press);
      const status = await dashText('coupon-status');
      const r = await waitResult(since, 20_000);
      return { status, result: r?.lastResult, ms: Date.now() - t };
    };
    // 停在 alert() 的分頁：Chrome 不會標成 frozen，只能靠逾時。它是作用中的分頁，會排第一個
    const stuck = await openTab('https://www.dlsite.com/maniax/');
    await settle(stuck);
    const dialog = new Promise<void>((res) =>
      cdp.on((e) => void (e.method === 'Page.javascriptDialogOpening' && e.sessionId === stuck && res())),
    );
    await cdp.send('Page.bringToFront', {}, stuck);
    void evaluate(cdp, stuck, `setTimeout(() => alert('stuck'), 0); true`).catch(() => undefined);
    await Promise.race([dialog, sleep(5_000)]);
    const active = (await evaluate(
      cdp,
      driver,
      `chrome.tabs.query({ url: 'https://www.dlsite.com/*' }).then((t) => t.filter((x) => x.active).map((x) => x.url).join())`,
    )) as string;
    const byAlert = await pressAndWait();
    record(
      '排第一個的分頁停在 alert() 時，約 3 秒後改用其他分頁；按下去馬上顯示「同步中…」（F14）',
      active === 'https://www.dlsite.com/maniax/' &&
        byAlert.status === '同步中…' &&
        byAlert.result === 'ok' &&
        byAlert.ms >= 2_500 &&
        byAlert.ms < 10_000 &&
        couponRequests.length === 1 &&
        couponRequests[0]!.session === page3,
      `作用中=${active}；${JSON.stringify(byAlert)}；請求 ${couponRequests.length} 次`,
    );
    await cdp.send('Page.handleJavaScriptDialog', { accept: true }, stuck);
    // 被凍結的分頁（CDP 強制凍結）
    await settle(stuck);
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' }, stuck);
    // 凍結要等一下才生效；確認它排第一個（作用中）、真的不會回應，才說得出「跳過了它」
    const frozenFirst = await waitFor(
      driver,
      `chrome.tabs.query({ url: 'https://www.dlsite.com/maniax/' }).then((t) => t[0]?.frozen === true && t[0].active)`,
    );
    const silent = await evaluate(
      cdp,
      driver,
      `chrome.tabs.query({ url: 'https://www.dlsite.com/maniax/' }).then((t) => Promise.race([chrome.tabs.sendMessage(t[0].id, { type: 'syncNow' }, { frameId: 0 }).then(() => false, () => false), new Promise((r) => setTimeout(() => r(true), 2000))]))`,
    );
    const byFreeze = await pressAndWait();
    record(
      '排第一個的分頁被凍結時，改用其他分頁（F14）',
      frozenFirst === true &&
        silent === true &&
        byFreeze.result === 'ok' &&
        byFreeze.ms < 10_000 &&
        couponRequests.length === 1 &&
        couponRequests[0]!.session === page3,
      `作用中而且 tabs.frozen=${String(frozenFirst)}、2 秒沒有回應=${String(silent)}；${JSON.stringify(byFreeze)}；請求 ${couponRequests.length} 次`,
    );
    // 只剩凍結的分頁：說明原因，按鈕恢復
    await closeTab(page3);
    await rewind(0);
    couponRequests = [];
    await evaluate(cdp, driver, press);
    const onlyFrozen = await waitFor(
      driver,
      `!!document.querySelector('[data-testid="coupon-error"]') && !document.querySelector('[data-testid="coupon-sync-now"]').disabled`,
      15_000,
    );
    record(
      '只有不回應的分頁時說明原因、按鈕恢復，不會一直停用（F14）',
      onlyFrozen === true && couponRequests.length === 0,
      await dashText('coupon-error'),
    );

    record('沒有預期外的對外請求（包含券裡夾帶的網址）', unexpected.length === 0, unexpected.slice(0, 3).join(' | ') || 'none');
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
