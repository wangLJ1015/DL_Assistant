// F7、F15：作品清單的搜尋、篩選（漏斗：只看史低、合購優惠）與排序。篩選與排序的規則在 lib/work-list.ts。
import { useEffect, useId, useRef, useState } from 'react';
import { bulkbuyDetail, bulkbuyName, type BulkbuyGroup } from '../lib/bulkbuy';
import {
  SORT_OPTIONS,
  sortKeyOf,
  type SortKey,
  type SortOption,
  type SortOrder,
  type WorkFilter,
  type WorkListResult,
} from '../lib/work-list';
import { BUTTON, FIELD } from './ui';

interface Props {
  value: WorkFilter;
  onChange: (next: WorkFilter) => void;
  /** 篩選前的件數。 */
  total: number;
  result: WorkListResult<unknown>;
  /** 排序選單的選項。 */
  sortOptions?: readonly SortOption[];
  /** 清單裡（篩選前）的合購活動；沒有就不顯示「合購優惠」那一組。 */
  bulkbuy: readonly BulkbuyGroup<unknown>[];
  className?: string;
}

export function WorkFilterBar({ value, onChange, total, result, sortOptions = SORT_OPTIONS, bulkbuy, className = '' }: Props) {
  const toggle = useRef<HTMLButtonElement>(null);
  // 選的活動已經結束或不在清單裡：當成全部作品（和 applyWorkFilter() 的判斷相同）
  const campaign = bulkbuy.find((g) => g.key === value.bulkbuy);
  const active: { id: string; label: string; clear: Partial<WorkFilter> }[] = [
    ...(value.lowestOnly ? [{ id: 'lowest', label: '現價是史低', clear: { lowestOnly: false } }] : []),
    ...(campaign ? [{ id: 'bulkbuy', label: `合購優惠：${bulkbuyName(campaign)}`, clear: { bulkbuy: undefined } }] : []),
  ];
  const filtered = value.query.trim() !== '' || active.length > 0;
  const notes = [
    filtered ? `符合 ${result.works.length}／${total} 件` : `共 ${total} 件`,
    ...(result.similar ? ['沒有完全符合的，列出相近的'] : []),
    ...(result.unsortable > 0 ? [unsortableText(value.order, result.unsortable)] : []),
  ];
  return (
    // relative：窄視窗時篩選面板對齊整個篩選列（FilterMenu）
    <div className={`relative ${className}`} role="search" data-testid="work-filter">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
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
        <FilterMenu toggle={toggle} count={active.length} value={value} campaign={campaign?.key} bulkbuy={bulkbuy} onChange={onChange} />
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
      {active.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2" aria-label="套用中的篩選" data-testid="active-filters">
          {active.map((a) => (
            <li key={a.id} className="max-w-full min-w-0">
              <button
                type="button"
                className="flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs text-ink hover:brightness-95 focus-visible:outline-2 focus-visible:outline-accent"
                title={`清除「${a.label}」`}
                data-clear-filter={a.id}
                onClick={() => {
                  onChange({ ...value, ...a.clear });
                  // 標籤會消失，焦點放回漏斗按鈕才不會掉到 <body>
                  toggle.current?.focus();
                }}
              >
                <span className="truncate">{a.label}</span>
                <span className="sr-only">，按下清除</span>
                <svg viewBox="0 0 12 12" className="size-2.5 shrink-0 stroke-ink-muted stroke-2" strokeLinecap="round" aria-hidden="true">
                  <path d="m2 2 8 8M10 2l-8 8" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface MenuProps {
  toggle: React.RefObject<HTMLButtonElement | null>;
  /** 套用中的條件有幾項。 */
  count: number;
  value: WorkFilter;
  /** 實際生效的合購活動。 */
  campaign: string | undefined;
  bulkbuy: readonly BulkbuyGroup<unknown>[];
  onChange: (next: WorkFilter) => void;
}

/** 漏斗按鈕與展開的面板（v0.44）。Esc、點別的地方、焦點移到別的地方都會關掉。 */
function FilterMenu({ toggle, count, value, campaign, bulkbuy, onChange }: MenuProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && box.current?.contains(e.target))) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open, toggle]);

  return (
    <div
      ref={box}
      // 窄視窗時不是 relative：面板改對齊外層的篩選列，才不會超出畫面
      className="md:relative"
      // relatedTarget 是 null 時不關：點到面板的空白處，或切到別的視窗
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={toggle}
        type="button"
        className={`${BUTTON} ${count > 0 ? 'border-accent! text-accent!' : ''}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-testid="filter-toggle"
        onClick={() => setOpen((o) => !o)}
      >
        <svg viewBox="0 0 16 16" className="size-3.5 fill-none stroke-current" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
          <path d="M1.75 2.5h12.5L9.5 8.25v5L6.5 11.5V8.25Z" className={count > 0 ? 'fill-current' : ''} />
        </svg>
        篩選
        {count > 0 && <span>（已套用 {count} 項）</span>}
      </button>
      {open && (
        <div
          id={id}
          className="absolute inset-x-0 top-full z-20 mt-2 space-y-3 rounded-xl border border-line-strong bg-surface p-4 text-xs text-ink-soft shadow-lg md:right-auto md:w-88"
          data-testid="filter-panel"
        >
          <fieldset>
            <legend className="mb-1.5 font-medium text-ink">價格</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={value.lowestOnly}
                data-testid="filter-lowest"
                onChange={(e) => onChange({ ...value, lowestOnly: e.target.checked })}
              />
              只看現價是史低
            </label>
          </fieldset>
          {bulkbuy.length > 0 && (
            <fieldset className="border-t border-line pt-3" data-testid="filter-bulkbuy">
              <legend className="float-left mb-1.5 w-full font-medium text-ink">合購優惠</legend>
              <div className="clear-both max-h-60 space-y-2 overflow-y-auto">
                <CampaignOption name={id} checked={campaign === undefined} onSelect={() => onChange({ ...value, bulkbuy: undefined })}>
                  全部作品
                </CampaignOption>
                {bulkbuy.map((g) => (
                  <CampaignOption
                    key={g.key}
                    name={id}
                    checked={campaign === g.key}
                    onSelect={() => onChange({ ...value, bulkbuy: g.key })}
                    count={g.works.length}
                    detail={bulkbuyDetail(g)}
                  >
                    {bulkbuyName(g)}
                  </CampaignOption>
                ))}
              </div>
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}

interface OptionProps {
  name: string;
  checked: boolean;
  onSelect: () => void;
  /** 清單裡有幾件。 */
  count?: number;
  /** 名稱下面的折扣內容；名稱本身就是折扣內容時不寫。 */
  detail?: string | undefined;
  children: string;
}

function CampaignOption({ name, checked, onSelect, count, detail, children }: OptionProps) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <input type="radio" name={name} className="mt-0.5 shrink-0" checked={checked} onChange={onSelect} />
      <span className="min-w-0">
        <span className="break-words text-ink">{children}</span>
        {count !== undefined && <span className="whitespace-nowrap">（{count} 件）</span>}
        {detail && <span className="block text-ink-muted">{detail}</span>}
      </span>
    </label>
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
