// F8、F13：badgeInfo 的內容、頻率上限、右鍵選單、走勢小圖與徽章文字。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { HISTORY_NOTE_TEXT, LOST_CONNECTION_TEXT, lookupErrorText, lowestSourceText, period, yen } from '../src/content/badge-text';
import { readBadgeInfo } from '../src/content/badge';
import { SPARK_HEIGHT, SPARK_WIDTH, sparkPath } from '../src/content/spark';
import { getBadgeInfo } from '../src/lib/badge-info';
import { handleContextMenuClick, installContextMenu, LOOKUP_MENU_ID } from '../src/lib/context-menu';
import { appendPriceObservations, writeHistory } from '../src/lib/db';
import { defaultSettings, type HistoryRecord } from '../src/lib/models';
import { badgeInfoReplySchema } from '../src/lib/messages';
import { takeRate } from '../src/lib/rate-limit';
import { writeStore } from '../src/lib/storage';
import { newTrackedItem } from '../src/lib/tracking';

const ID = 'RJ01014447';
const history: HistoryRecord = {
  id: ID,
  fetchedAt: '2026-12-20T00:00:00.000Z',
  regularPrice: 1000,
  lowest: { price: 500, start: '2026-01-01T00:00:00.000Z', end: '2026-01-10T00:00:00.000Z' },
  sales: [],
  curve: [],
  discountDaysLastYear: 10,
};
const HOUR_MS = 3_600_000;

beforeEach(() => fakeBrowser.reset());

describe('getBadgeInfo', () => {
  const track = (paused = false) => writeStore({ items: new Map([[ID, { ...newTrackedItem(ID, 'manual'), paused }]]) });

  it('hidden / untracked / tracked', async () => {
    expect(await getBadgeInfo(ID)).toEqual({ tracked: false });
    await track(true);
    expect(await getBadgeInfo(ID)).toEqual({ tracked: true, paused: true });
    await writeStore({ settings: { ...defaultSettings(), showBadge: false } });
    expect(await getBadgeInfo(ID)).toEqual({ hidden: true });
  });

  it('does not reveal local data of a work that is no longer tracked', async () => {
    await writeHistory(history);
    expect(await getBadgeInfo(ID)).toEqual({ tracked: false });
  });

  it('gives the lowest price with its source, following the DLWatcher switch', async () => {
    await track();
    await writeHistory(history);
    await appendPriceObservations(
      [{ id: ID, at: '2026-12-01T00:00:00.000Z', price: 800, officialPrice: 1000, isDiscount: true, discountRate: 20 }],
      HOUR_MS,
    );
    expect(await getBadgeInfo(ID)).toMatchObject({ lowest: { price: 500, source: 'dlwatcher', fetchedAt: history.fetchedAt } });
    await writeStore({ settings: { ...defaultSettings(), dlwatcherEnabled: false } });
    expect(await getBadgeInfo(ID)).toMatchObject({ lowest: { price: 800, source: 'own' } });
    // 實際的回覆符合鎖住的形狀（§3.2.4）
    badgeInfoReplySchema.parse(await getBadgeInfo(ID));
    await writeStore({ settings: defaultSettings() });
    badgeInfoReplySchema.parse(await getBadgeInfo(ID));
  });
});

describe('takeRate (§3.2.4)', () => {
  // 數字照規格直接寫，不引用 RATE_LIMITS：改了上限要有測試失敗
  it.each([
    ['lookupContent', 10],
    ['lookupExt', 30],
    ['openPage', 5],
    ['badgeInfoPerTab', 30],
  ] as const)('%s: %i per minute', async (kind, max) => {
    for (let i = 0; i < max; i++) expect(await takeRate(kind)).toBe(true);
    expect(await takeRate(kind)).toBe(false);
  });

  it('counts per kind and suffix and resets after a minute', async () => {
    for (let i = 0; i < 5; i++) expect(await takeRate('openPage')).toBe(true);
    expect(await takeRate('openPage')).toBe(false);
    expect(await takeRate('lookupExt')).toBe(true);
    expect(await takeRate('badgeInfoPerTab', '1')).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    try {
      expect(await takeRate('openPage')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives malformed counters', async () => {
    await fakeBrowser.storage.session.set({ rateCounters: 'broken' });
    expect(await takeRate('openPage')).toBe(true);
  });
});

describe('context menu (F13)', () => {
  it('is rebuilt from scratch and only offered on work links', async () => {
    const order: string[] = [];
    const removeAll = vi.fn(async () => void order.push('removeAll'));
    const create = vi.fn((_: unknown) => void order.push('create'));
    vi.stubGlobal('chrome', undefined);
    const original = fakeBrowser.contextMenus;
    Object.defineProperty(fakeBrowser, 'contextMenus', { value: { removeAll, create }, configurable: true });
    try {
      await installContextMenu();
    } finally {
      Object.defineProperty(fakeBrowser, 'contextMenus', { value: original, configurable: true });
      vi.unstubAllGlobals();
    }
    expect(order).toEqual(['removeAll', 'create']);
    expect(create.mock.calls[0]![0]).toMatchObject({
      id: LOOKUP_MENU_ID,
      contexts: ['link'],
      targetUrlPatterns: ['https://www.dlsite.com/*/work/=/product_id/*'],
    });
  });

  it('opens lookup.html with the id only', async () => {
    const create = vi.spyOn(fakeBrowser.windows, 'create').mockResolvedValue({} as never);
    const click = (linkUrl: string | undefined, menuItemId = LOOKUP_MENU_ID) =>
      handleContextMenuClick({ menuItemId, ...(linkUrl === undefined ? {} : { linkUrl }) });
    await click(undefined);
    await click('https://www.dlsite.com/home/work/=/product_id/evil.html');
    await click('https://evil.example/home/work/=/product_id/RJ01014447.html');
    await click('https://www.dlsite.com/home/work/=/product_id/RJ01014447.html', 'other');
    expect(create).not.toHaveBeenCalled();
    await click('https://www.dlsite.com/girls-pro-touch/work/=/product_id/RJ01014447.html/?x=1#y');
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0]).toMatchObject({ url: expect.stringMatching(/\/lookup\.html\?id=RJ01014447$/) as string });
    create.mockRestore();
  });
});

describe('sparkPath', () => {
  const d = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
  const base = { regularPrice: 1000, fetchedAt: d(11) };
  it('draws a step line from the first point to the fetch time', () => {
    const p = sparkPath({
      ...base,
      curve: [
        { date: d(1), ratio: 1 },
        { date: d(6), ratio: 0.5 },
      ],
    });
    expect(p).toBe(`M0.0 3.0H${(SPARK_WIDTH / 2).toFixed(1)}V${(SPARK_HEIGHT - 3).toFixed(1)}H${SPARK_WIDTH.toFixed(1)}`);
  });
  it('handles no points, one price and a single moment', () => {
    expect(sparkPath({ ...base, curve: [] })).toBeUndefined();
    expect(sparkPath({ ...base, curve: [{ date: d(1), ratio: 1 }] })).toBe('M0.0 24.0H200.0');
    expect(sparkPath({ ...base, fetchedAt: d(1), curve: [{ date: d(1), ratio: 1 }] })).toBe('M0.0 24.0H0.0');
  });
  it('only ever contains path characters', () => {
    const curve = Array.from({ length: 2000 }, (_, i) => ({ date: d(1 + i), ratio: (i % 7) / 7 }));
    expect(sparkPath({ ...base, curve })).toMatch(/^[MHV0-9. ]+$/);
  });
});

describe('badge texts', () => {
  it('formats prices, periods and sources', () => {
    expect(yen(12345)).toBe('¥12,345');
    expect(period({ start: '2026-01-01T00:00:00.000Z', end: '2026-01-10T00:00:00.000Z' })).toBe('2026-01-01〜2026-01-10');
    const at = { price: 1, start: history.fetchedAt, end: history.fetchedAt };
    expect(lowestSourceText({ ...at, source: 'dlwatcher', fetchedAt: history.fetchedAt })).toBe('DLWatcher（取得於 2026-12-20）');
    expect(lowestSourceText({ ...at, source: 'own', since: history.fetchedAt })).toBe('自 2026-12-20 開始追蹤以來');
  });
  it('never shows an unknown reason verbatim', () => {
    expect(lookupErrorText('rateLimited')).toContain('太頻繁');
    expect(lookupErrorText('paused')).toContain('已暫停追蹤');
    expect(LOST_CONNECTION_TEXT).toContain('重新整理');
    for (const r of [undefined, '<b>x</b>', 'constructor', '__proto__']) expect(lookupErrorText(r)).toBe('暫時查不到，請稍後再試');
    expect(Object.keys(HISTORY_NOTE_TEXT).sort()).toEqual(['disabled', 'failed', 'notFound', 'recent']);
  });
  it('readBadgeInfo ignores rejections, hidden and lost connections', () => {
    for (const r of [undefined, null, 'x', { ok: false, reason: 'duplicate' }, { hidden: true }]) expect(readBadgeInfo(r)).toBeUndefined();
    expect(readBadgeInfo({ tracked: false })).toEqual({ tracked: false });
  });
});
