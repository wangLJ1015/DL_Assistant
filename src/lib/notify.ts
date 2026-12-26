// §6.2 通知內容與點擊（background 專用）。文字的組成是純函式，單元測試直接呼叫。
import { browser } from 'wxt/browser';
import { couponUsageParts, couponUsageText } from './coupons/status';
import { localMonthDayTime } from './dates';
import { buildWorkUrl } from './ids';
import type { Coupon, ExchangeRate, NoticeKind, PriceSnapshot, RecentNotification, WorkRule } from './models';
import { formatTwd, formatYen, moneyText, toTwd } from './money';
import { extPageUrl, openTab } from './nav';
import { readItems, readRecentNotifications } from './storage';

export const NOTICE_LABELS: Record<NoticeKind, string> = {
  sale: '特價',
  target: '低於目標價',
  lowest: '史低',
  ending: '即將截止',
  couponExpiring: '優惠券即將到期',
  dlwatcherPaused: 'DLWatcher 已暫停',
};

/** 多件合併時的摘要（「3 個追蹤作品正在特價」）：每件都符合的規則，依這個順序選。 */
const SUMMARY_PHRASES: [WorkRule, string][] = [
  ['sale', '正在特價'],
  ['lowest', '來到史低'],
  ['target', '低於目標價'],
  ['ending', '的特價即將截止'],
];

/** 標題列出規則的順序。 */
const WORK_RULE_ORDER: WorkRule[] = ['sale', 'lowest', 'target', 'ending'];

const TITLE_MAX_CHARS = 60;
const LISTED_WORKS = 3;

/**
 * §6.2：作品名稱、券名放進通知前的清理。控制字元與 U+2028／U+2029 換成空白，刪掉格式字元（U+202E、零寬字元），
 * 合併連續空白，再以字元（不是 UTF-16 單位）截斷到 60 個字。
 */
export function sanitizeForNotification(s: string): string {
  const cleaned = s
    .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, TITLE_MAX_CHARS).join('');
}

export interface NoticeWork {
  id: string;
  title: string;
  snapshot: PriceSnapshot;
  rules: WorkRule[];
  /** 史低基準（§6.1 第 4 步）；沒有時不顯示「和史低差多少」。 */
  lowestBaseline: number | undefined;
}

export interface NoticeContent {
  title: string;
  message: string;
  rules: NoticeKind[];
}

function lowestLine(price: number, baseline: number | undefined, rate: ExchangeRate | undefined): string | undefined {
  if (baseline === undefined) return undefined;
  if (price < baseline) return `比史低再低 ${moneyText(baseline - price, rate)}`;
  if (price === baseline) return '和史低同價';
  return `比史低高 ${moneyText(price - baseline, rate)}`;
}

/** 「NT$202（¥990，原價 ¥1,980，50% OFF）」；還不知道匯率時是「¥990（原價 ¥1,980，50% OFF）」。 */
function priceLine(s: PriceSnapshot, rate: ExchangeRate | undefined): string {
  if (s.price >= s.officialPrice) return moneyText(s.price, rate);
  const off = s.discountRate > 0 ? `，${s.discountRate}% OFF` : '';
  const was = `原價 ${formatYen(s.officialPrice)}${off}`;
  return rate ? `${formatTwd(toTwd(s.price, rate))}（${formatYen(s.price)}，${was}）` : `${formatYen(s.price)}（${was}）`;
}

/**
 * §6.2：一批的候選合併成一則通知。標題固定是「DL_Assistant：」加規則名稱（作品名稱不放標題，避免冒充系統通知）。
 * 單一作品：作品名稱、現價／原價、折扣、和史低差多少、截止時間。多件：「N 個追蹤作品正在特價」加前幾件的名稱與價格。
 * `hideTitles`（設定「通知不顯示作品名稱」）：只顯示「N 個追蹤作品…」。
 * `rate`：金額以台幣為主、附日圓（F11）；還不知道匯率時只寫日圓。
 */
export function buildWorkNotice(works: readonly NoticeWork[], hideTitles: boolean, rate?: ExchangeRate): NoticeContent {
  const rules = WORK_RULE_ORDER.filter((r) => works.some((w) => w.rules.includes(r)));
  const title = `DL_Assistant：${rules.map((r) => NOTICE_LABELS[r]).join('、')}`;
  const phrase = SUMMARY_PHRASES.find(([r]) => works.every((w) => w.rules.includes(r)))?.[1] ?? '有新的優惠';
  const summary = `${works.length} 個追蹤作品${phrase}`;
  if (hideTitles) return { title, message: summary, rules };
  if (works.length === 1) {
    const w = works[0]!;
    const s = w.snapshot;
    const lines = [sanitizeForNotification(w.title) || w.id, priceLine(s, rate)];
    const low = lowestLine(s.price, w.lowestBaseline, rate);
    if (low) lines.push(low);
    if (s.discountEnd && s.isDiscount) lines.push(`截止 ${localMonthDayTime(s.discountEnd)}`);
    return { title, message: lines.join('\n'), rules };
  }
  const lines = [summary];
  for (const w of works.slice(0, LISTED_WORKS)) {
    lines.push(`・${sanitizeForNotification(w.title) || w.id} ${moneyText(w.snapshot.price, rate)}`);
  }
  if (works.length > LISTED_WORKS) lines.push(`…還有 ${works.length - LISTED_WORKS} 件`);
  return { title, message: lines.join('\n'), rules };
}

/** 券的折扣：「30% OFF」「¥400 折抵」；不認得的折扣方式是「折扣不明」。面額是券的使用條件，照 DLsite 寫日圓，不換算（F11）。 */
export function couponValueText(c: Pick<Coupon, 'kind' | 'value'>): string {
  if (c.kind === 'rate') return `${c.value}% OFF`;
  return c.kind === 'price' ? `${formatYen(c.value)} 折抵` : '折扣不明';
}

/** §6 `couponExpiring`：7 天內到期、用得到的券。`hideTitles` 時券名也不顯示。 */
export function buildCouponNotice(
  hits: readonly { coupon: Coupon; workCount: number; uncertain: boolean; reserved: boolean }[],
  hideTitles: boolean,
): NoticeContent {
  const rules: NoticeKind[] = ['couponExpiring'];
  const title = `DL_Assistant：${NOTICE_LABELS.couponExpiring}`;
  const summary = `${hits.length} 張優惠券 7 天內到期`;
  if (hideTitles) return { title, message: summary, rules };
  const nameOf = (c: Coupon) => sanitizeForNotification(c.name) || couponValueText(c);
  if (hits.length === 1) {
    const { coupon, workCount, uncertain, reserved } = hits[0]!;
    const lines = [
      nameOf(coupon),
      `${couponValueText(coupon)}，到期 ${localMonthDayTime(coupon.expiresAt)}`,
      uncertain ? `${workCount} 件追蹤作品可能適用（特價中能不能用不明，請看使用條件）` : `${workCount} 件追蹤作品適用`,
    ];
    const usage = couponUsageText(coupon);
    if (usage) lines.push(usage);
    if (reserved) lines.push('你設定為留著不用');
    return { title, message: lines.join('\n'), rules };
  }
  const lines = [summary];
  for (const { coupon, uncertain, reserved } of hits.slice(0, LISTED_WORKS)) {
    const notes = [...(reserved ? ['你設定為留著不用'] : []), ...(uncertain ? ['特價中能不能用不明'] : []), ...couponUsageParts(coupon)];
    lines.push(`・${nameOf(coupon)} ${localMonthDayTime(coupon.expiresAt)}${notes.length > 0 ? `（${notes.join('，')}）` : ''}`);
  }
  if (hits.length > LISTED_WORKS) lines.push(`…還有 ${hits.length - LISTED_WORKS} 張`);
  return { title, message: lines.join('\n'), rules };
}

export const DLWATCHER_PAUSED_NOTICE: NoticeContent = {
  title: `DL_Assistant：${NOTICE_LABELS.dlwatcherPaused}`,
  message: 'DLWatcher 似乎已停止服務，已改用自己的紀錄。要重新開啟，請到擴充功能的 popup 按「重新開啟」。',
  rules: ['dlwatcherPaused'],
};

export function newNotificationId(): string {
  return crypto.randomUUID();
}

/**
 * §6.2 儀表板 `?n=` 篩選：`searchParams.getAll('n')` 必須剛好一個、長度 1～64（≤ 64；空字串也擋掉），
 * 而且是 `recentNotifications` 裡存在的 ID，才回傳該通知；否則回 null（不篩選、不報錯）。
 */
export function resolveNotificationFilter(nValues: readonly string[], recent: readonly RecentNotification[]): RecentNotification | null {
  if (nValues.length !== 1) return null;
  const id = nValues[0]!;
  if (id.length === 0 || id.length > 64) return null;
  return recent.find((r) => r.notificationId === id) ?? null;
}

/** RecentNotification（§5.3）。text 是通知內文。 */
export function toRecent(
  notificationId: string,
  content: NoticeContent,
  ids: readonly string[],
  at: string,
  couponKeys?: readonly string[],
): RecentNotification {
  const r: RecentNotification = { notificationId, ids: [...ids], rules: [...content.rules], text: content.message.slice(0, 2000), at };
  if (couponKeys && couponKeys.length > 0) r.couponKeys = [...couponKeys];
  return r;
}

/**
 * 送出系統通知（§4.2：storage 與 IndexedDB 都寫完之後才呼叫）。圖示一律用擴充功能內建的（§6.2）。
 * 失敗（例如通知被關閉）只記錄，不影響查價；「最近的通知」照樣看得到。
 */
export async function showNotification(notificationId: string, content: NoticeContent): Promise<void> {
  try {
    await browser.notifications.create(notificationId, {
      type: 'basic',
      iconUrl: browser.runtime.getURL('/icon/128.png'),
      title: content.title,
      message: content.message,
      priority: 0,
    });
  } catch (e) {
    console.warn('[DL_Assistant] 系統通知送出失敗（最近的通知仍看得到）', e);
  }
}

/**
 * §6.2 點擊通知：單一作品開作品頁（buildWorkUrl）；多件合併開 `dashboard.html?n=<notificationId>`；
 * couponExpiring 開試算頁 `planner.html`（看得到券，也能直接算怎麼用）。DLWatcher 暫停等沒有對象的通知只關掉。網址都由這裡自己組，不用通知裡的任何文字。
 */
export async function handleNotificationClick(notificationId: string): Promise<void> {
  const recent = (await readRecentNotifications()).find((r) => r.notificationId === notificationId);
  await browser.notifications.clear(notificationId).catch(() => undefined);
  if (!recent) return;
  if (recent.couponKeys && recent.couponKeys.length > 0) {
    await openTab(extPageUrl('planner'));
  } else if (recent.ids.length === 1) {
    const id = recent.ids[0]!;
    const item = (await readItems()).get(id);
    await openTab(buildWorkUrl(item?.site, id));
  } else if (recent.ids.length > 1) {
    await openTab(extPageUrl('dashboard', { n: recent.notificationId }));
  }
}
