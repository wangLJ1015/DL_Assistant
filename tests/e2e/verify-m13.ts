// M13 的 Chrome 實機驗證（§2 F7、F15：合購活動的讀取、顯示、篩選與到期）。
//
//   pnpm build && pnpm verify:m13
//
// 商品 API、作品資料 API 與封面圖都由 CDP 回應假資料，不連網；查價由真正的 `check` alarm 觸發。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M13_SCREENSHOT=<資料夾> 另存畫面。
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { attachServiceWorker, Cdp, closeChrome, evaluate, poll, sleep, watchdog } from './cdp.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const EXT_DIR = join(ROOT, '.output/chrome-mv3');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const fixture = (name: string) => JSON.parse(readFileSync(join(ROOT, 'tests/fixtures', name), 'utf8')) as unknown;
const PRODUCT = (fixture('product-info-RJ01014447-RJ99999999.json') as Record<string, object>).RJ01014447!;
const DETAIL = (fixture('product-detail-RJ433581.json') as object[])[0]!;
const SHOTS = process.env.M13_SCREENSHOT;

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
const workId = (n: number) => `RJ${String(5_000_000 + n).padStart(8, '0')}`;
const LOOKUP = workId(50); // 沒有追蹤，只做臨時查詢
const CONTROL = workId(90); // 對照組：腳本自己送的請求，故意帶 cookie
/** DLsite 的時間格式（日本時間）。 */
const jst = (ms: number) => new Date(ms + 9 * HOUR).toISOString().slice(0, 19).replace('T', ' ');
/** 結束時間取整點：畫面寫的是前一分鐘。 */
const END = Math.ceil((NOW + 7 * DAY) / HOUR) * HOUR;
const local = new Date(END - 60_000);
const END_TEXT = `${local.getMonth() + 1}/${local.getDate()} ${String(local.getHours()).padStart(2, '0')}:59`;
const FULL = `合購：4 部以上 70% OFF，${END_TEXT} 截止`;

const TITLES = [
  '雨の日の図書館で囁く声',
  '夜更かしラジオ 第三夜',
  '猫カフェ店員の休日',
  '星降る丘のピクニック',
  '海辺の小さな宿',
  '古時計と魔法使い',
  '夜更かしの喫茶店',
];
/** 1～4 同一個活動；5、6 的活動讀不到；7 沒有活動。測試途中會改。 */
const keys = new Map<string, string>([
  ...[1, 2, 3, 4].map((n) => [workId(n), 'set-winter'] as [string, string]),
  [workId(5), 'set-broken'],
  [workId(6), 'set-broken'],
  [LOOKUP, 'set-lookup'],
]);
const PRICE = 440;
/** 查價會用商品 API 的名稱蓋掉追蹤清單裡的，要一致。 */
const titleOf = (id: string) => TITLES[Number(id.slice(-2)) - 1] ?? '臨時查詢的作品';
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="420"><rect width="560" height="420" fill="#8aa"/></svg>';
const itemOf = (title: string, i: number) => ({
  id: workId(i + 1),
  site: 'maniax',
  title,
  imageUrl: '',
  addedAt: at(-10 * DAY - i * HOUR),
  source: 'cart',
  autoAdded: true,
  baselineAt: at(-10 * DAY),
  paused: false,
});
/** v0.41 以前存的快照：已經有代號，沒有活動內容。 */
const oldSnapshot = (n: number) => ({
  id: workId(n),
  available: true,
  price: PRICE,
  officialPrice: 880,
  isDiscount: false,
  discountRate: 0,
  pointRate: 5,
  couponFacts: { siteId: 'maniax', workType: 'SOU', customGenres: [], noReduction: false },
  ...(keys.has(workId(n)) ? { bulkbuyKey: keys.get(workId(n)) } : {}),
  checkedAt: at(-7 * HOUR),
});

interface Campaign {
  key: string;
  offer?: { minItems: number; discountRate: number; startsAt: string; endsAt: string };
  failures: number;
  busy?: boolean;
}

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m13-'));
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
  const disarm = watchdog('verify-m13', 3 * 60_000, () => [child]);
  const otherRequests: string[] = [];
  const pageErrors: string[] = [];
  const cspViolations: string[] = [];
  /** 送出的順序：price（商品 API）、detail <作品編號>（作品資料 API）。 */
  const sent: string[] = [];
  /** 帶了 Cookie 或 Referer，或網址不對的請求。 */
  const badRequests: string[] = [];
  /** 對照組收到的標頭名稱。 */
  let controlHeaders: string[] | undefined;
  let price = PRICE;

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
      const entry = e.method === 'Log.entryAdded' ? (e.params.entry as { source: string; text: string }) : undefined;
      if (entry?.source === 'security') cspViolations.push(entry.text);
      if (e.method !== 'Fetch.requestPaused') return;
      const { url, headers, method } = e.params.request as { url: string; headers: Record<string, string>; method: string };
      const u = new URL(url);
      const reply = (name: string, params: Record<string, unknown>) =>
        void cdp.send(name, { requestId: e.params.requestId, ...params }, e.sessionId).catch(() => undefined);
      const json = (v: unknown, status = 200) =>
        reply('Fetch.fulfillRequest', {
          responseCode: status,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(v)).toString('base64'),
        });
      if (u.protocol === 'chrome-extension:') return reply('Fetch.continueRequest', {});
      const names = Object.keys(headers).map((h) => h.toLowerCase());
      if (u.searchParams.get('workno') === CONTROL) {
        controlHeaders = names;
        return json([]);
      }
      if (u.host === 'www.dlsite.com' && (names.includes('cookie') || names.includes('referer'))) badRequests.push(url);
      if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        const ids = (u.searchParams.get('product_id') ?? '').split(',');
        sent.push('price');
        return json(
          Object.fromEntries(
            ids.map((id) => [
              id,
              {
                ...PRODUCT,
                work_name: titleOf(id),
                price,
                official_price: 880,
                discount_end_date: null,
                currency_price: undefined,
                bulkbuy_key: keys.get(id) ?? null,
              },
            ]),
          ),
        );
      }
      if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/api/=/product.json') {
        const id = u.searchParams.get('workno') ?? '';
        sent.push(`detail ${id}`);
        if (method !== 'GET' || u.search !== `?workno=${id}`) badRequests.push(url);
        const key = keys.get(id);
        if (key === 'set-busy') return json({}, 429);
        return json([
          {
            ...DETAIL,
            workno: id,
            bulkbuy_key: key === 'set-broken' ? 'something-else' : key,
            bulkbuy_start: jst(NOW - DAY),
            bulkbuy_end: jst(END),
          },
        ]);
      }
      if (u.host === 'img.dlsite.jp')
        return reply('Fetch.fulfillRequest', {
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }],
          body: Buffer.from(COVER).toString('base64'),
        });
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
    const worker = await attachServiceWorker(cdp, EXT, { onAttach: intercept });

    // 全新的 profile 沒有 cookie，看不出有沒有真的不帶：先放一個假的 DLsite cookie，並確認故意帶的時候攔得到
    await cdp.send('Storage.setCookies', {
      cookies: [
        {
          name: 'fake_session',
          value: 'test',
          domain: '.dlsite.com',
          path: '/',
          secure: true,
          httpOnly: true,
          sameSite: 'None',
          expires: NOW / 1000 + 3600,
        },
      ],
    });
    await evaluate(
      cdp,
      worker,
      `fetch('https://www.dlsite.com/maniax/api/=/product.json?workno=${CONTROL}', { credentials: 'include' }).then((r) => r.status)`,
    );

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
    const texts = (sid: string, sel: string) =>
      evaluate(cdp, sid, `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent)`) as Promise<string[]>;
    const setValue = (sid: string, sel: string, value: string) =>
      evaluate(
        cdp,
        sid,
        `(() => { const e = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`,
      );
    const clickOn = (sid: string, sel: string) => evaluate(cdp, sid, `document.querySelector(${JSON.stringify(sel)}).click()`);
    const clickText = (sid: string, label: string) =>
      evaluate(
        cdp,
        sid,
        `(() => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return !!b; })()`,
      );
    const width = (sid: string, w: number) =>
      cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false }, sid);
    const listed = async (sid: string) =>
      (
        (await evaluate(
          cdp,
          sid,
          `[...document.querySelectorAll('tbody tr[data-work-id], [data-pick]')].map((e) => e.dataset.workId ?? e.dataset.pick)`,
        )) as string[]
      )
        .map((id) => String(Number(id.slice(-2))))
        .join('');
    const shoot = async (sid: string, name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await cdp.send('Page.bringToFront', {}, sid);
      const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }, sid)) as { data: string };
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    };

    const popup = await openTab(`${EXT}/popup.html`);
    await until(popup, `document.querySelector('main')`, 'popup');
    const setLocal = (data: unknown) => evaluate(cdp, popup, `chrome.storage.local.set(${JSON.stringify(data)}).then(() => true)`);
    const campaigns = () =>
      evaluate(cdp, popup, `chrome.storage.local.get('bulkbuyCampaigns').then((r) => r.bulkbuyCampaigns ?? [])`) as Promise<Campaign[]>;
    const details = () => sent.filter((s) => s.startsWith('detail'));
    /** 一輪定時查價：等到這一輪的商品 API 送出、佇列清空、沒有要接著做的 drain。 */
    const round = async () => {
      const before = sent.filter((s) => s === 'price').length;
      await evaluate(cdp, popup, `chrome.alarms.create('check', { when: Date.now() + 50 }).then(() => true)`);
      await poll(
        async () => {
          if (sent.filter((s) => s === 'price').length === before) return undefined;
          const idle = await evaluate(
            cdp,
            popup,
            `Promise.all([chrome.storage.local.get('queues'), chrome.alarms.get('drain')]).then(([r, a]) => (r.queues?.productInfo.ids.length ?? 0) === 0 && !a)`,
          );
          return idle ? true : undefined;
        },
        30_000,
        'round',
      );
    };

    // ---- 1. 從 v0.41 更新：舊資料照樣讀得到，還不知道內容時只寫「有合購活動」 ----
    await setLocal({
      items: TITLES.map(itemOf),
      snapshots: TITLES.map((_, i) => oldSnapshot(i + 1)),
      settings: {
        checkIntervalHours: 6,
        dlwatcherEnabled: false,
        usePointPaymentMethod: false,
        treatUnknownDiscountedAsUsable: false,
        hideTitlesInNotifications: false,
        showBadge: true,
        rules: { sale: false, target: false, lowest: false, ending: false, couponExpiring: false },
        reservedCouponKeys: [],
        theme: 'light',
      },
    });
    const dash = await openTab(`${EXT}/dashboard.html`);
    await width(dash, 1280);
    await until(dash, `document.querySelectorAll('tbody tr[data-work-id]').length === 7`, 'dashboard rows');
    await until(dash, `document.querySelector('[data-testid="bulkbuy"]')`, 'labels');
    const LABEL = '[data-testid="bulkbuy"] [aria-hidden]';
    const oldLabels = await texts(dash, LABEL);
    record(
      '更新前存的作品與快照照樣顯示；還沒讀到活動內容時只寫「有合購活動」，不猜數字',
      oldLabels.length === 6 && oldLabels.every((t) => t === '有合購活動') && sent.length === 0,
      `${oldLabels.length} 件：${[...new Set(oldLabels)].join('、')}`,
    );

    // ---- 2. 讀取：一個活動一次請求，價格先查，之後不再讀 ----
    await round();
    const first = [...sent];
    const saved = await campaigns();
    const winter = saved.find((c) => c.key === 'set-winter');
    record(
      '第一次查價：先查價格，再替每個活動各讀一次（4 件同活動只有一次請求）',
      first.join() === `price,detail ${workId(1)},detail ${workId(5)}`,
      first.join(' → '),
    );
    record(
      '瀏覽器裡有 DLsite 的 cookie 時，兩種請求都不帶 Cookie 與 Referer（對照組故意帶，看得到 Cookie）',
      badRequests.length === 0 && controlHeaders?.includes('cookie') === true,
      `對照組的標頭：${controlHeaders?.join('、') ?? '沒有收到'}`,
    );
    record(
      '讀到的件數、折扣、起訖時間存下來；代號不符的整筆不用',
      winter?.offer?.minItems === 4 &&
        winter.offer.discountRate === 70 &&
        winter.offer.endsAt === new Date(END).toISOString() &&
        winter.failures === 0 &&
        saved.some((c) => c.key === 'set-broken' && !c.offer && c.failures === 1),
      JSON.stringify(saved),
    );
    await round();
    await round();
    record('之後兩輪查價都沒有再讀活動內容', details().length === 2 && sent.filter((s) => s === 'price').length === 3, sent.join(' → '));

    // ---- 3. 儀表板 ----
    await until(dash, `document.querySelector('[data-testid="bulkbuy-lines"]')?.textContent.includes('70%')`, 'campaign line');
    const lines = await texts(dash, '[data-testid="bulkbuy-lines"] li span');
    const labels = await texts(dash, LABEL);
    const hover = (await evaluate(
      cdp,
      dash,
      `[...document.querySelectorAll('[data-testid="bulkbuy"]')].map((e) => [e.title, e.querySelector('.sr-only').textContent])`,
    )) as [string, string][];
    record(
      '儀表板：表格上方寫一次完整內容與件數，讀不到的只寫「有合購活動」',
      lines.join('|') === `${FULL}（清單裡有 4 件）|有合購活動（清單裡有 2 件）`,
      lines.join(' | '),
    );
    record(
      '儀表板：每一列是短標籤，滑鼠停留與螢幕閱讀器都有完整內容；沒有活動的作品不顯示',
      labels.join() === ['合購 70%', '合購 70%', '合購 70%', '合購 70%', '有合購活動', '有合購活動'].join() &&
        hover.every(([title, sr], i) => title === sr && title === (i < 4 ? FULL : '有合購活動')),
      labels.join('、'),
    );
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree', {}, dash)) as {
      nodes: { role?: { value: string }; name?: { value: string }; description?: { value: string } }[];
    };
    const described = nodes
      .filter((n) => n.role?.value === 'button' && n.name?.value === '只看這些作品')
      .map((n) => n.description?.value ?? '');
    record(
      '螢幕閱讀器讀得出每一行的「只看這些作品」是哪一個活動（Chrome 的無障礙樹）',
      described.length === 2 && described.join('|') === lines.join('|'),
      described.join(' | '),
    );
    await shoot(dash, 'dashboard-1280');

    const SELECT = '[data-testid="filter-bulkbuy"]';
    const QUERY = '[data-testid="filter-query"]';
    const status = (sid: string) => text(sid, '[data-testid="filter-status"]');
    await clickText(dash, '只看這些作品');
    const only = [
      await listed(dash),
      await status(dash),
      (await evaluate(cdp, dash, `document.querySelector('${SELECT}').value`)) as string,
    ];
    await setValue(dash, QUERY, '夜更かし');
    const both = await listed(dash);
    await setValue(dash, QUERY, '海辺');
    const none = await listed(dash);
    await clickOn(dash, '[data-testid="no-match"] button');
    const cleared = await listed(dash);
    await setValue(dash, SELECT, 'set-broken');
    const other = await listed(dash);
    await clickText(dash, '顯示全部作品');
    const all = await listed(dash);
    record(
      '「只看這些作品」和「合購」選單是同一個篩選，可以和搜尋一起用，也清得掉',
      only[0] === '1234' &&
        only[1]!.includes('符合 4／7 件') &&
        only[2] === 'set-winter' &&
        both === '2' &&
        none === '' &&
        cleared === '1234567' &&
        other === '56' &&
        all === '1234567',
      JSON.stringify({ only, both, none, cleared, other, all }),
    );

    // ---- 4. 購買試算：提示還差幾件，折扣不算進金額 ----
    const plan = await openTab(`${EXT}/planner.html`);
    await width(plan, 1280);
    await until(plan, `document.querySelector('${SELECT}')`, 'planner filter');
    await setValue(plan, SELECT, 'set-winter');
    const picks = await listed(plan);
    for (const n of [1, 2, 3]) await clickOn(plan, `[data-pick="${workId(n)}"]`);
    const BUNDLE = '[data-testid="warn-bundle"]';
    await until(plan, `document.querySelector('${BUNDLE}')?.textContent.includes('3 件')`, 'planner notice');
    const three = await text(plan, BUNDLE);
    await clickOn(plan, `[data-pick="${workId(4)}"]`);
    await until(plan, `document.querySelector('${BUNDLE}')?.textContent.includes('4 件')`, 'planner notice');
    const four = await text(plan, BUNDLE);
    const amounts = await text(plan, '[data-testid="comparison"]');
    record(
      '試算頁可以只看同一個活動的作品，並提示還差幾件、什麼時候達到',
      picks === '1234' && three.startsWith(`${FULL}。試算的作品裡有 3 件，再加 1 件就達到件數`) && four.includes('有 4 件，已經達到件數'),
      `${three.slice(0, 70)}… → ${four.slice(0, 60)}…`,
    );
    // 4 件 440 圓；合購 70% OFF（4 件 1,056 圓）不能出現在金額裡
    record(
      '試算金額沒有算進合購折扣，並寫明',
      amounts.includes('¥1,760') && !amounts.includes('1,056') && four.includes('沒有算進試算金額'),
      amounts.slice(0, 80),
    );
    await clickOn(plan, `[data-pick="${workId(1)}"]`);
    await setValue(plan, SELECT, 'set-broken');
    await clickOn(plan, `[data-pick="${workId(5)}"]`);
    await until(plan, `document.querySelectorAll('${BUNDLE}').length === 2`, 'two notices');
    const two = await texts(plan, BUNDLE);
    record(
      '兩個活動各一則提示，讀不到內容的不寫數字',
      two.length === 2 && two[1] === '這幾件有合購活動，一起買可能更便宜，試算沒有算進去：海辺の小さな宿',
      two[1] ?? '',
    );
    await shoot(plan, 'planner-1280');

    // ---- 5. 臨時查詢不讀活動內容 ----
    const lookup = await openTab(`${EXT}/lookup.html?id=${LOOKUP}`);
    await until(lookup, `document.querySelector('[data-testid="lookup-bulkbuy"]')`, 'lookup');
    await sleep(1500);
    const unknown = await text(lookup, '[data-testid="lookup-bulkbuy"]');
    const known = await openTab(`${EXT}/lookup.html?id=${workId(2)}`);
    await until(known, `document.querySelector('[data-testid="lookup-bulkbuy"]')`, 'lookup known');
    record(
      '查史低不會多一次請求：沒讀過的只寫「有合購活動」，讀過的寫完整內容',
      unknown === '有合購活動' && (await text(known, '[data-testid="lookup-bulkbuy"]')) === FULL && details().length === 2,
      `${unknown}；活動請求共 ${details().length} 次`,
    );
    // 暫停追蹤的作品用本機的舊快照回覆：內容不明時不寫，內容已知時照樣寫（同儀表板）
    const setPaused = (n: number, paused: boolean) =>
      evaluate(cdp, popup, `chrome.runtime.sendMessage({ type: 'setPaused', id: '${workId(n)}', paused: ${paused} })`);
    const LINE = '[data-testid="lookup-bulkbuy"]';
    const broken = await openTab(`${EXT}/lookup.html?id=${workId(6)}`);
    await until(broken, `document.querySelector('${LINE}')`, 'lookup before pausing');
    const active = await text(broken, LINE);
    await setPaused(6, true);
    await setPaused(2, true);
    await until(broken, `!document.querySelector('${LINE}')`, 'line gone after pausing', 5000);
    const pausedTabs = [await openTab(`${EXT}/lookup.html?id=${workId(6)}`), await openTab(`${EXT}/lookup.html?id=${workId(2)}`)];
    for (const t of pausedTabs) await until(t, `document.querySelector('[data-testid="lookup-tracked"]')`, 'paused lookup');
    await sleep(300);
    const pausedTexts = [await text(broken, LINE), ...(await Promise.all(pausedTabs.map((t) => text(t, LINE))))];
    record(
      '查史低查到暫停追蹤的作品：內容不明的不寫「有合購活動」，已知的照樣寫',
      active === '有合購活動' && pausedTexts[0] === '' && pausedTexts[1] === '' && pausedTexts[2] === FULL,
      JSON.stringify([active, ...pausedTexts]),
    );
    const resumed = sent.length;
    await setPaused(6, false);
    await setPaused(2, false);
    await poll(async () => (sent.length >= resumed + 2 ? true : undefined), 15_000, 'resumed works checked');

    // ---- 6. 429：只影響活動，價格照查 ----
    keys.set(workId(7), 'set-busy');
    price = 550;
    await round();
    await round();
    const busy = (await campaigns()).find((c) => c.key === 'set-busy');
    const prices = (await evaluate(
      cdp,
      popup,
      `chrome.storage.local.get(['snapshots', 'backoff']).then((r) => ({ prices: [...new Set(r.snapshots.map((s) => s.price))], failures: r.backoff?.productInfo.failures ?? 0 }))`,
    )) as { prices: number[]; failures: number };
    record(
      '活動內容回 429：一小時內不再試，價格照樣更新、商品 API 沒有進入退避',
      busy?.busy === true && details().length === 3 && prices.prices.join() === '550' && prices.failures === 0,
      `${JSON.stringify(busy)}；${JSON.stringify(prices)}；活動請求共 ${details().length} 次`,
    );

    // ---- 7. 視窗寬度與深色 ----
    const widths: string[] = [];
    let fits = true;
    for (const [name, sid] of [
      ['儀表板', dash],
      ['試算', plan],
    ] as const) {
      await cdp.send('Page.bringToFront', {}, sid);
      for (const w of [1280, 1024, 768, 375]) {
        await width(sid, w);
        await sleep(150);
        const over = (await evaluate(cdp, sid, `document.documentElement.scrollWidth - document.documentElement.clientWidth`)) as number;
        // 1024 以上時表格本身也不用左右捲（M11）
        const table =
          name === '儀表板' && w >= 1024
            ? ((await evaluate(
                cdp,
                sid,
                `(() => { const b = document.querySelector('table').parentElement; return b.scrollWidth - b.clientWidth; })()`,
              )) as number)
            : 0;
        fits &&= over <= 0 && table <= 0;
        widths.push(`${name} ${w}px ${over <= 0 && table <= 0 ? 'OK' : `整頁超出 ${over}、表格超出 ${table}`}`);
        if (w === 1024 || w === 375) await shoot(sid, `${name === '試算' ? 'planner' : 'dashboard'}-${w}`);
      }
      await width(sid, 1280);
    }
    record('視窗寬 1280～375 時整頁不會左右捲，1024 以上表格也放得下', fits, widths.join('、'));

    // 每一欄都有資料、金額是台幣加日圓的時候：開一個新的儀表板看，看完還原。
    // 史低是前面查價記下的 ¥440，DLWatcher 的歷史只用來讓「建議」欄有內容
    const kept = (await evaluate(cdp, popup, `chrome.storage.local.get(['snapshots', 'settings'])`)) as {
      snapshots: Record<string, unknown>[];
      settings: Record<string, unknown>;
    };
    const histories = TITLES.map((_, i) => ({
      id: workId(i + 1),
      lowest: { price: 990, start: at(-90 * DAY), end: at(-80 * DAY) },
      sales: [],
      curve: [],
      regularPrice: 2772,
      discountDaysLastYear: 200,
      saleCount: 12,
      fetchedAt: at(-1000),
    }));
    await evaluate(
      cdp,
      popup,
      `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const tx = db.transaction('history', 'readwrite'); for (const h of ${JSON.stringify(histories)}) tx.objectStore('history').put(h); tx.oncomplete = () => { db.close(); res(true); }; tx.onerror = () => rej(tx.error); }; })`,
    );
    await setLocal({
      exchangeRate: { twdPerJpy: 0.20375, at: at(0) },
      settings: { ...kept.settings, dlwatcherEnabled: true },
      snapshots: kept.snapshots.map((s) => ({
        ...s,
        price: 1386,
        officialPrice: 2772,
        isDiscount: true,
        discountRate: 50,
        discountEnd: new Date(END).toISOString(),
      })),
    });
    const full = await openTab(`${EXT}/dashboard.html`);
    await width(full, 1024);
    await until(full, `document.querySelectorAll('[data-testid="wait-suggest"]').length === 7`, 'full rows');
    await cdp.send('Page.bringToFront', {}, full);
    const row = await text(full, `tr[data-work-id="${workId(1)}"]`);
    const twd: string[] = [];
    let twdFits = true;
    for (const w of [1280, 1024]) {
      await width(full, w);
      await sleep(150);
      const [page, table] = (await evaluate(
        cdp,
        full,
        `(() => { const d = document.documentElement; const b = document.querySelector('table').parentElement; return [d.scrollWidth - d.clientWidth, b.scrollWidth - b.clientWidth]; })()`,
      )) as [number, number];
      twdFits &&= page <= 0 && table <= 0;
      twd.push(`${w}px ${page <= 0 && table <= 0 ? 'OK' : `整頁超出 ${page}、表格超出 ${table}`}`);
      await shoot(full, `dashboard-twd-${w}`);
    }
    record(
      '台幣金額、折扣、史低、截止時間、建議都有，再加上合購標籤：1024 以上表格還是放得下',
      twdFits && ['NT$282', '¥1,386', '50% OFF', '合購 70%', '+NT$193', '通常還會更便宜'].every((t) => row.includes(t)),
      `${twd.join('、')}；第一列：${row}`,
    );
    await setLocal(kept);
    await evaluate(cdp, popup, `chrome.storage.local.remove('exchangeRate').then(() => true)`);

    // ---- 8. 頁面開著時到期：不用重新整理就消失，篩選回到全部 ----
    keys.delete(workId(7));
    await setValue(dash, SELECT, 'set-winter');
    await setValue(plan, SELECT, 'set-winter');
    const soon = new Date(Date.now() + 4000).toISOString();
    await setLocal({
      bulkbuyCampaigns: (await campaigns()).map((c) => (c.key === 'set-winter' ? { ...c, offer: { ...c.offer, endsAt: soon } } : c)),
    });
    await sleep(500);
    const before = [await listed(dash), await listed(plan)];
    const dashEnded = await until(dash, `!document.body.textContent.includes('70%')`, 'dashboard after the end', 8000);
    const planEnded = await until(
      plan,
      `![...document.querySelectorAll('${BUNDLE}')].some((e) => e.textContent.includes('70%'))`,
      'planner after the end',
      8000,
    );
    const late = Date.now() - Date.parse(soon);
    const after = [await listed(dash), await listed(plan)];
    record(
      '活動結束的時間一到，開著的儀表板與試算頁就不再顯示，篩選回到全部作品，也沒有變成「有合購活動」',
      before.join() === '1234,1234' &&
        dashEnded &&
        planEnded &&
        after.join() === '1234567,1234567' &&
        (await texts(dash, LABEL)).filter((t) => t === '有合購活動').length === 3,
      `${before.join('／')} → ${after.join('／')}，晚 ${late} 毫秒`,
    );

    // ---- 9. 商品 API 不再回傳代號：下一輪刪掉存著的內容 ----
    for (const n of [1, 2, 3, 4]) keys.delete(workId(n));
    await round();
    await round();
    const left = (await campaigns()).map((c) => c.key);
    record('活動結束、作品也不再帶代號之後，存著的內容會刪掉', !left.includes('set-winter') && details().length === 3, left.join('、'));

    // ---- 10. 設定頁 ----
    const options = await openTab(`${EXT}/options.html`);
    await until(options, `document.body.textContent.includes('隱私')`, 'options');
    const privacy = (await evaluate(cdp, options, `document.body.textContent`)) as string;
    record(
      '設定頁的隱私說明寫到合購活動的請求，包括結束後可能再讀',
      privacy.includes('追蹤的作品有合購活動時，會再用其中一件的編號讀一次活動內容') && privacy.includes('隔 23 小時以上會再讀一次'),
    );
    record(
      '整個過程的 DLsite 請求都不帶 Cookie 與 Referer，網址也只有預期的參數',
      badRequests.length === 0,
      badRequests.slice(0, 3).join(' | '),
    );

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
