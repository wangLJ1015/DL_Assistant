// 走勢圖的資料整形（§3.6、§7 Chart.js）。這個檔案不 import Chart.js，只把 history.ts 算好的線段
// 轉成 Chart.js 的資料點與每一段的虛線旗標，方便單元測試。實際畫圖在 entrypoints/dashboard。
import { isoToMs } from './dates';
import type { TrendSegment } from './history';

/** Chart.js 的資料點。y 為 null：查不到（spanGaps: false 時折線會斷開，不畫價格，§3.6）。 */
export interface ChartPoint {
  x: number;
  y: number | null;
}

export interface TrendChartData {
  points: ChartPoint[];
  /**
   * 每一段（points[i] → points[i+1]）要不要畫虛線。長度為 points.length - 1。
   * 沒查價的期間（gap）畫虛線，其餘（實際查到的水平段、價格變動的垂直段、DLWatcher 走勢段）畫實線。
   */
  dashed: boolean[];
}

/**
 * 線段 → Chart.js 資料點（§3.6）。history.ts 的線段首尾相接（前一段的 to = 後一段的 from），
 * 每一段放兩個同價的點，形成水平線；相鄰段若價格不同，交界同一個 x 的兩個點形成垂直的階梯，
 * 不會畫成斜線。gap 段畫虛線，接續上一段的價格。
 */
export function segmentsToChartData(segments: readonly TrendSegment[]): TrendChartData {
  const points: ChartPoint[] = [];
  const dashed: boolean[] = [];
  segments.forEach((seg, i) => {
    const from = isoToMs(seg.from);
    const to = isoToMs(seg.to);
    points.push({ x: from, y: seg.price });
    // 段內的水平線：這一段是不是 gap
    dashed.push(seg.kind === 'gap');
    points.push({ x: to, y: seg.price });
    // 與下一段交界的垂直階梯（價格變動）：實線
    if (i < segments.length - 1) dashed.push(false);
  });
  return { points, dashed };
}
