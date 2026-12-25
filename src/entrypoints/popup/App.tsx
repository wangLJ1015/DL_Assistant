import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { CouponPanel } from '../../components/CouponPanel';
import { NavLink } from '../../components/NavLink';
import { LookupPanel, useIsTracked } from '../../components/LookupPanel';
import { TwdPrice } from '../../components/TwdPrice';
import { WorkImage } from '../../components/WorkImage';
import { WorkLink } from '../../components/WorkLink';
import { isWorkId, workIdFromUrl } from '../../lib/ids';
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
import { jstDate, localDate, localMonthDayTime, nowIso } from '../../lib/dates';
import { countPriced, endsSoon, findDeals, type DealTag } from '../../lib/deals';
import { extPageUrl, openTab } from '../../lib/nav';
import { reasonText, send } from '../../lib/ext-client';
import { onDbVersionChange, readAllHistory, readAllPriceLogs } from '../../lib/db';
import { summarizeLowest } from '../../lib/history';
import { NOTICE_LABELS } from '../../lib/notify';
import {
  readDailyAutoAdd,
  readItems,
  readRecentNotifications,
  readSettings,
  readSnapshots,
  readStorageLock,
  STORAGE_KEYS,
} from '../../lib/storage';

interface Data {
  items: TrackedItem[];
  snapshots: Map<string, PriceSnapshot>;
  settings: Settings;
  /** DLWatcher 的史低與歷史、自己的查價紀錄（IndexedDB，§5.3）。 */
  histories: Map<string, HistoryRecord>;
  logs: Map<string, PriceLogEntry[]>;
  /** 今天因為上限沒有自動加入的件數（§3.2.4）。 */
  autoAddSkipped: number;
  recent: RecentNotification[];
}

/** 這些 key 變動時重新讀取。IndexedDB 沒有變動事件：background 每處理完一件就會寫回 queues，跟著重讀。 */
const WATCHED_KEYS = [
  STORAGE_KEYS.items,
  STORAGE_KEYS.snapshots,
  STORAGE_KEYS.dailyAutoAdd,
  STORAGE_KEYS.settings,
  STORAGE_KEYS.queues,
  STORAGE_KEYS.recentNotifications,
] as const;

/** 擴充功能頁面直接讀 storage，並用 onChanged 更新（§4.2）。 */
function useTrackedData(): { data: Data | null; dbOutdated: boolean } {
  const [data, setData] = useState<Data | null>(null);
  const [dbOutdated, setDbOutdated] = useState(false);
  useEffect(() => {
    let alive = true;
    // 讀取可能晚到：只採用最新一次的結果（M3 審查：舊的結果不能蓋掉新的）
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [items, snapshots, settings, daily, histories, logs, recent] = await Promise.all([
        readItems(),
        readSnapshots(),
        readSettings(),
        readDailyAutoAdd(jstDate(nowIso())),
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
          autoAddSkipped: daily.skipped,
          recent,
        });
    };
    void load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && WATCHED_KEYS.some((k) => k in changes)) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    // §4.2：資料庫被新版本升級時關閉連線，提示重新開啟
    const offDb = onDbVersionChange(() => setDbOutdated(true));
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
      offDb();
    };
  }, []);
  return { data, dbOutdated };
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

const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;

/** 史低：DLWatcher 與自己的紀錄兩個數字並列（§3.6）。 */
function LowestCell({ id, data }: { id: string; data: Data }) {
  const s = summarizeLowest(data.histories.get(id), data.logs.get(id) ?? [], data.settings);
  if (!s.dlwatcher && !s.own) return <div className="text-xs text-gray-500">還沒有史低資料</div>;
  return (
    <div className="mt-0.5 space-y-0.5 text-xs text-gray-600" data-testid="lowest">
      {s.dlwatcher && (
        <div data-testid="lowest-dlwatcher">
          史低 <span className="font-bold text-gray-900">{yen(s.dlwatcher.price)}</span>（{localDate(s.dlwatcher.start)}〜
          {localDate(s.dlwatcher.end)}）<span className="text-gray-400">DLWatcher</span>
          {/* §3.6：保留下來的資料要看得出是什麼時候取得的，一律標示 */}
          <span className="ml-1 text-gray-400" data-testid="lowest-fetched">
            資料取得於 {localDate(s.dlwatcher.fetchedAt)}
          </span>
          {s.dlwatcher.divergent && <span className="ml-1 text-amber-700">DLWatcher 資料與自己的紀錄差異很大</span>}
        </div>
      )}
      {s.own && (
        <div data-testid="lowest-own">
          {s.dlwatcher ? '自己的紀錄' : '史低'} <span className="font-bold text-gray-900">{yen(s.own.price)}</span>
          （自 {localDate(s.own.since)} 開始追蹤以來的最低價）
        </div>
      )}
    </div>
  );
}

const DEALS_SHOWN = 5;
const RECENT_SHOWN = 3;
const DEAL_TAG_TEXT: Record<DealTag, string> = { lowest: '史低', ownLowest: '追蹤以來最低', target: '低於目標價' };

/** F9：目前有優惠的追蹤作品。完整的清單在下面和儀表板。 */
function Deals({ data }: { data: Data }) {
  const nowMs = Date.now();
  const deals = findDeals(data.items, data.snapshots, data.histories, data.logs, data.settings, nowMs);
  if (data.items.length === 0) return null;
  const { priced, unpriced, paused } = countPriced(data.items, data.snapshots);
  const none = priced > 0 ? '追蹤的作品目前沒有優惠' : unpriced > 0 ? '還沒有價格資料' : '追蹤的作品都已暫停';
  const notes = [
    ...(priced > 0 && unpriced > 0 ? [`${unpriced} 件還沒有價格資料`] : []),
    ...(paused > 0 && priced + unpriced > 0 ? [`不含暫停追蹤的 ${paused} 件`] : []),
  ];
  return (
    <section className="mb-3 rounded border border-gray-200 p-2" aria-label="目前有優惠的作品" data-testid="deals">
      <h2 className="font-bold">{deals.length > 0 ? `${deals.length} 件追蹤作品有優惠` : none}</h2>
      {deals.length > 0 && (
        <ul className="mt-1 space-y-1">
          {deals.slice(0, DEALS_SHOWN).map(({ item, snapshot: s, tags }) => (
            <li key={item.id} data-deal-id={item.id}>
              <WorkLink site={item.site} id={item.id} className="line-clamp-1 text-blue-700 hover:underline">
                {item.title || item.id}
              </WorkLink>
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-gray-600">
                <span className="text-sm font-bold text-red-600">{yen(s.price)}</span>
                {isOnSale(s, nowMs) && <span>{s.discountRate}% OFF</span>}
                {tags.map((t) => (
                  <span key={t} className="rounded bg-red-50 px-1 text-red-700">
                    {DEAL_TAG_TEXT[t]}
                  </span>
                ))}
                {isOnSale(s, nowMs) && s.discountEnd && (
                  <span className={endsSoon(s, nowMs) ? 'font-bold text-amber-800' : ''}>{localMonthDayTime(s.discountEnd)} 截止</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {deals.length > DEALS_SHOWN && (
        <p className="mt-1 text-xs text-gray-500">還有 {deals.length - DEALS_SHOWN} 件，見下面的清單或儀表板</p>
      )}
      {notes.length > 0 && <p className="mt-1 text-xs text-gray-500">{notes.join('；')}</p>}
    </section>
  );
}

/** F9：最近的通知；系統通知被 Windows 擋掉時也看得到（§6.2）。全部的在儀表板。 */
function RecentNotices({ recent }: { recent: RecentNotification[] }) {
  if (recent.length === 0) return null;
  return (
    <section className="mb-3 rounded border border-gray-200 p-2" aria-label="最近的通知" data-testid="popup-recent">
      <h2 className="font-bold">最近的通知</h2>
      <ul className="mt-1 space-y-1">
        {recent.slice(0, RECENT_SHOWN).map((n) => (
          <li key={n.notificationId} className="text-xs">
            <div className="flex items-baseline justify-between gap-2 text-gray-500">
              <span>
                {n.rules.map((r) => NOTICE_LABELS[r]).join('、')}・{localMonthDayTime(n.at)}
              </span>
              {n.ids.length > 0 && (
                <button
                  type="button"
                  className="shrink-0 text-blue-700 hover:underline"
                  onClick={() => void openTab(extPageUrl('dashboard', { n: n.notificationId }))}
                >
                  在儀表板查看
                </button>
              )}
            </div>
            <p className="line-clamp-2 break-words whitespace-pre-line text-gray-700">{n.text}</p>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-gray-500">如果收不到通知，請確認 Windows 設定 → 系統 → 通知裡的 Google Chrome 已開啟。</p>
    </section>
  );
}

/** 目前分頁是 DLsite 作品頁時的作品編號（有 www.dlsite.com 的 host permission，所以讀得到分頁網址；其他網站讀不到）。 */
function useActiveWorkId(): string | undefined {
  const [id, setId] = useState<string>();
  useEffect(() => {
    browser.tabs.query({ active: true, currentWindow: true }).then(
      ([tab]) => setId(tab?.url === undefined ? undefined : workIdFromUrl(tab.url)),
      () => undefined,
    );
  }, []);
  return id;
}

/** F12：popup 的「查詢這個作品」。已經在追蹤清單裡的作品，下面的清單就看得到。 */
function ActiveWork({ id }: { id: string }) {
  const tracked = useIsTracked(id);
  // 查詢後按「加入追蹤」時不要把結果收起來：只在打開 popup 時就已經追蹤的才不顯示
  const [hidden, setHidden] = useState<boolean>();
  if (hidden === undefined && tracked !== undefined) setHidden(tracked);
  if (hidden !== false) return null;
  return (
    <section className="mb-3 rounded border border-gray-200 p-2" aria-label="目前分頁的作品" data-testid="active-work">
      <h2 className="mb-1 text-xs text-gray-500">
        目前分頁的作品 <span className="font-mono">{id}</span>
      </h2>
      <LookupPanel key={id} id={id} />
    </section>
  );
}

/** DLWatcher 開關與說明（§3.3），被自動暫停時顯示重新開啟（§3.6）。 */
function DlwatcherSettings({ settings, onError }: { settings: Settings; onError: (reason: string) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (msg: ExtMessage) => {
    setBusy(true);
    const r = await send(msg);
    setBusy(false);
    if (!r.ok) onError(r.reason);
  };
  return (
    <details className="mt-3 border-t border-gray-200 pt-2" open={settings.dlwatcherAutoPausedAt !== undefined}>
      <summary className="cursor-pointer text-xs text-gray-600">設定</summary>
      {settings.dlwatcherAutoPausedAt && (
        <p role="status" className="mt-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900" data-testid="dlwatcher-paused">
          DLWatcher 似乎已停止服務，已改用自己的紀錄（{localDate(settings.dlwatcherAutoPausedAt)} 自動暫停）。
          <button
            type="button"
            className="ml-1 text-blue-700 underline"
            disabled={busy}
            onClick={() => void run({ type: 'resumeDlwatcher' })}
          >
            重新開啟
          </button>
        </p>
      )}
      <label className="mt-2 flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          data-testid="dlwatcher-enabled"
          checked={settings.dlwatcherEnabled}
          disabled={busy}
          onChange={(e) => void run({ type: 'setSettings', partial: { dlwatcherEnabled: e.target.checked } })}
        />
        <span>
          使用 DLWatcher 的史低與價格走勢
          <span className="block text-gray-500">
            只有你按「查史低」或作品在追蹤清單裡時，才會把作品編號送給 DLWatcher。關閉後只用自己的查價紀錄。
          </span>
        </span>
      </label>
      <label className="mt-2 flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          data-testid="show-badge"
          checked={settings.showBadge}
          disabled={busy}
          onChange={(e) => void run({ type: 'setSettings', partial: { showBadge: e.target.checked } })}
        />
        <span>
          在 DLsite 作品頁顯示史低徽章與「查史低」按鈕
          <span className="block text-gray-500">重新整理作品頁後生效。徽章只用本機資料，按「查史低」才會連線查詢。</span>
        </span>
      </label>
    </details>
  );
}

interface PriceCellProps {
  item: TrackedItem;
  snap: PriceSnapshot | undefined;
  checking: boolean;
  error: string | undefined;
  onRecheck: () => void;
}

function PriceCell({ item, snap, checking, error, onRecheck }: PriceCellProps) {
  const misses = item.notFoundCount ?? 0;
  const removeHint = misses >= NOT_FOUND_SUGGEST_REMOVE && (
    <span className="ml-1 text-xs text-amber-700">連續 {misses} 次查不到，可以考慮移除</span>
  );
  if (checking) return <span className="text-gray-500">查價中…</span>;
  if (!snap) {
    // §5.3：第一次查價就查不到時顯示「查不到這個作品」，不寫快照。
    if (misses > 0) return <span className="text-gray-500">查不到這個作品{removeHint}</span>;
    return (
      <span className="text-gray-500">
        還沒有價格{error && <span className="ml-1 text-red-600">（{error}）</span>}
        <button type="button" className="ml-2 text-xs text-blue-700 hover:underline" onClick={onRecheck}>
          重新查價
        </button>
      </span>
    );
  }
  if (!snap.available)
    return (
      <span className="text-gray-500">
        目前查不到（上次 {yen(snap.price)}）{removeHint}
      </span>
    );
  // §6：「打折中」一律用 isOnSale。
  const onSale = isOnSale(snap, Date.now());
  return (
    <span>
      <span className={onSale ? 'font-bold text-red-600' : 'font-bold'}>{yen(snap.price)}</span>
      {onSale && (
        <span className="ml-1 text-xs text-gray-500">
          <s>{yen(snap.officialPrice)}</s> {snap.discountRate}% OFF
        </span>
      )}
      <TwdPrice snapshot={snap} className="ml-1 text-xs text-gray-500" />
    </span>
  );
}

export function App() {
  const { data, dbOutdated } = useTrackedData();
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [checkErrors, setCheckErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const lockFailed = useStorageLockFailed();
  const activeWorkId = useActiveWorkId();

  const add = useCallback(async () => {
    const id = input.trim().toUpperCase();
    if (!isWorkId(id)) {
      setError('請輸入作品編號，例如 RJ01014447');
      return;
    }
    setBusy(true);
    setError(null);
    const r = await send({ type: 'track', id, from: 'manual' });
    setBusy(false);
    if (r.ok) setInput('');
    else setError(reasonText(r.reason) ?? null);
  }, [input]);

  const remove = useCallback(async (id: string) => {
    const r = await send({ type: 'untrack', id });
    if (!r.ok) setError(reasonText(r.reason) ?? null);
  }, []);

  const recheck = useCallback(async (id: string) => {
    setChecking((s) => new Set(s).add(id));
    const r = await send({ type: 'recheck', ids: [id] });
    setChecking((s) => {
      const next = new Set(s);
      next.delete(id);
      return next;
    });
    setCheckErrors((m) => {
      const next = new Map(m);
      if (r.ok) next.delete(id);
      else next.set(id, reasonText(r.reason) ?? '');
      return next;
    });
  }, []);

  return (
    <main className="w-[380px] p-3 text-sm text-gray-900">
      <div className="mb-2 flex items-center justify-between">
        <h1 className="text-base font-bold">DL_Assistant</h1>
        {/* 開啟儀表板（§3.4：開分頁只能用 nav.ts 的 openTab）。 */}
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
            onClick={() => void openTab(extPageUrl('dashboard'))}
          >
            開啟儀表板
          </button>
        </div>
      </div>
      {dbOutdated && (
        <p role="alert" className="mb-2 rounded bg-amber-100 px-2 py-1 text-amber-900">
          擴充功能已更新，請關閉這個視窗再重新開啟。
        </p>
      )}
      {lockFailed && (
        <p role="alert" className="mb-2 rounded bg-amber-100 px-2 py-1 text-amber-900">
          這個 Chrome 版本無法限制網頁程式讀取擴充功能的資料。請更新 Chrome。
        </p>
      )}
      {activeWorkId && <ActiveWork id={activeWorkId} />}
      {data && <Deals data={data} />}
      {data && <RecentNotices recent={data.recent} />}
      <div className="flex gap-2">
        <input
          className="flex-1 rounded border border-gray-300 px-2 py-1 font-mono"
          placeholder="RJ01014447"
          aria-label="作品編號"
          value={input}
          maxLength={20}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void add();
          }}
        />
        <button
          type="button"
          className="rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void add()}
        >
          {busy ? '加入中…' : '加入追蹤'}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-red-600">
          {error}
        </p>
      )}
      {data && data.autoAddSkipped > 0 && (
        <p role="status" className="mt-2 rounded bg-amber-100 px-2 py-1 text-amber-900">
          今天有 {data.autoAddSkipped} 件作品沒有自動加入（超過上限），請到
          <NavLink name="cart" className="mx-1 text-blue-700 underline">
            購物車頁
          </NavLink>
          確認。
        </p>
      )}
      <ul className="mt-3 divide-y divide-gray-200" aria-label="追蹤清單">
        {data?.items.map((item) => (
          <li key={item.id} className="flex gap-2 py-2" data-work-id={item.id}>
            <WorkLink site={item.site} id={item.id} className="shrink-0">
              <WorkImage url={item.imageUrl} className="h-[60px] w-20 rounded object-cover" />
            </WorkLink>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <WorkLink site={item.site} id={item.id} className="line-clamp-2 text-blue-700 hover:underline">
                  {item.title || item.id}
                </WorkLink>
                <span className="flex shrink-0 items-center gap-2">
                  {item.autoAdded && (
                    <span className="rounded bg-gray-100 px-1 text-xs text-gray-600" data-testid="auto-added">
                      {item.source === 'page' ? '從作品頁加入' : '自動加入'}
                    </span>
                  )}
                  <button type="button" className="text-xs text-gray-500 hover:text-red-600" onClick={() => void remove(item.id)}>
                    移除
                  </button>
                </span>
              </div>
              <div className="mt-1" data-testid="price">
                <PriceCell
                  item={item}
                  snap={data.snapshots.get(item.id)}
                  checking={checking.has(item.id)}
                  error={checkErrors.get(item.id)}
                  onRecheck={() => void recheck(item.id)}
                />
              </div>
              <LowestCell id={item.id} data={data} />
            </div>
          </li>
        ))}
      </ul>
      {data && data.items.length === 0 && <p className="mt-3 text-gray-500">還沒有追蹤任何作品。</p>}
      <CouponPanel />
      {data && <DlwatcherSettings settings={data.settings} onError={(r) => setError(reasonText(r) ?? null)} />}
    </main>
  );
}
