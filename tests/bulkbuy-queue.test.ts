// §3.1、§4.1 合購活動的讀取排程（v0.42）：商品 API 的佇列清空後才讀，一個代號一次，失敗不影響查價。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { TrackedItem } from '../src/lib/models';

const fixture = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8')) as unknown;
const PRODUCT = (fixture('product-info-RJ01014447-RJ99999999.json') as Record<string, object>).RJ01014447!;
const DETAIL = (fixture('product-detail-RJ433581.json') as object[])[0]!;

const apiGet = vi.fn();
vi.mock('../src/lib/api/endpoints', () => ({ apiGet: (...args: unknown[]) => apiGet(...args) }));

const queue = await import('../src/lib/queue');
const { __setTimingForTest, ALARM_DRAIN, startRun, whenIdle } = queue;
const { lookupWork } = await import('../src/lib/lookup');
const { recheckAll, setPaused, trackItem } = await import('../src/lib/tracking');
const storage = await import('../src/lib/storage');
const { readBackoff, readBulkbuyCampaigns, readQueues, readSnapshots, STORAGE_KEYS, writeStore } = storage;

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-31T12:00:00.000Z');
const END = Date.parse('2027-01-07T05:00:00.000Z');
const KEY = 'set20261225winter';
/** fixture 的內容。 */
const OFFER = {
  minItems: 4,
  discountRate: 70,
  startsAt: '2026-12-25T05:00:00.000Z',
  endsAt: '2027-01-07T05:00:00.000Z',
  title: '4本以上70%OFFセット割【2026年12月】',
};
const ids = (n: number) => Array.from({ length: n }, (_, i) => `RJ${String(i + 1).padStart(8, '0')}`);
const item = (id: string, over: Partial<TrackedItem> = {}): TrackedItem => ({
  id,
  site: 'maniax',
  title: '',
  imageUrl: '',
  addedAt: '2026-11-23T00:00:00.000Z',
  source: 'manual',
  autoAdded: false,
  paused: false,
  ...over,
});
const track = (list: string[]) => writeStore({ items: new Map(list.map((id) => [id, item(id)])) });

type Reply = { ok: true; status: number; text: string } | { ok: false; kind: string; status?: number };
const ok = (v: unknown): Reply => ({ ok: true, status: 200, text: JSON.stringify(v) });
/** 商品 API 給每件作品的代號。 */
let keyOf: (id: string) => string | null;
/** 作品資料 API 的回應。 */
let detail: (id: string) => Reply;
let product: () => Reply | undefined;
/** 每個請求送出後，時鐘往前走幾毫秒（請求要花時間）。 */
let latency: (key: string) => number;

const detailFor = (id: string, over: object = {}) => ok([{ ...DETAIL, workno: id, bulkbuy_key: keyOf(id), ...over }]);
const sent = (key: string) => apiGet.mock.calls.filter(([k]) => k === key);
const read = () => sent('productDetail').map(([, p]) => (p as { id: string }).id);
const campaign = async (key = KEY) => (await readBulkbuyCampaigns()).get(key);
/** 一輪定時查價，`later` 毫秒之後。 */
async function round(later = 0) {
  vi.setSystemTime(Date.now() + later);
  await startRun();
  await whenIdle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  fakeBrowser.reset();
  __setTimingForTest({ productIntervalMs: 0, dlwatcherIntervalMs: 0 });
  keyOf = () => KEY;
  detail = (id) => detailFor(id);
  product = () => undefined;
  latency = () => 0;
  apiGet.mockReset();
  apiGet.mockImplementation(async (key: string, p: { ids?: string[]; id?: string }): Promise<Reply> => {
    const ms = latency(key);
    if (ms > 0) vi.setSystemTime(Date.now() + ms);
    if (key === 'productDetail') return detail(p.id!);
    if (key === 'dlwatcher') return { ok: false, kind: 'http', status: 404 };
    return product() ?? ok(Object.fromEntries(p.ids!.map((id) => [id, { ...PRODUCT, bulkbuy_key: keyOf(id) }])));
  });
});
afterEach(async () => {
  await whenIdle();
  __setTimingForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reading a campaign', () => {
  it('100 works of one campaign: one request, after the prices; the next rounds send none', async () => {
    await track(ids(100));
    await round();
    expect(read()).toEqual(['RJ00000001']);
    expect(apiGet.mock.calls.map(([k]) => k as string).indexOf('productDetail')).toBeGreaterThan(0);
    expect(await campaign()).toEqual({
      key: KEY,
      offer: OFFER,
      checkedAt: new Date(NOW).toISOString(),
      failures: 0,
    });
    for (let i = 0; i < 3; i++) await round(6 * HOUR);
    expect(read()).toHaveLength(1);
    expect(sent('productInfo')).toHaveLength(4);
    expect(await fakeBrowser.alarms.get(ALARM_DRAIN)).toBeFalsy();
  });
  it('waits until every batch of the price queue is done', async () => {
    await track(ids(250));
    keyOf = (id) => (id === 'RJ00000001' ? KEY : null);
    await round();
    const order = apiGet.mock.calls.map(([k]) => k as string).filter((k) => k !== 'dlwatcher');
    expect(order).toEqual(['productInfo', 'productInfo', 'productInfo', 'productDetail']);
  });
  it('no campaign: no request and nothing stored', async () => {
    keyOf = () => null;
    await track(ids(3));
    await round();
    expect(read()).toEqual([]);
    expect(await fakeBrowser.storage.local.get(STORAGE_KEYS.bulkbuyCampaigns)).toEqual({});
  });
  it('at most 5 campaigns per round; the rest are read in the next rounds', async () => {
    keyOf = (id) => `set-${id}`;
    await track(ids(12));
    await round();
    expect(read()).toEqual(ids(5));
    await round(6 * HOUR);
    expect(read()).toEqual(ids(10));
    await round(6 * HOUR);
    await round(6 * HOUR);
    expect(read()).toEqual(ids(12));
  });
  it('keeps at least 1 second between requests, shared with the price checks and lookups', async () => {
    vi.useRealTimers();
    __setTimingForTest({ dlwatcherIntervalMs: 0 }); // 商品 API 用正式的 1 秒
    const sentAt: [string, number][] = [];
    const reply = apiGet.getMockImplementation()!;
    apiGet.mockImplementation((key: string, p: object) => {
      if (key !== 'dlwatcher') sentAt.push([key, performance.now()]);
      return reply(key, p) as unknown;
    });
    keyOf = (id) => `set-${id}`;
    await track(ids(2));
    await startRun();
    await vi.waitFor(() => expect(read()).toHaveLength(1), 5000);
    const lookup = lookupWork('RJ00000777'); // 讀第二個活動時，臨時查詢也要排在後面
    await whenIdle();
    await lookup;
    expect(sentAt.map(([key]) => key).sort()).toEqual(['productDetail', 'productDetail', 'productInfo', 'productInfo']);
    const gaps = sentAt.slice(1).map(([, t], i) => t - sentAt[i]![1]);
    // 送出的時間在 acquireSlot() 裡記，這裡晚一點點才記到：容許 20 毫秒
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(980);
  });
  it('60 campaigns at once: 50 are read, once each, and the rest wait for room', async () => {
    keyOf = (id) => `set-${id}`;
    await track(ids(60));
    for (let i = 0; i < 20; i++) await round(6 * HOUR);
    expect(read()).toEqual(ids(50));
    expect((await readBulkbuyCampaigns()).size).toBe(50);
    // 活動結束、前 50 件不再帶代號：騰出位置，才讀剩下的
    keyOf = (id) => (id > 'RJ00000050' ? `next-${id}` : null);
    detail = (id) => detailFor(id, { bulkbuy_end: '2027-02-01 14:00:00' });
    await round(END - Date.now());
    await round(6 * HOUR);
    await round(6 * HOUR);
    expect(read()).toEqual(ids(60));
    expect((await readBulkbuyCampaigns()).size).toBe(10);
  });
  it('makes room by dropping an ended campaign, not the one read longest ago', async () => {
    keyOf = (id) => `set-${id}`;
    await track(ids(50));
    for (let i = 0; i < 10; i++) await round(6 * HOUR);
    const campaigns = await readBulkbuyCampaigns();
    const last = campaigns.get('set-RJ00000050')!;
    campaigns.set(last.key, { ...last, offer: { ...last.offer!, endsAt: new Date(Date.now()).toISOString() } });
    await writeStore({ bulkbuyCampaigns: campaigns });
    keyOf = (id) => (id === 'RJ00000050' ? 'new' : `set-${id}`);
    await round(6 * HOUR);
    const kept = [...(await readBulkbuyCampaigns()).keys()];
    expect(kept).toEqual([...ids(49).map((id) => `set-${id}`), 'new']);
  });
  it('"__proto__" as a campaign key is stored and read back like any other', async () => {
    keyOf = () => '__proto__';
    await track(ids(1));
    await round();
    expect(await campaign('__proto__')).toMatchObject({ key: '__proto__', offer: { minItems: 4 } });
    await round(6 * HOUR);
    expect(read()).toHaveLength(1);
  });
});

describe('failures only affect the campaign, never the price checks', () => {
  it.each([
    ['429', { ok: false, kind: 'http', status: 429 }],
    ['503', { ok: false, kind: 'http', status: 503 }],
    ['offline', { ok: false, kind: 'network' }],
  ] as [string, Reply][])('%s: no retry for an hour, the rest of the round waits, prices go on', async (_, reply) => {
    detail = () => reply;
    keyOf = (id) => `set-${id}`;
    await track(ids(3));
    await round();
    expect(read()).toEqual(['RJ00000001']); // 同一輪剩下的代號也不送
    expect(await campaign('set-RJ00000001')).toMatchObject({ failures: 1, busy: true, nextTryAt: new Date(NOW + HOUR).toISOString() });
    expect((await readBackoff()).productInfo).toEqual({ failures: 0 });
    expect(await fakeBrowser.alarms.get(ALARM_DRAIN)).toBeFalsy();

    // 使用者在一小時內重新查價：價格照查，活動不重試
    vi.setSystemTime(NOW + 30 * 60_000);
    await queue.requestChecks(['RJ00000001'], { awaitProduct: true });
    await whenIdle();
    expect(sent('productInfo')).toHaveLength(2);
    expect(read()).toHaveLength(1);
  });
  it('429: after an hour, checking prices by hand reads it and then the rest of the same round', async () => {
    detail = () => ({ ok: false, kind: 'http', status: 429 });
    keyOf = (id) => `set-${id}`;
    await track(ids(3));
    await round();
    const recheck = async (ms: number) => {
      vi.setSystemTime(NOW + ms);
      await queue.requestChecks(['RJ00000003'], { awaitProduct: true });
      await whenIdle();
    };
    await recheck(HOUR - 1);
    expect(read()).toEqual(['RJ00000001']);
    // 還是 429：再等 2 小時，剩下的也不送
    await recheck(HOUR);
    expect(read()).toEqual(['RJ00000001', 'RJ00000001']);
    await recheck(3 * HOUR - 1);
    expect(read()).toHaveLength(2);
    detail = (id) => detailFor(id);
    await recheck(3 * HOUR);
    expect(read()).toEqual(['RJ00000001', 'RJ00000001', ...ids(3)]);
    expect(sent('productInfo')).toHaveLength(5); // 這段時間沒有第二次定時查價
  });
  it('429 twice: the second wait is 2 hours', async () => {
    detail = () => ({ ok: false, kind: 'http', status: 429 });
    await track(ids(2));
    await round();
    await round(HOUR - 1);
    expect(read()).toHaveLength(1);
    await round(1);
    expect(read()).toEqual(['RJ00000001', 'RJ00000002']);
    expect(await campaign()).toMatchObject({ failures: 2, nextTryAt: new Date(NOW + 3 * HOUR).toISOString() });
  });
  it.each([
    ['a 403', () => ({ ok: false, kind: 'http', status: 403 }) as Reply],
    ['a missing work', () => ok([])],
    ['another campaign key', (id: string) => detailFor(id, { bulkbuy_key: 'other' })],
    ['0 items', (id: string) => detailFor(id, { bulkbuy_per_items: 0 })],
    ['a response that is too large', () => ({ ok: false, kind: 'tooLarge' }) as Reply],
  ])('%s: 23 hours, then another work', async (_, reply) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    detail = reply;
    await track(ids(2));
    await round();
    expect(await campaign()).toEqual({
      key: KEY,
      checkedAt: new Date(NOW).toISOString(),
      failures: 1,
      nextTryAt: new Date(NOW + 23 * HOUR).toISOString(),
    });
    await round(23 * HOUR - 1);
    expect(read()).toHaveLength(1);
    detail = (id) => detailFor(id);
    await round(1);
    expect(read()).toEqual(['RJ00000001', 'RJ00000002']);
    expect(await campaign()).toMatchObject({ failures: 0, offer: { discountRate: 70 } });
  });
  it('checking once a day: retried in the next round, even when that round is a little faster', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await track(ids(1));
    detail = () => ok([]);
    latency = (key) => ({ productInfo: 900, productDetail: 500 })[key] ?? 0;
    await round();
    expect((await campaign())?.checkedAt).toBe(new Date(NOW + 1400).toISOString());
    latency = () => 100;
    detail = (id) => detailFor(id);
    await round(NOW + 24 * HOUR - Date.now());
    expect(read()).toHaveLength(2);
    expect(await campaign()).toMatchObject({ failures: 0, offer: { minItems: 4 } });
  });
  it('an unreadable campaign does not stop the other campaigns of the round', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    keyOf = (id) => `set-${id}`;
    detail = (id) => (id === 'RJ00000001' ? ok([]) : detailFor(id));
    await track(ids(3));
    await round();
    expect(read()).toEqual(ids(3));
  });
  it('is not sent while the product API is backing off', async () => {
    await track(ids(1));
    await writeStore({
      snapshots: new Map(),
      backoff: { productInfo: { failures: 0, pausedUntil: new Date(NOW + HOUR).toISOString() }, dlwatcher: { failures: 0 } },
    });
    await round();
    expect(apiGet.mock.calls.filter(([k]) => k !== 'dlwatcher')).toEqual([]);
    // 退避結束後照常
    await round(HOUR);
    expect(read()).toHaveLength(1);
  });
  it('a lookup that puts the product API into backoff also stops the campaign, without waiting for it', async () => {
    await track(ids(1));
    await round();
    await writeStore({ bulkbuyCampaigns: new Map() });
    product = () => ({ ok: false, kind: 'http', status: 503 });
    expect(await lookupWork('RJ00000009')).toMatchObject({ ok: false });
    await queue.kick();
    expect(read()).toHaveLength(1);
    expect(await fakeBrowser.alarms.get(ALARM_DRAIN)).toBeFalsy();
    vi.setSystemTime(NOW + 60_000);
    await queue.kick();
    expect(read()).toHaveLength(2);
    // 讀到活動不代表商品 API 恢復：退避的計數不動
    expect((await readBackoff()).productInfo).toEqual({ failures: 1 });
  });
  it('a storage error is logged once and not retried in a loop', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await track(ids(2));
    const set = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
    vi.spyOn(fakeBrowser.storage.local, 'set').mockImplementation(async (v: Record<string, unknown>) => {
      if (STORAGE_KEYS.bulkbuyCampaigns in v) throw new Error('disk full');
      return set(v);
    });
    await round();
    await queue.kick();
    expect(read()).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
    vi.mocked(fakeBrowser.storage.local.set).mockRestore();
    await round(HOUR);
    expect(read()).toHaveLength(2);
    expect(await campaign()).toMatchObject({ failures: 0 });
  });
});

describe('campaigns that have not started, and "重新抓取" (v0.44)', () => {
  const START = Date.parse('2027-01-22T05:00:00.000Z');
  const upcoming = (id: string) =>
    detailFor(id, {
      is_bulkbuy: false,
      bulkbuy_per_items: 0,
      bulkbuy_title: null,
      bulkbuy_start: '2027-01-22 14:00:00',
      bulkbuy_end: '2027-02-04 14:00:00',
      bulkbuy_discount_rate: 60,
    });
  it('read once, then again when it starts', async () => {
    await track(ids(2));
    detail = upcoming;
    await round();
    expect(await campaign()).toEqual({
      key: KEY,
      inactive: {
        until: new Date(START).toISOString(),
        upcoming: { startsAt: new Date(START).toISOString(), endsAt: '2027-02-04T05:00:00.000Z', discountRate: 60 },
      },
      checkedAt: new Date(NOW).toISOString(),
      failures: 0,
    });
    await round(START - 1 - Date.now());
    expect(read()).toHaveLength(1);
    // 剛開始、DLsite 還沒切換：1 小時後再讀
    await round(1);
    await round(HOUR - 1);
    expect(read()).toHaveLength(2);
    detail = (id) => detailFor(id, { bulkbuy_end: '2027-02-04 14:00:00' });
    await round(1);
    expect(read()).toHaveLength(3);
    expect(await campaign()).toMatchObject({ offer: { minItems: 4 } });
    expect(await campaign()).not.toHaveProperty('inactive');
  });
  it('recheckAll checks every price and reads failed and upcoming campaigns again, at most every 10 minutes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    keyOf = (id) => `set-${id}`;
    detail = (id) => (id === 'RJ00000001' ? ok([]) : id === 'RJ00000002' ? upcoming(id) : detailFor(id));
    await track(ids(3));
    await round();
    expect(await recheckAll()).toEqual({ ok: false, reason: 'cooldown' });
    vi.setSystemTime(NOW + 10 * 60_000);
    detail = (id) => detailFor(id);
    expect(await recheckAll()).toEqual({ ok: true });
    await whenIdle();
    expect(sent('productInfo')).toHaveLength(2);
    expect(read()).toEqual([...ids(3), 'RJ00000001', 'RJ00000002']);
    expect(await campaign('set-RJ00000001')).toMatchObject({ failures: 0, offer: { discountRate: 70 } });
  });
  it('recheckAll still waits after a 429, and two clicks at once run once', async () => {
    detail = () => ({ ok: false, kind: 'http', status: 429 });
    await track(ids(1));
    await round();
    vi.setSystemTime(NOW + 10 * 60_000);
    expect((await Promise.all([recheckAll(), recheckAll()])).map((r) => r.ok)).toEqual([true, false]);
    await whenIdle();
    expect(read()).toHaveLength(1);
    expect(sent('productInfo')).toHaveLength(2);
  });
  it('recheckAll during a pause sends nothing and does not use up the 10 minutes (v0.45)', async () => {
    await track(ids(2));
    const pausedUntil = new Date(NOW + 6 * HOUR).toISOString();
    await writeStore({ backoff: { productInfo: { failures: 0, pausedUntil }, dlwatcher: { failures: 0 } } });
    for (let i = 0; i < 2; i++) expect(await recheckAll()).toEqual({ ok: false, reason: 'backoff' });
    await whenIdle();
    expect(sent('productInfo')).toEqual([]);
    vi.setSystemTime(NOW + 6 * HOUR);
    expect(await recheckAll()).toEqual({ ok: true });
    await whenIdle();
    expect(sent('productInfo')).toHaveLength(1);
  });
  it('recheckAll says so when the product API cannot be reached', async () => {
    await track(ids(1));
    product = () => ({ ok: false, kind: 'http', status: 503 });
    expect(await recheckAll()).toEqual({ ok: false, reason: 'http503' });
  });
});

describe('which works trigger a read', () => {
  it('paused works do not; resuming does', async () => {
    await writeStore({ items: new Map([['RJ00000001', item('RJ00000001', { paused: true })]]) });
    await round();
    expect(read()).toEqual([]);
    await setPaused('RJ00000001', false);
    await vi.waitFor(() => expect(read()).toEqual(['RJ00000001']));
  });
  it('a temporary lookup does not; tracking that work does', async () => {
    expect(await lookupWork('RJ00000777')).toMatchObject({ ok: true, snapshot: { bulkbuyKey: KEY } });
    await queue.kick();
    expect(read()).toEqual([]);
    expect(await readBulkbuyCampaigns()).toEqual(new Map());
    await trackItem('RJ00000777', 'lookup');
    await vi.waitFor(() => expect(read()).toEqual(['RJ00000777']));
    await whenIdle();
    expect(sent('productInfo')).toHaveLength(1); // 臨時查詢的結果直接轉存，沒有重查
    expect(await campaign()).toMatchObject({ offer: { minItems: 4 } });
  });
});

describe('the end of a campaign', () => {
  it('ended and carried by no work: deleted in the next round', async () => {
    await track(ids(1));
    await round();
    keyOf = () => null;
    await round(END - Date.now() - 1000); // 還沒結束：留著
    expect(await campaign()).toBeDefined();
    await round(1000);
    expect(await campaign()).toBeUndefined();
    expect(read()).toHaveLength(1);
  });
  it('the API still returns the old key: kept, and read again at most once a day', async () => {
    await track(ids(1));
    await round();
    await round(END - Date.now());
    expect(read()).toHaveLength(2); // 上次請求是一週前
    expect(await campaign()).toMatchObject({ failures: 0, checkedAt: new Date(END).toISOString() });
    for (let i = 0; i < 3; i++) await round(6 * HOUR);
    expect(read()).toHaveLength(2);
    await round(6 * HOUR);
    expect(read()).toHaveLength(3);
  });
  it('checking once a day: read again in every round, even when that round is a little faster', async () => {
    await track(ids(1));
    await round();
    latency = (key) => ({ productInfo: 900, productDetail: 500 })[key] ?? 0;
    await round(END - Date.now());
    expect(read()).toHaveLength(2);
    latency = () => 100;
    await round(END + 24 * HOUR - Date.now());
    expect(read()).toHaveLength(3);
  });
  it('checking one work after the end does not read it with another work checked before the end', async () => {
    await track(ids(2));
    await round();
    keyOf = () => null;
    vi.setSystemTime(END + HOUR);
    await queue.requestChecks(['RJ00000001'], { awaitProduct: true });
    await whenIdle();
    expect((await readSnapshots()).get('RJ00000002')?.bulkbuyKey).toBe(KEY); // 還是結束之前的快照
    expect(read()).toHaveLength(1);
    expect(await campaign()).toMatchObject({ failures: 0 });
    // 重新查過之後 API 還是回傳這個代號（活動延長）：才再讀，用查過的那一件
    keyOf = () => KEY;
    await queue.requestChecks(['RJ00000002'], { awaitProduct: true });
    await whenIdle();
    expect(read()).toEqual(['RJ00000001', 'RJ00000002']);
  });
  it('an extended campaign gets the new end', async () => {
    await track(ids(1));
    await round();
    detail = (id) => detailFor(id, { bulkbuy_end: '2027-01-14 14:00:00' });
    await round(END - Date.now());
    expect((await campaign())?.offer?.endsAt).toBe('2027-01-14T05:00:00.000Z');
    await round(6 * HOUR);
    expect(read()).toHaveLength(2);
  });
});

describe('storage', () => {
  it('snapshots saved before v0.42 are read as they are, and the campaign is read in the next round', async () => {
    await track(ids(1));
    await round();
    const snapshots = await readSnapshots();
    await fakeBrowser.storage.local.remove(STORAGE_KEYS.bulkbuyCampaigns);
    expect(await readBulkbuyCampaigns()).toEqual(new Map());
    expect((await readSnapshots()).get('RJ00000001')).toEqual(snapshots.get('RJ00000001'));
    await round(6 * HOUR);
    expect(read()).toHaveLength(2);
    expect((await readQueues()).productInfo.ids).toEqual([]);
  });
  it('a campaign saved by v0.43 is shown as it is, and gets its name with one more request (v0.44)', async () => {
    const { title: _title, ...offer } = OFFER;
    const saved = { key: KEY, offer, checkedAt: new Date(NOW - HOUR).toISOString(), failures: 0 };
    await fakeBrowser.storage.local.set({ [STORAGE_KEYS.bulkbuyCampaigns]: [saved] });
    expect(await campaign()).toEqual(saved);
    await track(ids(3));
    detail = () => ({ ok: false, kind: 'http', status: 503 });
    await round();
    expect(await campaign()).toMatchObject({ offer, failures: 1 });
    detail = (id) => detailFor(id);
    await round(6 * HOUR);
    expect((await campaign())?.offer).toEqual(OFFER);
    await round(6 * HOUR);
    expect(read()).toHaveLength(2);
  });
  it('a campaign without a usable name is not read again', async () => {
    detail = (id) => detailFor(id, { bulkbuy_title: null });
    await track(ids(3));
    await round();
    await round(6 * HOUR);
    expect(read()).toHaveLength(1);
    expect((await campaign())?.offer).toEqual({ ...OFFER, title: null });
  });
  it('drops broken entries one by one and keeps the last 50', async () => {
    const good = (i: number) => ({ key: `k${i}`, checkedAt: new Date(NOW).toISOString(), failures: 0 });
    const offer = { minItems: 4, discountRate: 70, startsAt: '2026-12-25T05:00:00.000Z', endsAt: '2027-01-07T05:00:00.000Z' };
    const save = (v: unknown) => fakeBrowser.storage.local.set({ [STORAGE_KEYS.bulkbuyCampaigns]: v });
    await save([
      good(1),
      { ...good(2), offer: { ...offer, minItems: 1 } },
      { ...good(3), offer: { ...offer, endsAt: offer.startsAt } },
      { ...good(4), extra: 1 },
      { ...good(5), key: '' },
      null,
      { ...good(6), offer },
    ]);
    expect([...(await readBulkbuyCampaigns()).keys()]).toEqual(['k1', 'k6']);
    await save({ key: 'x' });
    expect((await readBulkbuyCampaigns()).size).toBe(0);
    await writeStore({ bulkbuyCampaigns: new Map(Array.from({ length: 60 }, (_, i) => [`k${i}`, good(i)])) });
    const kept = [...(await readBulkbuyCampaigns()).keys()];
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([50, 'k10', 'k59']);
  });
});
