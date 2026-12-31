// F7、F15 合購活動（セット割，v0.42）：要不要顯示、文字、分組，以及下一個要讀的活動代號（§3.1）。純函式。
import { isoToMs, localMonthDayTime, msToIso } from './dates';
import type { BulkbuyCampaign, BulkbuyOffer, PriceSnapshot, TrackedItem } from './models';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type Campaigns = ReadonlyMap<string, BulkbuyCampaign>;

// ---- 顯示 ----

/** 一件作品目前要顯示的合購活動；`offer` 是 undefined 時只寫「有合購活動」。 */
export interface Bulkbuy {
  key: string;
  offer: BulkbuyOffer | undefined;
}

const isActive = (o: BulkbuyOffer, nowMs: number) => isoToMs(o.startsAt) <= nowMs && nowMs < isoToMs(o.endsAt);

/**
 * 這件作品要不要顯示合購活動。
 * - 查不到的作品、沒有代號的不顯示。
 * - 內容已知：只在活動期間顯示。還沒開始、已經結束（API 還回傳舊代號）的都不寫，也不變回「有合購活動」。
 * - 內容不明：寫「有合購活動」。暫停追蹤的不查價，代號可能是舊的，所以不寫。
 */
export function bulkbuyOf(snap: PriceSnapshot | undefined, paused: boolean, campaigns: Campaigns, nowMs: number): Bulkbuy | undefined {
  if (!snap?.available || snap.bulkbuyKey === undefined) return undefined;
  const offer = campaigns.get(snap.bulkbuyKey)?.offer;
  if (offer ? !isActive(offer, nowMs) : paused) return undefined;
  return { key: snap.bulkbuyKey, offer };
}

/** 下一次畫面要跟著改變的時間：最近的一個開始或結束。沒有就是 undefined。 */
export function nextBulkbuyChange(campaigns: Campaigns, nowMs: number): number | undefined {
  let next: number | undefined;
  for (const { offer } of campaigns.values()) {
    if (!offer) continue;
    for (const t of [isoToMs(offer.startsAt), isoToMs(offer.endsAt)]) if (t > nowMs && (next === undefined || t < next)) next = t;
  }
  return next;
}

/** 「4 部以上 70% OFF，1/7 12:59 截止」。結束時間不含在內，寫最後還有效的那一分鐘。 */
export const offerText = (o: BulkbuyOffer): string =>
  `${o.minItems} 部以上 ${o.discountRate}% OFF，${localMonthDayTime(msToIso(isoToMs(o.endsAt) - 1))} 截止`;

/** 完整的說明。 */
export const bulkbuyText = (b: Bulkbuy): string => (b.offer ? `合購：${offerText(b.offer)}` : '有合購活動');
/** 表格裡的短標籤。 */
export const bulkbuyLabel = (b: Bulkbuy): string => (b.offer ? `合購 ${b.offer.discountRate}%` : '有合購活動');

export interface BulkbuyGroup<T> extends Bulkbuy {
  works: T[];
}

/** 依活動分組：先截止的在前，內容不明的在最後。 */
export function groupByBulkbuy<T extends { bulkbuy: Bulkbuy | undefined }>(works: readonly T[]): BulkbuyGroup<T>[] {
  const groups = new Map<string, BulkbuyGroup<T>>();
  for (const w of works) {
    if (!w.bulkbuy) continue;
    const g = groups.get(w.bulkbuy.key);
    if (g) g.works.push(w);
    else groups.set(w.bulkbuy.key, { ...w.bulkbuy, works: [w] });
  }
  const end = (g: Bulkbuy) => (g.offer ? isoToMs(g.offer.endsAt) : Infinity);
  return [...groups.values()].sort((a, b) => (end(a) === end(b) ? 0 : end(a) - end(b)));
}

/** 試算頁的提示（F15）。`count` 是試算的作品裡屬於這個活動的件數，`titles` 是它們的名稱。 */
export function plannerNotice(b: Bulkbuy, count: number, titles: string): string {
  if (!b.offer) return `這幾件有合購活動，一起買可能更便宜，試算沒有算進去：${titles}`;
  const short = b.offer.minItems - count;
  const reach = short > 0 ? `再加 ${short} 件就達到件數` : '已經達到件數';
  return (
    `${bulkbuyText(b)}。試算的作品裡有 ${count} 件，${reach}：${titles}。` +
    '這個折扣沒有算進試算金額，要一起結帳才適用；單件折扣較高的作品，合購不一定比較便宜。'
  );
}

// ---- 什麼時候讀活動內容（§3.1）----

/** 每一輪（從上一次定時查價算起）最多讀幾個代號。 */
export const BULKBUY_READS_PER_ROUND = 5;
/** 失敗後最久多久才能重試；看不懂、代號不符等一律等這麼久，已經結束的活動也隔這麼久才再讀。 */
const RETRY_MAX_MS = DAY;

/** 這個代號現在可以讀嗎。時鐘往回調時（時間在太久之後）不會一直等下去。 */
function isDue(c: BulkbuyCampaign | undefined, nowMs: number): boolean {
  if (!c) return true;
  if (c.nextTryAt !== undefined) {
    const wait = isoToMs(c.nextTryAt) - nowMs;
    return wait <= 0 || wait > RETRY_MAX_MS;
  }
  if (c.offer && nowMs < isoToMs(c.offer.endsAt)) return false;
  // 已經結束、商品 API 卻還回傳同一個代號：快取沒更新，或活動延長了
  return Math.abs(nowMs - isoToMs(c.checkedAt)) >= RETRY_MAX_MS;
}

/** 下一個要讀的代號，以及用哪一件作品去查；沒有就是 undefined。只看追蹤中（沒有暫停）、查得到的作品。 */
export function nextBulkbuyRead(
  items: ReadonlyMap<string, TrackedItem>,
  snapshots: ReadonlyMap<string, PriceSnapshot>,
  campaigns: Campaigns,
  lastRunAt: string | undefined,
  nowMs: number,
): { key: string; id: string } | undefined {
  const roundStart = lastRunAt === undefined ? 0 : isoToMs(lastRunAt);
  const thisRound = [...campaigns.values()].filter((c) => isoToMs(c.checkedAt) >= roundStart && isoToMs(c.checkedAt) <= nowMs);
  if (thisRound.length >= BULKBUY_READS_PER_ROUND || thisRound.some((c) => c.busy)) return undefined;
  const carriers = new Map<string, string[]>();
  for (const s of snapshots.values()) {
    if (!s.available || s.bulkbuyKey === undefined || items.get(s.id)?.paused !== false) continue;
    const ids = carriers.get(s.bulkbuyKey);
    if (ids) ids.push(s.id);
    else carriers.set(s.bulkbuyKey, [s.id]);
  }
  for (const [key, ids] of carriers) {
    const c = campaigns.get(key);
    // 失敗後換另一件作品查：問題可能只在那一件
    if (isDue(c, nowMs)) return { key, id: ids[(c?.failures ?? 0) % ids.length]! };
  }
  return undefined;
}

/** 一次讀取的結果。`busy`：429、5xx、連不上；`failed`：其他（看不懂、代號不符、作品不存在、其他 4xx）。 */
export type BulkbuyRead = { kind: 'ok'; offer: BulkbuyOffer } | { kind: 'busy' | 'failed' };

/** 依這次的結果更新一個活動的紀錄。失敗時留著上一次讀到的內容。 */
export function afterBulkbuyRead(prev: BulkbuyCampaign | undefined, key: string, r: BulkbuyRead, nowMs: number): BulkbuyCampaign {
  const checkedAt = msToIso(nowMs);
  if (r.kind === 'ok') return { key, offer: r.offer, checkedAt, failures: 0 };
  const failures = Math.min((prev?.failures ?? 0) + 1, 10_000);
  const delay = r.kind === 'busy' ? Math.min(HOUR * 2 ** Math.min(failures - 1, 10), RETRY_MAX_MS) : RETRY_MAX_MS;
  return {
    key,
    ...(prev?.offer ? { offer: prev.offer } : {}),
    checkedAt,
    failures,
    nextTryAt: msToIso(nowMs + delay),
    ...(r.kind === 'busy' ? { busy: true as const } : {}),
  };
}

/** 刪掉沒有任何快照帶著代號、而且已經結束（或沒有讀到內容）的活動。還在等重試的留著，否則移除再加入就能略過等待。 */
export function pruneCampaigns(
  campaigns: Campaigns,
  snapshots: ReadonlyMap<string, PriceSnapshot>,
  nowMs: number,
): Map<string, BulkbuyCampaign> {
  const carried = new Set([...snapshots.values()].map((s) => s.bulkbuyKey));
  return new Map(
    [...campaigns].filter(
      ([key, c]) =>
        carried.has(key) || (c.offer && nowMs < isoToMs(c.offer.endsAt)) || (c.nextTryAt !== undefined && nowMs < isoToMs(c.nextTryAt)),
    ),
  );
}
