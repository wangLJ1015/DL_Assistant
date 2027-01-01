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
import { attachServiceWorker, Cdp, closeChrome, evaluate, LOW_CONTRAST, poll, sleep, watchdog } from './cdp.ts';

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
const OFFER_TEXT = `4 部以上 70% OFF，${END_TEXT} 截止`;
const FULL = `合購：${OFFER_TEXT}`;
/** 活動名稱（fixture 的真實名稱）。假 API 在前後夾帶換行與改變文字方向的字元，存下來的要清掉。 */
const TITLE = '4本以上70%OFFセット割【2026年12月】';
const DIRTY_TITLE = `${String.fromCharCode(0x202e)}\n${TITLE}${String.fromCharCode(0x2066, 0)}`;

const TITLES = [
  '雨の日の図書館で囁く声',
  '夜更かしラジオ 第三夜',
  '猫カフェ店員の休日',
  '星降る丘のピクニック',
  '海辺の小さな宿',
  '古時計と魔法使いの弟子が過ごす長い冬の夜と、暖炉のそばで語られる七つの物語（完全版・特典つき）',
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
/** 每件作品不同顏色的封面。 */
const cover = (path: string) => {
  const n = [...path].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="420"><rect width="560" height="420" fill="hsl(${n} 45% 62%)"/><circle cx="400" cy="150" r="80" fill="hsl(${(n + 40) % 360} 60% 78%)"/><path d="M0 420 190 200 330 340 420 260 560 420Z" fill="hsl(${n} 40% 38%)"/></svg>`,
  ).toString('base64');
};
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
  offer?: { minItems: number; discountRate: number; startsAt: string; endsAt: string; title?: string | null };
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
  let upcomingStarted = false;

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
                // 6 沒有封面：畫面改寫名稱
                work_image: id === workId(6) ? '' : `//img.dlsite.jp/modpub/images2/work/doujin/RJ05001000/${id}_img_main.jpg`,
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
        // 還沒開始的活動：代號已經在商品資料裡（2027-01-01 的真實回應是這個樣子）
        if (key === 'set-upcoming' && !upcomingStarted)
          return json([
            {
              ...DETAIL,
              workno: id,
              is_bulkbuy: false,
              bulkbuy_key: key,
              bulkbuy_title: null,
              bulkbuy_per_items: 0,
              bulkbuy_discount_rate: 60,
              bulkbuy_start: jst(NOW + 5 * DAY),
              bulkbuy_end: jst(END),
            },
          ]);
        return json([
          {
            ...DETAIL,
            workno: id,
            bulkbuy_key: key === 'set-broken' ? 'something-else' : key,
            bulkbuy_title: DIRTY_TITLE,
            bulkbuy_start: jst(NOW - DAY),
            bulkbuy_end: jst(END),
          },
        ]);
      }
      if (u.host === 'img.dlsite.jp')
        return reply('Fetch.fulfillRequest', {
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }],
          body: cover(u.pathname),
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
      '讀到的件數、折扣、起訖時間與清理過的名稱存下來；代號不符的整筆不用',
      winter?.offer?.minItems === 4 &&
        winter.offer.title === TITLE &&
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
    await until(dash, `document.querySelector('[data-testid="bulkbuy"]')?.textContent.includes('70%')`, 'campaign label');
    const labels = await texts(dash, LABEL);
    const hover = (await evaluate(
      cdp,
      dash,
      `[...document.querySelectorAll('[data-testid="bulkbuy"]')].map((e) => [e.title, e.querySelector('.sr-only').textContent])`,
    )) as [string, string][];
    record(
      '儀表板：表格上方沒有合購的橫幅，內容在漏斗與每一列',
      !((await evaluate(cdp, dash, `document.querySelector('main').innerText`)) as string).includes('清單裡有'),
    );
    record(
      '儀表板：每一列是短標籤，滑鼠停留與螢幕閱讀器都有完整內容；沒有活動的作品不顯示',
      labels.join() === ['合購 70%', '合購 70%', '合購 70%', '合購 70%', '有合購活動', '有合購活動'].join() &&
        hover.every(([title, sr], i) => title === sr && title === (i < 4 ? FULL : '有合購活動')),
      labels.join('、'),
    );
    await shoot(dash, 'dashboard-1280');

    const GROUP = '[data-testid="filter-bulkbuy"]';
    const TOGGLE = '[data-testid="filter-toggle"]';
    /** 打開漏斗，在「合購優惠」選名稱是 `name` 的那一個，再關掉。 */
    const choose = (sid: string, name: string) =>
      evaluate(
        cdp,
        sid,
        `(async () => { const wait = () => new Promise((r) => setTimeout(r, 50)); const toggle = document.querySelector('${TOGGLE}'); toggle.click(); await wait(); const label = [...document.querySelectorAll('${GROUP} label')].find((l) => l.querySelector('span > span').textContent === ${JSON.stringify(name)}); label?.querySelector('input').click(); toggle.click(); await wait(); return !!label; })()`,
      );
    /** 收合時，套用中的篩選標籤。 */
    const tags = (sid: string) => texts(sid, '[data-testid="active-filters"] button > span:first-child');
    await clickOn(dash, TOGGLE);
    const group = (await evaluate(
      cdp,
      dash,
      `(() => { const g = document.querySelector('${GROUP}'); return { legend: g.querySelector('legend').textContent, oneLine: g.querySelector('label:nth-of-type(2) span').getBoundingClientRect().height < 40, options: [...g.querySelectorAll('label')].map((l) => l.querySelector('span').innerText.trim().split('\\n').join('｜') + (l.querySelector('input').checked ? '*' : '')) }; })()`,
    )) as { legend: string; options: string[]; oneLine: boolean };
    const tree = (await cdp.send('Accessibility.getFullAXTree', {}, dash)) as {
      nodes: { role?: { value: string }; name?: { value: string } }[];
    };
    const spokenGroup = tree.nodes.some((n) => n.role?.value === 'group' && n.name?.value === '合購優惠');
    const spokenRadio = tree.nodes.some((n) => n.role?.value === 'radio' && n.name?.value.startsWith(TITLE) === true);
    record(
      '漏斗裡標明「合購優惠」，每個活動以名稱為標籤，附上內容與件數；內容不明的寫「有合購活動」；螢幕閱讀器也讀得到',
      group.legend === '合購優惠' &&
        group.oneLine && // 名稱與件數在同一行，加上內容共兩行
        group.options.join(' / ') === `全部作品* / ${TITLE}（4 件）｜${OFFER_TEXT} / 有合購活動（2 件）` &&
        spokenGroup &&
        spokenRadio,
      `${group.legend}：${group.options.join(' / ')}`,
    );
    await clickOn(dash, `${GROUP} label:nth-of-type(2) input`);
    await shoot(dash, 'dashboard-filter-open');
    await clickOn(dash, `${GROUP} label:nth-of-type(1) input`);
    await clickOn(dash, TOGGLE);
    const QUERY = '[data-testid="filter-query"]';
    const status = (sid: string) => text(sid, '[data-testid="filter-status"]');
    await choose(dash, TITLE);
    const only = [await listed(dash), await status(dash), (await tags(dash)).join()];
    await shoot(dash, 'dashboard-filtered');
    await setValue(dash, QUERY, '夜更かし');
    const both = await listed(dash);
    await setValue(dash, QUERY, '海辺');
    const none = await listed(dash);
    await clickOn(dash, '[data-testid="no-match"] button');
    const cleared = await listed(dash);
    await choose(dash, '有合購活動');
    const other = await listed(dash);
    await choose(dash, '全部作品');
    const all = await listed(dash);
    await choose(dash, TITLE);
    const byName = await listed(dash);
    await clickOn(dash, '[data-clear-filter="bulkbuy"]');
    const byTag = await listed(dash);
    record(
      '漏斗裡的「合購優惠」可以和搜尋一起用，選「全部作品」、按標籤都清得掉',
      byName === '1234' &&
        byTag === '1234567' &&
        only[0] === '1234' &&
        only[1]!.includes('符合 4／7 件') &&
        only[2] === `合購優惠：${TITLE}` &&
        both === '2' &&
        none === '' &&
        cleared === '1234567' &&
        other === '56' &&
        all === '1234567',
      JSON.stringify({ only, both, none, cleared, other, all, byName, byTag }),
    );

    // ---- 4. 購買試算：提示還差幾件，達到件數就用合購價算 ----
    const plan = await openTab(`${EXT}/planner.html`);
    await width(plan, 1280);
    await until(plan, `document.querySelectorAll('[data-testid="cover-bulkbuy"]').length === 6`, 'cover marks');
    await until(
      plan,
      `[...document.querySelectorAll('[data-testid="cover-grid"] img')].every((i) => i.complete && i.naturalWidth > 0)`,
      'images',
    );
    // 選兩件（一件有封面、一件只有名稱）：標示不能蓋住勾選的圖示與名稱
    for (const n of [1, 6]) await clickOn(plan, `[data-pick="${workId(n)}"]`);
    const marks = (await evaluate(
      cdp,
      plan,
      `[...document.querySelectorAll('[data-pick]')].map((input) => { const label = input.closest('label'); const mark = label.querySelector('[data-testid="cover-bulkbuy"]'); const c = label.getBoundingClientRect(); const m = mark?.getBoundingClientRect(); const hits = (e) => { if (!m || !e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.left < m.right && r.right > m.left && r.top < m.bottom && r.bottom > m.top; }; return { n: String(Number(input.dataset.pick.slice(-2))), text: mark?.textContent ?? '', corner: !m || (c.right - m.right >= 0 && c.right - m.right <= 6 && c.bottom - m.bottom >= 0 && c.bottom - m.bottom <= 6 && m.left >= c.left), check: getComputedStyle(label.querySelector('svg').parentElement).display !== 'none', covers: hits(label.querySelector('svg').parentElement) || hits(label.querySelector('.line-clamp-4')), spoken: label.querySelector('.sr-only:not(input)').textContent }; })`,
    )) as { n: string; text: string; corner: boolean; check: boolean; covers: boolean; spoken: string }[];
    marks.sort((a, b) => Number(a.n) - Number(b.n));
    record(
      '試算頁封面：右下角標「合購 70%」，內容不明的標「有合購活動」，沒有活動的不標',
      marks.map((m) => m.text).join() === '合購 70%,合購 70%,合購 70%,合購 70%,有合購活動,有合購活動,' && marks.every((m) => m.corner),
      marks.map((m) => `${m.n} ${m.text || '—'}`).join('、'),
    );
    record(
      '封面的合購標示不蓋住勾選的圖示與名稱，螢幕閱讀器讀到完整內容',
      marks
        .filter((m) => m.check)
        .map((m) => m.n)
        .join() === '1,6' &&
        !marks.some((m) => m.covers) &&
        marks.every((m, i) =>
          i < 4 ? m.spoken.endsWith(`，${FULL}`) : i < 6 ? m.spoken.endsWith('，有合購活動') : !m.spoken.includes('合購'),
        ),
      marks[0]?.spoken ?? '',
    );
    await cdp.send('Page.bringToFront', {}, plan);
    const spot = (await evaluate(
      cdp,
      plan,
      `(() => { const r = document.querySelector('[data-pick="${workId(1)}"]').closest('label').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    )) as { x: number; y: number };
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...spot }, plan);
    await until(
      plan,
      `document.querySelector('[data-testid="work-info"]')?.textContent.includes('${FULL}')`,
      'campaign in the info card',
      3000,
    );
    const card = await text(plan, '[data-testid="work-info"]');
    record('滑鼠移到封面上的資訊卡寫出完整內容', card.includes(FULL), card);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 }, plan);
    await shoot(plan, 'planner-covers');
    for (const n of [1, 6]) await clickOn(plan, `[data-pick="${workId(n)}"]`);
    await clickOn(plan, TOGGLE);
    await shoot(plan, 'planner-filter-open');
    await clickOn(plan, TOGGLE);
    await choose(plan, TITLE);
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
    // 4 件現價 440、原價 880：3 件時不適用，4 件時各 264，共 1,056
    const order = await text(plan, '[data-testid="orders"]');
    record(
      '達到件數才用合購價算（原價 70% OFF），每件寫出合購價',
      three.includes('沒有算進試算金額') &&
        amounts.includes('最佳方案：用合購，一次結帳−¥704¥1,056') &&
        order.includes('合購 4 件，不用券') &&
        order.split('合購價¥264').length === 5 &&
        four.includes('最佳方案用合購買 4 件'),
      `${amounts}；${order.slice(0, 90)}`,
    );
    // 合購價再用 18% 券，逐件捨去（算法同 2027-01-01 的真實購物車，planner.md §10.1）：264 − 47 = 217，共 868
    const given = {
      key: 'E',
      id: 'E',
      name: '全作品可用18%OFF',
      kind: 'rate',
      value: 18,
      multiUse: true,
      eligibility: { type: 'site_ids', siteIds: ['maniax', 'home'] },
      affectsPayment: false,
      minSpend: 0,
      minItems: 1,
      appliesToDiscounted: true,
      floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
      startsAt: new Date(NOW - DAY).toISOString(),
      expiresAt: new Date(NOW + 20 * DAY).toISOString(),
      conditionText: '',
      plannerUsable: true,
      syncedAt: new Date(NOW).toISOString(),
    };
    const setCoupons = (list: unknown[]) =>
      evaluate(cdp, plan, `chrome.storage.local.set({ coupons: ${JSON.stringify(list)} }).then(() => true)`);
    await setCoupons([given]);
    await until(plan, `document.querySelector('[data-testid="order"]')?.dataset.coupon === 'E'`, 'coupon on the set price').catch(() => 0);
    const stacked = await text(plan, '[data-plan="best"]');
    const stackedOrder = await text(plan, '[data-testid="orders"]');
    record(
      '合購成立時還能再用一張券，從合購價逐件折',
      stacked.endsWith('−¥892¥868') && stackedOrder.includes('合購 4 件，用「'),
      `${stacked}；${stackedOrder.slice(0, 70)}`,
    );
    await shoot(plan, 'planner-bundle');
    await setCoupons([]);
    await until(plan, `document.querySelector('[data-testid="order"]')?.dataset.coupon === ''`, 'coupon removed');
    await clickOn(plan, `[data-pick="${workId(1)}"]`);
    await choose(plan, '有合購活動');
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
        // 選著名稱很長的活動、漏斗展開著，畫面最擠
        await choose(sid, TITLE);
        await clickOn(sid, TOGGLE);
        const panel = (await evaluate(
          cdp,
          sid,
          `(() => { const p = document.querySelector('[data-testid="filter-panel"]').getBoundingClientRect(); return p.left >= 0 && p.right <= document.documentElement.clientWidth; })()`,
        )) as boolean;
        const over = (await evaluate(cdp, sid, `document.documentElement.scrollWidth - document.documentElement.clientWidth`)) as number;
        if (w === 375) await shoot(sid, `${name === '試算' ? 'planner' : 'dashboard'}-375-filter-open`);
        await clickOn(sid, TOGGLE);
        await clickOn(sid, '[data-clear-filter="bulkbuy"]');
        // 1024 以上時表格本身也不用左右捲（M11）
        const table =
          name === '儀表板' && w >= 1024
            ? ((await evaluate(
                cdp,
                sid,
                `(() => { const b = document.querySelector('table').parentElement; return b.scrollWidth - b.clientWidth; })()`,
              )) as number)
            : 0;
        fits &&= over <= 0 && table <= 0 && panel;
        widths.push(`${name} ${w}px ${over <= 0 && table <= 0 && panel ? 'OK' : `整頁超出 ${over}、表格超出 ${table}、篩選面板 ${panel}`}`);
        if (w === 1024 || w === 375) await shoot(sid, `${name === '試算' ? 'planner' : 'dashboard'}-${w}`);
      }
      await width(sid, 1280);
    }
    record('視窗寬 1280～375 時整頁不會左右捲，漏斗展開、選著活動時也一樣；1024 以上表格也放得下', fits, widths.join('、'));

    // 漏斗展開、選著活動時，兩種模式的文字都看得清楚
    const setTheme = (theme: string) =>
      evaluate(
        cdp,
        popup,
        `chrome.storage.local.get('settings').then((r) => chrome.storage.local.set({ settings: { ...r.settings, theme: '${theme}' } })).then(() => true)`,
      );
    const audits: string[] = [];
    let readable = true;
    for (const theme of ['dark', 'light']) {
      await setTheme(theme);
      for (const [name, sid] of [
        ['dashboard', dash],
        ['planner', plan],
      ] as const) {
        await cdp.send('Page.bringToFront', {}, sid);
        await until(sid, `document.documentElement.dataset.theme === '${theme}'`, theme, 5000);
        await choose(sid, TITLE);
        await clickOn(sid, TOGGLE);
        await sleep(400); // 等顏色的漸變跑完
        const a = (await evaluate(cdp, sid, LOW_CONTRAST)) as { seen: number; bad: string[] };
        readable &&= a.seen > 30 && a.bad.length === 0;
        audits.push(`${theme} ${name} ${a.seen} 段${a.bad.length > 0 ? `，不足：${a.bad.slice(0, 5).join(' / ')}` : ''}`);
        if (theme === 'dark') await shoot(sid, `${name}-dark`);
        await clickOn(sid, TOGGLE);
        await clickOn(sid, '[data-clear-filter="bulkbuy"]');
        if (theme === 'dark' && sid === plan) await shoot(sid, 'planner-covers-dark');
      }
    }
    record('漏斗、篩選標籤與封面標示在淺色、深色的對比都至少 4.5:1', readable, audits.join('；'));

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
    await choose(dash, TITLE);
    await choose(plan, TITLE);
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
        (await texts(dash, LABEL)).filter((t) => t === '有合購活動').length === 3 &&
        (await tags(dash)).length === 0 &&
        (await tags(plan)).length === 0,
      `${before.join('／')} → ${after.join('／')}，晚 ${late} 毫秒`,
    );

    // ---- 9. 商品 API 不再回傳代號：下一輪刪掉存著的內容 ----
    for (const n of [1, 2, 3, 4]) keys.delete(workId(n));
    await round();
    await round();
    const left = (await campaigns()).map((c) => c.key);
    record('活動結束、作品也不再帶代號之後，存著的內容會刪掉', !left.includes('set-winter') && details().length === 3, left.join('、'));

    // ---- 9b. 從 v0.43 更新：存著的活動沒有名稱，先用內容代替，下一次查價補讀一次（v0.44）----
    keys.set(workId(1), 'set-winter');
    const { snapshots: now } = (await evaluate(cdp, popup, `chrome.storage.local.get('snapshots')`)) as { snapshots: { id: string }[] };
    await setLocal({
      snapshots: now.map((s) => (s.id === workId(1) ? { ...s, bulkbuyKey: 'set-winter' } : s)),
      bulkbuyCampaigns: [
        ...(await campaigns()),
        {
          key: 'set-winter',
          offer: { minItems: 4, discountRate: 70, startsAt: at(-DAY), endsAt: new Date(END).toISOString() },
          checkedAt: at(-HOUR),
          failures: 0,
        },
      ],
    });
    await until(dash, `document.querySelector('[data-testid="bulkbuy"]')?.textContent.includes('70%')`, 'campaign saved by v0.43');
    const oldName = [await choose(dash, OFFER_TEXT), (await tags(dash)).join()];
    await round();
    await until(dash, `document.querySelector('[data-testid="active-filters"]')?.textContent.includes('${TITLE}')`, 'name after the round');
    const newName = (await tags(dash)).join();
    await round();
    record(
      'v0.43 存的活動照樣顯示，名稱先用內容代替；下一次查價補讀一次名稱，之後不再讀',
      oldName[0] === true && oldName[1] === `合購優惠：${OFFER_TEXT}` && newName === `合購優惠：${TITLE}` && details().length === 4,
      `${String(oldName[1])} → ${newName}；活動請求共 ${details().length} 次`,
    );

    // ---- 9c. 還沒開始的活動註明什麼時候開始；「重新抓取」重查全部價格並重讀 ----
    const REFETCH = '[data-testid="refetch"]';
    const label2 = () => text(dash, `tr[data-work-id="${workId(2)}"] [data-testid="bulkbuy"] [aria-hidden]`);
    /** 上一輪查價改成很久以前，按鈕才不在 10 分鐘的冷卻裡。 */
    const refetch = async () => {
      await setLocal({ lastRunAt: at(-HOUR) });
      await clickOn(dash, REFETCH);
      const busyText = await text(dash, REFETCH);
      await until(dash, `document.querySelector('${REFETCH}').textContent === '價格已更新'`, 'refetch done');
      return busyText;
    };
    await clickOn(dash, '[data-clear-filter="bulkbuy"]'); // 前一段還選著活動，第 2 件不在表格上
    await clickOn(plan, '[data-clear-filter="bulkbuy"]');
    keys.set(workId(2), 'set-upcoming');
    price = 660;
    const [pricesBefore, detailsBefore] = [sent.filter((s) => s === 'price').length, details().length];
    const busyText = await refetch();
    await poll(
      async () => ((await campaigns()).some((c) => c.key === 'set-upcoming') ? true : undefined),
      15_000,
      'upcoming campaign read',
    );
    await sleep(300);
    const upcoming = (await campaigns()).find((c) => c.key === 'set-upcoming') as (Campaign & { inactive?: { until: string } }) | undefined;
    const hidden = [await label2(), (await texts(dash, `tr[data-work-id="${workId(2)}"]`))[0]!.includes('¥660')];
    const start = new Date(NOW + 5 * DAY);
    const soon2 = `${start.getMonth() + 1}/${start.getDate()} 起合購 60%`;
    const full2 = await text(dash, `tr[data-work-id="${workId(2)}"] [data-testid="bulkbuy"] .sr-only`);
    await until(plan, `document.querySelector('[data-testid="cover-bulkbuy"]')?.textContent !== undefined`, 'covers');
    const cover2 = await text(plan, `label:has([data-pick="${workId(2)}"]) [data-testid="cover-bulkbuy"]`);
    await clickOn(dash, TOGGLE);
    const option2 = (await texts(dash, `${GROUP} label`)).find((t) => t.includes('還沒開始')) ?? '';
    await shoot(dash, 'dashboard-upcoming');
    await clickOn(dash, TOGGLE);
    await shoot(plan, 'planner-upcoming');
    await width(dash, 1024);
    await sleep(150);
    const wide = (await evaluate(
      cdp,
      dash,
      `(() => { const b = document.querySelector('table').parentElement; return b.scrollWidth - b.clientWidth; })()`,
    )) as number;
    await width(dash, 1280);
    const upcomingReads = () => details().filter((s) => s === `detail ${workId(2)}`).length;
    record(
      '還沒開始的活動註明什麼時候開始與折扣（表格、漏斗、試算頁封面），1024px 表格也放得下',
      hidden[0] === soon2 &&
        cover2 === soon2 &&
        full2.startsWith('合購還沒開始：60% OFF，') &&
        option2.includes('還沒開始的合購 60%（1 件）') &&
        wide <= 0 &&
        upcoming?.failures === 0 &&
        upcoming.inactive !== undefined &&
        !upcoming.offer &&
        upcomingReads() === 1,
      `${String(hidden[0])}；${full2}；${option2}；${cover2}；表格超出 ${wide}`,
    );
    await clickOn(dash, REFETCH);
    await until(dash, `document.body.textContent.includes('10 分鐘內已經重新查價過')`, 'cooldown');
    const priceRequests = sent.filter((s) => s === 'price').length - pricesBefore;
    upcomingStarted = true;
    await refetch();
    await until(
      dash,
      `document.querySelector('tr[data-work-id="${workId(2)}"] [data-testid="bulkbuy"]')?.textContent.includes('70%')`,
      'started',
    );
    record(
      '「重新抓取」重查全部價格並重讀還沒開始的活動；10 分鐘內再按只說明、不送請求',
      busyText === '抓取中…' && hidden[1] === true && priceRequests === 1 && (await label2()) === '合購 70%' && upcomingReads() === 2,
      `${busyText}；價格請求 ${priceRequests} 次；活動請求 ${details().length - detailsBefore} 次；${await label2()}`,
    );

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
