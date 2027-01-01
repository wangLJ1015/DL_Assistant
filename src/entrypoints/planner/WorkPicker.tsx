// F15 選作品：購物車、追蹤清單與手動輸入的作品排成封面圖，滑鼠移上去（或用鍵盤移到）才顯示作品資訊（v0.37）。
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Money } from '../../components/Money';
import { NavLink } from '../../components/NavLink';
import { BUTTON, CARD, FIELD, SEGMENT, SEGMENTS } from '../../components/ui';
import { WorkFilterBar } from '../../components/WorkFilterBar';
import { WorkImage } from '../../components/WorkImage';
import { bulkbuyLabel, bulkbuyText, groupByBulkbuy, type Campaigns } from '../../lib/bulkbuy';
import { jstDate, localDate, localMonthDayTime } from '../../lib/dates';
import { lowestState, saleClock, saleEnded } from '../../lib/deals';
import { isWorkId } from '../../lib/ids';
import { MAX_PLAN_WORKS } from '../../lib/planner/optimize';
import { isOnSale } from '../../lib/rules';
import { applyWorkFilter, NO_FILTER, toListedWork, type ListedWork, type WorkFilter } from '../../lib/work-list';
import { toWorkView, type LookupState, type PlannerData, type WorkView } from './usePlannerData';

type Source = 'all' | 'cart' | 'tracked';
type PickerWork = ListedWork & { view: WorkView; inCart: boolean };

interface PickerProps {
  data: PlannerData;
  lookups: ReadonlyMap<string, LookupState>;
  selected: readonly string[];
  manual: readonly string[];
  nowMs: number;
  /** 存著的合購活動；還沒讀到是 null。 */
  campaigns: Campaigns | null;
  onAdd: (ids: readonly string[]) => void;
  onRemove: (id: string) => void;
  onManual: (id: string) => void;
}

export function WorkPicker({ data, lookups, selected, manual, nowMs, campaigns, onAdd, onRemove, onManual }: PickerProps) {
  const [source, setSource] = useState<Source>('all');
  const [filter, setFilter] = useState<WorkFilter>(NO_FILTER);
  const full = selected.length >= MAX_PLAN_WORKS;

  const ids = useMemo<Record<Source, string[]>>(() => {
    const cart = data.lastCart?.ids ?? [];
    const tracked = [...data.items.keys()];
    return { all: [...new Set([...cart, ...tracked, ...manual])], cart, tracked };
  }, [data, manual]);
  // 分成三步記住結果：改篩選、時間往前走時 view 還是同一個物件，封面（memo）就不用重畫
  const views = useMemo(() => new Map(ids.all.map((id) => [id, toWorkView(id, data, lookups.get(id)?.found)])), [data, lookups, ids]);
  const works = useMemo(() => {
    const cart = new Set(ids.cart);
    return ids[source].map((id): PickerWork => {
      const view = views.get(id)!;
      return {
        ...toListedWork({ ...view, addedAt: data.items.get(id)?.addedAt }, data.settings, nowMs, campaigns),
        view,
        inCart: cart.has(id),
      };
    });
  }, [data, views, ids, source, nowMs, campaigns]);
  const list = useMemo(() => applyWorkFilter(works, filter), [works, filter]);
  const bulkbuy = useMemo(() => groupByBulkbuy(works), [works]);

  const cartLeft = ids.cart.filter((id) => !selected.includes(id));
  const sources: { source: Source; label: string }[] = [
    { source: 'all', label: '全部' },
    { source: 'cart', label: '購物車' },
    { source: 'tracked', label: '追蹤清單' },
  ];

  return (
    <section className={CARD} aria-label="選擇作品">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3">
        <h2 className="text-base font-semibold">選擇想買的作品</h2>
        <span className={`text-xs ${full ? 'text-warn' : 'text-ink-muted'}`} data-testid="picked-count">
          已選 {selected.length}／{MAX_PLAN_WORKS} 件
        </span>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <fieldset className={SEGMENTS} data-testid="pick-source">
            <legend className="sr-only">作品來源</legend>
            {sources.map((s) => (
              <label key={s.source} className={SEGMENT}>
                <input
                  type="radio"
                  name="source"
                  className="sr-only"
                  value={s.source}
                  checked={source === s.source}
                  onChange={() => setSource(s.source)}
                />
                {s.label} {ids[s.source].length}
              </label>
            ))}
          </fieldset>
          {cartLeft.length > 0 && (
            <button type="button" className={BUTTON} disabled={full} data-testid="add-cart" onClick={() => onAdd(cartLeft)}>
              加入整個購物車
            </button>
          )}
        </div>
        <ManualInput
          onSubmit={(id) => {
            // 切回「全部」並清掉篩選：不然看不到剛加的那件
            setSource('all');
            setFilter((f) => ({ ...f, query: '', lowestOnly: false, bulkbuy: undefined }));
            onManual(id);
          }}
        />
      </div>
      <WorkFilterBar value={filter} onChange={setFilter} total={ids[source].length} result={list} bulkbuy={bulkbuy} className="px-4 pt-3" />

      {list.works.length > 0 ? (
        <CoverGrid works={list.works} selected={selected} full={full} nowMs={nowMs} onAdd={onAdd} onRemove={onRemove} />
      ) : (
        <p className="px-4 py-10 text-center text-ink-muted" data-testid="pick-empty">
          {ids[source].length > 0 ? '沒有符合的作品。' : source === 'cart' ? '購物車裡沒有作品。' : '還沒有追蹤任何作品。'}
        </p>
      )}
      <CartNote cart={data.lastCart} />
    </section>
  );
}

function CartNote({ cart }: { cart: PlannerData['lastCart'] }) {
  const link = (text: string) => (
    <NavLink name="cart" className="mx-1 text-accent underline">
      {text}
    </NavLink>
  );
  return (
    <p className="border-t border-line px-4 py-2 text-xs text-ink-muted" data-testid="pick-cart">
      {cart && cart.ids.length > 0 ? (
        <>
          購物車是 {localDate(cart.at)} {localMonthDayTime(cart.at).split(' ')[1]} 打開購物車頁時讀到的 {cart.ids.length}{' '}
          件，之後的變動要再打開{link('購物車頁')}才會更新。
        </>
      ) : (
        <>
          {cart ? '上次打開購物車頁時是空的。' : '還沒有讀到購物車。'}打開{link('DLsite 購物車頁')}後會自動讀取。
        </>
      )}
    </p>
  );
}

function ManualInput({ onSubmit }: { onSubmit: (id: string) => void }) {
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);
  const submit = () => {
    const id = input.trim().toUpperCase();
    const ok = isWorkId(id);
    setInvalid(!ok);
    if (!ok) return;
    setInput('');
    onSubmit(id);
  };
  return (
    <div data-testid="pick-manual">
      <div className="flex items-center gap-2">
        <input
          className={`${FIELD} w-32 px-3 py-1.5 font-mono`}
          placeholder="RJ01014447"
          aria-label="作品編號"
          title="沒有追蹤的作品會查一次現價，不會加入追蹤"
          value={input}
          maxLength={20}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button type="button" className={BUTTON} data-testid="add-manual" onClick={submit}>
          用編號加入試算
        </button>
      </div>
      {invalid && (
        <p role="alert" className="mt-1 text-xs text-sale">
          請輸入作品編號，例如 RJ01014447
        </p>
      )}
    </div>
  );
}

interface GridProps {
  works: readonly PickerWork[];
  selected: readonly string[];
  full: boolean;
  nowMs: number;
  onAdd: (ids: readonly string[]) => void;
  onRemove: (id: string) => void;
}

/** 滑鼠移動只更新這一層與資訊卡：上千張封面不用每次都重畫。 */
function CoverGrid({ works, selected, full, nowMs, onAdd, onRemove }: GridProps) {
  const [active, setActive] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const enter = useCallback((id: string, anchor: HTMLElement) => setActive({ id, anchor }), []);
  const leave = useCallback((id: string) => setActive((a) => (a?.id === id ? null : a)), []);
  const close = useCallback(() => setActive(null), []);
  // 每次 render 都是新的函式：放在 ref，封面才不用跟著重畫
  const toggle = useRef<(id: string, on: boolean) => void>(() => undefined);
  useLayoutEffect(() => {
    toggle.current = (id, on) => {
      if (on) onRemove(id);
      else if (!full) onAdd([id]);
    };
  });
  const onToggle = useCallback((id: string, on: boolean) => toggle.current(id, on), []);

  const picked = new Set(selected);
  const shown = active && works.find((w) => w.id === active.id);
  // 被篩掉的封面直接從頁面移除，不會有「移開」事件：不清掉的話，之後篩選放寬時資訊卡會自己跑出來
  if (active && !shown) setActive(null);
  return (
    <>
      <ul
        className="mt-3 grid max-h-[28rem] grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2.5 overflow-y-auto border-t border-line bg-raised p-4"
        aria-label="作品封面"
        data-testid="cover-grid"
      >
        {works.map((w) => {
          const on = picked.has(w.id);
          return (
            <Cover
              key={w.id}
              view={w.view}
              nowMs={saleClock(w.view.snapshot, nowMs)}
              bulkbuyLabel={w.bulkbuy && bulkbuyLabel(w.bulkbuy)}
              bulkbuyText={w.bulkbuy && bulkbuyText(w.bulkbuy)}
              bulkbuySoon={w.bulkbuy?.upcoming !== undefined}
              on={on}
              blocked={!on && full}
              onToggle={onToggle}
              onEnter={enter}
              onLeave={leave}
            />
          );
        })}
      </ul>
      {active && shown && (
        <HoverCard anchor={active.anchor} onClose={close}>
          <WorkInfo work={shown} nowMs={nowMs} />
          {full && !picked.has(shown.id) && <p className="mt-2 text-warn">已經選滿 {MAX_PLAN_WORKS} 件，要先移除別的</p>}
        </HoverCard>
      )}
    </>
  );
}

interface CoverProps {
  view: WorkView;
  /** saleClock()：只用來判斷特價截止了沒有。 */
  nowMs: number;
  /** 右下角的合購標示與螢幕閱讀器讀的完整內容（v0.44）。傳字串，內容沒變時封面（memo）不用重畫。 */
  bulkbuyLabel: string | undefined;
  bulkbuyText: string | undefined;
  /** 還沒開始：標示用不同的顏色。 */
  bulkbuySoon: boolean;
  on: boolean;
  /** 已經選滿：不能再選，但還是移得到、看得到資訊，所以不用 disabled。 */
  blocked: boolean;
  onToggle: (id: string, on: boolean) => void;
  onEnter: (id: string, anchor: HTMLElement) => void;
  onLeave: (id: string) => void;
}

/** 一張封面就是一個核取方塊；名稱、價格、折扣與史低給螢幕閱讀器，畫面上由資訊卡顯示。 */
const Cover = memo(function Cover({
  view: v,
  nowMs,
  bulkbuyLabel,
  bulkbuyText,
  bulkbuySoon,
  on,
  blocked,
  onToggle,
  onEnter,
  onLeave,
}: CoverProps) {
  const s = v.snapshot;
  const onSale = s !== undefined && isOnSale(s, nowMs);
  return (
    <li>
      <label
        // content-visibility：捲動區外的封面不排版也不畫，上千件時才順
        className="group relative block aspect-[4/3] [content-visibility:auto] cursor-pointer overflow-hidden rounded-lg bg-placeholder ring-1 ring-line-strong hover:ring-2 hover:ring-accent has-checked:ring-3 has-checked:ring-accent has-focus-visible:outline-3 has-focus-visible:outline-offset-4 has-focus-visible:outline-accent has-aria-disabled:cursor-not-allowed"
        // 觸控沒有「移上去」：點一下就選取並顯示，手指離開後留著，點別的地方才關；捲動時（cancel）不顯示
        onPointerEnter={(e) => onEnter(v.id, e.currentTarget)}
        onPointerLeave={(e) => e.pointerType !== 'touch' && onLeave(v.id)}
        onPointerCancel={() => onLeave(v.id)}
      >
        <input
          type="checkbox"
          className="sr-only"
          checked={on}
          aria-disabled={blocked}
          data-pick={v.id}
          onChange={() => onToggle(v.id, on)}
          onFocus={(e) => e.target.matches(':focus-visible') && onEnter(v.id, e.target.parentElement!)}
          onBlur={() => onLeave(v.id)}
        />
        <span className="sr-only">
          {v.title}，{s ? s.available ? <Money yen={s.price} /> : '目前查不到' : '還沒有價格'}
          {onSale && `，${s.discountRate}% OFF`}
          {s?.available && (
            <>
              ，<LowestLine view={v} nowMs={nowMs} />
            </>
          )}
          {bulkbuyText && `，${bulkbuyText}`}
        </span>
        <WorkImage
          url={v.imageUrl}
          className={`size-full object-contain ${blocked ? 'opacity-40' : ''}`}
          fallback={
            // 有合購標示時名稱往上讓，才不會被蓋住
            <span className={`flex size-full items-center justify-center p-1.5 ${bulkbuyLabel ? 'pb-7' : ''}`} aria-hidden="true">
              <span className="line-clamp-4 text-center text-xs break-all text-ink-soft">{v.title}</span>
            </span>
          }
        />
        <span
          className="absolute top-1 right-1 hidden size-5 items-center justify-center rounded-full bg-accent-solid ring-2 ring-white group-has-checked:flex"
          aria-hidden="true"
        >
          <svg viewBox="0 0 12 12" className="size-3 fill-none stroke-white stroke-2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m2.5 6.5 2.5 2.5 4.5-5.5" />
          </svg>
        </span>
        {bulkbuyLabel && (
          <span
            className={`absolute right-1 bottom-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] leading-4 font-medium ring-1 ${
              bulkbuySoon ? 'bg-surface text-ink ring-line-strong' : 'bg-accent-solid text-white ring-white'
            }`}
            aria-hidden="true"
            data-testid="cover-bulkbuy"
          >
            {bulkbuyLabel}
          </span>
        )}
      </label>
    </li>
  );
});

const CARD_GAP = 8;

/**
 * 封面旁的資訊卡：放在捲動區外面、對著視窗定位，才不會被切掉。預設在下面，放不下就放上面。
 * 滑鼠穿得過去，不會擋住要點的封面；按 Esc 或點封面以外的地方可以關掉。
 * 封面捲出捲動區時先藏起來。主要內容封面已經提供給螢幕閱讀器，所以不念。
 */
function HoverCard({ anchor, onClose, children }: { anchor: HTMLElement; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      const card = ref.current;
      if (!card) return;
      const at = anchor.getBoundingClientRect();
      const area = anchor.closest('ul')?.getBoundingClientRect();
      const inArea = area !== undefined && at.bottom > area.top && at.top < area.bottom;
      card.style.visibility = inArea && at.bottom > 0 && at.top < window.innerHeight ? 'visible' : 'hidden';
      const { width, height } = card.getBoundingClientRect();
      const [viewWidth, viewHeight] = [document.documentElement.clientWidth, window.innerHeight];
      const below = at.bottom + CARD_GAP;
      const top = below + height + CARD_GAP <= viewHeight ? below : Math.max(CARD_GAP, at.top - CARD_GAP - height);
      const left = Math.max(CARD_GAP, Math.min(at.left + at.width / 2 - width / 2, viewWidth - width - CARD_GAP));
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest('[data-testid="cover-grid"] label'))) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      className="pointer-events-none fixed top-0 left-0 z-20 w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-line-strong bg-surface p-3 text-xs text-ink-soft shadow-lg"
      aria-hidden="true"
      data-testid="work-info"
    >
      {children}
    </div>
  );
}

function WorkInfo({ work, nowMs }: { work: PickerWork; nowMs: number }) {
  const { view: v } = work;
  const s = v.snapshot;
  const onSale = s !== undefined && isOnSale(s, nowMs);
  const tags = [...(work.inCart ? ['購物車'] : []), ...(v.paused ? ['已暫停追蹤'] : v.tracked ? ['追蹤中'] : ['沒有追蹤'])];
  return (
    <>
      <p className="line-clamp-3 text-sm font-semibold break-words text-ink">{v.title}</p>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-muted">
        <span className="font-mono">{v.id}</span>
        {work.releasedAt && <span>{jstDate(work.releasedAt)} 發行</span>}
        {tags.map((t) => (
          <span key={t} className="rounded-full bg-line px-2 py-0.5 text-ink-soft">
            {t}
          </span>
        ))}
      </p>
      {s === undefined ? (
        <p className="mt-2">還沒有價格，選了之後會查一次。</p>
      ) : !s.available ? (
        <p className="mt-2">
          目前查不到（可能已下架），上次是 <Money yen={s.price} />
        </p>
      ) : (
        <>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
            <Money yen={s.price} className={`text-base font-semibold ${onSale ? 'text-sale' : 'text-ink'}`} />
            {onSale && (
              <>
                <s className="text-ink-muted">
                  <Money yen={s.officialPrice} />
                </s>
                <span className="rounded-full bg-sale-soft px-2 py-0.5 font-medium text-sale">{s.discountRate}% OFF</span>
              </>
            )}
          </p>
          {onSale && s.discountEnd && <p className="mt-1">特價到 {localMonthDayTime(s.discountEnd)}</p>}
          {saleEnded(s, nowMs) && <p className="mt-1 text-warn">特價已截止，這個價格可能不對</p>}
          <p className="mt-1">
            <LowestLine view={v} nowMs={nowMs} />
          </p>
        </>
      )}
      {work.bulkbuy && <p className="mt-1">{bulkbuyText(work.bulkbuy)}</p>}
    </>
  );
}

function LowestLine({ view, nowMs }: { view: WorkView; nowMs: number }) {
  const best = view.lowest.best;
  if (!best) return <>還沒有史低資料</>;
  return (
    <>
      史低 <Money yen={best.price} className="font-medium text-ink" />
      {best.source === 'own' && '（追蹤以來）'}
      <LowestNote view={view} nowMs={nowMs} />
    </>
  );
}

/** 接在史低後面的「現價和史低比」，資訊卡與試算作品共用。特價已經截止時不比：現價可能已經變了。 */
export function LowestNote({ view: v, nowMs }: { view: WorkView; nowMs: number }) {
  const best = v.lowest.best;
  if (!v.snapshot || !best) return null;
  switch (lowestState(v.snapshot, v.lowest, v.log, nowMs)) {
    case 'above':
      return (
        <>
          ，現價高 <Money yen={v.snapshot.price - best.price} />
        </>
      );
    case 'newLow':
      return <span className="font-medium text-sale">，現價比史低還低</span>;
    case 'lowest':
      return <span className="font-medium text-sale">，現價就是史低</span>;
    case 'ownLowest':
      return <span className="font-medium text-sale">，現價是追蹤以來最低</span>;
    case 'alone':
      return <>，還沒有別的價格可以比</>;
    case 'ended':
    case 'unknown':
      return null;
  }
}
