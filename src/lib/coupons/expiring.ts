// §6 `couponExpiring`：7 天內到期、而且至少適用一件追蹤作品的券。純函式。
import { isoToMs } from '../dates';
import type { Coupon, PriceSnapshot, RuleState, Settings, TrackedItem } from '../models';
import { ruleStateKey } from '../rules';
import { couponAppliesTo } from './eligibility';

export const COUPON_EXPIRING_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;
const RULE = 'couponExpiring';

export interface CouponHit {
  coupon: Coupon;
  dedupKey: string;
  /** 適用的追蹤作品件數；`uncertain` 時是可能適用的件數。 */
  workCount: number;
  /** 只有特價中的作品符合，而券沒寫清楚特價中能不能用（appliesToDiscounted 為 null）。 */
  uncertain: boolean;
  reserved: boolean;
}

export interface CouponEvalInput {
  coupons: ReadonlyMap<string, Coupon>;
  items: ReadonlyMap<string, TrackedItem>;
  snapshots: ReadonlyMap<string, PriceSnapshot>;
  settings: Settings;
  ruleState: ReadonlyMap<string, RuleState>;
  notified: { has(key: string): boolean };
  now: string;
}

/**
 * 每張券判斷一次：不成立 → 成立時列為候選，再依去重 key 過濾（§6.1 第 7、8 步）。
 * 回傳整份新的規則狀態：作品的原樣保留，已不存在的券一併清掉（§4.2）。暫停追蹤的作品不算。
 */
export function evaluateCoupons(input: CouponEvalInput): { ruleState: Map<string, RuleState>; hits: CouponHit[] } {
  const { coupons, settings, now } = input;
  const nowMs = isoToMs(now);
  const works = [...input.items.values()].flatMap((i) => {
    const s = i.paused ? undefined : input.snapshots.get(i.id);
    return s ? [s] : [];
  });
  const ruleState = new Map([...input.ruleState].filter(([k]) => (JSON.parse(k) as unknown[])[0] !== 'coupon'));
  const hits: CouponHit[] = [];
  for (const coupon of coupons.values()) {
    const left = isoToMs(coupon.expiresAt) - nowMs;
    if (!coupon.plannerUsable || left <= 0 || left > COUPON_EXPIRING_WITHIN_MS || isoToMs(coupon.startsAt) > nowMs) continue;
    const countWorks = (unknownOk: boolean) => works.filter((s) => couponAppliesTo(coupon, s, nowMs, unknownOk)).length;
    const certain = countWorks(settings.treatUnknownDiscountedAsUsable);
    // 券沒寫清楚特價中能不能用：照樣提醒，註明不確定（v0.24）
    const workCount = certain > 0 ? certain : countWorks(true);
    if (workCount === 0) continue;
    const key = ruleStateKey('coupon', coupon.key, RULE);
    const prev = input.ruleState.get(key);
    ruleState.set(key, { active: true, since: prev?.active && prev.since ? prev.since : now });
    if (prev?.active || !settings.rules.couponExpiring) continue;
    const dedupKey = JSON.stringify(['coupon', coupon.key, coupon.expiresAt]);
    if (!input.notified.has(dedupKey))
      hits.push({ coupon, dedupKey, workCount, uncertain: certain === 0, reserved: settings.reservedCouponKeys.includes(coupon.key) });
  }
  // 最快到期的排前面（通知只列前幾張）
  hits.sort((a, b) => a.coupon.expiresAt.localeCompare(b.coupon.expiresAt));
  return { ruleState, hits };
}
