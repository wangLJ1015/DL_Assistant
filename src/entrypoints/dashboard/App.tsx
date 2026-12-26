// §2 F7、§6.2 儀表板：追蹤清單表格＋單一作品的走勢圖＋等待建議＋最近的通知。
// 擴充功能頁面直接讀 storage（§4.2），寫入一律送訊息給 background。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { CouponPanel } from '../../components/CouponPanel';
import { ExportButton } from '../../components/ExportButton';
import { Money, RateNote, useRate } from '../../components/Money';
import { WorkImage } from '../../components/WorkImage';
import { WorkLink } from '../../components/WorkLink';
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
import { localDate, localMonthDayTime } from '../../lib/dates';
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
import { hasOtherPrice } from '../../lib/deals';
import { extPageUrl, openTab } from '../../lib/nav';
import { formatTwd, toTwd } from '../../lib/money';
import { NOTICE_LABELS, resolveNotificationFilter } from '../../lib/notify';
import { readItems, readRecentNotifications, readSettings, readSnapshots, readStorageLock, STORAGE_KEYS } from '../../lib/storage';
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
  const cls = tone === 'warn' ? 'bg-amber-100 text-amber-900' : 'bg-blue-50 text-blue-900';
  return (
    <p role={tone === 'warn' ? 'alert' : 'status'} className={`mb-2 rounded px-3 py-2 text-sm ${cls}`} data-testid={testId}>
      {children}
    </p>
  );
}

/** 史低並列：DLWatcher 與自己的紀錄兩個數字（§3.6）。 */
function LowestDetail({ history, log, settings }: { history: HistoryRecord | undefined; log: PriceLogEntry[]; settings: Settings }) {
  const s = summarizeLowest(history, log, settings);
  if (!s.dlwatcher && !s.own) return <span className="text-gray-500">還沒有史低資料</span>;
  return (
    <div className="space-y-0.5" data-testid="lowest">
      {s.dlwatcher && (
        <div data-testid="lowest-dlwatcher">
          DLWatcher 史低 <Money yen={s.dlwatcher.price} className="font-bold text-gray-900" />（{localDate(s.dlwatcher.start)}〜
          {localDate(s.dlwatcher.end)}）<span className="ml-1 text-gray-400">資料取得於 {localDate(s.dlwatcher.fetchedAt)}</span>
          {s.dlwatcher.divergent && <span className="ml-1 text-amber-700">DLWatcher 資料與自己的紀錄差異很大</span>}
        </div>
      )}
      {s.own && (
        <div data-testid="lowest-own">
          {s.dlwatcher ? '自己的紀錄' : '史低'} <Money yen={s.own.price} className="font-bold text-gray-900" />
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
    <span className="inline-flex items-center gap-1">
      <span className="text-gray-600">目標價（日圓）</span>
      <input
        type="number"
        className="w-24 rounded border border-gray-300 px-2 py-0.5"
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
        <span className="text-gray-500" data-testid="target-twd">
          約 {formatTwd(toTwd(typed, rate))}
        </span>
      )}
      <button type="button" className="rounded bg-gray-200 px-2 py-0.5 text-xs disabled:opacity-50" disabled={busy} onClick={submit}>
        設定
      </button>
      {item.targetPrice !== undefined && (
        <button type="button" className="text-xs text-gray-500 hover:underline" disabled={busy} onClick={() => void save(undefined)}>
          清除
        </button>
      )}
    </span>
  );
}

const REASON_WITH_TARGET: Record<string, string> = { ...REASON_TEXT, invalidTarget: '目標價請輸入 0～1,000,000 的整數' };
const describe = (reason: string): string => REASON_WITH_TARGET[reason] ?? reasonText(reason) ?? '操作失敗，請稍後再試';

export function App() {
  const { data, dbOutdated } = useDashboardData();
  const lockFailed = useStorageLockFailed();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const filter = useNotificationFilter(data?.recent ?? []);
  const nowMs = Date.now();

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

  const selectedRow = rows.find((r) => r.item.id === selected);
  // 記住結果，不用每次 render 都重算；內容沒變時不重建圖表由 TrendChart 處理
  const trend = useMemo(
    () => (data && selectedRow ? buildTrend(selectedRow.history, selectedRow.log, data.settings) : null),
    [data, selectedRow],
  );

  if (!data)
    return (
      <main className="mx-auto max-w-5xl p-4 text-sm text-gray-900">
        <p className="text-gray-500">載入中…</p>
      </main>
    );
  const pausedSince = dlwatcherPausedSince(data.settings);

  return (
    <main className="mx-auto max-w-5xl p-4 text-sm text-gray-900">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-lg font-bold">DL_Assistant 儀表板</h1>
        <div className="flex gap-1">
          <button
            type="button"
            className="rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100"
            onClick={() => void openTab(extPageUrl('planner'))}
          >
            購買試算
          </button>
          <button
            type="button"
            className="rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100"
            onClick={() => void openTab(extPageUrl('options'))}
          >
            設定
          </button>
          <ExportButton />
        </div>
      </div>

      {dbOutdated && <Banner tone="warn">擴充功能已更新，請重新整理這個頁面。</Banner>}
      {lockFailed && <Banner tone="warn">這個 Chrome 版本無法限制網頁程式讀取擴充功能的資料。請更新 Chrome。</Banner>}
      {pausedSince && (
        <Banner tone="warn">
          DLWatcher 似乎已停止服務，已改用自己的紀錄（{localDate(pausedSince)} 自動暫停）。
          <button type="button" className="ml-1 text-blue-700 underline" onClick={() => void run('__dlw', { type: 'resumeDlwatcher' })}>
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

      {rows.length === 0 ? (
        <p className="text-gray-500">{data.items.length === 0 ? '還沒有追蹤任何作品。' : '這則通知涵蓋的作品都不在追蹤清單裡了。'}</p>
      ) : (
        <div className="overflow-x-auto rounded border border-gray-200">
          <table className="w-full border-collapse text-left">
            <thead className="bg-gray-50 text-xs text-gray-600">
              <tr>
                <th className="p-2 font-medium">作品</th>
                <th className="p-2 font-medium">現價</th>
                <th className="p-2 font-medium">原價</th>
                <th className="p-2 font-medium">折扣</th>
                <th className="p-2 font-medium">史低</th>
                <th className="p-2 font-medium">距史低</th>
                <th className="p-2 font-medium">折扣截止</th>
                <th className="p-2 font-medium">狀態</th>
                <th className="p-2"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Row
                  key={r.item.id}
                  r={r}
                  settings={data.settings}
                  nowMs={nowMs}
                  busy={busy.has(r.item.id)}
                  trend={selected === r.item.id ? trend : null}
                  onToggle={() => setSelected((s) => (s === r.item.id ? null : r.item.id))}
                  onAction={(msg) => void run(r.item.id, msg)}
                  onError={(reason) => setError(describe(reason))}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && <RateNote />}
      <CouponPanel list />
      <RecentNotifications recent={data.recent} />
    </main>
  );
}

function NavClearFilter() {
  // 清除篩選：回到沒有查詢參數的儀表板。用 WorkLink 不行（那是作品頁），這裡用純文字提示重新開啟即可。
  return <span className="ml-2 text-xs text-blue-900">（移除網址的 ?n= 參數即可看全部）</span>;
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
      className="mt-2 scroll-mt-32 scroll-mb-2 rounded border border-gray-200 bg-white p-3"
      aria-label={`${r.item.title || r.item.id} 的價格走勢`}
      data-testid="trend-panel"
    >
      <h2 className="mb-2 font-bold">
        價格走勢
        {hasPrice && (
          <span className="ml-2 text-xs font-normal text-gray-500">
            {trend.source === 'dlwatcher' ? 'DLWatcher 走勢（估算）' : '自己的查價紀錄'}
            {rate && '，過去的價格也用目前的匯率換算'}
          </span>
        )}
      </h2>
      {hasPrice ? (
        <TrendChart trend={trend} rate={rate} />
      ) : (
        <p className="text-gray-500" data-testid="trend-empty">
          還沒有走勢資料，查到價格後就會顯示。
        </p>
      )}
      <div className="mt-2 text-xs text-gray-600">
        <LowestDetail history={r.history} log={r.log} settings={settings} />
      </div>
    </section>
  );
}

interface RowProps {
  r: RowView;
  settings: Settings;
  nowMs: number;
  busy: boolean;
  /** 這一列展開時的走勢；沒有展開是 null。 */
  trend: Trend | null;
  onToggle: () => void;
  onAction: (msg: ExtMessage) => void;
  onError: (reason: string) => void;
}

function Row({ r, settings, nowMs, busy, trend, onToggle, onAction, onError }: RowProps) {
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
    if (!snap?.available || !best) return '—';
    const d = snap.price - best.price;
    if (d < 0)
      return (
        <span className="text-red-600">
          創新低 <Money yen={-d} stacked />
        </span>
      );
    if (d === 0) {
      if (low.dlwatcher) return <span className="text-red-600">與史低同價</span>;
      // 只有自己的紀錄：不說「史低」，而且要有別的價格可以比（v0.30）
      if (hasOtherPrice(snap, log)) return <span className="text-red-600">追蹤以來最低</span>;
      return <span title="只有自己的紀錄，而且還沒有別的價格可以比">—</span>;
    }
    return <Money yen={d} sign="+" stacked />;
  })();

  return (
    <>
      <tr className={`border-t border-gray-100 align-top ${selected ? 'bg-blue-50' : ''}`} data-work-id={item.id}>
        <td className="max-w-xs p-2">
          <div className="flex gap-2">
            <WorkLink site={item.site} id={item.id} className="shrink-0">
              <WorkImage url={item.imageUrl} className="h-12 w-16 rounded object-cover" />
            </WorkLink>
            <div className="min-w-0">
              <WorkLink site={item.site} id={item.id} className="line-clamp-2 text-blue-700 hover:underline">
                {item.title || item.id}
              </WorkLink>
              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-gray-500">
                <span className="font-mono">{item.id}</span>
                {item.paused && <span className="rounded bg-gray-200 px-1 text-gray-700">已暫停</span>}
                {history?.saleCount !== undefined && <span>累計打折 {history.saleCount} 次</span>}
              </div>
            </div>
          </div>
        </td>
        <td className="p-2">
          {snap?.available ? (
            <Money yen={snap.price} className={onSale ? 'font-bold text-red-600' : 'font-bold'} stacked />
          ) : snap ? (
            <span className="text-gray-500">
              查不到，上次是 <Money yen={snap.price} stacked />
            </span>
          ) : misses > 0 ? (
            <span className="text-gray-500">查不到這個作品</span>
          ) : (
            <span className="text-gray-500">還沒有價格</span>
          )}
        </td>
        <td className="p-2 text-gray-600">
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
        <td className="p-2">{onSale && snap ? <span className="text-red-600">{snap.discountRate}% OFF</span> : '—'}</td>
        <td className="p-2">
          {best ? <Money yen={best.price} className="font-medium" stacked /> : <span className="text-gray-500">—</span>}
        </td>
        <td className="p-2 whitespace-nowrap" data-testid="distance">
          {distance}
        </td>
        <td className="p-2 text-gray-600" data-testid="discount-end">
          {snap ? discountEndText(snap, nowMs) : '—'}
        </td>
        <td className="p-2">
          {suggestWait && (
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800" data-testid="wait-suggest">
              通常還會更便宜
            </span>
          )}
          {misses >= NOT_FOUND_SUGGEST_REMOVE && <span className="block text-xs text-amber-700">連續 {misses} 次查不到</span>}
        </td>
        <td className="p-2 text-right whitespace-nowrap">
          <button type="button" className="text-xs text-blue-700 hover:underline" onClick={onToggle} aria-expanded={selected}>
            {selected ? '收合' : '走勢'}
          </button>
        </td>
      </tr>
      {trend && (
        <tr className="bg-blue-50/40">
          <td colSpan={9} className="p-2">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <TargetEditor item={item} onError={onError} />
              <button
                type="button"
                className="rounded bg-gray-200 px-2 py-0.5 disabled:opacity-50"
                disabled={busy}
                onClick={() => onAction({ type: 'setPaused', id: item.id, paused: !item.paused })}
              >
                {item.paused ? '恢復追蹤' : '暫停追蹤'}
              </button>
              <button
                type="button"
                className="rounded bg-gray-200 px-2 py-0.5 disabled:opacity-50"
                disabled={busy}
                onClick={() => onAction({ type: 'recheck', ids: [item.id] })}
              >
                重新查價
              </button>
              <button
                type="button"
                className="text-gray-500 hover:text-red-600 disabled:opacity-50"
                disabled={busy}
                onClick={() => onAction({ type: 'untrack', id: item.id })}
              >
                移除
              </button>
              <span className="ml-auto text-gray-500">{lastOk ? `最後成功查價 ${localDate(lastOk)}` : '還沒有成功查價'}</span>
            </div>
            <TrendPanel r={r} trend={trend} settings={settings} />
          </td>
        </tr>
      )}
    </>
  );
}

/** §6.2：最近的通知，系統通知被 Windows 擋掉時也看得到。 */
function RecentNotifications({ recent }: { recent: RecentNotification[] }) {
  if (recent.length === 0) return null;
  return (
    <section className="mt-6" aria-label="最近的通知">
      <h2 className="mb-2 font-bold">最近的通知</h2>
      <ul className="divide-y divide-gray-100 rounded border border-gray-200" data-testid="recent-notifications">
        {recent.map((n) => (
          <li key={n.notificationId} className="p-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{n.rules.map((r) => NOTICE_LABELS[r]).join('、')}</span>
              <span className="text-xs text-gray-400">{localDate(n.at)}</span>
            </div>
            <p className="mt-0.5 whitespace-pre-line text-gray-700">{n.text}</p>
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
