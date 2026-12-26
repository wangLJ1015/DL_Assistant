// F11 金額的顯示：台幣為主、附日圓。純函式，擴充功能頁面（components/Money.tsx）與通知（notify.ts）共用。
// 價格、史低、目標價與試算一律用日圓儲存和計算，只在顯示時換算。
import type { ExchangeRate } from './models';

const group = (n: number): string => n.toLocaleString('en-US');

export const formatYen = (n: number): string => `¥${group(n)}`;
export const formatTwd = (n: number): string => `NT$${group(n)}`;

/** 日圓換算成台幣，四捨五入到元。每個金額各自換算，相加可能和合計差幾元（每一筆最多差 0.5 元，會累積）。 */
export const toTwd = (yen: number, rate: ExchangeRate): number => Math.round(yen * rate.twdPerJpy);

/** 「NT$282（¥1,386）」；還不知道匯率時只寫日圓。 */
export function moneyText(yen: number, rate: ExchangeRate | undefined): string {
  return rate ? `${formatTwd(toTwd(yen, rate))}（${formatYen(yen)}）` : formatYen(yen);
}
