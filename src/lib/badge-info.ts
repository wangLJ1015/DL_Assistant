// §3.2.4 `badgeInfo`：作品頁徽章的資料（F8）。只讀本機資料，不發任何請求（§3.5）。background 專用。
import { readHistory, readPriceLog } from './db';
import { summarizeLowest } from './history';
import type { BadgeInfoReply, BadgeLowest } from './messages';
import { readItems, readSettings } from './storage';

/**
 * 不論有沒有追蹤都讀同樣的資料再判斷：頁面腳本看得到徽章什麼時候出現，回覆時間不能因為有沒有追蹤而不同（§3.2.5）。
 */
export async function getBadgeInfo(id: string): Promise<BadgeInfoReply> {
  const [settings, items, history, log] = await Promise.all([
    readSettings(),
    readItems(),
    readHistory(id).catch(() => undefined),
    readPriceLog(id).catch(() => []),
  ]);
  if (!settings.showBadge) return { hidden: true };
  const item = items.get(id);
  if (!item) return { tracked: false };
  const { best, dlwatcher, own } = summarizeLowest(history, log, settings);
  let lowest: BadgeLowest | undefined;
  if (best?.source === 'dlwatcher' && dlwatcher) {
    lowest = {
      price: dlwatcher.price,
      start: dlwatcher.start,
      end: dlwatcher.end,
      source: 'dlwatcher',
      fetchedAt: dlwatcher.fetchedAt,
    };
  } else if (own) {
    lowest = { price: own.price, start: own.start, end: own.end, source: 'own', since: own.since };
  }
  return { tracked: true, paused: item.paused, ...(lowest ? { lowest } : {}) };
}
