// 試算頁的資料：直接讀 storage 與 IndexedDB（§4.2），變動時重讀。寫入一律送訊息給 background。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { lookupErrorText } from '../../content/badge-text';
import { readAllHistory, readAllPriceLogs } from '../../lib/db';
import { isoToMs } from '../../lib/dates';
import { sendLookup } from '../../lib/ext-client';
import { hasOtherPrice } from '../../lib/deals';
import { isDlwatcherActive, shouldSuggestWait, summarizeLowest, type LowestSummary } from '../../lib/history';
import type { LookupReply } from '../../lib/messages';
import type { HistoryRecord, LastCart, PriceLogEntry, PriceSnapshot, Settings, TrackedItem } from '../../lib/models';
import { readItems, readLastCart, readSettings, readSnapshots, STORAGE_KEYS } from '../../lib/storage';

export interface PlannerData {
  items: Map<string, TrackedItem>;
  snapshots: Map<string, PriceSnapshot>;
  settings: Settings;
  lastCart: LastCart | undefined;
  histories: Map<string, HistoryRecord>;
  logs: Map<string, PriceLogEntry[]>;
}

const WATCHED_KEYS = [
  STORAGE_KEYS.items,
  STORAGE_KEYS.snapshots,
  STORAGE_KEYS.settings,
  STORAGE_KEYS.lastCart,
  // IndexedDB 沒有變動事件：background 每處理完一件就寫回 queues，跟著重讀史低
  STORAGE_KEYS.queues,
] as const;

export function usePlannerData(): PlannerData | null {
  const [data, setData] = useState<PlannerData | null>(null);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [items, snapshots, settings, lastCart, histories, logs] = await Promise.all([
        readItems(),
        readSnapshots(),
        readSettings(),
        readLastCart(),
        readAllHistory().catch(() => new Map<string, HistoryRecord>()),
        readAllPriceLogs().catch(() => new Map<string, PriceLogEntry[]>()),
      ]);
      if (alive && mine === seq) setData({ items, snapshots, settings, lastCart, histories, logs });
    };
    void load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && WATCHED_KEYS.some((k) => k in changes)) void load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  return data;
}

/** 試算頁上的一件作品。 */
export interface WorkView {
  id: string;
  title: string;
  imageUrl: string;
  site: string;
  tracked: boolean;
  paused: boolean;
  /** 還沒有價格時是 undefined（查詢中或查不到）。 */
  snapshot: PriceSnapshot | undefined;
  history: HistoryRecord | undefined;
  log: PriceLogEntry[];
  lowest: LowestSummary;
  /** 有 DLWatcher 的史低，或自己的紀錄裡有別的價格；否則「最低」只是在和自己比（§2 F15）。 */
  comparable: boolean;
  /** §12.4「建議等特價」，和儀表板的等待建議同一個判斷（§6.2）。 */
  suggestWait: boolean;
}

export function toWorkView(id: string, data: PlannerData, lookup: LookupReply | undefined): WorkView {
  const item = data.items.get(id);
  const looked = lookup?.ok ? lookup : undefined;
  // 追蹤中的用本機資料；沒有追蹤（或追蹤了但還沒有價格）的用查詢結果
  const snapshot = (item && data.snapshots.get(id)) ?? looked?.snapshot;
  const history = data.histories.get(id) ?? looked?.history ?? undefined;
  const log = data.logs.get(id) ?? [];
  const lowest = summarizeLowest(history, log, data.settings);
  return {
    id,
    title: item?.title || looked?.work.title || id,
    imageUrl: item?.imageUrl || looked?.work.imageUrl || '',
    site: item?.site ?? looked?.work.site ?? '',
    tracked: item !== undefined,
    paused: item?.paused === true,
    snapshot,
    history,
    log,
    lowest,
    comparable: lowest.dlwatcher !== undefined || (snapshot !== undefined && hasOtherPrice(snapshot, log)),
    suggestWait:
      snapshot !== undefined &&
      snapshot.available &&
      shouldSuggestWait(snapshot.price, lowest.best?.price, isDlwatcherActive(data.settings) ? history?.discountDaysLastYear : undefined),
  };
}

export interface LookupState {
  loading: boolean;
  /** 最近一次查到的結果；之後重查失敗也留著，價格才不會消失。 */
  found: Extract<LookupReply, { ok: true }> | undefined;
  /** 最近一次查詢失敗的原因與時間；查到就清掉。 */
  failure: { reason: Extract<LookupReply, { ok: false }>['reason']; at: number } | undefined;
}
const NO_LOOKUP: LookupState = { loading: false, found: undefined, failure: undefined };

/** 沒有價格的作品用 lookup 查（§3.5：不加入追蹤）。一次查一件：DLsite 的請求本來就要排隊。 */
export function useLookups(): {
  lookups: ReadonlyMap<string, LookupState>;
  /** fresh：重新查價（快取的現價超過 10 分鐘就重查）。 */
  look: (ids: readonly string[], fresh?: boolean) => void;
  /** snapshot 是目前顯示的價格：比那次失敗還新時，錯誤已經過時，不顯示。 */
  errorOf: (id: string, snapshot: PriceSnapshot | undefined) => string | undefined;
} {
  const [lookups, setLookups] = useState<ReadonlyMap<string, LookupState>>(new Map());
  const chain = useRef<Promise<void>>(Promise.resolve());
  const look = useCallback((ids: readonly string[], fresh = false) => {
    const set = (id: string, change: (s: LookupState) => LookupState) =>
      setLookups((m) => new Map(m).set(id, change(m.get(id) ?? NO_LOOKUP)));
    for (const id of ids) {
      set(id, (s) => ({ ...s, loading: true }));
      chain.current = chain.current.then(async () => {
        const r = await sendLookup(id, fresh);
        set(id, (s) => {
          if (r.ok) return { loading: false, found: r, failure: undefined };
          // 查不到（下架）時舊價格不能再用；其他失敗（太頻繁、連不上）留著上一次的價格
          return { loading: false, found: r.reason === 'notFound' ? undefined : s.found, failure: { reason: r.reason, at: Date.now() } };
        });
      });
    }
  }, []);
  const errorOf = useCallback(
    (id: string, snapshot: PriceSnapshot | undefined) => {
      const s = lookups.get(id);
      if (!s?.failure || s.loading) return undefined;
      if (snapshot && isoToMs(snapshot.checkedAt) >= s.failure.at) return undefined;
      return lookupErrorText(s.failure.reason);
    },
    [lookups],
  );
  return useMemo(() => ({ lookups, look, errorOf }), [lookups, look, errorOf]);
}
