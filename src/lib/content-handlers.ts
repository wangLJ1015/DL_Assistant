// content script → background 訊息的處理（§3.2.4）。來源檢查與 schema 驗證已在 classifyMessage 做完。
import { autoTrack, CART_SNAPSHOT_MAX_NEW, claimDocument, type AutoTrackResult } from './auto-track';
import { acceptCouponSyncResult, requestCouponSync } from './coupons/sync';
import type { ContentMessage, SenderLike, ShouldSyncReply, WriteReply } from './messages';
import { getBadgeInfo } from './badge-info';
import { workIdFromUrl } from './ids';
import { lookupWork } from './lookup';
import type { BadgeInfoReply, LookupReply } from './messages';
import { extPageUrl, openPopupWindow, openTab } from './nav';
import { takeRate } from './rate-limit';
import { isCartPageUrl } from './selectors';

/** 作品頁的「加入追蹤」：沒加入而且被上限擋下時回覆 rateLimited／limit（§3.2.4）。 */
const trackReply = (r: AutoTrackResult): WriteReply => (r.blockedBy ? { ok: false, reason: r.blockedBy } : { ok: true });

/**
 * 作品頁的訊息只能問這一頁的作品。sender.url 是文件載入時的網址（pushState 不影響，M2 實測），
 * 所以被攻破的 content script 也不能拿別的編號逐一測出追蹤了哪些作品（v0.19）。
 */
const isOwnWorkPage = (id: string, sender: SenderLike) => sender.url !== undefined && workIdFromUrl(sender.url) === id;

const tabKey = (sender: SenderLike) => String((sender.tab as { id?: number } | undefined)?.id ?? 'none');

export type ContentReply = WriteReply | BadgeInfoReply | LookupReply | ShouldSyncReply;

export async function handleContentMessage(msg: ContentMessage, sender: SenderLike): Promise<ContentReply> {
  switch (msg.type) {
    case 'cartClicked':
      // F1：點擊就當作「想買」，不等加入成功（§2）。使用者自己移除過的作品也照樣加回來（剛按了按鈕）。
      // 編號可以是任何作品，所以一律回 ok：回覆「被上限擋下」就能分辨作品有沒有追蹤（M6 審查）。被擋下的件數在 popup 顯示。
      await autoTrack([msg.id], 'cart');
      return { ok: true };
    case 'cartSnapshot': {
      // F2：只接受購物車頁送來的，同一個文件只接受一次。使用者自己移除過的作品不加回來（untracked）。
      if (sender.url === undefined || !isCartPageUrl(sender.url)) return { ok: false, reason: 'notCartPage' };
      if (!(await claimDocument('cart', sender.documentId))) return { ok: false, reason: 'duplicate' };
      await autoTrack(msg.ids, 'cart', { maxNew: CART_SNAPSHOT_MAX_NEW, lastCartIds: msg.ids, skipUntracked: true });
      return { ok: true }; // 同 cartClicked：不透露哪些已經在追蹤
    }
    case 'track':
      // 作品頁的「加入追蹤」：一律記成 source: 'page'，同一個文件一次，計入每日上限。
      if (!isOwnWorkPage(msg.id, sender)) return { ok: false, reason: 'notWorkPage' };
      if (!(await claimDocument('track', sender.documentId))) return { ok: false, reason: 'duplicate' };
      return trackReply(await autoTrack([msg.id], 'page'));
    case 'badgeInfo':
      // F8：只回本機資料，不發請求。同一個文件一次、每個分頁每分鐘 30 次。
      if (!isOwnWorkPage(msg.id, sender)) return { ok: false, reason: 'notWorkPage' };
      if (!(await takeRate('badgeInfoPerTab', tabKey(sender)))) return { ok: false, reason: 'rateLimited' };
      if (!(await claimDocument('badge', sender.documentId))) return { ok: false, reason: 'duplicate' };
      return getBadgeInfo(msg.id);
    case 'lookup':
      // F12：content script 只在使用者真的點擊「查史低」後才送（isTrusted）。
      if (!isOwnWorkPage(msg.id, sender)) return { ok: false, reason: 'notWorkPage' };
      if (!(await takeRate('lookupContent'))) return { ok: false, reason: 'rateLimited' };
      return lookupWork(msg.id);
    case 'openPage':
      // 只能開擴充功能自己的儀表板或這一頁作品的 lookup.html。
      if (msg.page === 'lookup' ? msg.id === undefined || !isOwnWorkPage(msg.id, sender) : msg.id !== undefined)
        return { ok: false, reason: 'invalidId' };
      if (!(await takeRate('openPage'))) return { ok: false, reason: 'rateLimited' };
      if (msg.page === 'lookup') await openPopupWindow(extPageUrl('lookup', { id: msg.id }));
      else await openTab(extPageUrl('dashboard'));
      return { ok: true };
    case 'shouldSyncCoupons':
      return requestCouponSync(sender);
    case 'couponSyncResult':
      return acceptCouponSyncResult(msg, sender);
  }
}
