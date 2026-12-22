// F8 作品頁徽章、F12「查史低」（§3.2.5、§3.5）。
// 徽章只顯示 background 回覆的本機資料，不發任何請求；使用者真的點「查史低」（isTrusted）時才送 lookup。
// 注入的 UI 在 closed shadow root 裡，不放任何網址；頁面 DOM 裡只放公開資訊。
import { BADGE_STYLE } from '../lib/badge-style';
import { localDate } from '../lib/dates';
import type { BadgeInfoReply, BadgeLowest, ContentMessage, LookupReply } from '../lib/messages';
import { PRICE_BLOCK_SELECTOR } from '../lib/selectors';
import { HISTORY_NOTE_TEXT, LOST_CONNECTION_TEXT, lookupErrorText, lowestSourceText, period, yen } from './badge-text';
import { domReady, pageLoaded, waitForElement } from './dom';
import { SPARK_HEIGHT, SPARK_WIDTH, sparkPath } from './spark';

type Send = (msg: ContentMessage) => Promise<unknown>;
type LookupOk = Extract<LookupReply, { ok: true }>;
type ShownInfo = Exclude<BadgeInfoReply, { hidden: true }>;

/** 價格區塊最多等多久才出現。發售預告頁沒有價格區塊，不顯示徽章。 */
const PRICE_BLOCK_WAIT_MS = 10_000;
/** DLsite 是 Vue（Nuxt）頁面：hydration 之前插入的元素會被當成不一致而移除，所以等 load 才插入，最多等這麼久。 */
const LOAD_WAIT_MS = 5000;
/** 頁面重新渲染把徽章移除時補回去的次數上限（頁面腳本刻意一直移除時不和它搶）。 */
const MAX_REATTACH = 10;
const MAX_SALES_SHOWN = 3;

// ---- background 的回覆 ----

/** background 的回覆是不是 badgeInfo 的資料（被拒絕時是 { ok: false }、失去連線時是 undefined：都不顯示徽章）。 */
export function readBadgeInfo(reply: unknown): ShownInfo | undefined {
  if (typeof reply !== 'object' || reply === null || !('tracked' in reply)) return undefined;
  return reply as ShownInfo;
}

const readOk = (reply: unknown): boolean => typeof reply === 'object' && reply !== null && 'ok' in reply && reply.ok === true;
const readReason = (reply: unknown): string | undefined =>
  typeof reply === 'object' && reply !== null && 'reason' in reply && typeof reply.reason === 'string' ? reply.reason : undefined;

// ---- 元素 ----

function div(className: string, ...children: (Node | string)[]): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.append(...children);
  return el;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/** 內容改變時螢幕閱讀器會念出來的區塊；要先放進頁面，之後才改內容。 */
function statusArea(): HTMLDivElement {
  const el = div('');
  el.setAttribute('role', 'status');
  return el;
}

/**
 * 用 aria-disabled 而不是 disabled：停用中的按鈕會失去鍵盤焦點，而 content script 不能呼叫 .focus()（§3.2.5）。
 * 點擊時由呼叫端自己檢查。
 */
const setBusy = (el: HTMLButtonElement, busy: boolean) => el.setAttribute('aria-disabled', String(busy));

/**
 * 按鈕：只處理使用者真的點擊（isTrusted，§3.2.4）。連點的第二下不算（detail > 1）：
 * 同一個按鈕查完會換成別的用途，連點「查史低」不能變成按下「看完整資料」。鍵盤觸發的 detail 是 0。
 */
function button(className: string, content: (Node | string)[], onTrustedClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.append(...content);
  el.addEventListener('click', (e) => {
    if (e.isTrusted && e.detail <= 1) onTrustedClick();
  });
  return el;
}

const credit = () => div('credit', '資料來源：DL_Assistant');

function chart(path: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '價格走勢');
  svg.setAttribute('class', 'chart');
  const line = document.createElementNS(NS, 'path');
  line.setAttribute('class', 'line');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}

// ---- 徽章 ----

/** 徽章的內容。外框是固定大小；使用者按了按鈕、內容變多之後才依內容長高（open）。 */
function createBadge(id: string, info: ShownInfo, send: Send): HTMLDivElement {
  return info.tracked ? trackedBadge(info.paused, info.lowest, send) : untrackedBadge(id, send);
}

function trackedBadge(paused: boolean, lowest: BadgeLowest | undefined, send: Send): HTMLDivElement {
  const chip = span(paused ? 'chip paused' : 'chip', paused ? '已暫停追蹤' : '追蹤中');
  const body: Node[] = lowest
    ? [div('row', chip, span('price', `史低 ${yen(lowest.price)}`)), div('sub', period(lowest)), div('sub', lowestSourceText(lowest))]
    : [div('row', chip), div('sub', '還沒有史低資料')];
  const status = statusArea();
  const card = button('card', [...body, credit()], () => {
    void send({ type: 'openPage', page: 'dashboard' }).then((reply) => {
      if (reply !== undefined) return;
      frame.className = 'frame open';
      status.replaceChildren(div('sub error', LOST_CONNECTION_TEXT));
    });
  });
  card.title = '開啟 DL_Assistant 儀表板';
  const frame = div('frame', card, status);
  return frame;
}

/**
 * 「查史低」→ 結果。主要按鈕從頭到尾是同一個元素，只換文字與用途（查史低 → 再查一次／看完整資料）：
 * 換掉元素的話鍵盤焦點會消失，而 content script 不能呼叫 .focus()（§3.2.5）。
 */
function untrackedBadge(id: string, send: Send): HTMLDivElement {
  const status = statusArea();
  // 「查詢中…」放在按鈕下面：放上面會把按鈕往下推，連點的第二下就點到按鈕外面、焦點消失（M6 實測）
  const progress = statusArea();
  const details = div('');
  const trackBox = div('');
  let onMain: () => void = () => void runLookup();
  let busy = false;
  const main = button('action main', ['查史低'], () => {
    if (!busy) onMain();
  });
  const frame = div('frame', status, details, trackBox, main, progress, credit());

  async function runLookup() {
    busy = true;
    setBusy(main, true);
    status.replaceChildren();
    progress.replaceChildren(div('sub', '查詢中…'));
    const reply = await send({ type: 'lookup', id });
    busy = false;
    progress.replaceChildren();
    setBusy(main, false);
    frame.className = 'frame open';
    if (readOk(reply)) {
      showResult(reply as LookupOk);
      return;
    }
    status.replaceChildren(div('sub error', reply === undefined ? LOST_CONNECTION_TEXT : lookupErrorText(readReason(reply))));
    main.textContent = '再查一次';
  }

  function showResult(r: LookupOk) {
    const h = r.history;
    // 會被念出來的只有重點：史低與期間（或沒有資料的原因）
    if (h?.lowest) {
      status.replaceChildren(div('row', span('price', `史低 ${yen(h.lowest.price)}`)), div('sub', period(h.lowest)));
      if (h.divergent) status.append(div('sub error', 'DLWatcher 資料與自己的紀錄差異很大'));
    } else {
      status.replaceChildren(div('sub', h ? 'DLWatcher 沒有史低資料' : HISTORY_NOTE_TEXT[r.historyNote ?? 'failed']));
    }
    const out: Node[] = [];
    if (h) {
      if (h.sales.length > 0) out.push(div('title', '最近特價'));
      for (const s of h.sales.slice(0, MAX_SALES_SHOWN)) out.push(div('sub', `${yen(s.price)}（${s.rate}% OFF）${period(s)}`));
      const path = sparkPath(h);
      if (path) out.push(chart(path));
      out.push(div('sub', `DLWatcher（取得於 ${localDate(h.fetchedAt)}）`));
    }
    details.replaceChildren(...out);
    trackBox.replaceChildren(...trackControl());
    main.className = 'action';
    main.textContent = '看完整資料';
    onMain = () => {
      void send({ type: 'openPage', page: 'lookup', id }).then((reply) => {
        if (reply === undefined) status.replaceChildren(div('sub error', LOST_CONNECTION_TEXT));
      });
    };
  }

  /** 「加入追蹤」：同一份文件只接受一次（§3.2.4），按過就不能再按；按鈕留著，焦點才不會消失。 */
  function trackControl(): Node[] {
    const result = statusArea();
    let used = false;
    const btn = button('action main', ['加入追蹤'], () => {
      if (used) return;
      used = true;
      setBusy(btn, true);
      void send({ type: 'track', id }).then((reply) => {
        if (readOk(reply)) {
          btn.textContent = '追蹤中';
          result.replaceChildren(div('sub', '已加入追蹤'));
        } else {
          result.replaceChildren(div('sub error', reply === undefined ? LOST_CONNECTION_TEXT : '沒有加入，請從擴充功能的 popup 加入'));
        }
      });
    });
    return [btn, result];
  }

  return frame;
}

/** 插在價格區塊後面。頁面的價格區塊不在 body 裡（被改寫）時不插入。 */
function attach(host: HTMLElement): boolean {
  const block = document.querySelector(PRICE_BLOCK_SELECTOR);
  if (!block?.parentElement || block === document.body || !document.body.contains(block)) return false;
  block.after(host);
  return true;
}

/** `id` 由入口檔在文件載入時決定一次，不跟著 history.pushState 改變（§3.2.5）。 */
export async function startBadge(id: string, send: Send): Promise<void> {
  // 先問 background：設定關閉徽章時頁面上完全不出現任何元素
  const info = readBadgeInfo(await send({ type: 'badgeInfo', id }));
  if (!info) return;
  await domReady();
  await pageLoaded(LOAD_WAIT_MS);
  if (!(await waitForElement(PRICE_BLOCK_SELECTOR, PRICE_BLOCK_WAIT_MS))) return;

  // 宿主元素不加任何 id 或 class（§3.2.5）
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = BADGE_STYLE;
  root.append(style, createBadge(id, info, send));
  attach(host);

  // 頁面重新渲染時價格區塊會被換掉，徽章跟著消失：補回去
  let left = MAX_REATTACH;
  const observer = new MutationObserver(() => {
    if (host.isConnected || !attach(host)) return;
    if (--left <= 0) observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}
