// F7、F15 合購活動（セット割，v0.42）：要不要顯示、文字、分組，以及下一個要讀的活動代號（§3.1）。純函式。
import { isoToMs, localMonthDayTime, msToIso } from './dates';
import {
  BULKBUY_MAX_CAMPAIGNS,
  type BulkbuyCampaign,
  type BulkbuyOffer,
  type BulkbuyUpcoming,
  type PriceSnapshot,
  type TrackedItem,
} from './models';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type Campaigns = ReadonlyMap<string, BulkbuyCampaign>;

// ---- 顯示 ----

/** 一件作品目前要顯示的合購活動；`offer` 是 undefined 時只寫「有合購活動」。 */
export interface Bulkbuy {
  key: string;
  offer: BulkbuyOffer | undefined;
  /** 還沒開始（v0.44）：有這個時 `offer` 一定是 undefined。 */
  upcoming?: BulkbuyUpcoming;
}

const isActive = (o: BulkbuyOffer, nowMs: number) => isoToMs(o.startsAt) <= nowMs && nowMs < isoToMs(o.endsAt);

/**
 * 這件作品要不要顯示合購活動。
 * - 查不到的作品、沒有代號的不顯示。
 * - 內容已知：只在活動期間顯示。還沒開始、已經結束（API 還回傳舊代號）的都不寫，也不變回「有合購活動」。
 * - 還沒開始（代號會提早好幾週出現在商品資料裡，購物車裡看不到）：註明什麼時候開始（v0.44）。
 * - DLsite 說沒有在進行、又不是還沒開始：不寫。
 * - 內容不明：寫「有合購活動」。暫停追蹤的不查價，代號可能是舊的，所以不寫。
 */
export function bulkbuyOf(snap: PriceSnapshot | undefined, paused: boolean, campaigns: Campaigns, nowMs: number): Bulkbuy | undefined {
  if (!snap?.available || snap.bulkbuyKey === undefined) return undefined;
  const c = campaigns.get(snap.bulkbuyKey);
  if (c?.inactive) {
    const { upcoming } = c.inactive;
    return upcoming && nowMs < isoToMs(upcoming.startsAt) ? { key: snap.bulkbuyKey, offer: undefined, upcoming } : undefined;
  }
  const offer = c?.offer;
  if (offer ? !isActive(offer, nowMs) : paused) return undefined;
  return { key: snap.bulkbuyKey, offer };
}

/** 下一次畫面要跟著改變的時間：最近的一個開始或結束。沒有就是 undefined。 */
export function nextBulkbuyChange(campaigns: Campaigns, nowMs: number): number | undefined {
  let next: number | undefined;
  for (const { offer, inactive } of campaigns.values()) {
    const times = offer ? [offer.startsAt, offer.endsAt] : inactive?.upcoming ? [inactive.upcoming.startsAt] : [];
    for (const t of times.map(isoToMs)) if (t > nowMs && (next === undefined || t < next)) next = t;
  }
  return next;
}

/** 「4 部以上 70% OFF，1/7 12:59 截止」。結束時間不含在內，寫最後還有效的那一分鐘。 */
export const offerText = (o: BulkbuyOffer): string =>
  `${o.minItems} 部以上 ${o.discountRate}% OFF，${localMonthDayTime(msToIso(isoToMs(o.endsAt) - 1))} 截止`;

/** 還沒開始的活動：「60% OFF，1/22 13:00 開始，2/4 12:59 截止」。DLsite 開始前不公布件數。 */
export const upcomingText = (u: BulkbuyUpcoming): string =>
  [
    ...(u.discountRate !== undefined ? [`${u.discountRate}% OFF`] : []),
    `${localMonthDayTime(u.startsAt)} 開始`,
    ...(u.endsAt !== undefined ? [`${localMonthDayTime(msToIso(isoToMs(u.endsAt) - 1))} 截止`] : []),
  ].join('，');
const rateText = (u: BulkbuyUpcoming) => (u.discountRate !== undefined ? ` ${u.discountRate}%` : '');

/** 完整的說明。 */
export const bulkbuyText = (b: Bulkbuy): string =>
  b.offer ? `合購：${offerText(b.offer)}` : b.upcoming ? `合購還沒開始：${upcomingText(b.upcoming)}` : '有合購活動';
/** 篩選用的名稱（v0.44）：DLsite 的活動名稱；沒有名稱時用折扣內容代替。 */
export const bulkbuyName = (b: Bulkbuy): string =>
  b.offer?.title ?? (b.offer ? offerText(b.offer) : b.upcoming ? `還沒開始的合購${rateText(b.upcoming)}` : '有合購活動');
/** 篩選的名稱下面那一行；名稱已經寫了內容時不重複。 */
export const bulkbuyDetail = (b: Bulkbuy): string | undefined =>
  b.offer?.title ? offerText(b.offer) : b.upcoming ? upcomingText(b.upcoming) : undefined;
/** 表格與封面上的短標籤。 */
export const bulkbuyLabel = (b: Bulkbuy): string =>
  b.offer
    ? `合購 ${b.offer.discountRate}%`
    : b.upcoming
      ? `${localMonthDayTime(b.upcoming.startsAt).split(' ')[0]} 起合購${rateText(b.upcoming)}`
      : '有合購活動';

export interface BulkbuyGroup<T> extends Bulkbuy {
  works: T[];
}

/** 依活動分組：先截止的在前，再來是還沒開始的，內容不明的在最後。 */
export function groupByBulkbuy<T extends { bulkbuy: Bulkbuy | undefined }>(works: readonly T[]): BulkbuyGroup<T>[] {
  const groups = new Map<string, BulkbuyGroup<T>>();
  for (const w of works) {
    if (!w.bulkbuy) continue;
    const g = groups.get(w.bulkbuy.key);
    if (g) g.works.push(w);
    else groups.set(w.bulkbuy.key, { ...w.bulkbuy, works: [w] });
  }
  // 進行中的在前（先截止的優先），再來是還沒開始的（先開始的優先）
  const end = (g: Bulkbuy) => (g.offer ? isoToMs(g.offer.endsAt) : g.upcoming ? 1e15 + isoToMs(g.upcoming.startsAt) : Infinity);
  return [...groups.values()].sort((a, b) => (end(a) === end(b) ? 0 : end(a) - end(b)));
}

/**
 * 試算頁的提示（F15）。`count` 是試算的作品裡屬於這個活動的件數，`titles` 是它們的名稱，
 * `used` 是最佳方案裡用合購價買的件數。
 */
export function plannerNotice(b: Bulkbuy, count: number, titles: string, used: number): string {
  if (b.upcoming) return `${bulkbuyText(b)}。DLsite 還沒公布要買幾件，試算沒有算進去：${titles}`;
  if (!b.offer) return `這幾件有合購活動，一起買可能更便宜，試算沒有算進去：${titles}`;
  const short = b.offer.minItems - count;
  const reach = short > 0 ? `再加 ${short} 件就達到件數` : '已經達到件數';
  const how =
    short > 0
      ? '現在還不適用，沒有算進試算金額。'
      : used > 0
        ? `最佳方案用合購買 ${used} 件。`
        : '這次分開買比較便宜，最佳方案沒有用合購。';
  return `${bulkbuyText(b)}。試算的作品裡有 ${count} 件，${reach}：${titles}。${how}`;
}

// ---- 什麼時候讀活動內容（§3.1）----

/** 每一輪（從上一次定時查價算起）最多讀幾個代號。 */
export const BULKBUY_READS_PER_ROUND = 5;
/**
 * 失敗後最久多久才能重試；看不懂、代號不符等一律等這麼久，已經結束的活動也隔這麼久才再讀。
 * 不用 24 小時：從收到回應算起，剛好 24 小時後的那一輪會差不到一秒而被跳過（和 DLWatcher 的 23 小時相同，v0.43）。
 */
const RETRY_MAX_MS = 23 * HOUR;

const isEnded = (c: BulkbuyCampaign | undefined, nowMs: number) => c?.offer !== undefined && nowMs >= isoToMs(c.offer.endsAt);

/** 還要多久才能重試，0 是現在就可以。超過一天的一定是時鐘往回調過，不等，否則會一直等下去。 */
function retryWaitMs(c: BulkbuyCampaign, nowMs: number): number {
  const wait = c.nextTryAt === undefined ? 0 : isoToMs(c.nextTryAt) - nowMs;
  return wait > 0 && wait <= DAY ? wait : 0;
}

/** 這個代號現在可以讀嗎。 */
function isDue(c: BulkbuyCampaign | undefined, nowMs: number): boolean {
  if (!c) return true;
  if (c.nextTryAt !== undefined) return retryWaitMs(c, nowMs) === 0;
  // 不在進行中：到開始時間（或隔一段時間）再讀。時鐘往回調過就直接讀
  if (c.inactive) return nowMs >= isoToMs(c.inactive.until) || nowMs < isoToMs(c.checkedAt);
  // 進行中的不再讀。例外：v0.43 以前存的沒有名稱這個欄位，補讀一次（v0.44）
  if (c.offer && !isEnded(c, nowMs)) return c.offer.title === undefined;
  // 已經結束、商品 API 卻還回傳同一個代號：快取沒更新，或活動延長了
  return Math.abs(nowMs - isoToMs(c.checkedAt)) >= RETRY_MAX_MS;
}

/** 會查價（追蹤中、沒有暫停）而且查得到的作品的快照。 */
const checkedSnapshots = (items: ReadonlyMap<string, TrackedItem>, snapshots: ReadonlyMap<string, PriceSnapshot>) =>
  new Map([...snapshots].filter(([id, s]) => s.available && items.get(id)?.paused === false));

/**
 * 替一個新的代號騰出位置（§3.1）：沒有存滿就原樣回傳；存滿時丟掉已經結束、而且沒有會查價的作品帶著的。
 * 還有作品帶著的不能丟：畫面會變回「有合購活動」，也會被當成沒讀過、一直重讀。
 */
export function makeRoom(
  items: ReadonlyMap<string, TrackedItem>,
  snapshots: ReadonlyMap<string, PriceSnapshot>,
  campaigns: Campaigns,
  nowMs: number,
): Map<string, BulkbuyCampaign> {
  if (campaigns.size < BULKBUY_MAX_CAMPAIGNS) return new Map(campaigns);
  return pruneCampaigns(campaigns, checkedSnapshots(items, snapshots), nowMs);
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
  // 對方忙碌或連不上時，到可以重試之前，這一輪剩下的代號也不送
  if (thisRound.length >= BULKBUY_READS_PER_ROUND || thisRound.some((c) => c.busy && retryWaitMs(c, nowMs) > 0)) return undefined;
  const carriers = new Map<string, string[]>();
  for (const s of checkedSnapshots(items, snapshots).values()) {
    if (s.bulkbuyKey === undefined) continue;
    // 活動結束之前的快照都帶著代號，不代表商品 API 現在還回傳它：等這件作品重新查過價再說
    const c = campaigns.get(s.bulkbuyKey);
    if (isEnded(c, nowMs) && isoToMs(s.checkedAt) < isoToMs(c!.offer!.endsAt)) continue;
    const ids = carriers.get(s.bulkbuyKey);
    if (ids) ids.push(s.id);
    else carriers.set(s.bulkbuyKey, [s.id]);
  }
  const full = makeRoom(items, snapshots, campaigns, nowMs).size >= BULKBUY_MAX_CAMPAIGNS;
  for (const [key, ids] of carriers) {
    const c = campaigns.get(key);
    if (!c && full) continue; // 沒有位置存：讀了也留不住，每一輪都會重讀
    // 失敗後換另一件作品查：問題可能只在那一件
    if (isDue(c, nowMs)) return { key, id: ids[(c?.failures ?? 0) % ids.length]! };
  }
  return undefined;
}

/** 一次讀取的結果。`busy`：429、5xx、連不上；`failed`：其他（看不懂、代號不符、作品不存在、其他 4xx）。 */
export type BulkbuyRead =
  | { kind: 'ok'; offer: BulkbuyOffer }
  | { kind: 'inactive'; startsAt: string | null; endsAt?: string | undefined; discountRate?: number | undefined }
  | { kind: 'busy' | 'failed' };

/** 不在進行中的活動什麼時候再讀：還沒開始就等到開始；剛過開始時間 3 小時內可能是 DLsite 還沒切換，1 小時後；其他 23 小時後。 */
function inactiveUntil(startsAt: string | null, nowMs: number): number {
  const start = startsAt === null ? -Infinity : isoToMs(startsAt);
  if (start > nowMs) return start;
  return nowMs + (nowMs - start < 3 * HOUR ? HOUR : RETRY_MAX_MS);
}

/**
 * 使用者按「重新抓取」：不等 23 小時，也不等開始時間。429、5xx、連不上的等待照舊，已經讀到的不重讀。
 * 失敗次數留著，才會換另一件作品查。
 */
export const readAgainNow = (campaigns: Campaigns, nowMs: number): Map<string, BulkbuyCampaign> =>
  new Map(
    [...campaigns].map(([key, c]) => [
      key,
      c.busy
        ? c
        : {
            ...c,
            ...(c.nextTryAt !== undefined ? { nextTryAt: msToIso(nowMs) } : {}),
            ...(c.inactive ? { inactive: { ...c.inactive, until: msToIso(nowMs) } } : {}),
          },
    ]),
  );

/** 依這次的結果更新一個活動的紀錄。失敗時留著上一次讀到的內容。 */
export function afterBulkbuyRead(prev: BulkbuyCampaign | undefined, key: string, r: BulkbuyRead, nowMs: number): BulkbuyCampaign {
  const checkedAt = msToIso(nowMs);
  if (r.kind === 'ok') return { key, offer: r.offer, checkedAt, failures: 0 };
  if (r.kind === 'inactive') {
    const { startsAt, endsAt, discountRate } = r;
    const upcoming =
      startsAt !== null && isoToMs(startsAt) > nowMs
        ? { startsAt, ...(endsAt !== undefined ? { endsAt } : {}), ...(discountRate !== undefined ? { discountRate } : {}) }
        : undefined;
    const until = msToIso(inactiveUntil(startsAt, nowMs));
    return { key, inactive: { until, ...(upcoming ? { upcoming } : {}) }, checkedAt, failures: 0 };
  }
  const failures = Math.min((prev?.failures ?? 0) + 1, 10_000);
  const delay = r.kind === 'busy' ? Math.min(HOUR * 2 ** Math.min(failures - 1, 10), RETRY_MAX_MS) : RETRY_MAX_MS;
  return {
    key,
    ...(prev?.offer ? { offer: prev.offer } : {}),
    ...(prev?.inactive ? { inactive: prev.inactive } : {}),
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
      ([key, c]) => carried.has(key) || (c.offer && !isEnded(c, nowMs)) || (c.nextTryAt !== undefined && nowMs < isoToMs(c.nextTryAt)),
    ),
  );
}
