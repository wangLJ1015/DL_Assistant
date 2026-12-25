// §3.7 匯出（F10）、F9 優惠摘要的純函式。
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { readAllPriceLogs, readPriceLogsForExport } from '../src/lib/db';
import { countPriced, endsSoon, findDeals, hasOtherPrice } from '../src/lib/deals';
import { buildExport, exportFileName, summarizeExport } from '../src/lib/export';
import { readItemsForExport } from '../src/lib/storage';
import {
  defaultSettings,
  priceLogEntrySchema,
  trackedItemSchema,
  type HistoryRecord,
  type PriceLogEntry,
  type PriceSnapshot,
  type TrackedItem,
} from '../src/lib/models';

const NOW = Date.parse('2026-12-25T03:00:00.000Z');
const HOUR = 3_600_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const id = (n: number) => `RJ${String(1_000_000 + n).padStart(8, '0')}`;

const item = (n: number, over: Partial<TrackedItem> = {}): TrackedItem => ({
  id: id(n),
  site: 'home',
  title: `作品 ${n}`,
  imageUrl: '',
  addedAt: at(-n * HOUR),
  source: 'manual',
  autoAdded: false,
  paused: false,
  ...over,
});
const snap = (n: number, over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  id: id(n),
  available: true,
  price: 1000,
  officialPrice: 2000,
  isDiscount: true,
  discountRate: 50,
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
  checkedAt: at(-HOUR),
  ...over,
});
const entry = (n: number, atMs: number, price = 1000): PriceLogEntry => ({
  id: id(n),
  price,
  officialPrice: 2000,
  isDiscount: false,
  discountRate: 0,
  at: at(atMs),
  lastSeenAt: at(atMs + 1),
});

describe('buildExport (§3.7)', () => {
  const file = buildExport(
    [item(1, { targetPrice: 500 }), item(2)],
    new Map([
      [id(2), [entry(2, -HOUR), entry(2, -5 * HOUR)]],
      [id(1), [entry(1, -HOUR)]],
      [id(9), [entry(9, -HOUR)]], // 已經移除追蹤的作品：紀錄還在，一起匯出
    ]),
  );

  it('holds only the tracked items and the price log, as arrays, in a fixed order', () => {
    expect(Object.keys(file)).toEqual(['format', 'version', 'items', 'priceLog']);
    expect([file.format, file.version]).toEqual(['dl-assistant-export', 1]);
    expect(file.items.map((i) => i.id)).toEqual([id(2), id(1)]);
    expect(file.priceLog.map((e) => [e.id, e.at])).toEqual([
      [id(1), at(-HOUR)],
      [id(2), at(-5 * HOUR)],
      [id(2), at(-HOUR)],
      [id(9), at(-HOUR)],
    ]);
  });

  it('survives JSON and still matches the data model', () => {
    const back = JSON.parse(JSON.stringify(file)) as typeof file;
    expect(back.items.map((i) => trackedItemSchema.parse(i))).toEqual(file.items);
    expect(back.priceLog.map((e) => priceLogEntrySchema.parse(e))).toEqual(file.priceLog);
  });

  it('works with nothing to export; the file name has the local date', () => {
    expect(buildExport([], new Map())).toMatchObject({ items: [], priceLog: [] });
    const same = [item(3), item(1), item(2)].map((i) => ({ ...i, addedAt: at(0) }));
    expect(buildExport(same, new Map()).items.map((i) => i.id)).toEqual([id(1), id(2), id(3)]);
    expect(exportFileName('2026-12-24T16:30:00.000Z')).toBe('dl-assistant-export-2026-12-25.json'); // 台北時間
  });
});

describe('export of damaged data (§3.7: never silently incomplete)', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });
  const putRaw = async (entries: unknown[]) => {
    await readAllPriceLogs(); // 讓程式自己建立資料庫
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('dl-assistant');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = db.transaction('priceLog', 'readwrite');
    for (const e of entries) tx.objectStore('priceLog').put(e);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = reject;
    });
    db.close();
  };

  it('counts tracked items that cannot be read', async () => {
    await fakeBrowser.storage.local.set({ items: [item(1), { ...item(2), extra: 1 }, null] });
    const r = await readItemsForExport();
    expect([...r.items.keys()]).toEqual([id(1)]);
    expect(r.unreadable).toBe(2);
  });

  it('no items key is an empty list; anything but an array is an error', async () => {
    expect(await readItemsForExport()).toEqual({ items: new Map(), unreadable: 0 });
    for (const items of [{ bad: 1 }, 'x', 1]) {
      await fakeBrowser.storage.local.set({ items });
      await expect(readItemsForExport(), JSON.stringify(items)).rejects.toThrow();
    }
  });

  it('counts log entries that cannot be read', async () => {
    await putRaw([entry(1, -HOUR), entry(2, -HOUR), { ...entry(2, -2 * HOUR), extra: 1 }]);
    const r = await readPriceLogsForExport();
    expect([...r.logs.values()].flat()).toHaveLength(2);
    expect(r.unreadable).toBe(1);
    expect(await readAllPriceLogs()).toEqual(r.logs);
  });

  it('summary: works no longer tracked are counted, unless an unreadable item could be one of them', () => {
    const file = buildExport([item(1)], new Map([1, 2].map((n) => [id(n), [entry(n, -HOUR)]])));
    expect(summarizeExport(file, 0, 0)).toEqual({ items: 1, entries: 2, untracked: 1, unreadableItems: 0, unreadableEntries: 0 });
    expect(summarizeExport(file, 1, 3)).toEqual({ items: 1, entries: 2, untracked: 0, unreadableItems: 1, unreadableEntries: 3 });
  });
});

describe('findDeals (F9)', () => {
  const history = (n: number, price: number): HistoryRecord => ({
    id: id(n),
    lowest: { price, start: at(-100 * HOUR), end: at(-90 * HOUR) },
    sales: [],
    curve: [],
    regularPrice: 2000,
    fetchedAt: at(-HOUR),
  });
  const run = (
    items: TrackedItem[],
    snaps: PriceSnapshot[],
    histories: HistoryRecord[] = [],
    logs: PriceLogEntry[] = [],
    settings = defaultSettings(),
  ) =>
    findDeals(
      items,
      new Map(snaps.map((s) => [s.id, s])),
      new Map(histories.map((h) => [h.id, h])),
      new Map(logs.map((e) => [e.id, [e]])),
      settings,
      NOW,
    ).map((d) => [d.item.id, ...d.tags]);

  it('lists works on sale only; paused, gone, unpriced and ended sales are left out', () => {
    expect(
      run(
        [item(1), item(2, { paused: true }), item(3), item(4), item(5), item(6)],
        [
          snap(1),
          snap(2),
          snap(3, { available: false }),
          snap(4, { isDiscount: false, discountRate: 0 }),
          snap(5, { discountEnd: at(-1) }),
        ],
      ),
    ).toEqual([[id(1)]]);
  });

  it('a price at or below the target counts even without a sale, but not a price from a sale that has ended', () => {
    const full = { isDiscount: false, discountRate: 0 };
    expect(
      run(
        [item(1, { targetPrice: 1000 }), item(2, { targetPrice: 999 }), item(3, { targetPrice: 1000 })],
        [snap(1, full), snap(2, full), snap(3, { discountEnd: at(-1) })],
      ),
    ).toEqual([[id(1), 'target']]);
  });

  it('tells the DLWatcher lowest from the lowest since tracking', () => {
    const items = [item(1), item(2), item(3)];
    const snaps = [snap(1), snap(2), snap(3, { episode: { key: 'c', startedAt: at(-2 * HOUR) } })];
    const logs = [entry(3, -5 * HOUR, 1000)];
    expect(run(items, snaps, [history(1, 1000), history(2, 999)], logs)).toEqual([[id(1), 'lowest'], [id(2)], [id(3), 'ownLowest']]);
    // 關閉 DLWatcher 之後不能再說是史低
    expect(run(items, snaps, [history(1, 1000)], logs, { ...defaultSettings(), dlwatcherEnabled: false })).toEqual([
      [id(1)],
      [id(2)],
      [id(3), 'ownLowest'],
    ]);
  });

  it('no "lowest since tracking" when the only prices are from this sale (§6.1 step 4)', () => {
    const episode = { key: 'c', startedAt: at(-2 * HOUR) };
    const first = [entry(1, -2 * HOUR, 1000)]; // 這段優惠的第一筆，和 startedAt 同時
    expect(run([item(1)], [snap(1, { episode })], [], first)).toEqual([[id(1)]]);
    expect(run([item(1)], [snap(1)], [], [entry(1, -5 * HOUR, 1000)])).toEqual([[id(1)]]); // 沒有 episode：無從判斷
    // DLWatcher 的史低不受影響
    expect(run([item(1)], [snap(1, { episode })], [history(1, 1000)], first)).toEqual([[id(1), 'lowest']]);
  });

  it('hasOtherPrice: before this sale, or any different price when there is no sale', () => {
    const sale = snap(1, { episode: { key: 'c', startedAt: at(-2 * HOUR) } });
    expect(hasOtherPrice(sale, [entry(1, -2 * HOUR, 1000), entry(1, -HOUR, 900)])).toBe(false);
    expect(hasOtherPrice(sale, [entry(1, -3 * HOUR, 1000)])).toBe(true);
    const full = snap(1, { isDiscount: false, discountRate: 0 });
    expect(hasOtherPrice(full, [])).toBe(false);
    expect(hasOtherPrice(full, [entry(1, -9 * HOUR, 1000), entry(1, -HOUR, 1000)])).toBe(false);
    expect(hasOtherPrice(full, [entry(1, -9 * HOUR, 1200), entry(1, -HOUR, 1000)])).toBe(true);
    expect(hasOtherPrice(full, [{ ...entry(1, -9 * HOUR, 1200), status: 'unavailable' }])).toBe(false);
  });

  it('below the recorded lowest is still the lowest; a full price equal to the lowest is not tagged', () => {
    expect(run([item(1)], [snap(1, { price: 900 })], [history(1, 1000)])).toEqual([[id(1), 'lowest']]);
    const full = snap(1, { isDiscount: false, discountRate: 0 });
    expect(run([item(1, { targetPrice: 1000 })], [full], [history(1, 1000)])).toEqual([[id(1), 'target']]);
  });

  it('target with an unreliable end date is compared; a work that is gone never is (§5.5)', () => {
    const targets = [item(1, { targetPrice: 1000 }), item(2, { targetPrice: 1000 })];
    expect(run(targets, [snap(1, { discountEndStale: true }), snap(2, { available: false, isDiscount: false, discountRate: 0 })])).toEqual([
      [id(1), 'target'],
    ]);
  });

  it('endsSoon needs a sale that is still running', () => {
    const ends = (ms: number, over: Partial<PriceSnapshot> = {}) => endsSoon(snap(1, { discountEnd: at(ms), ...over }), NOW);
    expect([ends(1), ends(24 * HOUR), ends(24 * HOUR + 1), ends(-1), ends(0)]).toEqual([true, true, false, false, false]);
    expect(ends(HOUR, { isDiscount: false })).toBe(false);
    expect(endsSoon(snap(1), NOW)).toBe(false);
  });

  it('countPriced tells "no deals" from "not known yet"', () => {
    const snaps = new Map([snap(1), snap(2, { available: false }), snap(4)].map((s) => [s.id, s]));
    expect(countPriced([item(1), item(2), item(3), item(4, { paused: true })], snaps)).toEqual({ priced: 1, unpriced: 2, paused: 1 });
  });

  it('order: ending within 24 hours, lowest, target, then the bigger discount', () => {
    const items = [item(1), item(2), item(3, { targetPrice: 1000 }), item(4), item(5), item(6)];
    const snaps = [
      snap(1, { discountRate: 10 }),
      snap(2, { discountRate: 90 }),
      snap(3),
      snap(4),
      snap(5, { discountEnd: at(24 * HOUR), discountRate: 5 }),
      snap(6, { discountEnd: at(24 * HOUR + 1), discountRate: 5 }),
    ];
    expect(run(items, snaps, [history(4, 1000)]).map(([x]) => x)).toEqual([id(5), id(4), id(3), id(2), id(1), id(6)]);
  });
});
