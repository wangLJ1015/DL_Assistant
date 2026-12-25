// §3.7 匯出（F10）：追蹤清單與自己的查價紀錄組成 JSON。純函式。
// 只收這兩種資料：設定、通知紀錄、優惠券一律不匯出（§3.3）。
import { localDate } from './dates';
import type { PriceLogEntry, TrackedItem } from './models';

export const EXPORT_FORMAT = 'dl-assistant-export';
export const EXPORT_VERSION = 1;

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  items: TrackedItem[];
  priceLog: PriceLogEntry[];
}

/** 一律用陣列，不用以編號為 key 的物件（§3.7）。順序固定：作品依加入時間，紀錄依編號、時間。 */
export function buildExport(items: Iterable<TrackedItem>, logs: ReadonlyMap<string, readonly PriceLogEntry[]>): ExportFile {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    items: [...items].sort((a, b) => cmp(a.addedAt, b.addedAt) || cmp(a.id, b.id)),
    priceLog: [...logs.values()].flat().sort((a, b) => cmp(a.id, b.id) || cmp(a.at, b.at)),
  };
}

export const exportFileName = (nowIso: string): string => `dl-assistant-export-${localDate(nowIso)}.json`;

export interface ExportSummary {
  items: number;
  entries: number;
  /** 已經移除追蹤、但還留著查價紀錄的作品數。有追蹤作品讀不出來時無法分辨，算 0（不顯示）。 */
  untracked: number;
  unreadableItems: number;
  unreadableEntries: number;
}

/** 下載前要告訴使用者的件數，包含讀不出來、沒有放進檔案的（§3.7）。 */
export function summarizeExport(file: ExportFile, unreadableItems: number, unreadableEntries: number): ExportSummary {
  const tracked = new Set(file.items.map((i) => i.id));
  const logged = new Set(file.priceLog.map((e) => e.id));
  return {
    items: file.items.length,
    entries: file.priceLog.length,
    untracked: unreadableItems > 0 ? 0 : [...logged].filter((id) => !tracked.has(id)).length,
    unreadableItems,
    unreadableEntries,
  };
}
