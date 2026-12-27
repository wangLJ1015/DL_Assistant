// 追蹤清單的篩選與排序（F7 儀表板、F15 試算頁共用）。純函式。
import { isAtLowest, lowestState } from './deals';
import { summarizeLowest } from './history';
import type { HistoryRecord, PriceLogEntry, PriceSnapshot, Settings } from './models';
import { isOnSale } from './rules';
import { searchWorks } from './search';

/** 排序與篩選要用的資料。沒有的欄位（還沒查到價格、沒有發行日期）是 undefined。 */
export interface ListedWork {
  id: string;
  title: string;
  /** 加入追蹤的時間；沒有追蹤的（購物車、手動輸入）沒有。 */
  addedAt: string | undefined;
  /** 現價；目前查不到的不算。 */
  price: number | undefined;
  /** 折扣 %；沒有打折是 0。 */
  discountRate: number | undefined;
  releasedAt: string | undefined;
  atLowest: boolean;
}

export interface WorkSource {
  id: string;
  title: string;
  addedAt: string | undefined;
  snapshot: PriceSnapshot | undefined;
  history: HistoryRecord | undefined;
  log: readonly PriceLogEntry[];
}

export function toListedWork(w: WorkSource, settings: Settings, nowMs: number): ListedWork {
  const s = w.snapshot?.available ? w.snapshot : undefined;
  return {
    id: w.id,
    title: w.title,
    addedAt: w.addedAt,
    price: s?.price,
    discountRate: s && (isOnSale(s, nowMs) ? s.discountRate : 0),
    releasedAt: w.snapshot?.releasedAt,
    atLowest: isAtLowest(lowestState(s, summarizeLowest(w.history, w.log, settings), w.log, nowMs)),
  };
}

export type SortKey = 'added' | 'price' | 'discount' | 'released';
export type SortOrder = `${SortKey}-${'desc' | 'asc'}`;

export const SORT_OPTIONS: readonly { order: SortOrder; label: string }[] = [
  { order: 'added-desc', label: '加入時間：新到舊' },
  { order: 'added-asc', label: '加入時間：舊到新' },
  { order: 'price-desc', label: '價格：高到低' },
  { order: 'price-asc', label: '價格：低到高' },
  { order: 'discount-desc', label: '折扣：高到低' },
  { order: 'discount-asc', label: '折扣：低到高' },
  { order: 'released-desc', label: '發行日期：新到舊' },
  { order: 'released-asc', label: '發行日期：舊到新' },
];

const VALUE: Record<SortKey, (w: ListedWork) => number | string | undefined> = {
  added: (w) => w.addedAt,
  price: (w) => w.price,
  discount: (w) => w.discountRate,
  released: (w) => w.releasedAt,
};
const keyOf = (order: SortOrder) => order.slice(0, order.indexOf('-')) as SortKey;

/** 沒有值的不論高到低、低到高都排在最後；相同時維持原本的順序。ISO 時間格式固定，直接比字串。 */
export function sortWorks<T extends ListedWork>(works: readonly T[], order: SortOrder): T[] {
  const value = VALUE[keyOf(order)];
  const sign = order.endsWith('desc') ? -1 : 1;
  return [...works].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return x === y ? 0 : x < y ? -sign : sign;
  });
}

export interface WorkFilter {
  query: string;
  lowestOnly: boolean;
  order: SortOrder;
}
export const NO_FILTER: WorkFilter = { query: '', lowestOnly: false, order: 'added-desc' };

export interface WorkListResult<T> {
  works: T[];
  /** 沒有名稱完全符合的，列出的是相近的。 */
  similar: boolean;
  /** 排序的欄位沒有值、排在最後的件數。 */
  unsortable: number;
}

/** 先找名稱再看史低：打錯字時「相近」的判斷才不會因為有沒有勾史低而不同。 */
export function applyWorkFilter<T extends ListedWork>(works: readonly T[], filter: WorkFilter): WorkListResult<T> {
  const { found, similar } = searchWorks(works, filter.query);
  const kept = filter.lowestOnly ? found.filter((w) => w.atLowest) : found;
  const value = VALUE[keyOf(filter.order)];
  return { works: sortWorks(kept, filter.order), similar, unsortable: kept.filter((w) => value(w) === undefined).length };
}
