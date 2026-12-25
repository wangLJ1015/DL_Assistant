// 單一作品的價格走勢圖（§2 F7、§3.6、§7 Chart.js）。階梯折線；沒查價的期間畫虛線（§3.6）。
import { useEffect, useRef } from 'react';
import { Chart, Filler, LinearScale, LineController, LineElement, PointElement, TimeScale, Tooltip, type ChartDataset } from 'chart.js';
// 只匯入需要的元件（tree-shaking）。date adapter 以 side-effect 註冊（§7）。
import 'chartjs-adapter-date-fns';
import { localDate, msToIso } from '../../lib/dates';
import { segmentsToChartData } from '../../lib/chart';
import type { Trend } from '../../lib/history';

Chart.register(LineController, LineElement, PointElement, LinearScale, TimeScale, Tooltip, Filler);

const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;

/** DLWatcher 走勢是估算（§5.2 ratio × 原價）；自己的紀錄是實際查到的價格。顏色不同以示區別。 */
const COLORS = { dlwatcher: '#7c3aed', own: '#2563eb' } as const;

export function TrendChart({ trend }: { trend: Trend }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  // 用內容決定要不要重畫：查價途中佇列每動一次，儀表板就重讀資料、產生內容相同的新物件，
  // 重建圖表會閃爍，也會關掉滑鼠停著的提示
  const content = JSON.stringify(trend);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const trend = JSON.parse(content) as Trend;
    const { points, dashed } = segmentsToChartData(trend.segments);
    const color = COLORS[trend.source];
    const dataset: ChartDataset<'line', { x: number; y: number | null }[]> = {
      data: points,
      parsing: false,
      showLine: true,
      // 只有一段時可能剛加入追蹤（at = lastSeenAt，線的長度是 0），畫出點才看得到
      pointRadius: trend.segments.length === 1 ? 3 : 0,
      pointHitRadius: 6,
      borderColor: color,
      borderWidth: 2,
      spanGaps: false,
      // §3.6：沒查價的期間（gap）畫虛線，不假裝價格沒變。
      segment: { borderDash: (ctx) => (dashed[ctx.p0DataIndex] ? [6, 4] : undefined) },
    };
    const chart = new Chart(canvas, {
      type: 'line',
      data: { datasets: [dataset] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', intersect: false },
        scales: {
          x: {
            type: 'time',
            time: { displayFormats: { minute: 'HH:mm', hour: 'M/d HH:mm', day: 'M/d', week: 'M/d', month: 'yyyy/MM', year: 'yyyy' } },
            ticks: { maxRotation: 0, autoSkipPadding: 16 },
          },
          y: { min: 0, ticks: { callback: (v) => yen(Number(v)) } },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            // Chart.js 內建的 canvas tooltip（§3.2.1：不自己組 HTML）。
            callbacks: {
              title: (items) => (items[0] ? localDate(msToIso(Number(items[0].parsed.x))) : ''),
              label: (item) => (item.parsed.y === null ? '查不到' : yen(Number(item.parsed.y))),
            },
          },
        },
      },
    });
    chartRef.current = chart;
    return () => {
      chart.destroy();
      chartRef.current = null;
    };
  }, [content]);

  return (
    <div className="relative h-64 w-full">
      {/* absolute：canvas 的寬度不能撐開表格的儲存格，否則視窗縮小時圖不會跟著縮 */}
      <canvas ref={canvasRef} className="absolute inset-0" data-testid="trend-chart" />
    </div>
  );
}
