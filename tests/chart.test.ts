import { describe, expect, it } from 'vitest';
import { segmentsToChartData } from '../src/lib/chart';
import { isoToMs } from '../src/lib/dates';
import type { TrendSegment } from '../src/lib/history';

const t = (s: string) => isoToMs(s);
const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const T2 = '2026-11-05T00:00:00.000Z';
const T3 = '2026-11-06T00:00:00.000Z';

describe('§3.6 segmentsToChartData', () => {
  it('每一段放兩個同價的點，組成階梯折線', () => {
    const segs: TrendSegment[] = [{ from: T0, to: T1, price: 1000, kind: 'seen' }];
    const { points, dashed } = segmentsToChartData(segs);
    expect(points).toEqual([
      { x: t(T0), y: 1000 },
      { x: t(T1), y: 1000 },
    ]);
    // 只有一段：段內水平線，沒有連接段
    expect(dashed).toEqual([false]);
  });

  it('沒查價的期間（gap）畫虛線，價格變動的垂直段畫實線', () => {
    const segs: TrendSegment[] = [
      { from: T0, to: T1, price: 1000, kind: 'seen' },
      { from: T1, to: T2, price: 1000, kind: 'gap' },
      { from: T2, to: T3, price: 800, kind: 'seen' },
    ];
    const { points, dashed } = segmentsToChartData(segs);
    expect(points.map((p) => p.y)).toEqual([1000, 1000, 1000, 1000, 800, 800]);
    expect(points.map((p) => p.x)).toEqual([t(T0), t(T1), t(T1), t(T2), t(T2), t(T3)]);
    // [seg0 水平, 連接, seg1 gap, 連接（垂直階梯）, seg2 水平]
    expect(dashed).toEqual([false, false, true, false, false]);
    // dashed 長度 = 點數 − 1
    expect(dashed.length).toBe(points.length - 1);
  });

  it('查不到的那一段 price 為 null（折線斷開，不畫價格）', () => {
    const segs: TrendSegment[] = [
      { from: T0, to: T1, price: null, kind: 'seen' },
      { from: T1, to: T2, price: 900, kind: 'seen' },
    ];
    const { points } = segmentsToChartData(segs);
    expect(points[0]!.y).toBeNull();
    expect(points[1]!.y).toBeNull();
    expect(points[2]!.y).toBe(900);
  });

  it('沒有線段時回傳空陣列', () => {
    expect(segmentsToChartData([])).toEqual({ points: [], dashed: [] });
  });
});
