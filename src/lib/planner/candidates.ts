// §12.1、§12.2 第 1 步：哪些券可以列入試算、還能用幾次。純函式。
import { couponAppliesTo } from '../coupons/eligibility';
import { isoToMs } from '../dates';
import type { Coupon, PriceSnapshot } from '../models';
import { isOnSale } from '../rules';

const DAY_MS = 86_400_000;

/** 沒有列入試算的原因（§12.1）。usedUp：剩餘次數依推測是 0（§10.2 i）。 */
export type ExcludedReason = 'reserved' | 'expired' | 'upcoming' | 'unusable' | 'usedUp';
export interface ExcludedCoupon {
  coupon: Coupon;
  reason: ExcludedReason;
}

/** 還能用幾次（§12.2 第 1 步）。Infinity：可重複使用而且沒有次數上限。有次數的券是推測值（§10.2 i）。 */
export function remainingUses(c: Pick<Coupon, 'multiUse' | 'usage'>): number {
  if (c.usage) return Math.max(0, c.usage.limit - c.usage.count);
  return c.multiUse ? Infinity : 1;
}

export function selectCoupons(
  coupons: Iterable<Coupon>,
  reservedKeys: readonly string[],
  nowMs: number,
): { usable: Coupon[]; excluded: ExcludedCoupon[] } {
  const reserved = new Set(reservedKeys);
  const usable: Coupon[] = [];
  const excluded: ExcludedCoupon[] = [];
  const reasonFor = (c: Coupon): ExcludedReason | undefined => {
    if (isoToMs(c.expiresAt) <= nowMs) return 'expired';
    if (!c.plannerUsable) return 'unusable';
    if (reserved.has(c.key)) return 'reserved';
    if (isoToMs(c.startsAt) > nowMs) return 'upcoming';
    if (remainingUses(c) === 0) return 'usedUp';
    return undefined;
  };
  for (const coupon of coupons) {
    const reason = reasonFor(coupon);
    if (reason === undefined) usable.push(coupon);
    else excluded.push({ coupon, reason });
  }
  return { usable, excluded };
}

/**
 * 沒寫清楚能不能用在特價中的作品、而且這次選的作品裡真的有受影響的券（§12.2 的警告）。
 * 不看設定：設定成「當成可用」時，警告改成提醒結帳前確認。
 */
export function unknownDiscountedCoupons(coupons: readonly Coupon[], works: readonly PriceSnapshot[], nowMs: number): Coupon[] {
  const onSale = works.filter((s) => isOnSale(s, nowMs));
  return coupons.filter((c) => c.appliesToDiscounted === null && onSale.some((s) => couponAppliesTo(c, s, nowMs, true)));
}

/** 下一個會讓試算結果改變的時間（券到期或開始、有次數的券少一天、特價截止）。沒有時是 undefined。 */
export function nextChangeAt(coupons: Iterable<Coupon>, works: Iterable<PriceSnapshot>, nowMs: number): number | undefined {
  let next: number | undefined;
  const considerMs = (t: number) => {
    if (t > nowMs && (next === undefined || t < next)) next = t;
  };
  const consider = (iso: string | undefined) => {
    if (iso !== undefined) considerMs(isoToMs(iso));
  };
  for (const c of coupons) {
    consider(c.startsAt);
    consider(c.expiresAt);
    // 保留分數看剩餘天數（§12.2 第 3 步）：少一天時，該先用哪一張可能不同
    const left = isoToMs(c.expiresAt) - nowMs;
    if (left >= DAY_MS && remainingUses(c) !== Infinity) considerMs(isoToMs(c.expiresAt) - Math.floor(left / DAY_MS) * DAY_MS + 1);
  }
  for (const s of works) if (s.isDiscount) consider(s.discountEnd);
  return next;
}
