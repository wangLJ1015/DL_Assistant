// 優惠券同步狀態的說明文字（§5.4「判斷同步結果」）。純函式，popup 與儀表板共用。
import { localDate, localMonthDayTime } from '../dates';
import type { Coupon, CouponSyncState } from '../models';

const when = (iso: string) => `${localDate(iso)} ${localMonthDayTime(iso).split(' ')[1]}`;

export interface SyncStatusView {
  text: string;
  tone: 'info' | 'warn';
  /** 顯示「清空本機的券」（只有讀到 []、本機還有沒過期的券時）。 */
  canClear: boolean;
}

export function syncStatusView(state: CouponSyncState, count: number): SyncStatusView {
  const last = state.lastSuccessAt ? `上次同步：${when(state.lastSuccessAt)}` : '還沒有成功同步過';
  const warn = (text: string, canClear = false): SyncStatusView => ({ text, tone: 'warn', canClear });
  switch (state.lastResult) {
    case undefined:
      return { text: '還沒有同步過優惠券。登入 DLsite 後打開任一頁面就會自動同步。', tone: 'info', canClear: false };
    case 'ok': {
      const text = `持有 ${count} 張券（${last}）`;
      return state.invalidCount > 0
        ? warn(`${text}。有 ${state.invalidCount} 張券無法解析，沒有列出來`)
        : { text, tone: 'info', canClear: false };
    }
    case 'notLoggedIn':
      return warn(`未登入，${last}`);
    case 'failed':
      return warn(`同步失敗${state.httpStatus !== undefined ? `（HTTP ${state.httpStatus}）` : ''}，已保留上次的資料（${last}）`);
    case 'unparsable':
      return warn(`無法讀取（未登入或 API 改版），已保留上次的資料（${last}）`);
    case 'unreadable':
      return warn(`這次同步讀到 ${state.invalidCount} 張券，但全部無法解析，已保留上次的資料（${last}）`);
    case 'empty':
      // 讀到 [] 之後，本機留著的券都過期刪掉了：沒有東西可以清
      if (count === 0) return { text: `持有 0 張券（${last}）`, tone: 'info', canClear: false };
      return warn('這次同步沒有讀到任何券。如果你已登入而且券確實都用完了，按「清空本機的券」。', true);
  }
}

/** 解析失敗的欄位（§5.4）：只有欄位名稱、錯誤代碼、張數。沒有失敗時是 null。 */
export function invalidFieldsText(state: CouponSyncState): string | null {
  if (!state.invalidFields?.length) return null;
  return state.invalidFields.map((f) => `${f.path || '整筆資料'}（${f.code}）${f.count} 張`).join('、');
}

/**
 * 有次數上限的券：DLsite 給的數字。count 是已用還是剩餘次數還沒確認（§10.2 i），所以不判斷有沒有用完；
 * 0 或到達上限時兩種解讀剛好相反（用完、一次都沒用過），另外註明。沒有次數上限是空陣列。
 */
export function couponUsageParts(c: Pick<Coupon, 'usage'>): string[] {
  if (!c.usage) return [];
  const { count, limit } = c.usage;
  return [`次數 ${count}／${limit}`, ...(count === 0 || count >= limit ? ['用完與否不明'] : [])];
}
export function couponUsageText(c: Pick<Coupon, 'usage'>): string | null {
  const [numbers, note] = couponUsageParts(c);
  return numbers === undefined ? null : note === undefined ? numbers : `${numbers}（${note}）`;
}

/** 適用範圍與門檻的一行摘要。 */
export function couponConditionSummary(c: Coupon): string {
  const parts: string[] = [];
  if (c.eligibility.type === 'custom_genre') parts.push('指定活動的作品');
  else if (c.eligibility.type === 'site_ids') parts.push('指定樓層的作品');
  else if (c.eligibility.type === 'payment') parts.push('整筆結帳折抵');
  if (c.minSpend > 0) parts.push(`滿 ¥${c.minSpend.toLocaleString('ja-JP')}`);
  if (c.minItems > 1) parts.push(`至少 ${c.minItems} 件`);
  if (c.maxItemPrice !== undefined) parts.push(`同人作品單價 ¥${c.maxItemPrice.toLocaleString('ja-JP')} 以下`);
  parts.push(c.multiUse ? '可重複使用' : '限用一次');
  const usage = couponUsageText(c);
  if (usage) parts.push(usage);
  if (c.appliesToDiscounted === null) parts.push('特價中能不能用：不明');
  else parts.push(c.appliesToDiscounted ? '特價中的作品也能用' : '特價中的作品不能用');
  return parts.join('・');
}

export type CouponPeriod = 'expired' | 'upcoming' | 'active';
export function couponPeriod(c: Coupon, nowIso: string): CouponPeriod {
  if (c.expiresAt <= nowIso) return 'expired'; // 都是 toISOString() 格式，可以直接比字串
  return c.startsAt > nowIso ? 'upcoming' : 'active';
}
