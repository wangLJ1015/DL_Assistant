import { describe, expect, it } from 'vitest';
import { dlwatcherPausedSince, lastAvailableAt, ownTrend, shouldSuggestWait, WAIT_SUGGEST_MIN_DISCOUNT_DAYS } from '../src/lib/history';
import { defaultSettings, type PriceLogEntry } from '../src/lib/models';

function log(partial: Partial<PriceLogEntry> & { at: string; lastSeenAt: string; price?: number }): PriceLogEntry {
  return {
    id: 'RJ01014447',
    price: partial.price ?? 1000,
    officialPrice: 2000,
    isDiscount: false,
    discountRate: 0,
    at: partial.at,
    lastSeenAt: partial.lastSeenAt,
    ...(partial.status ? { status: partial.status } : {}),
  };
}

describe('§3.6 dlwatcherPausedSince（「重新開啟」的提示）', () => {
  const at = '2026-12-01T00:00:00.000Z';
  it('自動暫停、而且使用者沒有自己關閉時才顯示', () => {
    expect(dlwatcherPausedSince(defaultSettings())).toBeUndefined();
    expect(dlwatcherPausedSince({ ...defaultSettings(), dlwatcherAutoPausedAt: at })).toBe(at);
    expect(dlwatcherPausedSince({ ...defaultSettings(), dlwatcherAutoPausedAt: at, dlwatcherEnabled: false })).toBeUndefined();
  });
});

describe('§6.2 shouldSuggestWait（等待建議）', () => {
  it('現價比史低高、而且一年超過 150 天在打折 → true', () => {
    expect(shouldSuggestWait(1386, 990, 281)).toBe(true);
  });
  it('現價不比史低高 → false', () => {
    expect(shouldSuggestWait(990, 990, 281)).toBe(false);
    expect(shouldSuggestWait(900, 990, 281)).toBe(false);
  });
  it('剛好 150 天不算（要超過）', () => {
    expect(shouldSuggestWait(1386, 990, WAIT_SUGGEST_MIN_DISCOUNT_DAYS)).toBe(false);
    expect(shouldSuggestWait(1386, 990, WAIT_SUGGEST_MIN_DISCOUNT_DAYS + 1)).toBe(true);
  });
  it('沒有史低或沒有打折天數資料 → false', () => {
    expect(shouldSuggestWait(1386, undefined, 281)).toBe(false);
    expect(shouldSuggestWait(1386, 990, undefined)).toBe(false);
  });
});

describe('§11 lastAvailableAt（最後成功查價時間）', () => {
  it('只算 status 為空的紀錄，取最後一次 lastSeenAt', () => {
    const entries = [
      log({ at: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-02T00:00:00.000Z' }),
      log({ at: '2026-11-03T00:00:00.000Z', lastSeenAt: '2026-11-04T00:00:00.000Z', status: 'unavailable' }),
    ];
    expect(lastAvailableAt(entries)).toBe('2026-11-02T00:00:00.000Z');
  });
  it('全部查不到時回傳 undefined', () => {
    expect(lastAvailableAt([log({ at: '2026-11-03T00:00:00.000Z', lastSeenAt: '2026-11-04T00:00:00.000Z', status: 'unavailable' })])).toBe(
      undefined,
    );
    expect(lastAvailableAt([])).toBe(undefined);
  });
});

describe('§3.6 ownTrend（走勢圖線段）', () => {
  it('兩筆之間有沒查價的空檔時插入 gap 段，接續上一筆的價格', () => {
    const entries = [
      log({ at: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-01T06:00:00.000Z', price: 1000 }),
      log({ at: '2026-11-03T00:00:00.000Z', lastSeenAt: '2026-11-03T06:00:00.000Z', price: 800 }),
    ];
    const segs = ownTrend(entries);
    expect(segs).toEqual([
      { from: '2026-11-01T00:00:00.000Z', to: '2026-11-01T06:00:00.000Z', price: 1000, kind: 'seen' },
      { from: '2026-11-01T06:00:00.000Z', to: '2026-11-03T00:00:00.000Z', price: 1000, kind: 'gap' },
      { from: '2026-11-03T00:00:00.000Z', to: '2026-11-03T06:00:00.000Z', price: 800, kind: 'seen' },
    ]);
  });
  it('查不到的那一筆 price 為 null，不畫價格', () => {
    const entries = [log({ at: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-02T00:00:00.000Z', status: 'unavailable' })];
    expect(ownTrend(entries)[0]!.price).toBeNull();
  });
});
