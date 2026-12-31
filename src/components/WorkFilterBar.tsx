// F7、F15：作品清單的搜尋、「只看史低」、合購活動與排序。篩選與排序的規則在 lib/work-list.ts。
import { offerText, type BulkbuyGroup } from '../lib/bulkbuy';
import {
  SORT_OPTIONS,
  sortKeyOf,
  type SortKey,
  type SortOption,
  type SortOrder,
  type WorkFilter,
  type WorkListResult,
} from '../lib/work-list';
import { FIELD } from './ui';

interface Props {
  value: WorkFilter;
  onChange: (next: WorkFilter) => void;
  /** 篩選前的件數。 */
  total: number;
  result: WorkListResult<unknown>;
  /** 排序選單的選項。 */
  sortOptions?: readonly SortOption[];
  /** 清單裡（篩選前）的合購活動；沒有就不顯示「合購」選單。 */
  bulkbuy: readonly BulkbuyGroup<unknown>[];
  className?: string;
}

export function WorkFilterBar({ value, onChange, total, result, sortOptions = SORT_OPTIONS, bulkbuy, className = '' }: Props) {
  // 選的活動已經結束或不在清單裡：當成全部作品（和 applyWorkFilter() 的判斷相同）
  const campaign = bulkbuy.some((g) => g.key === value.bulkbuy) ? value.bulkbuy : undefined;
  const filtered = value.query.trim() !== '' || value.lowestOnly || campaign !== undefined;
  const notes = [
    filtered ? `符合 ${result.works.length}／${total} 件` : `共 ${total} 件`,
    ...(result.similar ? ['沒有完全符合的，列出相近的'] : []),
    ...(result.unsortable > 0 ? [unsortableText(value.order, result.unsortable)] : []),
  ];
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${className}`} role="search" data-testid="work-filter">
      <input
        type="search"
        className={`${FIELD} w-60 max-w-full px-3 py-1.5`}
        placeholder="搜尋作品名稱或編號"
        aria-label="搜尋作品名稱或編號"
        value={value.query}
        maxLength={100}
        data-testid="filter-query"
        onChange={(e) => onChange({ ...value, query: e.target.value })}
      />
      <label className="flex cursor-pointer items-center gap-1.5 text-xs whitespace-nowrap text-ink-soft">
        <input
          type="checkbox"
          checked={value.lowestOnly}
          data-testid="filter-lowest"
          onChange={(e) => onChange({ ...value, lowestOnly: e.target.checked })}
        />
        只看現價是史低
      </label>
      {bulkbuy.length > 0 && (
        <label className="flex max-w-full items-center gap-1.5 text-xs whitespace-nowrap text-ink-soft">
          合購
          <select
            className={`${FIELD} max-w-52 min-w-0 px-2 py-1.5`}
            value={campaign ?? ''}
            data-testid="filter-bulkbuy"
            onChange={(e) => onChange({ ...value, bulkbuy: e.target.value || undefined })}
          >
            <option value="">全部作品</option>
            {bulkbuy.map((g) => (
              <option key={g.key} value={g.key}>
                {g.offer ? offerText(g.offer) : '有合購活動'}（{g.works.length} 件）
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex items-center gap-1.5 text-xs whitespace-nowrap text-ink-soft">
        排序
        <select
          className={`${FIELD} px-2 py-1.5`}
          value={value.order}
          data-testid="sort-order"
          onChange={(e) => onChange({ ...value, order: e.target.value as SortOrder })}
        >
          {sortOptions.map((o) => (
            <option key={o.order} value={o.order}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <p role="status" className="text-xs text-ink-muted sm:ml-auto" data-testid="filter-status">
        {notes.join('，')}
      </p>
    </div>
  );
}

const UNSORTABLE: Record<SortKey, string> = {
  added: '沒有加入追蹤',
  price: '沒有現價',
  discount: '沒有現價',
  released: '沒有發行日期（查價後才會有）',
  official: '還沒有價格',
  lowest: '沒有史低資料',
  distance: '沒有「距史低」可以比',
  ending: '沒有折扣截止時間',
};
const unsortableText = (order: SortOrder, n: number) => `${n} 件${UNSORTABLE[sortKeyOf(order)]}，排在最後`;
