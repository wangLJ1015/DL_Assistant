// 徽章與查詢結果的文字（純函式）。作品頁的徽章與擴充功能頁面（LookupPanel）共用。
import { localDate } from '../lib/dates';
import type { BadgeLowest, HistoryNote } from '../lib/messages';

export const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;
export const period = (p: { start: string; end: string }) => `${localDate(p.start)}〜${localDate(p.end)}`;

/** 史低的來源說明（§3.6：DLWatcher 的資料一律標示取得時間；自己的紀錄標示從哪天開始）。 */
export const lowestSourceText = (l: BadgeLowest) =>
  l.source === 'dlwatcher' ? `DLWatcher（取得於 ${localDate(l.fetchedAt)}）` : `自 ${localDate(l.since)} 開始追蹤以來`;

export const HISTORY_NOTE_TEXT: Readonly<Record<HistoryNote, string>> = {
  disabled: 'DLWatcher 已關閉，沒有史低資料',
  recent: '一天內已經向 DLWatcher 查過，沒有可用的資料，明天才能再查',
  notFound: 'DLWatcher 沒有這件作品的資料',
  failed: '暫時查不到 DLWatcher 的資料，請稍後再試',
};

/** 沒有收到 background 的回覆：多半是擴充功能更新後，這個分頁的 content script 失去連線，要重新整理才會恢復。 */
export const LOST_CONNECTION_TEXT = '擴充功能可能剛更新過，請重新整理這個頁面';

const LOOKUP_ERROR_TEXT: Readonly<Record<string, string>> = {
  rateLimited: '查詢太頻繁，請一分鐘後再試',
  notFound: '查不到這個作品（可能已下架）',
  paused: '這件作品已暫停追蹤，而且還沒有價格，恢復追蹤後才會查價',
};
export const lookupErrorText = (reason: string | undefined) => {
  const known = Object.entries(LOOKUP_ERROR_TEXT).find(([k]) => k === reason);
  return known ? known[1] : '暫時查不到，請稍後再試';
};
