// 試算頁的資料：直接讀 storage 與 IndexedDB（§4.2），變動時重讀。寫入一律送訊息給 background。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { lookupErrorText } from '../../content/badge-text';
import { readAllHistory, readAllPriceLogs } from '../../lib/db';
import { sendLookup } from '../../lib/ext-client';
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
  lowest: LowestSummary;
  /** §12.4「建議等特價」，和儀表板的等待建議同一個判斷（§6.2）。 */
  suggestWait: boolean;
}

export function toWorkView(id: string, data: PlannerData, lookup: LookupReply | undefined): WorkView {
  const item = data.items.get(id);
  const looked = lookup?.ok ? lookup : undefined;
  // 追蹤中的用本機資料；沒有追蹤（或追蹤了但還沒有價格）的用查詢結果
  const snapshot = (item && data.snapshots.get(id)) ?? looked?.snapshot;
  const history = data.histories.get(id) ?? looked?.history ?? undefined;
  const lowest = summarizeLowest(history, data.logs.get(id) ?? [], data.settings);
  return {
    id,
    title: item?.title || looked?.work.title || id,
    imageUrl: item?.imageUrl || looked?.work.imageUrl || '',
    site: item?.site ?? looked?.work.site ?? '',
    tracked: item !== undefined,
    paused: item?.paused === true,
    snapshot,
    lowest,
    suggestWait:
      snapshot !== undefined &&
      snapshot.available &&
      shouldSuggestWait(snapshot.price, lowest.best?.price, isDlwatcherActive(data.settings) ? history?.discountDaysLastYear : undefined),
  };
}

export type LookupState = 'loading' | LookupReply;

/** 沒有價格的作品用 lookup 查（§3.5：不加入追蹤）。一次查一件：DLsite 的請求本來就要排隊。 */
export function useLookups(): {
  lookups: ReadonlyMap<string, LookupState>;
  look: (ids: readonly string[]) => void;
  errorOf: (id: string) => string | undefined;
} {
  const [lookups, setLookups] = useState<ReadonlyMap<string, LookupState>>(new Map());
  const chain = useRef<Promise<void>>(Promise.resolve());
  const look = useCallback((ids: readonly string[]) => {
    const set = (id: string, v: LookupState) => setLookups((m) => new Map(m).set(id, v));
    for (const id of ids) {
      set(id, 'loading');
      chain.current = chain.current.then(async () => set(id, await sendLookup(id)));
    }
  }, []);
  const errorOf = useCallback(
    (id: string) => {
      const s = lookups.get(id);
      return s === undefined || s === 'loading' || s.ok ? undefined : lookupErrorText(s.reason);
    },
    [lookups],
  );
  return useMemo(() => ({ lookups, look, errorOf }), [lookups, look, errorOf]);
}
