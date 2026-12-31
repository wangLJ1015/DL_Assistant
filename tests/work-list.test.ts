// F7、F15 清單的篩選與排序，以及「現價是不是史低」的判斷。
import { describe, expect, it } from 'vitest';
import { isAtLowest, lowestState, saleClock, saleEnded } from '../src/lib/deals';
import { summarizeLowest } from '../src/lib/history';
import { defaultSettings, type HistoryRecord, type PriceLogEntry, type PriceSnapshot } from '../src/lib/models';
import {
  activeBulkbuy,
  applyWorkFilter,
  nextColumnOrder,
  NO_FILTER,
  SORT_OPTIONS,
  sortLabel,
  sortWorks,
  TABLE_SORT_OPTIONS,
  toListedWork,
  type ListedWork,
} from '../src/lib/work-list';

const NOW = Date.parse('2026-12-27T00:00:00.000Z');
const at = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
const ID = 'RJ01000001';

const snap = (over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  id: ID,
  available: true,
  price: 1000,
  officialPrice: 2000,
  isDiscount: true,
  discountRate: 50,
  pointRate: 5,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
  checkedAt: at(0),
  ...over,
});
const entry = (price: number, from: number, to: number): PriceLogEntry => ({
  id: ID,
  price,
  officialPrice: 2000,
  isDiscount: price < 2000,
  discountRate: 0,
  at: at(from),
  lastSeenAt: at(to),
});
const historyOf = (price: number) =>
  ({ id: ID, fetchedAt: at(-1), lowest: { price, start: at(-100), end: at(-90) }, sales: [], years: [] }) as unknown as HistoryRecord;

describe('lowestState', () => {
  const state = (s: PriceSnapshot | undefined, history?: HistoryRecord, log: PriceLogEntry[] = []) =>
    lowestState(s, summarizeLowest(history, log, defaultSettings()), log, NOW);
  const older = [entry(2000, -30, -5), entry(1000, -4, 0)];

  it.each([
    ['DLWatcher 的史低同價', snap(), historyOf(1000), [], 'lowest', true],
    ['比史低還低', snap({ price: 900 }), historyOf(1000), [], 'newLow', true],
    ['比史低高', snap({ price: 1200 }), historyOf(1000), [], 'above', false],
    ['只有自己的紀錄，有別的價格', snap(), undefined, older, 'ownLowest', true],
    ['只有自己的紀錄，沒有別的價格', snap(), undefined, [entry(1000, -4, 0)], 'alone', false],
    ['沒有打折也可以是史低', snap({ isDiscount: false, discountRate: 0 }), historyOf(1000), [], 'lowest', true],
    ['特價已經截止、還沒重新查價', snap({ discountEnd: at(-1) }), historyOf(1000), [], 'ended', false],
    ['截止日不可信的照樣比', snap({ discountEndStale: true }), historyOf(1000), [], 'lowest', true],
    ['查不到', snap({ available: false }), historyOf(1000), [], 'unknown', false],
    ['沒有史低資料', snap(), undefined, [], 'unknown', false],
    ['還沒有價格', undefined, historyOf(1000), [], 'unknown', false],
  ] as const)('%s', (_, s, history, log, expected, atLowest) => {
    const got = state(s, history, [...log]);
    expect(got).toBe(expected);
    expect(isAtLowest(got)).toBe(atLowest);
  });

  it('saleEnded only counts sales with a trusted end time', () => {
    expect(saleEnded(snap({ discountEnd: at(0) }), NOW)).toBe(true);
    expect(saleEnded(snap({ discountEnd: at(1) }), NOW)).toBe(false);
    expect(saleEnded(snap(), NOW)).toBe(false);
    expect(saleEnded(snap({ isDiscount: false, discountEnd: at(-1) }), NOW)).toBe(false);
  });
});

describe('toListedWork', () => {
  const list = (s: PriceSnapshot | undefined) =>
    toListedWork({ id: ID, title: 'x', addedAt: at(-3), snapshot: s, history: historyOf(1000), log: [] }, defaultSettings(), NOW);

  it('uses the current price and discount', () => {
    expect(list(snap({ releasedAt: at(-900) }))).toEqual({
      id: ID,
      title: 'x',
      addedAt: at(-3),
      price: 1000,
      discountRate: 50,
      releasedAt: at(-900),
      officialPrice: 2000,
      lowest: 1000,
      aboveLowest: 0,
      discountEnd: undefined,
      atLowest: true,
    });
  });
  it('the table columns sort by what they show (v0.41)', () => {
    expect(list(snap({ price: 1200, discountEnd: at(2) }))).toMatchObject({ lowest: 1000, aboveLowest: 200, discountEnd: at(2) });
    expect(list(snap({ price: 900 }))).toMatchObject({ aboveLowest: -100 }); // 創新低
    // 「距史低」「折扣截止」寫「—」、「截止時間不明」、「截止時間異常」的都沒有值
    expect(list(snap({ discountEnd: at(-1) }))).toMatchObject({ aboveLowest: undefined, discountEnd: undefined, lowest: 1000 });
    expect(list(snap({ discountEnd: at(-9), discountEndStale: true }))).toMatchObject({ aboveLowest: 0, discountEnd: undefined });
    expect(list(snap({ isDiscount: false, discountRate: 0, discountEnd: at(2) }))).toMatchObject({ discountEnd: undefined });
    // 目前查不到：原價與史低照樣顯示
    expect(list(snap({ available: false, discountEnd: at(2) }))).toMatchObject({
      officialPrice: 2000,
      lowest: 1000,
      aboveLowest: undefined,
      discountEnd: undefined,
    });
    expect(list(undefined)).toMatchObject({ officialPrice: undefined, lowest: 1000, aboveLowest: undefined, discountEnd: undefined });
  });
  it('has no distance when the only record is the current price', () => {
    const alone = { id: ID, title: 'x', addedAt: at(-3), snapshot: snap(), history: undefined, log: [entry(1000, -4, 0)] };
    expect(toListedWork(alone, defaultSettings(), NOW)).toMatchObject({ lowest: 1000, aboveLowest: undefined, atLowest: false });
  });
  it('an ended sale is not a discount', () =>
    expect(list(snap({ discountEnd: at(-1) }))).toMatchObject({ discountRate: 0, atLowest: false }));
  it('unavailable works have no price, but keep the release date', () =>
    expect(list(snap({ available: false, releasedAt: at(-9) }))).toMatchObject({
      price: undefined,
      discountRate: undefined,
      releasedAt: at(-9),
      atLowest: false,
    }));
  it('no snapshot yet', () => expect(list(undefined)).toMatchObject({ price: undefined, discountRate: undefined, releasedAt: undefined }));
});

const work = (id: string, over: Partial<ListedWork> = {}): ListedWork => ({
  id,
  title: `作品 ${id}`,
  addedAt: at(-1),
  price: 500,
  discountRate: 0,
  releasedAt: at(-100),
  officialPrice: 500,
  lowest: 500,
  aboveLowest: 0,
  discountEnd: undefined,
  atLowest: false,
  bulkbuy: undefined,
  ...over,
});
const ids = (works: readonly ListedWork[]) => works.map((w) => w.id).join('');

describe('sortWorks', () => {
  const works = [
    work('a', { price: 900, discountRate: 0, releasedAt: at(-10), addedAt: at(-3) }),
    work('b', { price: undefined, discountRate: undefined, releasedAt: undefined, addedAt: undefined }),
    work('c', { price: 1100, discountRate: 30, releasedAt: at(-900), addedAt: at(-1) }),
    work('d', { price: 90, discountRate: 70, releasedAt: at(-20), addedAt: at(-2) }),
  ];
  it.each([
    ['price-desc', 'cadb'],
    ['price-asc', 'dacb'],
    ['discount-desc', 'dcab'],
    ['discount-asc', 'acdb'],
    ['released-desc', 'adcb'],
    ['released-asc', 'cdab'],
    ['added-desc', 'cdab'],
    ['added-asc', 'adcb'],
  ] as const)('%s, missing values always last', (order, expected) => expect(ids(sortWorks(works, order))).toBe(expected));

  const columns = [
    work('a', { officialPrice: 900, lowest: 90, aboveLowest: 0, discountEnd: at(3) }),
    work('b', { officialPrice: undefined, lowest: undefined, aboveLowest: undefined, discountEnd: undefined }),
    work('c', { officialPrice: 1100, lowest: 1000, aboveLowest: -100, discountEnd: at(10) }),
    work('d', { officialPrice: 90, lowest: 200, aboveLowest: 1000, discountEnd: at(1) }),
  ];
  it.each([
    ['official-desc', 'cadb'],
    ['official-asc', 'dacb'],
    ['lowest-desc', 'cdab'],
    ['lowest-asc', 'adcb'],
    ['distance-desc', 'dacb'],
    ['distance-asc', 'cadb'],
    ['ending-desc', 'cadb'],
    ['ending-asc', 'dacb'],
  ] as const)('%s, missing values always last', (order, expected) => expect(ids(sortWorks(columns, order))).toBe(expected));

  it('offers every order exactly once; the planner only has the ones without a table', () => {
    expect(SORT_OPTIONS).toHaveLength(8);
    expect(new Set(TABLE_SORT_OPTIONS.map((o) => o.order)).size).toBe(16);
    expect(new Set(TABLE_SORT_OPTIONS.map((o) => o.label)).size).toBe(16);
    expect(sortLabel('ending-asc')).toBe('折扣截止：早到晚');
  });
  it('a column header goes low to high, high to low, then back to the default', () => {
    expect(nextColumnOrder(NO_FILTER.order, 'distance')).toBe('distance-asc');
    expect(nextColumnOrder('distance-asc', 'distance')).toBe('distance-desc');
    expect(nextColumnOrder('distance-desc', 'distance')).toBe(NO_FILTER.order);
    expect(nextColumnOrder('price-desc', 'distance')).toBe('distance-asc');
  });
  it('keeps the original order for equal values and does not change the input', () => {
    const same = [work('x'), work('y'), work('z')];
    expect(ids(sortWorks(same, 'price-desc'))).toBe('xyz');
    expect(ids(sortWorks(same, 'price-asc'))).toBe('xyz');
    sortWorks(works, 'price-asc');
    expect(ids(works)).toBe('abcd');
  });
});

describe('applyWorkFilter', () => {
  const works = [
    work('1', { title: '夜更かしラジオ', atLowest: true, price: 300 }),
    work('2', { title: '夜更かし猫カフェ', price: 800 }),
    work('3', { title: '雨の図書館', atLowest: true, price: undefined }),
  ];
  const run = (over: Partial<typeof NO_FILTER>) => {
    const r = applyWorkFilter(works, { ...NO_FILTER, ...over });
    return { ids: ids(r.works), similar: r.similar, unsortable: r.unsortable };
  };
  it('combines search, lowest-only, and sorting', () => {
    expect(run({})).toEqual({ ids: '123', similar: false, unsortable: 0 });
    expect(run({ query: '夜更かし', order: 'price-desc' })).toEqual({ ids: '21', similar: false, unsortable: 0 });
    expect(run({ query: '夜更かし', lowestOnly: true })).toEqual({ ids: '1', similar: false, unsortable: 0 });
    expect(run({ lowestOnly: true, order: 'price-asc' })).toEqual({ ids: '13', similar: false, unsortable: 1 });
  });
  it('lowest-only does not turn exact matches into similar ones', () => {
    expect(run({ query: '猫カフェ', lowestOnly: true })).toEqual({ ids: '', similar: false, unsortable: 0 });
  });
});

describe('bulkbuy campaigns (v0.42)', () => {
  const offer = { minItems: 4, discountRate: 70, startsAt: at(-5), endsAt: at(7) };
  const campaigns = new Map([['set1', { key: 'set1', offer, checkedAt: at(-1), failures: 0 }]]);
  const source = (over: Partial<PriceSnapshot>, paused = false) => ({
    id: ID,
    title: 'x',
    addedAt: at(-3),
    snapshot: snap(over),
    history: undefined,
    log: [],
    paused,
  });
  it('toListedWork: only while the campaign runs; nothing until the campaigns are loaded', () => {
    const key = (nowMs: number, c?: typeof campaigns | null) =>
      toListedWork(source({ bulkbuyKey: 'set1' }), defaultSettings(), nowMs, c).bulkbuy?.key;
    expect([key(NOW, campaigns), key(NOW + 7 * 86_400_000, campaigns), key(NOW), key(NOW, null)]).toEqual([
      'set1',
      undefined,
      undefined,
      undefined,
    ]);
    expect(toListedWork(source({ bulkbuyKey: 'new' }, true), defaultSettings(), NOW, campaigns).bulkbuy).toBeUndefined();
    expect(toListedWork(source({ bulkbuyKey: 'new' }), defaultSettings(), NOW, campaigns).bulkbuy).toEqual({
      key: 'new',
      offer: undefined,
    });
  });

  const inSet = { key: 'set1', offer };
  const works = [
    work('1', { title: '夜更かしラジオ', atLowest: true, price: 300, bulkbuy: inSet }),
    work('2', { title: '夜更かし猫カフェ', price: 800, bulkbuy: inSet }),
    work('3', { title: '雨の図書館', atLowest: true, price: 200 }),
    work('4', { title: '夜更かしの図書館', atLowest: true, price: 900, bulkbuy: { key: 'set2', offer: undefined } }),
  ];
  const run = (over: Partial<typeof NO_FILTER>) => ids(applyWorkFilter(works, { ...NO_FILTER, bulkbuy: 'set1', ...over }).works);
  it('combines with search, lowest-only, and sorting', () => {
    expect(run({})).toBe('12');
    expect(run({ order: 'price-desc' })).toBe('21');
    expect(run({ query: '夜更かし', lowestOnly: true })).toBe('1');
    expect(run({ query: '雨' })).toBe('');
    expect(run({ bulkbuy: 'set2' })).toBe('4');
  });
  it('goes back to every work when the campaign ends or none of its works are left', () => {
    const ended = works.map((w) => ({ ...w, bulkbuy: undefined }));
    expect(activeBulkbuy(works, { ...NO_FILTER, bulkbuy: 'set1' })).toBe('set1');
    expect(activeBulkbuy(ended, { ...NO_FILTER, bulkbuy: 'set1' })).toBeUndefined();
    expect(ids(applyWorkFilter(ended, { ...NO_FILTER, bulkbuy: 'set1' }).works)).toBe('1234');
    expect(ids(applyWorkFilter(ended, { ...NO_FILTER, bulkbuy: 'set1', lowestOnly: true }).works)).toBe('134');
  });
});

describe('saleClock', () => {
  const sale = { discountEnd: '2026-12-27T00:00:00.000Z' } as PriceSnapshot;
  const end = Date.parse(sale.discountEnd!);
  it('changes only when the sale ends', () => {
    expect(saleClock(sale, end - 60_000)).toBe(saleClock(sale, end - 1));
    expect(saleClock(sale, end)).toBe(end);
    expect(saleClock(sale, end + 60_000)).toBe(end);
    expect(saleClock(undefined, end)).toBe(0);
  });
});
