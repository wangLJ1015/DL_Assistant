// F12／F13 臨時查史低的結果（popup 與 lookup.html 共用）。
// 查詢由 background 執行，結果只放在 session 快取，不加入追蹤（§3.5）；要按「加入追蹤」才會加入。
import { useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { HISTORY_NOTE_TEXT, lookupErrorText, period } from '../content/badge-text';
import { SPARK_HEIGHT, SPARK_WIDTH, sparkPath } from '../content/spark';
import { bulkbuyOf, bulkbuyText } from '../lib/bulkbuy';
import { localDate, localMonthDayTime } from '../lib/dates';
import { readPriceLog } from '../lib/db';
import { reasonText, send, sendLookup } from '../lib/ext-client';
import { ownLowest } from '../lib/history';
import type { LookupReply } from '../lib/messages';
import type { PriceLogEntry, TrackedItem } from '../lib/models';
import { isOnSale } from '../lib/rules';
import { readItems, STORAGE_KEYS } from '../lib/storage';
import { Money } from './Money';
import { useBulkbuyClock } from './useBulkbuy';
import { WorkImage } from './WorkImage';
import { WorkLink } from './WorkLink';

type LookupOk = Extract<LookupReply, { ok: true }>;

/** 追蹤清單裡的這件作品（跟著 storage 更新）；沒有追蹤是 null，還在讀取時是 undefined。 */
function useTrackedItem(id: string): TrackedItem | null | undefined {
  const [item, setItem] = useState<TrackedItem | null>();
  useEffect(() => {
    let alive = true;
    const load = () => void readItems().then((items) => alive && setItem(items.get(id) ?? null));
    load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && STORAGE_KEYS.items in changes) load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, [id]);
  return item;
}

/** 這件作品是不是已經在追蹤清單裡；還在讀取時是 undefined。 */
export function useIsTracked(id: string): boolean | undefined {
  const item = useTrackedItem(id);
  return item === undefined ? undefined : item !== null;
}

/** `auto`：打開就查（lookup.html：使用者剛按了右鍵選單或「看完整資料」）。popup 要按「查詢這個作品」才查。 */
export function LookupPanel({ id, auto = false }: { id: string; auto?: boolean }) {
  const [state, setState] = useState<{ reply: LookupReply; log: PriceLogEntry[] } | 'idle' | 'loading'>('idle');
  const started = useRef(false);

  const run = useCallback(async () => {
    setState('loading');
    const reply = await sendLookup(id);
    // 以前追蹤過（或正在追蹤）的作品有自己的紀錄：和 DLWatcher 並列（§3.6）
    const log = reply.ok ? await readPriceLog(id).catch(() => []) : [];
    setState({ reply, log });
  }, [id]);

  useEffect(() => {
    // StrictMode 會執行兩次 effect；只查一次
    if (!auto || started.current) return;
    started.current = true;
    void run();
  }, [auto, run]);

  if (state === 'loading')
    return (
      <p role="status" className="text-gray-500">
        查詢中…
      </p>
    );
  if (state === 'idle')
    return (
      <button type="button" className="rounded border border-indigo-600 px-3 py-1 text-indigo-700" onClick={() => void run()}>
        查詢這個作品
      </button>
    );
  if (!state.reply.ok)
    return (
      <div data-testid="lookup-error">
        <p role="alert" className="text-red-600">
          {lookupErrorText(state.reply.reason)}
        </p>
        <button type="button" className="mt-2 text-xs text-blue-700 hover:underline" onClick={() => void run()}>
          再查一次
        </button>
      </div>
    );
  return <LookupResult id={id} r={state.reply} log={state.log} />;
}

function LookupResult({ id, r, log }: { id: string; r: LookupOk; log: PriceLogEntry[] }) {
  const { snapshot: s, history: h, work } = r;
  const onSale = isOnSale(s, Date.now());
  const own = ownLowest(log);
  const path = h ? sparkPath(h) : undefined;
  // 合購活動（v0.42）：只用已經存著的內容，不為了臨時查詢去讀（§3.5）。
  // 追蹤中的作品回覆的是本機的快照，暫停的可能是舊的：要傳實際有沒有暫停，還沒讀到之前先不寫（v0.43）
  const { campaigns, nowMs } = useBulkbuyClock();
  const item = useTrackedItem(id);
  const bulkbuy = campaigns && item !== undefined ? bulkbuyOf(s, item?.paused === true, campaigns, nowMs) : undefined;
  return (
    <div data-testid="lookup-result" className="text-sm">
      <div className="flex gap-2">
        <WorkLink site={work.site} id={id} className="shrink-0">
          <WorkImage url={work.imageUrl} className="h-[60px] w-20 rounded object-cover" />
        </WorkLink>
        <div className="min-w-0">
          <WorkLink site={work.site} id={id} className="line-clamp-2 text-blue-700 hover:underline">
            {work.title || id}
          </WorkLink>
          <div className="mt-1" data-testid="lookup-price">
            {s.available ? (
              <>
                <Money yen={s.price} className={onSale ? 'font-bold text-red-600' : 'font-bold'} />
                {onSale && (
                  <span className="ml-1 text-xs text-gray-500">
                    <s>
                      <Money yen={s.officialPrice} />
                    </s>{' '}
                    {s.discountRate}% OFF
                  </span>
                )}
              </>
            ) : (
              <span className="text-gray-500">
                目前查不到，上次是 <Money yen={s.price} />
              </span>
            )}
            <span className="ml-1 text-xs text-gray-400">{localMonthDayTime(r.fetchedAt)} 查詢</span>
          </div>
        </div>
      </div>

      {bulkbuy && (
        <p className="mt-2 text-xs text-gray-600" data-testid="lookup-bulkbuy">
          {bulkbuyText(bulkbuy)}
        </p>
      )}
      <div className="mt-2 space-y-0.5 text-xs text-gray-600" data-testid="lookup-lowest">
        {h?.lowest ? (
          <div>
            史低 <Money yen={h.lowest.price} className="text-sm font-bold text-gray-900" />（{period(h.lowest)}）
            {h.divergent && <span className="text-amber-700">DLWatcher 資料與自己的紀錄差異很大</span>}
          </div>
        ) : (
          <div>{h ? 'DLWatcher 沒有史低資料' : HISTORY_NOTE_TEXT[r.historyNote ?? 'failed']}</div>
        )}
        {own && (
          <div>
            自己的紀錄 <Money yen={own.price} className="font-bold text-gray-900" />
            （自 {localDate(own.since)} 開始追蹤以來的最低價）
          </div>
        )}
      </div>

      {h && h.sales.length > 0 && (
        <div className="mt-2 text-xs text-gray-600">
          <h2 className="font-bold">最近特價</h2>
          <ul data-testid="lookup-sales">
            {h.sales.map((x) => (
              <li key={`${x.start}|${x.price}`}>
                <Money yen={x.price} />（{x.rate}% OFF）{period(x)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {path && (
        <svg
          viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="價格走勢"
          className="mt-2 h-14 w-full"
          data-testid="lookup-spark"
        >
          <path d={path} fill="none" stroke="#7c3aed" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {h && <p className="mt-1 text-xs text-gray-400">DLWatcher 資料取得於 {localDate(h.fetchedAt)}</p>}
      <TrackButton id={id} />
    </div>
  );
}

function TrackButton({ id }: { id: string }) {
  const tracked = useIsTracked(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (tracked === undefined) return null;
  if (tracked)
    return (
      <p className="mt-2" data-testid="lookup-tracked">
        <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-xs text-white">追蹤中</span>
      </p>
    );
  const add = async () => {
    setBusy(true);
    setError(null);
    const r = await send({ type: 'track', id, from: 'lookup' });
    setBusy(false);
    if (!r.ok) setError(reasonText(r.reason) ?? null);
  };
  return (
    <div className="mt-2">
      <button
        type="button"
        className="rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-50"
        disabled={busy}
        onClick={() => void add()}
      >
        {busy ? '加入中…' : '加入追蹤'}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
