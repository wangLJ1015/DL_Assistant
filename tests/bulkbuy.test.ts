// F7、F15 合購活動的顯示與「什麼時候讀」（v0.42，純函式）。
import { describe, expect, it } from 'vitest';
import {
  afterBulkbuyRead,
  bulkbuyLabel,
  bulkbuyName,
  bulkbuyOf,
  bulkbuyText,
  BULKBUY_READS_PER_ROUND,
  groupByBulkbuy,
  makeRoom,
  nextBulkbuyChange,
  nextBulkbuyRead,
  plannerNotice,
  pruneCampaigns,
} from '../src/lib/bulkbuy';
import { BULKBUY_MAX_CAMPAIGNS, type BulkbuyCampaign, type BulkbuyOffer, type PriceSnapshot, type TrackedItem } from '../src/lib/models';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const KEY = 'set20261225winter';
/** 2026-12-25 14:00 〜 2027-01-07 14:00（日本時間，結束不含）。 */
const OFFER: BulkbuyOffer = {
  minItems: 4,
  discountRate: 70,
  startsAt: '2026-12-25T05:00:00.000Z',
  endsAt: '2027-01-07T05:00:00.000Z',
  title: '4本以上70%OFFセット割【2026年12月】',
};
/** v0.43 以前存的：沒有名稱這個欄位。 */
const { title: _title, ...OLD_OFFER } = OFFER;
const START = Date.parse(OFFER.startsAt);
const END = Date.parse(OFFER.endsAt);

const workId = (n: number) => `RJ${String(n).padStart(8, '0')}`;
const snap = (n: number, over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  id: workId(n),
  available: true,
  price: 440,
  officialPrice: 880,
  isDiscount: true,
  discountRate: 50,
  pointRate: 5,
  couponFacts: { siteId: 'girls', workType: 'SOU', customGenres: [], noReduction: false },
  bulkbuyKey: KEY,
  checkedAt: at(-HOUR),
  ...over,
});
const item = (n: number, over: Partial<TrackedItem> = {}): TrackedItem => ({
  id: workId(n),
  site: 'girls',
  title: `作品 ${n}`,
  imageUrl: '',
  addedAt: at(-DAY),
  source: 'manual',
  autoAdded: false,
  paused: false,
  ...over,
});
const campaign = (over: Partial<BulkbuyCampaign> = {}): BulkbuyCampaign => ({
  key: KEY,
  offer: OFFER,
  checkedAt: at(-DAY),
  failures: 0,
  ...over,
});
const mapOf = (...list: BulkbuyCampaign[]) => new Map(list.map((c) => [c.key, c]));
const snaps = (...list: PriceSnapshot[]) => new Map(list.map((s) => [s.id, s]));
const items = (...list: TrackedItem[]) => new Map(list.map((i) => [i.id, i]));

describe('bulkbuyOf', () => {
  const known = mapOf(campaign());
  it('shows the offer from the start until just before the end (13:59:59 JST yes, 14:00:00 JST no)', () => {
    const shown = (ms: number) => bulkbuyOf(snap(1), false, known, ms) !== undefined;
    expect([START - 1, START, END - 1000, END - 1, END, END + DAY].map(shown)).toEqual([false, true, true, true, false, false]);
  });
  it('an ended campaign the API still returns never turns back into "有合購活動"', () => {
    expect(bulkbuyOf(snap(1), false, known, END)).toBeUndefined();
    expect(bulkbuyOf(snap(1), false, mapOf(campaign({ failures: 2, nextTryAt: at(DAY) })), END)).toBeUndefined();
  });
  it('one that has not started says when it starts, and nothing after that until it is read (v0.44)', () => {
    const startsAt = '2027-01-22T05:00:00.000Z';
    const c = afterBulkbuyRead(undefined, KEY, { kind: 'inactive', startsAt, endsAt: '2027-02-04T05:00:00.000Z', discountRate: 60 }, NOW);
    const failed = afterBulkbuyRead(c, KEY, { kind: 'failed' }, NOW + DAY);
    for (const x of [c, failed]) {
      const m = new Map([[KEY, x]]);
      const b = bulkbuyOf(snap(1), false, m, NOW + DAY)!;
      expect(bulkbuyText(b)).toBe('合購還沒開始：60% OFF，1/22 13:00 開始，2/4 12:59 截止');
      expect(bulkbuyLabel(b)).toBe('1/22 起合購 60%');
      expect(bulkbuyName(b)).toBe('還沒開始的合購 60%');
      expect(plannerNotice(b, 2, 'A、B', 0)).toContain('試算沒有算進去：A、B');
      expect(nextBulkbuyChange(m, NOW)).toBe(Date.parse(startsAt));
      expect(bulkbuyOf(snap(1), false, m, Date.parse(startsAt))).toBeUndefined();
    }
    // 只知道開始時間；或 DLsite 說沒有在進行、又不是還沒開始
    const bare = afterBulkbuyRead(undefined, KEY, { kind: 'inactive', startsAt }, NOW);
    expect(bulkbuyLabel(bulkbuyOf(snap(1), false, new Map([[KEY, bare]]), NOW)!)).toBe('1/22 起合購');
    const off = afterBulkbuyRead(undefined, KEY, { kind: 'inactive', startsAt: null }, NOW);
    expect(bulkbuyOf(snap(1), false, new Map([[KEY, off]]), NOW)).toBeUndefined();
  });
  it('unknown content: only says there is a campaign', () => {
    const { offer: _, ...failed } = campaign({ failures: 1, nextTryAt: at(HOUR) });
    for (const c of [new Map<string, BulkbuyCampaign>(), mapOf(failed)]) {
      const b = bulkbuyOf(snap(1), false, c, NOW)!;
      expect([bulkbuyText(b), bulkbuyLabel(b)]).toEqual(['有合購活動', '有合購活動']);
    }
  });
  it('paused works only show known content; unavailable works show nothing', () => {
    expect(bulkbuyOf(snap(1), true, known, NOW)).toEqual({ key: KEY, offer: OFFER });
    expect(bulkbuyOf(snap(1), true, new Map(), NOW)).toBeUndefined();
    expect(bulkbuyOf(snap(1, { available: false }), false, known, NOW)).toBeUndefined();
    expect(bulkbuyOf(snap(1, { bulkbuyKey: undefined }), false, known, NOW)).toBeUndefined();
    expect(bulkbuyOf(undefined, false, known, NOW)).toBeUndefined();
  });
  it('"__proto__" and "constructor" are ordinary keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(bulkbuyOf(snap(1, { bulkbuyKey: key }), false, new Map(), NOW)).toEqual({ key, offer: undefined });
      expect(bulkbuyOf(snap(1, { bulkbuyKey: key }), false, mapOf(campaign({ key })), NOW)?.offer).toEqual(OFFER);
    }
  });
});

describe('texts', () => {
  const b = { key: KEY, offer: OFFER };
  it('writes the last valid minute in local time (Taipei 12:59 for 14:00 JST), across the new year', () => {
    expect(bulkbuyText(b)).toBe('合購：4 部以上 70% OFF，1/7 12:59 截止');
    expect(bulkbuyLabel(b)).toBe('合購 70%');
    // 結束時間是 23:59:59 時，最後還有效的是同一分鐘
    expect(bulkbuyText({ key: KEY, offer: { ...OFFER, endsAt: '2027-01-07T15:59:59.000Z' } })).toBe(
      '合購：4 部以上 70% OFF，1/7 23:59 截止',
    );
  });
  it('the filter shows the name from DLsite, or the offer when there is none (v0.44)', () => {
    expect(bulkbuyName(b)).toBe('4本以上70%OFFセット割【2026年12月】');
    for (const offer of [{ ...OFFER, title: null }, OLD_OFFER])
      expect(bulkbuyName({ key: KEY, offer })).toBe('4 部以上 70% OFF，1/7 12:59 截止');
    expect(bulkbuyName({ key: KEY, offer: undefined })).toBe('有合購活動');
  });
  it('planner notice: how many are in the plan, how many are missing, and whether the plan uses it', () => {
    const short = plannerNotice(b, 3, 'A、B、C', 0);
    expect(short).toBe(
      '合購：4 部以上 70% OFF，1/7 12:59 截止。試算的作品裡有 3 件，再加 1 件就達到件數：A、B、C。現在還不適用，沒有算進試算金額。',
    );
    const used = plannerNotice(b, 4, 'A', 4);
    expect(used).toContain('有 4 件，已經達到件數：A。最佳方案用合購買 4 件。');
    expect(plannerNotice(b, 5, 'A', 0)).toContain('分開買比較便宜，最佳方案沒有用合購');
    expect(plannerNotice({ key: KEY, offer: undefined }, 2, 'A、B', 0)).toBe('這幾件有合購活動，一起買可能更便宜，試算沒有算進去：A、B');
  });
});

describe('groupByBulkbuy, nextBulkbuyChange', () => {
  it('groups by campaign: the earliest end first, unknown content last', () => {
    const late = { key: 'late', offer: { ...OFFER, endsAt: at(30 * DAY) } };
    const works = [
      { n: 1, bulkbuy: { key: 'x', offer: undefined } },
      { n: 2, bulkbuy: late },
      { n: 3, bulkbuy: { key: KEY, offer: OFFER } },
      { n: 4, bulkbuy: undefined },
      { n: 5, bulkbuy: late },
    ];
    expect(groupByBulkbuy(works).map((g) => [g.key, g.works.map((w) => w.n)])).toEqual([
      [KEY, [3]],
      ['late', [2, 5]],
      ['x', [1]],
    ]);
    expect(groupByBulkbuy([])).toEqual([]);
  });
  it('wakes at the next start or end', () => {
    const later = campaign({ key: 'later', offer: { ...OFFER, startsAt: at(DAY), endsAt: at(60 * DAY) } });
    const all = mapOf(campaign(), later, { key: 'none', checkedAt: at(0), failures: 1 });
    expect(nextBulkbuyChange(all, NOW)).toBe(NOW + DAY);
    expect(nextBulkbuyChange(all, NOW + DAY)).toBe(END);
    expect(nextBulkbuyChange(all, END)).toBe(NOW + 60 * DAY);
    expect(nextBulkbuyChange(all, NOW + 60 * DAY)).toBeUndefined();
  });
});

describe('nextBulkbuyRead', () => {
  const RUN = at(-HOUR);
  const next = (campaigns: Map<string, BulkbuyCampaign>, nowMs = NOW, lastRunAt: string | undefined = RUN) =>
    nextBulkbuyRead(items(item(1), item(2), item(3)), snaps(snap(1), snap(2), snap(3)), campaigns, lastRunAt, nowMs);

  it('reads an unknown campaign once with one work, then never again until it ends', () => {
    expect(next(new Map())).toEqual({ key: KEY, id: workId(1) });
    expect(next(new Map(), NOW, undefined)).toEqual({ key: KEY, id: workId(1) });
    expect(next(mapOf(campaign()))).toBeUndefined();
    expect(next(mapOf(campaign()), END - 1)).toBeUndefined();
    expect(next(mapOf(campaign({ offer: { ...OFFER, startsAt: at(DAY) } })))).toBeUndefined(); // 還沒開始
  });
  it('one saved before v0.44 is read once more for its name, but not when DLsite has none (v0.44)', () => {
    const old = campaign({ offer: OLD_OFFER });
    expect(next(mapOf(old))).toEqual({ key: KEY, id: workId(1) });
    const failed = afterBulkbuyRead(old, KEY, { kind: 'failed' }, NOW);
    expect(failed.offer).toEqual(OLD_OFFER); // 補讀失敗不能弄丟原本的數字
    expect(next(mapOf(failed), NOW + 22 * HOUR)).toBeUndefined();
    expect(next(mapOf(failed), NOW + 23 * HOUR)).toEqual({ key: KEY, id: workId(2) });
    expect(next(mapOf(afterBulkbuyRead(old, KEY, { kind: 'ok', offer: { ...OFFER, title: null } }, NOW)))).toBeUndefined();
  });
  it('only looks at tracked, unpaused, available works', () => {
    const read = (i: TrackedItem[], s: PriceSnapshot[]) => nextBulkbuyRead(items(...i), snaps(...s), new Map(), RUN, NOW);
    expect(read([], [snap(1)])).toBeUndefined();
    expect(read([item(1, { paused: true })], [snap(1)])).toBeUndefined();
    expect(read([item(1)], [snap(1, { available: false })])).toBeUndefined();
    expect(read([item(1)], [snap(1, { bulkbuyKey: undefined })])).toBeUndefined();
    expect(read([item(1, { paused: true }), item(2)], [snap(1), snap(2)])).toEqual({ key: KEY, id: workId(2) });
  });
  it('an ended campaign the API still returns: 23 hours after the last request', () => {
    const after = (campaigns: Map<string, BulkbuyCampaign>, nowMs: number) =>
      nextBulkbuyRead(items(item(1)), snaps(snap(1, { checkedAt: OFFER.endsAt })), campaigns, RUN, nowMs);
    const recent = mapOf(campaign({ checkedAt: new Date(END - HOUR).toISOString() }));
    expect(after(recent, END)).toBeUndefined();
    expect(after(recent, END + 22 * HOUR - 1)).toBeUndefined();
    expect(after(recent, END + 22 * HOUR)).toEqual({ key: KEY, id: workId(1) });
    expect(after(mapOf(campaign()), END)).toEqual({ key: KEY, id: workId(1) });
  });
  it('after the end only works checked since then count: older snapshots carry the key anyway', () => {
    const before = snap(1, { checkedAt: new Date(END - 1).toISOString() });
    const since = snap(2, { checkedAt: OFFER.endsAt });
    const read = (c: BulkbuyCampaign, nowMs: number, ...s: PriceSnapshot[]) =>
      nextBulkbuyRead(items(item(1), item(2)), snaps(...s), mapOf(c), RUN, nowMs);
    expect(read(campaign(), END + HOUR, before)).toBeUndefined();
    expect(read(campaign(), END + HOUR, before, since)).toEqual({ key: KEY, id: workId(2) });
    // 讀取失敗過、留著上一次內容的也一樣
    const failed = campaign({ failures: 1, nextTryAt: OFFER.endsAt });
    expect(read(failed, END + HOUR, before)).toBeUndefined();
    expect(read(failed, END + HOUR, before, since)).toEqual({ key: KEY, id: workId(2) });
    // 還沒結束時不看查價時間：失敗過的照常重試
    expect(read(campaign({ failures: 1, nextTryAt: at(0) }), NOW, before)).toEqual({ key: KEY, id: workId(1) });
  });
  it('waits for the retry time, then uses another work', () => {
    const failed = (failures: number) => mapOf(campaign({ offer: undefined, failures, nextTryAt: at(HOUR) }));
    expect(next(failed(1), NOW + HOUR - 1)).toBeUndefined();
    expect(next(failed(1), NOW + HOUR)).toEqual({ key: KEY, id: workId(2) });
    expect(next(failed(3), NOW + HOUR)).toEqual({ key: KEY, id: workId(1) });
  });
  it('a clock moved back does not block a campaign forever', () => {
    expect(next(mapOf(campaign({ offer: undefined, failures: 1, checkedAt: at(90 * DAY), nextTryAt: at(91 * DAY) })))).toEqual({
      key: KEY,
      id: workId(2),
    });
  });
  it('a retry time saved by v0.42 (24 hours) is still waited for', () => {
    expect(next(mapOf(campaign({ offer: undefined, failures: 1, checkedAt: at(0), nextTryAt: at(DAY) })), NOW)).toBeUndefined();
  });
  it('at most 5 per round, and none after a 429 in the same round until it may be retried', () => {
    const others = (n: number, over: Partial<BulkbuyCampaign> = {}) =>
      mapOf(...Array.from({ length: n }, (_, i) => campaign({ key: `k${i}`, checkedAt: at(-1000), ...over })));
    expect(next(others(BULKBUY_READS_PER_ROUND - 1))).toEqual({ key: KEY, id: workId(1) });
    expect(next(others(BULKBUY_READS_PER_ROUND))).toBeUndefined();
    const busy = { offer: undefined, failures: 1, busy: true, nextTryAt: at(HOUR) } as const;
    expect(next(others(1, busy))).toBeUndefined();
    expect(next(others(1, busy), NOW + HOUR - 1)).toBeUndefined();
    expect(next(others(1, busy), NOW + HOUR)).toEqual({ key: KEY, id: workId(1) });
    // 上一輪的不算
    expect(next(others(BULKBUY_READS_PER_ROUND, busy), NOW, at(0))).toEqual({ key: KEY, id: workId(1) });
  });
});

describe('when 50 campaigns are stored', () => {
  const RUN = at(0);
  const MAX = BULKBUY_MAX_CAMPAIGNS;
  /** 第 n 件作品帶著第 n 個活動。 */
  const carrier = (n: number, over: Partial<PriceSnapshot> = {}) => snap(n, { bulkbuyKey: `k${n}`, ...over });
  const stored = (n: number, over: Partial<BulkbuyCampaign> = {}) => campaign({ key: `k${n}`, ...over });
  const ended = { offer: { ...OFFER, endsAt: at(-HOUR) } };
  const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  const all = items(...range(MAX + 1).map((n) => item(n)));
  /** 存著 1～50，其中第 1 個換成 `first`；第 51 件帶著新的代號。 */
  const world = (first: BulkbuyCampaign, firstSnap: PriceSnapshot | undefined, tracked = all) => {
    const campaigns = mapOf(
      first,
      ...range(MAX)
        .slice(1)
        .map((n) => stored(n)),
    );
    const snapshots = snaps(
      ...(firstSnap ? [firstSnap] : []),
      ...range(MAX + 1)
        .slice(1)
        .map((n) => carrier(n)),
    );
    return {
      read: nextBulkbuyRead(tracked, snapshots, campaigns, RUN, NOW)?.key,
      room: MAX - makeRoom(tracked, snapshots, campaigns, NOW).size,
    };
  };

  it('nothing to drop: the new one is not read', () => expect(world(stored(1), carrier(1))).toEqual({ read: undefined, room: 0 }));
  it('an ended one that no work carries makes room', () => expect(world(stored(1, ended), undefined)).toEqual({ read: 'k51', room: 1 }));
  it('an ended one only carried by a paused or unavailable work makes room: it is not shown either way', () => {
    const paused = new Map(all).set(workId(1), item(1, { paused: true }));
    expect(world(stored(1, ended), carrier(1), paused)).toEqual({ read: 'k51', room: 1 });
    expect(world(stored(1, ended), carrier(1, { available: false }))).toEqual({ read: 'k51', room: 1 });
  });
  it('an ended one the API still returns stays, or it would be shown as "有合購活動" and read again', () => {
    const recently = stored(1, { ...ended, checkedAt: at(-HOUR) });
    expect(world(recently, carrier(1, { checkedAt: at(-1) }))).toEqual({ read: undefined, room: 0 });
  });
  it('a running one stays even when no work carries it; one waiting to retry too', () => {
    expect(world(stored(1), undefined)).toEqual({ read: undefined, room: 0 });
    expect(world(stored(1, { offer: undefined, failures: 1, nextTryAt: at(HOUR) }), undefined)).toEqual({ read: undefined, room: 0 });
  });
  it('stored campaigns are still retried, and below 50 nothing is dropped', () => {
    expect(world(stored(1, { offer: undefined, failures: 1, nextTryAt: at(0) }), carrier(1)).read).toBe('k1');
    expect(makeRoom(items(), snaps(), mapOf(stored(1, ended)), NOW).size).toBe(1);
  });
});

describe('afterBulkbuyRead', () => {
  const run = (kinds: ('busy' | 'failed')[], start?: BulkbuyCampaign) =>
    kinds.reduce<BulkbuyCampaign | undefined>((c, kind) => afterBulkbuyRead(c, KEY, { kind }, NOW), start)!;
  const waitHours = (c: BulkbuyCampaign) => (Date.parse(c.nextTryAt!) - NOW) / HOUR;

  it('success clears the failures', () => {
    expect(afterBulkbuyRead(run(['busy', 'failed']), KEY, { kind: 'ok', offer: OFFER }, NOW)).toEqual({
      key: KEY,
      offer: OFFER,
      checkedAt: at(0),
      failures: 0,
    });
  });
  it('429, 5xx, offline: 1 hour, doubling, at most 23 hours', () => {
    expect([1, 2, 3, 4, 5, 6, 40].map((n) => waitHours(run(Array.from({ length: n }, () => 'busy'))))).toEqual([1, 2, 4, 8, 16, 23, 23]);
    expect(run(['busy']).busy).toBe(true);
  });
  it('anything else: 23 hours, and does not stop the other campaigns', () => {
    expect(waitHours(run(['failed']))).toBe(23);
    expect(run(['busy', 'failed'])).not.toHaveProperty('busy');
    expect(run(['busy', 'failed']).failures).toBe(2);
  });
  it('a failure keeps the content read before', () => {
    expect(run(['failed'], campaign())).toMatchObject({ offer: OFFER, failures: 1 });
    expect(run(['failed'])).not.toHaveProperty('offer');
  });
});

describe('pruneCampaigns', () => {
  const kept = (c: BulkbuyCampaign, s: PriceSnapshot[], nowMs = NOW) => pruneCampaigns(mapOf(c), snaps(...s), nowMs).size === 1;
  it('deletes ended or unread campaigns that no work carries', () => {
    expect(kept(campaign(), [], END)).toBe(false);
    expect(kept(campaign(), [snap(1)], END)).toBe(true); // API 還回傳舊代號：留著才知道已經結束
    expect(kept(campaign(), [snap(1, { bulkbuyKey: 'other' })], END)).toBe(false);
    expect(kept(campaign(), [])).toBe(true); // 還沒結束
    expect(kept(campaign({ offer: undefined }), [])).toBe(false);
  });
  it('keeps one that is still waiting to retry', () =>
    expect(kept(campaign({ offer: undefined, failures: 1, nextTryAt: at(HOUR) }), [])).toBe(true));
});
