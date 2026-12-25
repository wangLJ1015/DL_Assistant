// §12.2 一張券適用哪些作品：`E(c, S)`；`payment` 型是 `B` 的成員。純函式，到期提醒（§6）與購買試算（M8）共用。
import type { Coupon, PriceSnapshot } from '../models';
import { isOnSale } from '../rules';

/**
 * 單看這一件作品是否適用（不看門檻與件數）。查不到的作品買不到，一律不適用。
 * `treatUnknownAsUsable`：券沒寫能不能用在打折中的作品時（appliesToDiscounted 為 null）視為可用（Settings）。
 */
export function couponAppliesTo(c: Coupon, s: PriceSnapshot, nowMs: number, treatUnknownAsUsable: boolean): boolean {
  if (!s.available || s.couponFacts.noReduction) return false;
  if (c.maxItemPrice !== undefined && s.price > c.maxItemPrice) return false;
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
