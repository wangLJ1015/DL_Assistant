import '../lib/zod-setup';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { deleteEndedCampaigns } from '../lib/bulkbuy-sync';
import { handleContentMessage } from '../lib/content-handlers';
import { handleContextMenuClick, installContextMenu } from '../lib/context-menu';
import { clearCoupons, deleteExpiredCoupons, setCouponReserved, syncCouponsNow } from '../lib/coupons/sync';
import { lookupWork } from '../lib/lookup';
import { classifyMessage, type ExtMessage, type SenderLike, type WriteReply } from '../lib/messages';
import { ensureSchedule, handleAlarm } from '../lib/queue';
import { handleNotificationClick } from '../lib/notify';
import { takeRate } from '../lib/rate-limit';
import { lockStorageToTrustedContexts } from '../lib/storage';
import { recheck, recheckAll, resumeDlwatcher, setPaused, setTarget, trackItem, untrackItem, updateSettings } from '../lib/tracking';

type Reply = WriteReply | Record<string, unknown>;

async function handleExt(msg: ExtMessage): Promise<Reply> {
  switch (msg.type) {
    case 'track':
      // 擴充功能頁面等第一次查價做完才回覆，popup 才知道要顯示價格、「查不到」還是「重新查價」。
      return trackItem(msg.id, msg.from, { awaitPrice: true });
    case 'untrack':
      return untrackItem(msg.id);
    case 'setPaused':
      return setPaused(msg.id, msg.paused);
    case 'setTarget':
      return setTarget(msg.id, msg.price);
    case 'lookup':
      if (!(await takeRate('lookupExt'))) return { ok: false, reason: 'rateLimited' };
      return lookupWork(msg.id, { fresh: msg.fresh === true });
    case 'recheck':
      // §3.2.4：放進 productInfo 佇列（照樣套用間隔與退避），同一件作品 10 分鐘內只重新查價一次。
      return recheck(msg.ids);
    case 'recheckAll':
      return recheckAll();
    case 'setSettings':
      return updateSettings(msg.partial);
    case 'resumeDlwatcher':
      return resumeDlwatcher();
    case 'syncCouponsNow':
      return syncCouponsNow();
    case 'clearCoupons':
      return clearCoupons();
    case 'setCouponReserved':
      return setCouponReserved(msg.key, msg.reserved);
  }
}

const logError = (what: string) => (e: unknown) => console.error(`[DL_Assistant] ${what}`, e);

export default defineBackground(() => {
  // §4.2：每次 service worker 啟動都鎖住 storage.local，content script 不能直接讀寫。
  // 失敗時 lockStorageToTrustedContexts 會記錄並輸出錯誤，不會丟例外。
  void lockStorageToTrustedContexts();
  // §4.1：每次啟動都確認排程還在；上次查價途中被終止的話接著做。
  void ensureSchedule().catch(logError('排程檢查失敗'));

  // §5.4：刪掉已經過期的券。
  void deleteExpiredCoupons().catch(logError('刪除過期的券失敗'));
  // §4.2：刪掉已經結束、也沒有作品帶著代號的合購活動。
  void deleteEndedCampaigns().catch(logError('刪除結束的合購活動失敗'));

  // §4.1：所有監聽器在最上層同步註冊。
  // onStartup：瀏覽器啟動時喚醒 service worker，讓鎖定不必等到第一則訊息才生效。
  browser.runtime.onInstalled.addListener(() => {
    void lockStorageToTrustedContexts();
    void ensureSchedule().catch(logError('排程檢查失敗'));
    void installContextMenu().catch(logError('右鍵選單建立失敗'));
  });
  browser.runtime.onStartup.addListener(() => {
    void lockStorageToTrustedContexts();
    void ensureSchedule().catch(logError('排程檢查失敗'));
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    void handleAlarm(alarm.name).catch(logError('alarm 處理失敗'));
  });

  // F13：對作品連結按右鍵 →「查史低」。
  browser.contextMenus.onClicked.addListener((info) => {
    void handleContextMenuClick(info).catch(logError('右鍵選單處理失敗'));
  });

  // §6.2：點擊通知。網址由 background 依 recentNotifications 自己組。
  browser.notifications.onClicked.addListener((notificationId) => {
    void handleNotificationClick(notificationId).catch(logError('通知點擊處理失敗'));
  });

  browser.runtime.onMessage.addListener((raw: unknown, sender: SenderLike, sendResponse: (r: unknown) => void) => {
    const c = classifyMessage(raw, sender, browser.runtime.id, browser.runtime.getURL('/'));
    if (c.from === 'rejected') return false;
    const job = c.from === 'ext' ? handleExt(c.msg) : handleContentMessage(c.msg, sender);
    job.then(sendResponse, (e: unknown) => {
      console.error('[DL_Assistant] 訊息處理失敗', e);
      sendResponse({ ok: false, reason: 'failed' });
    });
    // §3.2.4：非同步回覆一律 return true ＋ sendResponse()。
    return true;
  });
});
