// M6 的 Chrome 實機驗證（§9 M6 完成標準、§2 F8／F12／F13、§3.2.5、§10.3 標為 M6 的項目）。
//
//   pnpm build && pnpm verify:m6
//
// DLsite 頁面（結構照 2026-12-22 實測的作品頁寫）、商品 API、DLWatcher 全部由 CDP 回應假資料，不連網；
// 另外用 --host-resolver-rules 讓所有網域都解析失敗，沒攔截到的視窗也連不出去。
// 徽章在 closed shadow root 裡，頁面腳本讀不到；這支腳本用 CDP 的 DOM.getDocument({ pierce: true }) 讀。
// 沒有驗證到的：右鍵選單的原生選單本身、真正的 popup 視窗（CDP 都操作不到），見 docs/verification.md。
// 環境變數：CHROME_PATH、HEADLESS=0（同 verify-m1.ts）；M6_SCREENSHOT=<資料夾> 另存徽章與查詢視窗的畫面。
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
const DLW = readFileSync(join(ROOT, 'tests/fixtures/dlwatcher-RJ01014447.json'), 'utf8');

const results: { name: string; ok: boolean; detail: string }[] = [];
function record(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function note(name: string, detail: string) {
  console.log(`ℹ ${name} — ${detail}`);
}

const TRACKED = ['RJ01014447', 'RJ01014448', 'BJ123456'];
const UNTRACKED = ['RJ00000001', 'RJ00000002', 'VJ00000003', 'RJ00000004', 'BJ000005', 'RJ00000006', 'RJ00000007'];
const workUrl = (id: string, site = 'home', kind = 'work') => `https://www.dlsite.com/${site}/${kind}/=/product_id/${id}.html`;

// 每一頁都放 DOM clobbering 的陷阱（同 verify-m2）
const CLOBBER = `<form id="browser"><input name="runtime"></form><form id="chrome"><input name="runtime"></form>`;
// 結構與排列照 2026-12-31 實測：電腦版的價格區塊是 display: contents，靠 order 排列；手機版的價格區塊在橫向排列的一層裡。
const PAGE_STYLE =
  `<style>#side{display:flex;flex-direction:column;gap:10px;width:186px}#side>.c-purchaseBox__main{display:contents}` +
  `.c-purchaseBox__priceInfo{order:4;height:60px}#side>#cart{order:5}` +
  `.c-purchaseBox{display:flex;flex-direction:column;width:392px}.c-purchaseBox__inner{display:flex}.c-purchaseBox__sub{width:270px;height:60px}</style>`;
const PRICE = `<div class="c-purchaseBox__main"><div class="c-purchaseBox__priceInfo">¥1,386</div></div>`;
const CART = `<div id="cart"><button class="btn_cart" data-ga4-ref="cart_add">カートに入れる</button></div>`;
/**
 * 模擬 Vue 3 的 hydration（頁面 load 之後 1.5 秒才做，比徽章晚）：照順序比對子節點，標籤相同就沿用、把內容畫進去，
 * 標籤不同就換掉，多出來的移除。v0.38 以前的徽章在這裡會被當成購買區，按鈕畫進徽章裡而看不見。
 */
const HYDRATE =
  `<script>addEventListener('load', () => setTimeout(() => { for (const [sel, last] of [['#side', 'cart'], ['.c-purchaseBox__inner', 'sub'], ['.c-purchaseBox', 'cart']]) {` +
  `const p = document.querySelector(sel); if (!p) continue; let n = p.firstElementChild.nextElementSibling;` +
  `if (!n || n.tagName !== 'DIV') { const d = document.createElement('div'); n ? n.replaceWith(d) : p.append(d); n = d; }` +
  `if (!n.firstElementChild) n.innerHTML = '<button class="btn_' + last + '">' + last + '</button>';` +
  `while (n.nextElementSibling) n.nextElementSibling.remove(); } window.__hydrated = true; }, 1500));</script>`;
const hydratePage = (touch: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>fake hydrate</title>${PAGE_STYLE}<body style="margin:20px">${CLOBBER}${HYDRATE}` +
  (touch
    ? `<div class="c-purchaseBox"><div class="c-purchaseBox__inner">${PRICE}<div class="c-purchaseBox__sub"><button class="btn_sub">sub</button></div></div>${CART}</div>`
    : `<div class="c-purchaseSide__main" id="side">${PRICE}${CART}</div>`);
/** 徽章在頁面上的宿主元素（電腦版假頁面）。 */
const HOST = `document.querySelector('#side > span')`;
// 側欄寬度照實測（約 186px）。頁面腳本記下 load 與徽章出現的時間。
const workPage = (withPrice: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>fake work</title>${PAGE_STYLE}<body style="margin:20px">${CLOBBER}` +
  `<script>window.__t = {}; addEventListener('load', () => { __t.load = performance.now(); });` +
  `document.addEventListener('DOMContentLoaded', () => { const b = document.querySelector('.c-purchaseBox__main'); if (!b) return;` +
  `new MutationObserver(() => { if (document.querySelector('#side > span')) __t.badge ??= performance.now(); }).observe(b.parentElement, { childList: true }); });</script>` +
  `<div class="c-purchaseSide__main" id="side">` +
  (withPrice ? PRICE : '') +
  `${CART}</div>`;

interface DomNode {
  nodeId: number;
  backendNodeId: number;
  nodeName: string;
  nodeValue?: string;
  attributes?: string[];
  shadowRootType?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
}
const walk = (n: DomNode, f: (n: DomNode) => void) => {
  f(n);
  for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) walk(c, f);
};
const textOf = (n: DomNode): string => {
  let out = '';
  const go = (x: DomNode) => {
    if (x.nodeName === 'STYLE') return;
    if (x.nodeName === '#text') out += x.nodeValue ?? '';
    for (const c of x.children ?? []) go(c);
  };
  go(n);
  return out;
};

interface Badge {
  text: string;
  host: DomNode;
  frame: DomNode;
  buttons: { text: string; node: DomNode }[];
  hasChart: boolean;
}

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'dl-assistant-verify-m6-'));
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
  const disarm = watchdog('verify-m6', 4 * 60_000, () => [child]);

  /** 除了假頁面本身以外的所有請求（擴充功能與頁面的都算）。 */
  let requests: string[] = [];
  /** 優惠券同步（F14）的請求另外算：開任何 DLsite 頁面都可能觸發，和徽章無關。回覆未登入，1 小時內不重試。 */
  let couponRequests = 0;
  const unexpected: string[] = [];

  try {
    note('Chrome', String((await cdp.send('Browser.getVersion')).product));
    const extId = String((await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR })).id);
    const EXT = `chrome-extension://${extId}`;

    cdp.on((e) => {
      if (e.method !== 'Fetch.requestPaused') return;
      const req = e.params.request as { url: string };
      const u = new URL(req.url);
      const requestId = e.params.requestId;
      const reply = (status: number, type: string, body: string, headers: { name: string; value: string }[] = []) =>
        void cdp
          .send(
            'Fetch.fulfillRequest',
            {
              requestId,
              responseCode: status,
              responseHeaders: [{ name: 'Content-Type', value: type }, ...headers],
              body: Buffer.from(body).toString('base64'),
            },
            e.sessionId,
          )
          .catch(() => undefined);
      if (u.protocol === 'chrome-extension:') {
        void cdp.send('Fetch.continueRequest', { requestId }, e.sessionId).catch(() => undefined);
        return;
      }
      const page = /^\/([a-z-]+)\/(work|announce)\/=\/product_id\//.exec(u.pathname);
      if (u.host === 'www.dlsite.com' && page) {
        // books 分站：模擬頁面有嚴格的 CSP（不允許任何 inline style）
        const csp = page[1] === 'books' ? [{ name: 'Content-Security-Policy', value: "style-src 'self'" }] : [];
        const hydrate = u.searchParams.get('hydrate');
        reply(200, 'text/html; charset=utf-8', hydrate ? hydratePage(hydrate === 'touch') : workPage(page[2] === 'work'), csp);
        return;
      }
      if (u.pathname === '/favicon.ico') {
        reply(404, 'text/plain', '');
        return;
      }
      if (u.host === 'www.dlsite.com' && u.pathname === '/home/mypage/coupon/list/ajax') {
        couponRequests++;
        reply(302, 'text/html', '', [{ name: 'Location', value: 'https://www.dlsite.com/home/login' }]);
        return;
      }
      requests.push(`${u.host}${u.pathname}`);
      if (u.host === 'www.dlsite.com' && u.pathname === '/maniax/product/info/ajax') {
        const ids = (u.searchParams.get('product_id') ?? '').split(',');
        reply(200, 'application/json', JSON.stringify(Object.fromEntries(ids.map((id) => [id, PRODUCT.RJ01014447]))));
      } else if (u.host === 'dlwatcher.com' && /^\/product\/[A-Z]{2}\d+\.json$/.test(u.pathname)) {
        const id = u.pathname.slice('/product/'.length, -'.json'.length);
        reply(200, 'application/json', DLW.replace('"productId": "RJ01014447"', `"productId": "${id}"`));
      } else if (u.host === 'img.dlsite.jp') {
        reply(404, 'text/plain', '');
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
    const sw = await attachServiceWorker(cdp, EXT, { onAttach: intercept });

    // ---- 工具 ----
    const targets = new Map<string, string>();
    const attach = async (targetId: string) => {
      const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      targets.set(sessionId, targetId);
      return sessionId;
    };
    const openTab = async (url: string, background = false) => {
      const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank', background })) as { targetId: string };
      const s = await attach(targetId);
      await intercept(s);
      await cdp.send('Page.enable', {}, s);
      await cdp.send('Page.navigate', { url }, s);
      return s;
    };
    const closeTab = (s: string) => cdp.send('Target.closeTarget', { targetId: targets.get(s)! });
    const findTarget = (url: string) =>
      poll(
        async () => {
          const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { targetId: string; url: string }[] };
          return targetInfos.find((t) => t.url === url)?.targetId;
        },
        10_000,
        `target ${url}`,
      ).catch(() => undefined);
    const waitFor = (s: string, expr: string, ms = 10_000) =>
      poll(async () => ((await evaluate(cdp, s, expr)) ? true : undefined), ms, expr).catch(() => false);

    const readBadges = async (s: string): Promise<Badge[]> => {
      const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, s)) as unknown as { root: DomNode };
      const out: Badge[] = [];
      walk(root, (host) => {
        const shadow = host.shadowRoots?.find((r) => r.shadowRootType === 'closed');
        const frame = shadow?.children?.find((c) => c.nodeName === 'DIV');
        if (!frame) return;
        const buttons: Badge['buttons'] = [];
        let hasChart = false;
        walk(frame, (n) => {
          if (n.nodeName === 'BUTTON') buttons.push({ text: textOf(n), node: n });
          if (n.nodeName === 'svg') hasChart = true;
        });
        out.push({ text: textOf(frame), host, frame, buttons, hasChart });
      });
      return out;
    };
    const waitBadge = (s: string, ok: (b: Badge) => boolean = () => true, ms = 10_000): Promise<Badge | undefined> =>
      poll(async () => (await readBadges(s)).find(ok), ms, 'badge').catch(() => undefined);
    const box = async (s: string, n: DomNode) => {
      const { model } = (await cdp.send('DOM.getBoxModel', { backendNodeId: n.backendNodeId }, s)) as {
        model: { border: number[]; width: number; height: number };
      };
      return { x: model.border[0]!, y: model.border[1]!, w: model.width, h: model.height };
    };
    /** 在頁面的節點上執行函式（this 是節點）；用來做頁面拿不到的 closed shadow root 裡的操作。 */
    const callOn = async (s: string, n: DomNode, fn: string) => {
      const { object } = (await cdp.send('DOM.resolveNode', { backendNodeId: n.backendNodeId }, s)) as { object: { objectId: string } };
      const r = (await cdp.send(
        'Runtime.callFunctionOn',
        { objectId: object.objectId, functionDeclaration: fn, returnByValue: true },
        s,
      )) as {
        result: { value?: unknown };
      };
      return r.result.value;
    };
    /** 焦點還在這個節點上（closed shadow root 裡的 activeElement）。 */
    const focused = (s: string, n: DomNode) => callOn(s, n, 'function () { return this.getRootNode().activeElement === this; }');
    /** role="status" 區塊的文字。 */
    const statusText = (b: Badge | undefined) => {
      const out: string[] = [];
      if (b)
        walk(b.frame, (n) => {
          const i = (n.attributes ?? []).indexOf('role');
          if (i >= 0 && n.attributes![i + 1] === 'status') out.push(textOf(n));
        });
      return out.join('|');
    };
    const clickNode = async (s: string, n: DomNode, clickCount = 1) => {
      await cdp.send('Page.bringToFront', {}, s);
      await cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: n.backendNodeId }, s);
      const b = await box(s, n);
      for (let c = 1; c <= clickCount; c++)
        for (const type of ['mousePressed', 'mouseReleased'])
          await cdp.send('Input.dispatchMouseEvent', { type, x: b.x + b.w / 2, y: b.y + b.h / 2, button: 'left', clickCount: c }, s);
    };
    const shot = async (s: string, name: string) => {
      if (!process.env.M6_SCREENSHOT) return;
      await cdp.send('Page.bringToFront', {}, s); // 背景分頁不會畫出畫面，截圖會一直等
      const r = (await cdp.send(
        'Page.captureScreenshot',
        { format: 'png', clip: { x: 0, y: 0, width: 440, height: 520, scale: 2 } },
        s,
      )) as {
        data: string;
      };
      writeFileSync(join(process.env.M6_SCREENSHOT, `${name}.png`), Buffer.from(r.data, 'base64'));
    };

    // ---- 準備：以 popup.html 分頁當驅動，追蹤 3 件 ----
    const driver = await openTab(`${EXT}/popup.html`);
    if (!(await waitFor(driver, `!!document.querySelector('input')`, 15_000))) throw new Error('popup did not load');
    const send = (msg: unknown) => evaluate(cdp, driver, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`);
    const local = () => evaluate(cdp, driver, `chrome.storage.local.get(null)`) as Promise<Record<string, unknown>>;
    const itemsOf = (all: Record<string, unknown>) => (all.items ?? []) as { id: string; source: string; title: string }[];
    const dbRows = () =>
      evaluate(
        cdp,
        driver,
        `new Promise((res, rej) => { const r = indexedDB.open('dl-assistant'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const t = db.transaction(['history', 'priceLog']); const h = t.objectStore('history').getAll(); const p = t.objectStore('priceLog').getAll(); t.oncomplete = () => { db.close(); res({ history: h.result.map((x) => x.id).sort(), priceLog: p.result.map((x) => x.id).sort() }); }; }; })`,
      ) as Promise<{ history: string[]; priceLog: string[] }>;
    for (const id of TRACKED) await send({ type: 'track', id, from: 'manual' });
    await poll(async () => ((await dbRows()).history.length === TRACKED.length ? true : undefined), 40_000, 'history of tracked works');
    await sleep(500); // 佇列收尾
    requests = [];

    // ---- 1. 開 10 個作品頁：都有徽章，沒有任何請求 ----
    const all = [...TRACKED, ...UNTRACKED];
    const tabs = new Map<string, string>();
    for (const id of all) tabs.set(id, await openTab(workUrl(id)));
    const badges = new Map<string, Badge | undefined>();
    for (const id of all) badges.set(id, await waitBadge(tabs.get(id)!));
    await sleep(2000); // 有遲到的請求的話，這時也該出現了
    record(
      '開啟 10 個作品頁（3 件已追蹤、7 件未追蹤）都有徽章，除了優惠券同步（最多一次，F14）沒有發出任何請求（§9 M6 完成標準）',
      [...badges.values()].every(Boolean) && requests.length === 0 && couponRequests <= 1,
      `徽章=${[...badges.values()].filter(Boolean).length}/10；請求=${requests.join(', ') || 0}；優惠券 ${couponRequests} 次`,
    );
    const first = badges.get(TRACKED[0]!);
    const other = badges.get(UNTRACKED[0]!);
    record(
      '已追蹤：顯示「追蹤中」、史低與期間、來源與「資料來源：DL_Assistant」（F8）',
      TRACKED.every((id) => {
        const t = badges.get(id)?.text ?? '';
        return t.includes('追蹤中') && t.includes('史低 ¥990') && t.includes('DLWatcher（取得於') && t.includes('資料來源：DL_Assistant');
      }),
      first?.text,
    );
    record(
      '未追蹤：只有「查史低」按鈕，沒有任何價格（F8）',
      UNTRACKED.every((id) => badges.get(id)?.text === '查史低資料來源：DL_Assistant'),
      other?.text,
    );
    await shot(tabs.get(TRACKED[0]!)!, 'badge-tracked');
    await shot(tabs.get(UNTRACKED[0]!)!, 'badge-untracked');

    const sizes: string[] = [];
    const clipped: string[] = [];
    for (const id of all) {
      const b = badges.get(id);
      if (!b) continue;
      const h = await box(tabs.get(id)!, b.host);
      const f = await box(tabs.get(id)!, b.frame);
      sizes.push(`${h.w}x${h.h}/${f.w}x${f.h}`);
      if (!(await callOn(tabs.get(id)!, b.frame, 'function () { return this.scrollHeight <= this.clientHeight; }'))) clipped.push(id);
    }
    record('有沒有追蹤，外框大小都一樣（§3.2.5）', sizes.length === 10 && new Set(sizes).size === 1, [...new Set(sizes)].join(' '));
    record('側欄寬度 186px 時徽章的內容沒有被外框切掉', clipped.length === 0, clipped.join(', ') || 'none');

    // ---- 2. 頁面看不到什麼、不能做什麼 ----
    const u1 = tabs.get(UNTRACKED[0]!)!;
    const seen = (await evaluate(
      cdp,
      u1,
      `(() => { const h = ${HOST}; return { tag: h.tagName, attrs: h.attributes.length, shadow: h.shadowRoot, html: h.outerHTML }; })()`,
    )) as { tag: string; attrs: number; shadow: unknown; html: string };
    record(
      '頁面腳本只看得到一個沒有屬性的 <span>，讀不到 shadow root（§3.2.5）',
      seen.shadow === null && seen.attrs === 0 && seen.html === '<span></span>',
      JSON.stringify(seen),
    );
    // 即使拿得到按鈕，偽造的點擊也沒有作用
    await callOn(
      u1,
      other!.buttons[0]!.node,
      `function () { this.click(); this.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })); }`,
    );
    await evaluate(cdp, u1, `${HOST}.click(); true`);
    await sleep(800);
    record(
      '偽造的點擊（isTrusted: false）不會查詢（§3.2.4）',
      requests.length === 0 && (await waitBadge(u1))?.text === '查史低資料來源：DL_Assistant',
      `請求=${requests.length}`,
    );

    // ---- 3. 使用者點「查史低」：頁面先用 pushState 換成別的作品，查的仍是原本的 ----
    const before = await local();
    const dbBefore = await dbRows();
    await evaluate(cdp, u1, `history.pushState({}, '', '/home/work/=/product_id/${TRACKED[0]!}.html'); true`);
    await clickNode(u1, other!.buttons[0]!.node);
    const found = await waitBadge(u1, (b) => b.text.includes('史低 ¥'), 20_000);
    record(
      '未追蹤的作品按「查史低」顯示史低、期間、最近特價與走勢小圖（F12）',
      !!found && found.text.includes('史低 ¥990') && found.text.includes('最近特價') && found.hasChart,
      found?.text.slice(0, 160),
    );
    record(
      '查詢只送一次商品 API 與一次 DLWatcher，而且 pushState 之後查的仍是文件載入時的作品（§3.2.5）',
      requests.length === 2 &&
        requests.includes('www.dlsite.com/maniax/product/info/ajax') &&
        requests.includes(`dlwatcher.com/product/${UNTRACKED[0]!}.json`),
      requests.join(', '),
    );
    record(
      '查完之後焦點還在原來的按鈕上，史低寫在 role="status" 的區塊（鍵盤與螢幕閱讀器，v0.20）',
      (await focused(u1, other!.buttons[0]!.node)) === true && statusText(found).includes('史低 ¥990'),
      statusText(found),
    );
    await sleep(500);
    const after = await local();
    const dbAfter = await dbRows();
    const same = (k: string) => JSON.stringify(before[k]) === JSON.stringify(after[k]);
    record(
      '查詢後追蹤清單沒有多出東西，快照、規則狀態、priceLog、history 也都沒有變（§9 M6 完成標準、§3.5）',
      ['items', 'snapshots', 'ruleState', 'notified', 'recentNotifications', 'dailyAutoAdd'].every(same) &&
        JSON.stringify(dbBefore) === JSON.stringify(dbAfter),
      `items=${itemsOf(after)
        .map((i) => i.id)
        .join(',')}；priceLog=${dbAfter.priceLog.length}；history=${dbAfter.history.length}`,
    );
    await shot(u1, 'badge-result');

    // ---- 4. 「看完整資料」→ lookup.html，「加入追蹤」→ 轉存查詢結果 ----
    const more = found?.buttons.find((b) => b.text === '看完整資料');
    if (more) await clickNode(u1, more.node);
    const lookupUrl = `${EXT}/lookup.html?id=${UNTRACKED[0]!}`;
    const lookupTarget = await findTarget(lookupUrl);
    record(
      '「看完整資料」開啟 lookup.html?id=<這一頁的作品>（openPage）',
      lookupTarget !== undefined,
      lookupTarget ? lookupUrl : '沒有開啟',
    );
    if (lookupTarget) {
      const s = await attach(lookupTarget);
      const ok = await waitFor(s, `!!document.querySelector('[data-testid="lookup-result"]')`);
      const text = String(await evaluate(cdp, s, `document.body.innerText`));
      const api = requests.filter((r) => !r.startsWith('img.dlsite.jp'));
      record(
        'lookup.html 的視窗打開就顯示結果，24 小時內用快取、不再發請求（§3.5）',
        ok === true && text.includes('史低') && text.includes('¥990') && api.length === 2,
        `API 請求共 ${api.length} 次`,
      );
      await closeTab(s);
    }
    requests = [];
    const add = (await waitBadge(u1))?.buttons.find((b) => b.text === '加入追蹤');
    if (add) await clickNode(u1, add.node);
    const added = await waitBadge(u1, (b) => b.text.includes('追蹤中') && !b.buttons.some((x) => x.text === '加入追蹤'));
    const keptFocus = add ? await focused(u1, add.node) : false;
    await sleep(1500);
    const tracked = itemsOf(await local()).find((i) => i.id === UNTRACKED[0]);
    const dbAdded = await dbRows();
    record(
      '按「加入追蹤」：記成從作品頁加入，直接轉存查詢結果（名稱、快照、priceLog、history），不再發請求（§3.6）',
      !!added &&
        tracked?.source === 'page' &&
        tracked.title !== '' &&
        dbAdded.history.includes(UNTRACKED[0]!) &&
        dbAdded.priceLog.includes(UNTRACKED[0]!) &&
        requests.length === 0 &&
        keptFocus === true,
      `${JSON.stringify({ source: tracked?.source, title: tracked?.title?.slice(0, 12) })}；請求=${requests.join(', ') || 0}；焦點還在=${String(keptFocus)}`,
    );

    // ---- 5. 點已追蹤的徽章 → 儀表板 ----
    const t1 = tabs.get(TRACKED[0]!)!;
    await clickNode(t1, first!.buttons[0]!.node);
    const dash = await findTarget(`${EXT}/dashboard.html`);
    if (dash) await cdp.send('Target.closeTarget', { targetId: dash });
    record('點已追蹤的徽章開啟儀表板（openPage）', dash !== undefined);

    // ---- 6. 頁面重新渲染 → 補回徽章；刻意一直移除 → 不和它搶 ----
    const t2 = tabs.get(TRACKED[1]!)!;
    await evaluate(
      cdp,
      t2,
      `(() => { const s = document.getElementById('side'); s.innerHTML = '<div class="c-purchaseBox__main" style="height:60px">new</div>'; return true; })()`,
    );
    const back = await waitBadge(t2);
    record('頁面重新渲染價格區塊後徽章會補回來', !!back && back.text.includes('追蹤中') && (await readBadges(t2)).length === 1);
    const fights = (await evaluate(
      cdp,
      t2,
      `(async () => { let n = 0; for (let i = 0; i < 60; i++) { const h = ${HOST}; if (h) { n++; h.remove(); } await new Promise((r) => setTimeout(r, 20)); } return n; })()`,
    )) as number;
    record('頁面一直移除徽章時最多補回 10 次就停手', fights > 1 && fights <= 11, `補回 ${fights} 次`);

    // ---- 6b. 頁面比徽章晚完成 hydration：購買按鈕不能被徽章蓋住（v0.39）----
    for (const kind of ['pc', 'touch']) {
      const h = await openTab(`${workUrl(UNTRACKED[6]!)}?hydrate=${kind}`);
      const early = await waitBadge(h);
      const earlyFirst = (await evaluate(cdp, h, `window.__hydrated !== true`)) as boolean;
      await waitFor(h, `window.__hydrated === true`);
      const late = await waitBadge(h);
      const rect = (sel: string) =>
        evaluate(
          cdp,
          h,
          `(() => { const e = document.querySelector('${sel}'); if (!e) return null; const r = e.getBoundingClientRect(); return { y: r.y, h: r.height }; })()`,
        ) as Promise<{
          y: number;
          h: number;
        } | null>;
      const cart = await rect('.btn_cart');
      const price = await rect('.c-purchaseBox__priceInfo');
      const sub = kind === 'touch' ? await rect('.btn_sub') : cart;
      const b = late ? await box(h, late.frame) : undefined;
      const placed =
        !!b && !!cart && !!price && b.y >= price.y + price.h && (kind === 'pc' ? b.y + b.h <= cart.y : b.y >= cart.y + cart.h && b.w > 300);
      record(
        `${kind === 'pc' ? '電腦版' : '手機版'}：hydration 比徽章晚時，購買按鈕看得見、徽章還在，位置在${kind === 'pc' ? '價格與按鈕之間' : '按鈕下方'}（§3.2.5）`,
        !!early && earlyFirst && !!cart?.h && !!sub?.h && placed && (await readBadges(h)).length === 1,
        JSON.stringify({ earlyFirst, price, cart, sub, badge: b }),
      );
      await shot(h, `hydrate-${kind}`);
      await closeTab(h);
    }

    // ---- 7. 沒有價格區塊的預告頁 ----
    const announce = await openTab(workUrl(UNTRACKED[1]!, 'home', 'announce'));
    await sleep(1500);
    record('發售預告頁（沒有價格區塊）不顯示徽章', (await readBadges(announce)).length === 0);

    // ---- 8. 頁面有嚴格的 CSP 時樣式仍然有效（§10.3）----
    const strict = await openTab(workUrl(UNTRACKED[2]!, 'books'));
    const strictBadge = await waitBadge(strict);
    const strictBox = strictBadge ? await box(strict, strictBadge.frame) : undefined;
    const usual = await box(tabs.get(UNTRACKED[3]!)!, badges.get(UNTRACKED[3]!)!.frame);
    const cspWorks = (await evaluate(
      cdp,
      strict,
      `(() => { const st = document.createElement('style'); st.textContent = '#cart{height:123px}'; document.head.append(st); return document.getElementById('cart').offsetHeight !== 123; })()`,
    )) as boolean;
    record(
      "頁面的 CSP 是 style-src 'self' 時，頁面自己的 <style> 被擋、content script 放進 shadow root 的 <style> 仍有效（§10.3）",
      cspWorks && strictBox?.h === usual.h,
      `頁面的樣式被擋=${cspWorks}；外框高 ${strictBox?.h}（一般頁面 ${usual.h}）`,
    );

    // ---- 9. badgeInfo 的回覆時間（§10.3）：load 之後多久出現徽章 ----
    const lag = async (s: string) => {
      await waitBadge(s);
      const t = (await evaluate(cdp, s, `__t`)) as { load: number; badge?: number };
      return t.badge === undefined ? NaN : Math.round(t.badge - t.load);
    };
    const warm: number[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await openTab(workUrl(TRACKED[i % 3]!));
      warm.push(await lag(s));
      await closeTab(s);
    }
    await cdp.send('ServiceWorker.enable', {}, driver).catch(() => undefined);
    const cold: number[] = [];
    let stopped = 0;
    const workerRunning = async () => {
      const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { type: string; url: string }[] };
      return targetInfos.some((t) => t.type === 'service_worker' && t.url.startsWith(EXT));
    };
    for (let i = 0; i < 3; i++) {
      await cdp.send('ServiceWorker.stopAllWorkers', {}, driver);
      // 確認真的停了，不然量到的是「執行中」的時間
      await poll(async () => ((await workerRunning()) ? undefined : true), 10_000, 'service worker to stop').then(() => stopped++);
      const s = await openTab(workUrl(TRACKED[i]!));
      cold.push(await lag(s));
      await closeTab(s);
    }
    record(
      'service worker 停止時徽章仍會出現（badgeInfo 冷啟動，§10.3）',
      stopped === 3 && [...warm, ...cold].every((n) => Number.isFinite(n) && n < 5000),
      `確認停止 ${stopped}/3 次；load 之後：執行中 ${warm.join('、')} ms；冷啟動 ${cold.join('、')} ms`,
    );

    // ---- 10. lookup.html 的參數檢查 ----
    requests = [];
    const bad: string[] = [];
    for (const q of ['', '?id=RJ1', `?id=${UNTRACKED[4]!}&id=${UNTRACKED[5]!}`, '?id=javascript:alert(1)']) {
      const s = await openTab(`${EXT}/lookup.html${q}`);
      if (!(await waitFor(s, `document.querySelector('[role="alert"]')?.textContent.includes('作品編號不正確') === true`))) bad.push(q);
      await closeTab(s);
    }
    record(
      'lookup.html 沒有編號、編號不合法或重複時顯示錯誤、不查詢（§7.1）',
      bad.length === 0 && requests.length === 0,
      bad.join(' ') || 'none',
    );
    const lp = await openTab(`${EXT}/lookup.html?id=${UNTRACKED[4]!}`);
    const lpOk = await waitFor(lp, `!!document.querySelector('[data-testid="lookup-spark"]')`, 20_000);
    const lpItems = itemsOf(await local()).some((i) => i.id === UNTRACKED[4]);
    await shot(lp, 'lookup');
    await evaluate(cdp, lp, `[...document.querySelectorAll('button')].find((b) => b.textContent === '加入追蹤')?.click(); true`);
    const lpTracked = await waitFor(lp, `!!document.querySelector('[data-testid="lookup-tracked"]')`);
    record(
      'lookup.html 查得到未追蹤的作品（背景接受它的訊息）、不加入追蹤；按「加入追蹤」才加入（F13）',
      lpOk === true && !lpItems && lpTracked === true,
      `結果=${lpOk}；查詢後已追蹤=${lpItems}；按下後=${lpTracked}`,
    );
    await closeTab(lp);

    // ---- 10b. 連點「查史低」：第二下不能變成按下查完之後的「看完整資料」----
    const u2 = tabs.get(UNTRACKED[1]!)!;
    const u2Main = (await waitBadge(u2))!.buttons[0]!.node;
    await clickNode(u2, u2Main, 2);
    const twice = await waitBadge(u2, (b) => b.text.includes('史低 ¥'), 20_000);
    await sleep(500);
    const popups = ((await cdp.send('Target.getTargets')) as { targetInfos: { url: string }[] }).targetInfos.filter((t) =>
      t.url.startsWith(`${EXT}/lookup.html`),
    );
    record(
      '連點「查史低」只查詢，不會順便開啟「看完整資料」的視窗，焦點也還在',
      !!twice && popups.length === 0 && (await focused(u2, u2Main)) === true,
      `結果=${!!twice}；視窗=${popups.length}`,
    );

    // ---- 11. popup 的「查詢這個作品」：作品頁是作用中的分頁，popup.html 開在同一個視窗的背景分頁 ----
    requests = [];
    const u6 = tabs.get(UNTRACKED[5]!)!;
    await cdp.send('Page.bringToFront', {}, u6);
    const pop = await openTab(`${EXT}/popup.html`, true);
    const offered = await waitFor(
      pop,
      `document.querySelector('[data-testid="active-work"]')?.textContent.includes('${UNTRACKED[5]!}') === true`,
    );
    const quiet = requests.filter((r) => !r.startsWith('img.')).length;
    await evaluate(cdp, pop, `[...document.querySelectorAll('button')].find((b) => b.textContent === '查詢這個作品')?.click(); true`);
    const popOk = await waitFor(pop, `!!document.querySelector('[data-testid="lookup-result"]')`, 20_000);
    record(
      'popup 對未追蹤的作品頁提供「查詢這個作品」，按了才查，不加入追蹤（F12）',
      offered === true && quiet === 0 && popOk === true && !itemsOf(await local()).some((i) => i.id === UNTRACKED[5]),
      `提供=${offered}；按之前的請求=${quiet}；結果=${popOk}`,
    );
    await closeTab(pop);

    // ---- 11b. 查過史低再按 DLsite 的「加入購物車」：直接用查詢結果，史低不會不見（§3.6）----
    requests = [];
    const { root: u6Root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, u6)) as unknown as { root: DomNode };
    let cartButton: DomNode | undefined;
    walk(u6Root, (n) => {
      if (n.nodeName === 'BUTTON' && (n.attributes ?? []).includes('btn_cart')) cartButton = n;
    });
    if (cartButton) await clickNode(u6, cartButton);
    const carted = await poll(async () => itemsOf(await local()).find((i) => i.id === UNTRACKED[5]), 10_000, 'cart click').catch(
      () => undefined,
    );
    await sleep(1500);
    const cartDb = await dbRows();
    const cartApi = requests.filter((r) => !r.startsWith('img.'));
    record(
      '查過史低再按 DLsite 的「加入購物車」：轉存查詢結果，史低還在，也不再發請求（§3.6，v0.20）',
      carted?.source === 'cart' &&
        cartDb.history.includes(UNTRACKED[5]!) &&
        cartDb.priceLog.includes(UNTRACKED[5]!) &&
        cartApi.length === 0,
      `來源=${carted?.source}；history=${cartDb.history.includes(UNTRACKED[5]!)}；請求=${cartApi.join(', ') || 0}`,
    );

    // ---- 11c. 擴充功能頁面的 lookup 每分鐘最多 30 次（用已追蹤的作品，不會發請求）----
    const burst = (await evaluate(
      cdp,
      driver,
      `(async () => { const out = []; for (let i = 0; i < 31; i++) out.push(await chrome.runtime.sendMessage({ type: 'lookup', id: '${TRACKED[0]!}' })); return out.map((r) => r.ok ? 'ok' : r.reason); })()`,
    )) as string[];
    record(
      '擴充功能頁面的 lookup 超過每分鐘 30 次時回覆 rateLimited（§3.2.4）',
      burst[0] === 'ok' && burst.at(-1) === 'rateLimited',
      `31 次裡成功 ${burst.filter((x) => x === 'ok').length} 次`,
    );

    // ---- 12. 關閉徽章 ----
    await send({ type: 'setSettings', partial: { showBadge: false } });
    const off: number[] = [];
    for (const id of [TRACKED[0]!, UNTRACKED[6]!]) {
      const s = await openTab(workUrl(id));
      await sleep(1500);
      off.push((await readBadges(s)).length);
      off.push((await evaluate(cdp, s, `document.getElementById('side').children.length`)) as number);
    }
    record('設定關閉徽章後，作品頁不會出現任何元素（Settings.showBadge）', JSON.stringify(off) === '[0,2,0,2]', JSON.stringify(off));

    // ---- 13. 右鍵選單：選單已註冊；targetUrlPatterns 用同一種 match pattern 間接確認（§10.3）----
    const swNow = await attachServiceWorker(cdp, EXT, { onAttach: intercept }).catch(() => sw);
    const menu = await evaluate(
      cdp,
      swNow,
      `new Promise((res) => chrome.contextMenus.update('lookup', {}, () => res(chrome.runtime.lastError?.message ?? 'ok')))`,
    );
    const matched = (await evaluate(
      cdp,
      swNow,
      `chrome.tabs.query({ url: 'https://www.dlsite.com/*/work/=/product_id/*' }).then((t) => t.map((x) => x.url))`,
    )) as string[];
    record(
      '右鍵選單已註冊；同樣的 match pattern 用 tabs.query 比對得到含 /=/ 的作品網址、不含預告頁（§10.3，間接確認）',
      menu === 'ok' && matched.length >= 10 && matched.every((x) => x.includes('/work/=/product_id/')),
      `contextMenus.update=${String(menu)}；比對到 ${matched.length} 個分頁`,
    );

    // ---- 14. 擴充功能重新載入（更新）後，舊分頁的徽章請使用者重新整理頁面 ----
    const stale = [tabs.get(TRACKED[2]!)!, tabs.get(UNTRACKED[3]!)!];
    await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    await sleep(1000);
    const told: string[] = [];
    for (const s of stale) {
      const b = await waitBadge(s);
      if (b) await clickNode(s, b.buttons[0]!.node);
      told.push(statusText(await waitBadge(s, (x) => statusText(x).includes('重新整理'), 5000)));
    }
    await shot(stale[1]!, 'badge-stale');
    record(
      '擴充功能更新後，舊分頁的徽章（已追蹤、未追蹤）按下去會請使用者重新整理頁面（v0.20）',
      told.every((t) => t.includes('請重新整理這個頁面')),
      told.join('｜') || '沒有提示',
    );

    record(
      '沒有預期外的對外請求；未登入時優惠券最多請求一次（F14）',
      unexpected.length === 0 && couponRequests <= 1,
      `${unexpected.slice(0, 3).join(' | ') || 'none'}；優惠券 ${couponRequests} 次`,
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
