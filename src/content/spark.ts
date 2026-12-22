// 走勢小圖（F12）：DLWatcher 的走勢點 → SVG path。純函式；作品頁的徽章與擴充功能頁面（LookupPanel）共用。
import { isoToMs } from '../lib/dates';

export const SPARK_WIDTH = 200;
export const SPARK_HEIGHT = 48;
const PAD = 3;

export interface SparkInput {
  curve: readonly { date: string; ratio: number }[];
  regularPrice: number;
  fetchedAt: string;
}

/** 階梯折線（價格 = Math.round(ratio × regularPrice)，§5.2），最後一段畫到取得資料的時間。沒有走勢點時回傳 undefined。 */
export function sparkPath(h: SparkInput): string | undefined {
  const first = h.curve[0];
  if (!first) return undefined;
  const points = h.curve.map((p) => ({ t: isoToMs(p.date), v: Math.round(p.ratio * h.regularPrice) }));
  const t0 = isoToMs(first.date);
  const t1 = Math.max(isoToMs(h.fetchedAt), points[points.length - 1]!.t);
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    min = Math.min(min, p.v);
    max = Math.max(max, p.v);
  }
  const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * SPARK_WIDTH).toFixed(1);
  // 價格沒變過時畫在正中間
  const y = (v: number) => (max === min ? SPARK_HEIGHT / 2 : PAD + ((max - v) / (max - min)) * (SPARK_HEIGHT - 2 * PAD)).toFixed(1);
  let d = `M${x(t0)} ${y(points[0]!.v)}`;
  for (const p of points.slice(1)) d += `H${x(p.t)}V${y(p.v)}`;
  return `${d}H${x(t1)}`;
}
