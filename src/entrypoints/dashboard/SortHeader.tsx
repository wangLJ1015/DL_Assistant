// 表格標題的排序按鈕（§2 F7，v0.41）：上下兩個正三角形，亮的那個是目前的方向。規則和上方的排序選單共用 lib/work-list.ts。
import { nextColumnOrder, sortKeyOf, sortLabel, type SortKey, type SortOrder } from '../../lib/work-list';

interface Props {
  label: string;
  sortKey: SortKey;
  order: SortOrder;
  onSort: (next: SortOrder) => void;
}

export function SortHeader({ label, sortKey, order, onSort }: Props) {
  const direction = sortKeyOf(order) !== sortKey ? null : order.endsWith('asc') ? 'asc' : 'desc';
  const next = nextColumnOrder(order, sortKey);
  // 沒有用這一欄排序時兩個一樣亮；有的時候另一個變淡
  const tone = (d: 'asc' | 'desc') =>
    direction === null ? 'fill-ink-muted' : direction === d ? 'fill-accent' : 'fill-ink-muted opacity-40';
  return (
    <th
      className="px-2 py-1 font-medium xl:px-3"
      aria-sort={direction === null ? undefined : direction === 'asc' ? 'ascending' : 'descending'}
      data-sort-key={sortKey}
    >
      {/* 標題文字也按得到，不用瞄準小三角形 */}
      <button
        type="button"
        className={`-mx-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-1.5 whitespace-nowrap transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent ${direction === null ? '' : 'text-ink'}`}
        title={`改成「${sortLabel(next)}」排序`}
        onClick={() => onSort(next)}
      >
        {label}
        {/* 正三角形：邊長 7、高 6.06 */}
        <svg viewBox="0 0 9 16" className="h-4 w-[9px] shrink-0" aria-hidden="true">
          <path d="M4.5 1 8 7.06H1Z" className={tone('asc')} />
          <path d="M4.5 15 1 8.94H8Z" className={tone('desc')} />
        </svg>
      </button>
    </th>
  );
}
