// @lint-as: src/content/fixture.ts
// @expect: none
// 優惠券同步用到的寫法（§5.4）：請求只經過 apiGet，解析在 coupons/parse.ts。
import { apiGet } from '../lib/api/endpoints';
import { parseCouponList } from '../lib/coupons/parse';
export async function f() {
  const res = await apiGet('couponList', {});
  return res.ok ? parseCouponList(res.text) : res.kind;
}
