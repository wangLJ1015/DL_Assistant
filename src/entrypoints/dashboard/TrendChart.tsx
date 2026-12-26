// 單一作品的價格走勢圖（§2 F7、§3.6、§7 Chart.js）。階梯折線；沒查價的期間畫虛線（§3.6）。
import { useEffect, useRef } from 'react';
import { Chart, Filler, LinearScale, LineController, LineElement, PointElement, TimeScale, Tooltip, type ChartDataset } from 'chart.js';
// 只匯入需要的元件（tree-shaking）。date adapter 以 side-effect 註冊（§7）。
import 'chartjs-adapter-date-fns';
import { localDate, msToIso } from '../../lib/dates';
import { segmentsToChartData } from '../../lib/chart';
import type { Trend } from '../../lib/history';
import { useTheme } from '../../components/Theme';
import type { ExchangeRate } from '../../lib/models';
import { formatTwd, formatYen, moneyText } from '../../lib/money';

Chart.register(LineController, LineElement, PointElement, LinearScale, TimeScale, Tooltip, Filler);

/**
 * canvas 不吃 CSS class，從 theme.css 的變數讀目前模式的顏色。
 * DLWatcher 走勢是估算（§5.2 ratio × 原價）、自己的紀錄是實際查到的價格，線的顏色不同以示區別（色覺異常也分得出來，v0.35）。
 */
function readColors(source: Trend['source']) {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(`--color-${name}`).trim();
  return {
    line: color(`chart-${source}`),
    grid: color('line'),
    axis: color('line-strong'),
    tick: color('ink-muted'),
    surface: color('surface'),
    ink: color('ink'),
    font: getComputedStyle(document.body).fontFamily,
  };
}

/** `rate` 有值時縱軸是台幣（F11）。匯率更新、切換深淺色時整張重畫。 */
export function TrendChart({ trend, rate }: { trend: Trend; rate: ExchangeRate | undefined }) {
  const { scheme } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  // 用內容決定要不要重畫：查價途中佇列每動一次，儀表板就重讀資料、產生內容相同的新物件，
  // 重建圖表會閃爍，也會關掉滑鼠停著的提示
  const content = JSON.stringify({ trend, rate: rate && { twdPerJpy: rate.twdPerJpy, at: '' } });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { trend, rate } = JSON.parse(content) as { trend: Trend; rate?: ExchangeRate };
    const { points: yenPoints, dashed } = segmentsToChartData(trend.segments);
    // 換算後再交給 Chart.js，縱軸的刻度才會是整數的台幣；提示框的日圓從原本的點讀
    const points = rate ? yenPoints.map((p) => ({ x: p.x, y: p.y === null ? null : p.y * rate.twdPerJpy })) : yenPoints;
    const c = readColors(trend.source);
    const dataset: ChartDataset<'line', { x: number; y: number | null }[]> = {
      data: points,
      parsing: false,
      showLine: true,
      // 只有一段時可能剛加入追蹤（at = lastSeenAt，線的長度是 0），畫出點才看得到
      pointRadius: trend.segments.length === 1 ? 3 : 0,
      pointHitRadius: 6,
      pointBackgroundColor: c.line,
      pointHoverRadius: 5,
      pointHoverBackgroundColor: c.line,
      pointHoverBorderColor: c.surface,
      pointHoverBorderWidth: 2,
      borderColor: c.line,
      borderWidth: 2,
      borderJoinStyle: 'round',
      // 線下面淡淡的底色；結尾 1a 是約 10% 的透明度
      fill: 'origin',
      backgroundColor: `${c.line}1a`,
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
        font: { family: c.font },
        interaction: { mode: 'nearest', intersect: false },
        scales: {
          x: {
            type: 'time',
            time: { displayFormats: { minute: 'HH:mm', hour: 'M/d HH:mm', day: 'M/d', week: 'M/d', month: 'yyyy/MM', year: 'yyyy' } },
            ticks: { maxRotation: 0, autoSkipPadding: 24, color: c.tick },
            grid: { display: false },
            border: { color: c.axis },
          },
          y: {
            min: 0,
            ticks: { maxTicksLimit: 6, color: c.tick, callback: (v) => (rate ? formatTwd(Number(v)) : formatYen(Number(v))) },
            grid: { color: c.grid },
            border: { display: false },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            // Chart.js 內建的 canvas tooltip（§3.2.1：不自己組 HTML）。
            backgroundColor: c.surface,
            borderColor: c.axis,
            borderWidth: 1,
            titleColor: c.tick,
            bodyColor: c.ink,
            titleFont: { weight: 'normal' },
            bodyFont: { weight: 'bold', size: 13 },
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            callbacks: {
              title: (items) => (items[0] ? localDate(msToIso(Number(items[0].parsed.x))) : ''),
              label: (item) => {
                const y = yenPoints[item.dataIndex]?.y;
                return y === null || y === undefined ? '查不到' : moneyText(y, rate);
              },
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
  }, [content, scheme]);

  return (
    <div className="relative h-64 w-full">
      {/* absolute：canvas 的寬度不能撐開表格的儲存格，否則視窗縮小時圖不會跟著縮 */}
      <canvas ref={canvasRef} className="absolute inset-0" data-testid="trend-chart" />
    </div>
  );
}
