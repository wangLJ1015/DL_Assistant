// §12.2 一張券適用哪些作品：`E(c, S)`；`payment` 型是 `B` 的成員。純函式，到期提醒（§6）與購買試算（M8）共用。
import type { Coupon, PriceSnapshot } from '../models';
import { isOnSale } from '../rules';

/**
 * 這件作品的單價超過券的上限，但不是同人作品。券文寫的是「同人フロアの作品では、税込2,749円まで」，所以上限只套用在同人作品
 * （v0.27，使用者決定；還沒有和 DLsite 購物車比對過，§10.2 p，試算頁會提醒）。
 * 依編號分辨：BJ 是商業書籍、VJ 是商業遊戲；其他（RJ、RE）一律當成同人，套用上限。
 */
export function isOverCapNonDoujin(c: Pick<Coupon, 'maxItemPrice'>, s: Pick<PriceSnapshot, 'id' | 'price'>): boolean {
  return c.maxItemPrice !== undefined && s.price > c.maxItemPrice && /^(BJ|VJ)/.test(s.id);
}

/**
 * 單看這一件作品是否適用（不看門檻與件數）。查不到的作品買不到，一律不適用。
 * `treatUnknownAsUsable`：券沒寫能不能用在打折中的作品時（appliesToDiscounted 為 null）視為可用（Settings）。
 */
export function couponAppliesTo(c: Coupon, s: PriceSnapshot, nowMs: number, treatUnknownAsUsable: boolean): boolean {
  if (!s.available || s.couponFacts.noReduction) return false;
  if (c.maxItemPrice !== undefined && s.price > c.maxItemPrice && !isOverCapNonDoujin(c, s)) return false;
  if (c.workFormats && !c.workFormats.includes(s.couponFacts.workType)) return false;
  if (isOnSale(s, nowMs) && !(c.appliesToDiscounted ?? treatUnknownAsUsable)) return false;
  switch (c.eligibility.type) {
    case 'custom_genre':
      return c.eligibility.genres.some((g) => s.couponFacts.customGenres.includes(g));
    case 'site_ids':
    case 'payment':
      return c.eligibility.siteIds.includes(s.couponFacts.siteId);
    case 'unknown':
      return false;
  }
}
