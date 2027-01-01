// 追蹤清單的篩選與排序（F7 儀表板、F15 試算頁共用）。純函式。
import { bulkbuyOf, type Bulkbuy, type Campaigns } from './bulkbuy';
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
  /** 原價；目前查不到的也有（表格照樣顯示上次的）。 */
  officialPrice: number | undefined;
  /** 史低（DLWatcher 與自己的紀錄取低）。 */
  lowest: number | undefined;
  /** 現價比史低高多少日圓：同價是 0，創新低是負數。「距史低」寫「—」的沒有值。 */
  aboveLowest: number | undefined;
  /** 特價的截止時間；沒有打折、截止時間不明或異常的沒有值。 */
  discountEnd: string | undefined;
  atLowest: boolean;
  /** 目前的合購活動（v0.42）；還沒開始的帶著 `upcoming`；沒有活動或已經結束的沒有值。 */
  bulkbuy: Bulkbuy | undefined;
}

export interface WorkSource {
  id: string;
  title: string;
  addedAt: string | undefined;
  snapshot: PriceSnapshot | undefined;
  history: HistoryRecord | undefined;
  log: readonly PriceLogEntry[];
  paused?: boolean;
}

/** `campaigns`：存著的合購活動；還沒讀到時不給，就不顯示合購。 */
export function toListedWork(w: WorkSource, settings: Settings, nowMs: number, campaigns?: Campaigns | null): ListedWork {
  const s = w.snapshot?.available ? w.snapshot : undefined;
  const onSale = s !== undefined && isOnSale(s, nowMs);
  const low = summarizeLowest(w.history, w.log, settings);
  const state = lowestState(s, low, w.log, nowMs);
  return {
    id: w.id,
    title: w.title,
    addedAt: w.addedAt,
    price: s?.price,
    discountRate: s && (onSale ? s.discountRate : 0),
    releasedAt: w.snapshot?.releasedAt,
    officialPrice: w.snapshot?.officialPrice,
    lowest: low.best?.price,
    aboveLowest: s && low.best && (state === 'above' || isAtLowest(state)) ? s.price - low.best.price : undefined,
    discountEnd: onSale && !s.discountEndStale ? s.discountEnd : undefined,
    atLowest: isAtLowest(state),
    bulkbuy: campaigns ? bulkbuyOf(w.snapshot, w.paused === true, campaigns, nowMs) : undefined,
  };
}

export type SortKey = 'added' | 'price' | 'discount' | 'released' | 'official' | 'lowest' | 'distance' | 'ending';
export type SortOrder = `${SortKey}-${'desc' | 'asc'}`;

export interface SortOption {
  order: SortOrder;
  label: string;
}
/** 儀表板與試算頁都有的排序。 */
export const SORT_OPTIONS: readonly SortOption[] = [
  { order: 'added-desc', label: '加入時間：新到舊' },
  { order: 'added-asc', label: '加入時間：舊到新' },
  { order: 'price-desc', label: '價格：高到低' },
  { order: 'price-asc', label: '價格：低到高' },
  { order: 'discount-desc', label: '折扣：高到低' },
  { order: 'discount-asc', label: '折扣：低到高' },
  { order: 'released-desc', label: '發行日期：新到舊' },
  { order: 'released-asc', label: '發行日期：舊到新' },
];
/** 儀表板的選單：多了表格才有的欄位（v0.41），按表格標題排序時選單才顯示得出來。 */
export const TABLE_SORT_OPTIONS: readonly SortOption[] = [
  ...SORT_OPTIONS,
  { order: 'official-desc', label: '原價：高到低' },
  { order: 'official-asc', label: '原價：低到高' },
  { order: 'lowest-desc', label: '史低：高到低' },
  { order: 'lowest-asc', label: '史低：低到高' },
  { order: 'distance-desc', label: '距史低：遠到近' },
  { order: 'distance-asc', label: '距史低：近到遠' },
  { order: 'ending-desc', label: '折扣截止：晚到早' },
  { order: 'ending-asc', label: '折扣截止：早到晚' },
];
export const sortLabel = (order: SortOrder): string => TABLE_SORT_OPTIONS.find((o) => o.order === order)?.label ?? order;

const VALUE: Record<SortKey, (w: ListedWork) => number | string | undefined> = {
  added: (w) => w.addedAt,
  price: (w) => w.price,
  discount: (w) => w.discountRate,
  released: (w) => w.releasedAt,
  official: (w) => w.officialPrice,
  lowest: (w) => w.lowest,
  distance: (w) => w.aboveLowest,
  ending: (w) => w.discountEnd,
};
export const sortKeyOf = (order: SortOrder) => order.slice(0, order.indexOf('-')) as SortKey;

/** 沒有值的不論高到低、低到高都排在最後；相同時維持原本的順序。ISO 時間格式固定，直接比字串。 */
export function sortWorks<T extends ListedWork>(works: readonly T[], order: SortOrder): T[] {
  const value = VALUE[sortKeyOf(order)];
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
  /** 只看這個合購活動（代號）的作品；undefined 是不限。 */
  bulkbuy: string | undefined;
}
export const NO_FILTER: WorkFilter = { query: '', lowestOnly: false, order: 'added-desc', bulkbuy: undefined };

/** 實際生效的合購篩選：活動結束、或清單裡已經沒有它的作品時，恢復成全部作品（v0.42）。 */
export const activeBulkbuy = (works: readonly ListedWork[], filter: WorkFilter): string | undefined =>
  filter.bulkbuy !== undefined && works.some((w) => w.bulkbuy?.key === filter.bulkbuy) ? filter.bulkbuy : undefined;

/** 按表格標題的排序按鈕：低到高 → 高到低 → 回到預設。目前用別的欄位排序時從低到高開始。 */
export function nextColumnOrder(current: SortOrder, key: SortKey): SortOrder {
  if (current === `${key}-asc`) return `${key}-desc`;
  return current === `${key}-desc` ? NO_FILTER.order : `${key}-asc`;
}

export interface WorkListResult<T> {
  works: T[];
  /** 沒有名稱完全符合的，列出的是相近的。 */
  similar: boolean;
  /** 排序的欄位沒有值、排在最後的件數。 */
  unsortable: number;
}

/** 先找名稱再看史低與合購：打錯字時「相近」的判斷才不會因為有沒有篩選而不同。 */
export function applyWorkFilter<T extends ListedWork>(works: readonly T[], filter: WorkFilter): WorkListResult<T> {
  const { found, similar } = searchWorks(works, filter.query);
  const key = activeBulkbuy(works, filter);
  const kept = found.filter((w) => (!filter.lowestOnly || w.atLowest) && (key === undefined || w.bulkbuy?.key === key));
  const value = VALUE[sortKeyOf(filter.order)];
  return { works: sortWorks(kept, filter.order), similar, unsortable: kept.filter((w) => value(w) === undefined).length };
}
