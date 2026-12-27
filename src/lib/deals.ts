// F9 popup 的優惠摘要：追蹤中、現在有優惠的作品。純函式。
import { isoToMs } from './dates';
import { summarizeLowest, type LowestSummary } from './history';
import type { HistoryRecord, PriceLogEntry, PriceSnapshot, Settings, TrackedItem } from './models';
import { ENDING_WITHIN_MS, isOnSale, lowestBaseline } from './rules';

export type DealTag = 'lowest' | 'ownLowest' | 'target';

export interface Deal {
  item: TrackedItem;
  snapshot: PriceSnapshot;
  /**
   * lowest：不高於史低；ownLowest：沒有 DLWatcher 的資料，只是自己開始追蹤以來的最低價，而且要有這段優惠之前的紀錄；
   * target：不高於目標價。
   */
  tags: DealTag[];
}

/**
 * 「有優惠」：打折中（isOnSale，§6），或已經不高於目標價。
 * 暫停追蹤的不算：不會再查價，手上的價格可能早就不對了（§4.1）。
 * 順序：24 小時內截止 → 史低 → 低於目標價 → 折扣大的；都相同時依編號，順序才固定。
 */
export function findDeals(
  items: Iterable<TrackedItem>,
  snapshots: ReadonlyMap<string, PriceSnapshot>,
  histories: ReadonlyMap<string, HistoryRecord>,
  logs: ReadonlyMap<string, readonly PriceLogEntry[]>,
  settings: Settings,
  nowMs: number,
): Deal[] {
  const deals: Deal[] = [];
  for (const item of items) {
    const snapshot = snapshots.get(item.id);
    if (item.paused || !snapshot?.available) continue;
    const onSale = isOnSale(snapshot, nowMs);
    // 特價已經截止：手上的可能還是特價時的價格，不能拿來和目標價比。
    // 截止日過期 7 天以上（discountEndStale，§5.5）是查價當下日期就不可信，價格是剛查到的，照樣比。
    const target = !saleEnded(snapshot, nowMs) && item.targetPrice !== undefined && snapshot.price <= item.targetPrice;
    if (!onSale && !target) continue;
    const tags: DealTag[] = [];
    const low = summarizeLowest(histories.get(item.id), logs.get(item.id) ?? [], settings);
    if (onSale && low.best && snapshot.price <= low.best.price) {
      if (low.dlwatcher) tags.push('lowest');
      else if (hasOtherPrice(snapshot, logs.get(item.id) ?? [])) tags.push('ownLowest');
    }
    if (target) tags.push('target');
    deals.push({ item, snapshot, tags });
  }
  const score = (d: Deal) => [
    endsSoon(d.snapshot, nowMs) ? 1 : 0,
    d.tags.includes('lowest') ? 1 : 0,
    d.tags.includes('target') ? 1 : 0,
    d.snapshot.discountRate,
  ];
  return deals.sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    const i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 ? y[i]! - x[i]! : a.item.id < b.item.id ? -1 : 1;
  });
}

/**
 * 自己的紀錄裡有沒有別的價格可以比；沒有的話，「最低」只是在和自己比（同 §6.1 第 4 步）。
 * 優惠中看這段優惠開始之前的紀錄；沒有優惠時看有沒有出現過不同的價格。
 */
export function hasOtherPrice(s: PriceSnapshot, log: readonly PriceLogEntry[]): boolean {
  if (s.episode) return lowestBaseline(undefined, log, s.episode.startedAt) !== undefined;
  return log.some((e) => e.status === undefined && e.price !== s.price);
}

/**
 * 現價和史低的關係。儀表板的「距史低」、「只看現價是史低」的篩選與試算頁用同一個判斷，看到的和篩出來的才會一致。
 * - newLow：比史低還低；lowest：和 DLWatcher 的史低同價；ownLowest：只有自己的紀錄，是追蹤以來最低
 * - alone：只有自己的紀錄，而且沒有別的價格可以比；above：比史低高
 * - ended：特價已經截止、還沒重新查價，手上的可能還是特價時的價格；unknown：沒有現價或史低
 */
export type LowestState = 'newLow' | 'lowest' | 'ownLowest' | 'alone' | 'above' | 'ended' | 'unknown';
export function lowestState(s: PriceSnapshot | undefined, low: LowestSummary, log: readonly PriceLogEntry[], nowMs: number): LowestState {
  if (!s?.available || !low.best) return 'unknown';
  if (saleEnded(s, nowMs)) return 'ended';
  if (s.price > low.best.price) return 'above';
  if (s.price < low.best.price) return 'newLow';
  if (low.dlwatcher) return 'lowest';
  return hasOtherPrice(s, log) ? 'ownLowest' : 'alone';
}
export const isAtLowest = (state: LowestState): boolean => state === 'newLow' || state === 'lowest' || state === 'ownLowest';

/** 查價當時在特價，現在已經過了截止時間。截止日不可信的（discountEndStale，§5.5）不算：價格是剛查到的。 */
export const saleEnded = (s: PriceSnapshot, nowMs: number): boolean =>
  s.isDiscount && !s.discountEndStale && s.discountEnd !== undefined && isoToMs(s.discountEnd) <= nowMs;

/**
 * 一件作品的特價標示只看「現在」在截止時間之前還是之後：截止前一律回傳 0，截止後回傳截止時間。
 * 清單的每一列用這個當「現在」，時間往前走時就只有剛截止的那幾列要重畫。
 */
export function saleClock(s: PriceSnapshot | undefined, nowMs: number): number {
  const end = s?.discountEnd === undefined ? Infinity : isoToMs(s.discountEnd);
  return end <= nowMs ? end : 0;
}

export interface PricedCounts {
  /** 沒有暫停、而且有現價可以判斷的件數。 */
  priced: number;
  /** 沒有暫停，但還沒查到價格或查不到的件數。 */
  unpriced: number;
  paused: number;
}

/** 沒有優惠時要說清楚是真的沒有，還是還不知道（v0.29）。 */
export function countPriced(items: Iterable<TrackedItem>, snapshots: ReadonlyMap<string, PriceSnapshot>): PricedCounts {
  const out: PricedCounts = { priced: 0, unpriced: 0, paused: 0 };
  for (const item of items) {
    if (item.paused) out.paused++;
    else if (snapshots.get(item.id)?.available) out.priced++;
    else out.unpriced++;
  }
  return out;
}

/** 打折中，而且 24 小時內截止（和 `ending` 通知同一個時間，§6）。 */
export function endsSoon(s: PriceSnapshot, nowMs: number): boolean {
  return isOnSale(s, nowMs) && s.discountEnd !== undefined && isoToMs(s.discountEnd) - nowMs <= ENDING_WITHIN_MS;
}
