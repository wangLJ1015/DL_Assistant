// F14 優惠券同步（§5.4）：content script 裡唯一會發請求的地方，只呼叫 apiGet('couponList')。
// 要不要同步一律由 background 決定；這裡不能要求略過 6 小時的限制，也不留任何資料。
import { apiGet } from '../lib/api/endpoints';
import { parseCouponList } from '../lib/coupons/parse';
import type { ContentMessage, CouponSyncResult, ShouldSyncReply } from '../lib/messages';

type Send = (msg: ContentMessage) => Promise<unknown>;

/** §5.4「判斷同步結果」。 */
export async function fetchCoupons(): Promise<CouponSyncResult> {
  const res = await apiGet('couponList', {});
  if (res.ok) return parseCouponList(res.text);
  if (res.kind === 'opaqueredirect') return { status: 'notLoggedIn' };
  return res.kind === 'http' ? { status: 'failed', httpStatus: res.status } : { status: 'failed' };
}

export async function syncCoupons(send: Send, fetchList: () => Promise<CouponSyncResult> = fetchCoupons): Promise<void> {
  const reply = (await send({ type: 'shouldSyncCoupons' })) as ShouldSyncReply | undefined;
  if (reply?.sync !== true) return; // 沒有回覆（擴充功能剛更新）也不同步
  const result = await fetchList().catch((): CouponSyncResult => ({ status: 'failed' }));
  await send({ type: 'couponSyncResult', token: reply.token, result });
}
