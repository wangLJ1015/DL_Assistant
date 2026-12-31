// §2 F7、§6.2 儀表板：追蹤清單表格＋單一作品的走勢圖＋等待建議＋最近的通知。
// 擴充功能頁面直接讀 storage（§4.2），寫入一律送訊息給 background。
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { CouponPanel } from '../../components/CouponPanel';
import { ExportButton } from '../../components/ExportButton';
import { Money, RateNote, useRate } from '../../components/Money';
import { Logo } from '../../components/Logo';
import { ThemeSwitch } from '../../components/Theme';
import { BUTTON, BUTTON_QUIET, CARD, PAGE } from '../../components/ui';
import { useBulkbuyClock } from '../../components/useBulkbuy';
import { WorkFilterBar } from '../../components/WorkFilterBar';
import { WorkImage } from '../../components/WorkImage';
import { WorkLink } from '../../components/WorkLink';
import { bulkbuyLabel, bulkbuyText, groupByBulkbuy, type BulkbuyGroup } from '../../lib/bulkbuy';
import type { ExtMessage } from '../../lib/messages';
import {
  NOT_FOUND_SUGGEST_REMOVE,
  type HistoryRecord,
  type PriceLogEntry,
  type PriceSnapshot,
  type RecentNotification,
  type Settings,
  type TrackedItem,
} from '../../lib/models';
import { isOnSale } from '../../lib/rules';
import { jstDate, localDate, localMonthDayTime } from '../../lib/dates';
import { REASON_TEXT, reasonText, send } from '../../lib/ext-client';
import { onDbVersionChange, readAllHistory, readAllPriceLogs } from '../../lib/db';
import {
  buildTrend,
  dlwatcherPausedSince,
  isDlwatcherActive,
  lastAvailableAt,
  shouldSuggestWait,
  summarizeLowest,
  type Trend,
} from '../../lib/history';
import { countPriced, endsSoon, findDeals, lowestState, saleClock } from '../../lib/deals';
import { extPageUrl, goToPage } from '../../lib/nav';
import { formatTwd, toTwd } from '../../lib/money';
import { NOTICE_LABELS, resolveNotificationFilter } from '../../lib/notify';
import { readItems, readRecentNotifications, readSettings, readSnapshots, readStorageLock, STORAGE_KEYS } from '../../lib/storage';
import { applyWorkFilter, NO_FILTER, TABLE_SORT_OPTIONS, toListedWork, type SortKey, type WorkFilter } from '../../lib/work-list';
import { SortHeader } from './SortHeader';
import { TrendChart } from './TrendChart';

interface Data {
  items: TrackedItem[];
  snapshots: Map<string, PriceSnapshot>;
  settings: Settings;
  histories: Map<string, HistoryRecord>;
  logs: Map<string, PriceLogEntry[]>;
  recent: RecentNotification[];
}

const WATCHED_KEYS = [
  STORAGE_KEYS.items,
  STORAGE_KEYS.snapshots,
  STORAGE_KEYS.settings,
  STORAGE_KEYS.recentNotifications,
  STORAGE_KEYS.queues,
] as const;

function useDashboardData(): { data: Data | null; dbOutdated: boolean } {
  const [data, setData] = useState<Data | null>(null);
  const [dbOutdated, setDbOutdated] = useState(false);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [items, snapshots, settings, histories, logs, recent] = await Promise.all([
        readItems(),
        readSnapshots(),
        readSettings(),
        readAllHistory().catch(() => new Map<string, HistoryRecord>()),
        readAllPriceLogs().catch(() => new Map<string, PriceLogEntry[]>()),
        readRecentNotifications().catch(() => [] as RecentNotification[]),
      ]);
      if (alive && mine === seq)
        setData({
          items: [...items.values()].sort((a, b) => b.addedAt.localeCompare(a.addedAt)),
          snapshots,
          settings,
          histories,
          logs,
          recent,
        });
    };
    void load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && WATCHED_KEYS.some((k) => k in changes)) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    const offDb = onDbVersionChange(() => setDbOutdated(true));
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
      offDb();
    };
  }, []);
  return { data, dbOutdated };
}

/** §6.2：`?n=<notificationId>` 篩選。判斷邏輯在 notify.ts 的 resolveNotificationFilter（純函式，可單元測試）。 */
function useNotificationFilter(recent: RecentNotification[]): RecentNotification | null {
  return useMemo(() => resolveNotificationFilter(new URLSearchParams(window.location.search).getAll('n'), recent), [recent]);
}

/** 折扣截止欄（§5.5）：截止日異常時顯示「截止時間異常」，打折中顯示截止時間或「不明」。 */
function discountEndText(snap: PriceSnapshot, nowMs: number): string {
  if (snap.available && snap.isDiscount && snap.discountEndStale) return '截止時間異常';
  if (!isOnSale(snap, nowMs)) return '—';
  return snap.discountEnd ? localMonthDayTime(snap.discountEnd) : '截止時間不明';
}

interface RowView {
  item: TrackedItem;
  snap: PriceSnapshot | undefined;
  history: HistoryRecord | undefined;
  log: PriceLogEntry[];
}

function Banner({ tone, testId, children }: { tone: 'warn' | 'info'; testId?: string; children: ReactNode }) {
  const cls = tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-ink';
  return (
    <p role={tone === 'warn' ? 'alert' : 'status'} className={`mb-3 rounded-xl px-4 py-2.5 text-sm ${cls}`} data-testid={testId}>
      {children}
    </p>
  );
}

/** 史低並列：DLWatcher 與自己的紀錄兩個數字（§3.6）。 */
function LowestDetail({ history, log, settings }: { history: HistoryRecord | undefined; log: PriceLogEntry[]; settings: Settings }) {
  const s = summarizeLowest(history, log, settings);
  if (!s.dlwatcher && !s.own) return <span className="text-ink-muted">還沒有史低資料</span>;
  return (
    <div className="space-y-1" data-testid="lowest">
      {s.dlwatcher && (
        <div data-testid="lowest-dlwatcher">
          DLWatcher 史低 <Money yen={s.dlwatcher.price} className="font-semibold text-ink" />（{localDate(s.dlwatcher.start)}〜
          {localDate(s.dlwatcher.end)}）<span className="ml-1 text-ink-muted">資料取得於 {localDate(s.dlwatcher.fetchedAt)}</span>
          {s.dlwatcher.divergent && <span className="ml-1 text-warn">DLWatcher 資料與自己的紀錄差異很大</span>}
        </div>
      )}
      {s.own && (
        <div data-testid="lowest-own">
          {s.dlwatcher ? '自己的紀錄' : '史低'} <Money yen={s.own.price} className="font-semibold text-ink" />
          （自 {localDate(s.own.since)} 開始追蹤以來的最低價）
        </div>
      )}
    </div>
  );
}

/** 目標價設定（§2 F3）。 */
function TargetEditor({ item, onError }: { item: TrackedItem; onError: (reason: string) => void }) {
  const [value, setValue] = useState(item.targetPrice !== undefined ? String(item.targetPrice) : '');
  const [busy, setBusy] = useState(false);
  const rate = useRate();
  useEffect(() => setValue(item.targetPrice !== undefined ? String(item.targetPrice) : ''), [item.targetPrice]);
  const save = async (price: number | undefined) => {
    setBusy(true);
    const r = await send({ type: 'setTarget', id: item.id, price });
    setBusy(false);
    if (!r.ok) onError(r.reason);
  };
  const submit = () => {
    const t = value.trim();
    if (t === '') return void save(undefined);
    const n = Number(t);
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return onError('invalidTarget');
    void save(n);
  };
  // 目標價用日圓：用台幣的話，價格沒變、匯率變了也會達標（F11）
  const typed = /^\d{1,7}$/.test(value.trim()) ? Number(value) : undefined;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-ink-soft">目標價（日圓）</span>
      <input
        type="number"
        className="w-28 rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-ink tabular-nums focus-visible:outline-2 focus-visible:outline-accent"
        aria-label={`${item.id} 目標價`}
        value={value}
        min={0}
        max={1_000_000}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
      />
      {rate && typed !== undefined && (
        <span className="text-ink-muted tabular-nums" data-testid="target-twd">
          約 {formatTwd(toTwd(typed, rate))}
        </span>
      )}
      <button type="button" className={BUTTON} disabled={busy} onClick={submit}>
        設定
      </button>
      {item.targetPrice !== undefined && (
        <button type="button" className={BUTTON_QUIET} disabled={busy} onClick={() => void save(undefined)}>
          清除
        </button>
      )}
    </span>
  );
}

const REASON_WITH_TARGET: Record<string, string> = { ...REASON_TEXT, invalidTarget: '目標價請輸入 0～1,000,000 的整數' };
const describe = (reason: string): string => REASON_WITH_TARGET[reason] ?? reasonText(reason) ?? '操作失敗，請稍後再試';

/** 可以按標題排序的欄位，順序和表格相同。 */
const SORTABLE_COLUMNS: readonly { label: string; sortKey: SortKey }[] = [
  { label: '現價', sortKey: 'price' },
  { label: '原價', sortKey: 'official' },
  { label: '折扣', sortKey: 'discount' },
  { label: '史低', sortKey: 'lowest' },
  { label: '距史低', sortKey: 'distance' },
  { label: '折扣截止', sortKey: 'ending' },
];

export function App() {
  const { data, dbOutdated } = useDashboardData();
  const lockFailed = useStorageLockFailed();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const filter = useNotificationFilter(data?.recent ?? []);
  const [listFilter, setListFilter] = useState<WorkFilter>(NO_FILTER);
  // 頁面一直開著時，特價與合購活動也會截止：標示與摘要數字要跟著時間變
  const { campaigns, nowMs } = useBulkbuyClock();

  const run = useCallback(async (id: string, msg: ExtMessage) => {
    setBusy((s) => new Set(s).add(id));
    const r = await send(msg);
    setBusy((s) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    });
    if (!r.ok) setError(describe(r.reason));
  }, []);

  // 傳給每一列的函式要固定，<Row> 的 memo 才有用：排序時只移動，不重畫
  const toggle = useCallback((id: string) => setSelected((s) => (s === id ? null : id)), []);
  const showError = useCallback((reason: string) => setError(describe(reason)), []);

  const rows: RowView[] = useMemo(() => {
    if (!data) return [];
    const all = data.items.map((item) => ({
      item,
      snap: data.snapshots.get(item.id),
      history: data.histories.get(item.id),
      log: data.logs.get(item.id) ?? [],
    }));
    if (!filter) return all;
    const ids = new Set(filter.ids);
    return all.filter((r) => ids.has(r.item.id));
  }, [data, filter]);

  const works = useMemo(() => {
    if (!data) return null;
    return rows.map((r) => ({
      ...toListedWork(
        {
          id: r.item.id,
          title: r.item.title,
          addedAt: r.item.addedAt,
          snapshot: r.snap,
          history: r.history,
          log: r.log,
          paused: r.item.paused,
        },
        data.settings,
        nowMs,
        campaigns,
      ),
      row: r,
    }));
  }, [data, rows, nowMs, campaigns]);
  const list = useMemo(() => works && applyWorkFilter(works, listFilter), [works, listFilter]);
  const bulkbuy = useMemo(() => groupByBulkbuy(works ?? []), [works]);

  // 被篩掉的那一列也不用算走勢
  const selectedRow = list?.works.find((w) => w.id === selected)?.row;
  // 記住結果，不用每次 render 都重算；內容沒變時不重建圖表由 TrendChart 處理
  const trend = useMemo(
    () => (data && selectedRow ? buildTrend(selectedRow.history, selectedRow.log, data.settings) : null),
    [data, selectedRow],
  );

  if (!data || !list)
    return (
      <main className={PAGE}>
        <p className="text-ink-muted">載入中…</p>
      </main>
    );
  const pausedSince = dlwatcherPausedSince(data.settings);

  return (
    <main className={PAGE}>
      <header className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <h1 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight">
          <Logo />
          DL_Assistant 儀表板
        </h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <ThemeSwitch onError={(reason) => setError(describe(reason))} />
          <button type="button" className={BUTTON} onClick={() => goToPage(extPageUrl('planner'))}>
            購買試算
          </button>
          <button type="button" className={BUTTON} onClick={() => goToPage(extPageUrl('options'))}>
            設定
          </button>
          <ExportButton />
        </div>
      </header>

      {dbOutdated && <Banner tone="warn">擴充功能已更新，請重新整理這個頁面。</Banner>}
      {lockFailed && <Banner tone="warn">這個 Chrome 版本無法限制網頁程式讀取擴充功能的資料。請更新 Chrome。</Banner>}
      {pausedSince && (
        <Banner tone="warn">
          DLWatcher 似乎已停止服務，已改用自己的紀錄（{localDate(pausedSince)} 自動暫停）。
          <button type="button" className="ml-1 text-accent underline" onClick={() => void run('__dlw', { type: 'resumeDlwatcher' })}>
            重新開啟
          </button>
        </Banner>
      )}
      {error && (
        <Banner tone="warn">
          {error}
          <button type="button" className="ml-2 text-xs underline" onClick={() => setError(null)}>
            關閉
          </button>
        </Banner>
      )}
      {filter && (
        <Banner tone="info" testId="filter-banner">
          只顯示通知「{filter.text.split('\n')[0]}」涵蓋的 {filter.ids.length} 件作品。
          <NavClearFilter />
        </Banner>
      )}

      {data.items.length > 0 && !filter && <Summary data={data} nowMs={nowMs} />}

      {rows.length === 0 ? (
        <p className={`${CARD} px-4 py-10 text-center text-ink-muted`}>
          {data.items.length === 0 ? '還沒有追蹤任何作品。' : '這則通知涵蓋的作品都不在追蹤清單裡了。'}
        </p>
      ) : (
        <>
          <WorkFilterBar
            value={listFilter}
            onChange={setListFilter}
            total={rows.length}
            result={list}
            sortOptions={TABLE_SORT_OPTIONS}
            bulkbuy={bulkbuy}
            className="mb-3"
          />
          <BulkbuyLines groups={bulkbuy} selected={listFilter.bulkbuy} onSelect={(key) => setListFilter((f) => ({ ...f, bulkbuy: key }))} />
          {list.works.length === 0 ? (
            <NoMatch onClear={() => setListFilter((f) => ({ ...f, query: '', lowestOnly: false, bulkbuy: undefined }))} />
          ) : (
            // relative：表格裡的 sr-only 是絕對定位，沒有這個會跑出捲動區，窄視窗時整頁跟著左右捲
            <div className={`${CARD} @container relative overflow-x-auto`}>
              <table className="w-full border-collapse text-left">
                <thead className="bg-raised text-xs whitespace-nowrap text-ink-muted">
                  <tr>
                    <th className="py-2.5 pr-3 pl-4 font-medium">作品</th>
                    {SORTABLE_COLUMNS.map((c) => (
                      <SortHeader
                        key={c.sortKey}
                        {...c}
                        order={listFilter.order}
                        onSort={(order) => setListFilter((f) => ({ ...f, order }))}
                      />
                    ))}
                    <th className="px-2 py-2.5 font-medium xl:px-3">狀態</th>
                    <th className="sticky right-0 bg-raised py-2.5 pr-4 pl-2">
                      <span className="sr-only">展開走勢與設定</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.works.map(({ row: r, bulkbuy: b }) => (
                    <Row
                      key={r.item.id}
                      r={r}
                      settings={data.settings}
                      nowMs={saleClock(r.snap, nowMs)}
                      bulkbuyLabel={b && bulkbuyLabel(b)}
                      bulkbuyText={b && bulkbuyText(b)}
                      busy={busy.has(r.item.id)}
                      trend={selected === r.item.id ? trend : null}
                      onToggle={toggle}
                      onAction={run}
                      onError={showError}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {rows.length > 0 && <RateNote />}
      {/* 沒有通知時優惠券佔滿整行 */}
      <div className={`mt-6 grid items-start gap-4 ${data.recent.length > 0 ? 'lg:grid-cols-2' : ''}`}>
        <CouponPanel list />
        <RecentNotifications recent={data.recent} />
      </div>
    </main>
  );
}

/** 表格上方的摘要數字（v0.35）。「有優惠」的判斷和 popup 的優惠摘要相同（F9），兩邊的件數才會一致。 */
function Summary({ data, nowMs }: { data: Data; nowMs: number }) {
  const counts = countPriced(data.items, data.snapshots);
  const deals = findDeals(data.items, data.snapshots, data.histories, data.logs, data.settings, nowMs);
  const lowest = deals.filter((d) => d.tags.includes('lowest') || d.tags.includes('ownLowest')).length;
  const ending = deals.filter((d) => endsSoon(d.snapshot, nowMs)).length;
  const notes = [
    ...(counts.unpriced > 0 ? [`其中 ${counts.unpriced} 件沒有現價`] : []),
    ...(counts.paused > 0 ? [`另有 ${counts.paused} 件暫停`] : []),
  ];
  const tiles = [
    { id: 'tracked', label: '追蹤中', value: counts.priced + counts.unpriced, note: notes.join('、') || '定時查價' },
    { id: 'deals', label: '有優惠', value: deals.length, note: `特價中或低於目標價${counts.paused > 0 ? '，不含暫停的' : ''}` },
    { id: 'lowest', label: '史低特價', value: lowest, note: '含追蹤以來最低' },
    { id: 'ending', label: '即將截止', value: ending, note: '特價剩不到 24 小時' },
  ];
  return (
    <dl className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="追蹤清單摘要" data-testid="summary">
      {tiles.map((t) => (
        <div key={t.id} className={`${CARD} px-4 py-3`} data-testid={`summary-${t.id}`}>
          <dt className="text-xs text-ink-muted">{t.label}</dt>
          <dd>
            <span className={`text-2xl font-semibold ${t.value === 0 ? 'text-ink-muted' : ''}`}>{t.value}</span>
            <span className="ml-1 text-xs text-ink-muted">件</span>
            <span className="mt-0.5 block text-xs text-ink-muted">{t.note}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** 表格上方最多列幾個合購活動；通常只有一個，其他的用「合購」選單篩選。 */
const BULKBUY_LINES = 5;

/** 清單裡的合購活動，一個一行（v0.42）：每一列只放短標籤，完整內容寫在這裡一次。 */
function BulkbuyLines({
  groups,
  selected,
  onSelect,
}: {
  groups: readonly BulkbuyGroup<unknown>[];
  selected: string | undefined;
  onSelect: (key: string | undefined) => void;
}) {
  const textId = useId();
  if (groups.length === 0) return null;
  return (
    <ul className="mb-3 space-y-1.5" aria-label="合購活動" data-testid="bulkbuy-lines">
      {groups.slice(0, BULKBUY_LINES).map((g, i) => (
        <li key={g.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-accent-soft px-4 py-2 text-sm">
          <span id={`${textId}-${i}`}>
            {bulkbuyText(g)}（清單裡有 {g.works.length} 件）
          </span>
          {/* 每一行的按鈕同名：用同一行的文字說明是哪一個活動。活動代號是外部字串，id 用序號 */}
          <button
            type="button"
            aria-describedby={`${textId}-${i}`}
            className="text-xs whitespace-nowrap text-accent underline"
            onClick={() => onSelect(selected === g.key ? undefined : g.key)}
          >
            {selected === g.key ? '顯示全部作品' : '只看這些作品'}
          </button>
        </li>
      ))}
      {groups.length > BULKBUY_LINES && (
        <li className="px-4 text-xs text-ink-muted">另外還有 {groups.length - BULKBUY_LINES} 個合購活動，用上面的「合購」選單篩選。</li>
      )}
    </ul>
  );
}

function NoMatch({ onClear }: { onClear: () => void }) {
  return (
    <p className={`${CARD} px-4 py-10 text-center text-ink-muted`} data-testid="no-match">
      沒有符合的作品。
      <button type="button" className="ml-2 text-accent underline" onClick={onClear}>
        清除篩選
      </button>
    </p>
  );
}

function NavClearFilter() {
  // 清除篩選：回到沒有查詢參數的儀表板。用 WorkLink 不行（那是作品頁），這裡用純文字提示重新開啟即可。
  return <span className="ml-2 text-xs text-ink-soft">（移除網址的 ?n= 參數即可看全部）</span>;
}

/**
 * 展開列裡的走勢圖（§2 F7）。放在那一列下面，不放在表格外：清單一長，表格下面的圖在畫面外，看起來像沒有圖。
 * 展開時捲到整塊都看得到；scroll-mt 留出上面那一列作品的高度。
 */
function TrendPanel({ r, trend, settings }: { r: RowView; trend: Trend; settings: Settings }) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // 一定要用大括號：新版 Chrome 的 scrollIntoView() 會回傳 Promise，直接回傳會被 React 當成清理函式呼叫，整頁當掉
    void ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  const rate = useRate();
  const hasPrice = trend.segments.some((s) => s.price !== null);
  return (
    <section
      ref={ref}
      className="mt-3 scroll-mt-32 scroll-mb-3 rounded-xl border border-line bg-surface p-4"
      aria-label={`${r.item.title || r.item.id} 的價格走勢`}
      data-testid="trend-panel"
    >
      <h2 className="mb-3 font-semibold">
        價格走勢
        {hasPrice && (
          <span className="ml-2 text-xs font-normal text-ink-muted">
            {trend.source === 'dlwatcher' ? 'DLWatcher 走勢（估算）' : '自己的查價紀錄'}
            {rate && '，過去的價格也用目前的匯率換算'}
          </span>
        )}
      </h2>
      {hasPrice ? (
        <TrendChart trend={trend} rate={rate} />
      ) : (
        <p className="py-6 text-center text-ink-muted" data-testid="trend-empty">
          還沒有走勢資料，查到價格後就會顯示。
        </p>
      )}
      <div className="mt-3 border-t border-line pt-3 text-xs text-ink-soft">
        <LowestDetail history={r.history} log={r.log} settings={settings} />
      </div>
    </section>
  );
}

interface RowProps {
  r: RowView;
  settings: Settings;
  /** saleClock()：只用來判斷特價截止了沒有。 */
  nowMs: number;
  /** 合購活動的短標籤與完整說明；用字串傳，memo 才有用。 */
  bulkbuyLabel: string | undefined;
  bulkbuyText: string | undefined;
  busy: boolean;
  /** 這一列展開時的走勢；沒有展開是 null。 */
  trend: Trend | null;
  onToggle: (id: string) => void;
  onAction: (id: string, msg: ExtMessage) => Promise<void>;
  onError: (reason: string) => void;
}

const Row = memo(function Row({ r, settings, nowMs, bulkbuyLabel, bulkbuyText, busy, trend, onToggle, onAction, onError }: RowProps) {
  const selected = trend !== null;
  const { item, snap, history, log } = r;
  const onSale = snap ? isOnSale(snap, nowMs) : false;
  const low = summarizeLowest(history, log, settings);
  const best = low.best;
  const misses = item.notFoundCount ?? 0;
  const days = isDlwatcherActive(settings) ? history?.discountDaysLastYear : undefined;
  const suggestWait = snap?.available ? shouldSuggestWait(snap.price, best?.price, days) : false;
  // 沒有 priceLog 時才看快照；這次查不到的 checkedAt 不是成功的查價
  const lastOk = lastAvailableAt(log) ?? (snap?.available ? snap.checkedAt : undefined);

  const distance = (() => {
    const none = (why?: string) => (
      <span className="text-ink-muted" title={why}>
        —
      </span>
    );
    if (!snap || !best) return none();
    switch (lowestState(snap, low, log, nowMs)) {
      case 'newLow':
        return (
          <span className="font-medium text-sale">
            創新低 <Money yen={best.price - snap.price} stacked />
          </span>
        );
      case 'lowest':
        return <span className="font-medium text-sale">與史低同價</span>;
      case 'ownLowest':
        // 只有自己的紀錄：不說「史低」（v0.30）
        return <span className="font-medium text-sale">追蹤以來最低</span>;
      case 'above':
        return <Money yen={snap.price - best.price} sign="+" stacked />;
      case 'alone':
        return none('只有自己的紀錄，而且還沒有別的價格可以比');
      case 'ended':
        return none('特價已經截止，還沒有重新查價');
      case 'unknown':
        return none();
    }
  })();

  return (
    <>
      <tr
        className={`border-t border-line align-top tabular-nums transition-colors ${selected ? 'bg-accent-soft' : 'bg-surface hover:bg-raised'}`}
        data-work-id={item.id}
      >
        <td className="max-w-sm min-w-48 py-3 pr-2 pl-4 xl:min-w-60 xl:pr-3">
          <div className="flex gap-3">
            <WorkLink site={item.site} id={item.id} className="shrink-0">
              <WorkImage url={item.imageUrl} className="h-12 w-16 rounded-lg object-cover xl:h-14 xl:w-[4.75rem]" />
            </WorkLink>
            <div className="min-w-0">
              <WorkLink site={item.site} id={item.id} className="line-clamp-2 font-medium text-ink hover:text-accent hover:underline">
                {item.title || item.id}
              </WorkLink>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                <span className="font-mono">{item.id}</span>
                {snap?.releasedAt && <span data-testid="released">{jstDate(snap.releasedAt)} 發行</span>}
                {item.paused && <span className="rounded-full bg-line px-2 py-0.5 text-ink-soft">已暫停</span>}
                {history?.saleCount !== undefined && <span>累計打折 {history.saleCount} 次</span>}
              </div>
            </div>
          </div>
        </td>
        <td className="px-2 py-3 xl:px-3">
          {snap?.available ? (
            <Money yen={snap.price} className={`text-base/5 font-semibold ${onSale ? 'text-sale' : 'text-ink'}`} stacked />
          ) : snap ? (
            <span className="text-ink-muted">
              查不到，上次是 <Money yen={snap.price} stacked />
            </span>
          ) : misses > 0 ? (
            <span className="text-ink-muted">查不到這個作品</span>
          ) : (
            <span className="text-ink-muted">還沒有價格</span>
          )}
        </td>
        <td className="px-2 py-3 xl:px-3 text-ink-muted">
          {snap && onSale ? (
            <s>
              <Money yen={snap.officialPrice} stacked />
            </s>
          ) : snap ? (
            <Money yen={snap.officialPrice} stacked />
          ) : (
            '—'
          )}
        </td>
        <td className="px-2 py-3 xl:px-3 whitespace-nowrap">
          {onSale && snap ? (
            <span className="rounded-full bg-sale-soft px-2 py-0.5 text-xs font-medium text-sale">{snap.discountRate}% OFF</span>
          ) : (
            <span className="text-ink-muted">—</span>
          )}
          {bulkbuyLabel && (
            <span className="mt-1.5 block text-xs text-ink-soft" title={bulkbuyText} data-testid="bulkbuy">
              <span aria-hidden="true">{bulkbuyLabel}</span>
              <span className="sr-only">{bulkbuyText}</span>
            </span>
          )}
        </td>
        <td className="px-2 py-3 xl:px-3">
          {best ? <Money yen={best.price} className="font-medium" stacked /> : <span className="text-ink-muted">—</span>}
        </td>
        <td className="px-2 py-3 xl:px-3 whitespace-nowrap" data-testid="distance">
          {distance}
        </td>
        <td className="px-2 py-3 xl:px-3 whitespace-nowrap text-ink-soft" data-testid="discount-end">
          {snap ? discountEndText(snap, nowMs) : '—'}
        </td>
        <td className="px-2 py-3 xl:px-3">
          {suggestWait && (
            <span
              className="rounded-full bg-good-soft px-2 py-0.5 text-xs font-medium whitespace-nowrap text-good"
              data-testid="wait-suggest"
            >
              通常還會更便宜
            </span>
          )}
          {misses >= NOT_FOUND_SUGGEST_REMOVE && (
            <span className="mt-1 block text-xs whitespace-nowrap text-warn">連續 {misses} 次查不到</span>
          )}
        </td>
        {/* 視窗窄時表格左右捲，按鈕固定在右邊；底色跟著那一列，才蓋得住捲到下面的字 */}
        <td className="sticky right-0 bg-inherit py-3 pr-4 pl-2 text-right whitespace-nowrap">
          <button type="button" className={BUTTON} onClick={() => onToggle(item.id)} aria-expanded={selected}>
            {selected ? '收合' : '走勢'}
            <svg
              viewBox="0 0 12 12"
              className={`size-3 fill-none stroke-current stroke-[1.5] transition-transform ${selected ? 'rotate-180' : ''}`}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m3 4.5 3 3 3-3" />
            </svg>
          </button>
        </td>
      </tr>
      {trend && (
        <tr className="bg-accent-soft">
          <td colSpan={9} className="px-4 pt-1 pb-4">
            {/* 寬度跟著看得到的範圍（100cqw 是捲動區的寬度），表格比視窗寬時走勢圖才不會被切掉 */}
            <div className="sticky left-4 w-[calc(100cqw-2rem)]">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <TargetEditor item={item} onError={onError} />
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy}
                  onClick={() => void onAction(item.id, { type: 'setPaused', id: item.id, paused: !item.paused })}
                >
                  {item.paused ? '恢復追蹤' : '暫停追蹤'}
                </button>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy}
                  onClick={() => void onAction(item.id, { type: 'recheck', ids: [item.id] })}
                >
                  重新查價
                </button>
                <button
                  type="button"
                  className={`${BUTTON_QUIET} hover:text-sale`}
                  disabled={busy}
                  onClick={() => void onAction(item.id, { type: 'untrack', id: item.id })}
                >
                  移除
                </button>
                <span className="ml-auto text-ink-muted">{lastOk ? `最後成功查價 ${localDate(lastOk)}` : '還沒有成功查價'}</span>
              </div>
              <TrendPanel r={r} trend={trend} settings={settings} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
});

/** §6.2：最近的通知，系統通知被 Windows 擋掉時也看得到。 */
function RecentNotifications({ recent }: { recent: RecentNotification[] }) {
  if (recent.length === 0) return null;
  return (
    <section className={`${CARD} overflow-hidden`} aria-label="最近的通知">
      <h2 className="px-4 pt-3 pb-3 font-semibold">最近的通知</h2>
      {/* 最多 50 則：在區塊裡捲動，不把頁面拉得很長 */}
      <ul
        className="max-h-[32rem] divide-y divide-line overflow-y-auto border-t border-line"
        tabIndex={0}
        aria-label="最近的通知清單"
        data-testid="recent-notifications"
      >
        {recent.map((n) => (
          <li key={n.notificationId} className="px-4 py-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{n.rules.map((r) => NOTICE_LABELS[r]).join('、')}</span>
              <span className="text-xs text-ink-muted">{localDate(n.at)}</span>
            </div>
            <p className="mt-0.5 whitespace-pre-line text-ink-soft">{n.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** setAccessLevel 失敗時顯示警告（§4.2）。 */
function useStorageLockFailed(): boolean {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    readStorageLock().then(
      (s) => setFailed(s?.ok === false),
      () => undefined,
    );
  }, []);
  return failed;
}
