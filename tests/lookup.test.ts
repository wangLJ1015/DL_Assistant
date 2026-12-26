// §3.5 臨時查史低（F12、F13）與加入追蹤時的轉存（§3.6）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { defaultSettings } from '../src/lib/models';

const PRODUCT = readFileSync(resolve(import.meta.dirname, 'fixtures/product-info-RJ01014447-RJ99999999.json'), 'utf8');
const DLW = readFileSync(resolve(import.meta.dirname, 'fixtures/dlwatcher-RJ01014447.json'), 'utf8');

const apiGet = vi.fn();
vi.mock('../src/lib/api/endpoints', () => ({ apiGet: (...args: unknown[]) => apiGet(...args) }));

const { lookupWork, readLookupCache } = await import('../src/lib/lookup');
const { lookupReplySchema } = await import('../src/lib/messages');
const { handleContentMessage } = await import('../src/lib/content-handlers');
const { getBadgeInfo } = await import('../src/lib/badge-info');
const { __setTimingForTest, startRun, whenIdle } = await import('../src/lib/queue');
const { newTrackedItem, setPaused, trackItem, untrackItem } = await import('../src/lib/tracking');
const storage = await import('../src/lib/storage');
const { readBackoff, readDlwatcherLastRequest, readItems, readQueues, readRecentNotifications, readSnapshots, writeStore } = storage;
const { readHistory, readPriceLog } = await import('../src/lib/db');

const ID = 'RJ01014447';
const HOUR = 3_600_000;
type Info = Record<string, unknown>;
const BASE = (JSON.parse(PRODUCT) as Record<string, Info>)[ID]!;
let patch: Info = {};
const productText = (ids: readonly string[]) => JSON.stringify(Object.fromEntries(ids.map((id) => [id, { ...BASE, ...patch }])));
const dlwText = (id: string) => DLW.replace('"productId": "RJ01014447"', `"productId": "${id}"`);
const calls = (key: string) => apiGet.mock.calls.filter(([k]) => k === key).length;
const http = (status: number) => ({ ok: false, kind: 'http', status });

let product: (ids: string[]) => unknown;
let dlwatcher: () => unknown;
beforeEach(() => {
  fakeBrowser.reset();
  __setTimingForTest({ productIntervalMs: 0, dlwatcherIntervalMs: 0 });
  patch = {};
  product = () => undefined;
  dlwatcher = () => undefined;
  apiGet.mockReset();
  apiGet.mockImplementation(async (key: string, p: { ids?: string[]; id?: string }) =>
    key === 'productInfo'
      ? ((await product(p.ids!)) ?? { ok: true, status: 200, text: productText(p.ids!) })
      : ((await dlwatcher()) ?? { ok: true, status: 200, text: dlwText(p.id!) }),
  );
});
afterEach(async () => {
  vi.useRealTimers();
  await whenIdle();
  __setTimingForTest();
});

/** 只推進 Date，計時器照常。 */
const advance = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });

describe('lookupWork', () => {
  it('returns price and history of an untracked work without storing it as tracked (M6 completion)', async () => {
    const r = await lookupWork(ID);
    expect(r).toMatchObject({ ok: true, snapshot: { id: ID }, history: { id: ID } });
    expect(r.ok && r.work.title).toBeTruthy();
    expect(r).not.toHaveProperty('historyNote');
    lookupReplySchema.parse(r); // 實際的回覆符合鎖住的形狀（§3.2.4）
    expect((await readItems()).size).toBe(0);
    expect((await readSnapshots()).size).toBe(0);
    expect(await readPriceLog(ID)).toEqual([]);
    expect(await readHistory(ID)).toBeUndefined();
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
  });

  it('F11: stores the exchange rate so amounts can be converted without tracking anything', async () => {
    expect(await storage.readExchangeRate()).toBeUndefined();
    const r = await lookupWork(ID);
    const rate = await storage.readExchangeRate();
    expect(rate?.twdPerJpy).toBeCloseTo(0.207525, 6);
    expect(r.ok && r.fetchedAt).toBe(rate?.at);
    // 只有匯率與時間，看不出查了哪一件
    expect(Object.keys(rate!)).toEqual(['twdPerJpy', 'at']);
  });

  it('answers from the cache for 24 hours; DLWatcher at most once in 23 hours', async () => {
    await lookupWork(ID);
    advance(22 * HOUR);
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: { id: ID } });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
    advance(3 * HOUR);
    await lookupWork(ID);
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([2, 2]);
  });

  it('fresh: asks for the price again after 10 minutes, DLWatcher still at most once in 23 hours (M8 review)', async () => {
    await lookupWork(ID);
    patch = { price: 1980 };
    advance(9 * 60_000);
    await lookupWork(ID, { fresh: true });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
    advance(2 * 60_000);
    expect(await lookupWork(ID)).not.toMatchObject({ snapshot: { price: 1980 } }); // 沒有 fresh 照用快取
    expect(await lookupWork(ID, { fresh: true })).toMatchObject({ ok: true, snapshot: { price: 1980 }, history: { id: ID } });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([2, 1]);
  });

  it('fresh: a failure keeps the cached price, a work that is gone drops it', async () => {
    await lookupWork(ID);
    advance(11 * 60_000);
    product = () => ({ ok: false, kind: 'network' });
    expect(await lookupWork(ID, { fresh: true })).toEqual({ ok: false, reason: 'failed' });
    expect((await readLookupCache()).has(ID)).toBe(true);
    advance(11 * 60_000);
    product = () => ({ ok: true, status: 200, text: '[]' });
    expect(await lookupWork(ID, { fresh: true })).toEqual({ ok: false, reason: 'notFound' });
    expect((await readLookupCache()).has(ID)).toBe(false);
  });

  it('shares one request between simultaneous lookups', async () => {
    const [a, b] = await Promise.all([lookupWork(ID), lookupWork(ID)]);
    expect(a).toEqual(b);
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
  });

  it('reports a missing or sold out work as notFound and does not cache it', async () => {
    product = () => ({ ok: true, status: 200, text: '[]' });
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'notFound' });
    expect(calls('dlwatcher')).toBe(0);
    product = () => undefined;
    patch = { is_sold_out: true };
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'notFound' });
    expect((await readLookupCache()).size).toBe(0);
  });

  it('counts 429 toward the shared backoff and sends nothing while backing off (§3.1)', async () => {
    product = () => http(429);
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'failed' });
    expect((await readBackoff()).productInfo.failures).toBe(1);
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'failed' });
    expect(calls('productInfo')).toBe(1);
  });

  it.each([
    ['notFound', 404],
    ['failed', 503],
  ] as const)('DLWatcher %s: still returns the price', async (note, status) => {
    dlwatcher = () => http(status);
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: null, historyNote: note, snapshot: { id: ID } });
    await lookupWork(ID);
    expect(calls('dlwatcher')).toBe(1);
  });

  it('says "recent" when DLWatcher was asked within 23 hours but nothing is left', async () => {
    await writeStore({ dlwatcherLastRequest: new Map([[ID, new Date(Date.now() - HOUR).toISOString()]]) });
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: null, historyNote: 'recent' });
    expect(calls('dlwatcher')).toBe(0);
  });

  it('never asks DLWatcher when it is turned off, and hides a cached history', async () => {
    await writeStore({ settings: { ...defaultSettings(), dlwatcherEnabled: false } });
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: null, historyNote: 'disabled' });
    expect(calls('dlwatcher')).toBe(0);
    await writeStore({ settings: defaultSettings() });
    expect(await lookupWork(ID)).toMatchObject({ history: { id: ID } });
    await writeStore({ settings: { ...defaultSettings(), dlwatcherEnabled: false } });
    expect(await lookupWork(ID)).toMatchObject({ history: null, historyNote: 'disabled' });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
  });

  it('answers a tracked work from local data without a request', async () => {
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    apiGet.mockClear();
    const r = await lookupWork(ID);
    expect(r).toMatchObject({ ok: true, snapshot: { id: ID }, history: { id: ID } });
    lookupReplySchema.parse(r);
    expect(apiGet).not.toHaveBeenCalled();
    expect((await readLookupCache()).size).toBe(0);
  });

  /** 以真的查詢結果為底，做出 n 筆合格的快取。 */
  const manyEntries = async (n: number) => {
    await lookupWork(ID);
    const got = (await fakeBrowser.storage.session.get('lookupCache')).lookupCache as { id: string; snapshot: object }[];
    const e = got[0]!;
    const list = Array.from({ length: n }, (_, i) => {
      const id = `RJ${String(i).padStart(8, '0')}`;
      return { ...e, id, snapshot: { ...e.snapshot, id }, history: null, historyNote: 'failed' };
    });
    return { e, list };
  };

  it('ignores malformed cache entries and reads the latest 200', async () => {
    const { e, list } = await manyEntries(230);
    await fakeBrowser.storage.session.set({ lookupCache: [...list, { id: ID }, 'x', { ...e, id: 'RJ123456' }] });
    const cache = await readLookupCache();
    expect(cache.size).toBe(197); // 最後 200 筆裡有 3 筆不合格（最後一筆是 snapshot 的編號對不上）
    expect(cache.has(ID)).toBe(false);
    expect(cache.has('RJ123456')).toBe(false);
  });

  it('writes at most 200 entries and drops the oldest', async () => {
    const { list } = await manyEntries(200);
    await fakeBrowser.storage.session.set({ lookupCache: list });
    await lookupWork(ID);
    const stored = (await fakeBrowser.storage.session.get('lookupCache')).lookupCache as { id: string }[];
    expect(stored).toHaveLength(200);
    expect(stored[0]!.id).toBe('RJ00000001');
    expect(stored.at(-1)!.id).toBe(ID);
  });

  it('drops older entries when the session quota is exceeded', async () => {
    for (const id of ['RJ00000001', 'RJ00000002', 'RJ00000003']) await lookupWork(id);
    const real = fakeBrowser.storage.session.set.bind(fakeBrowser.storage.session);
    const spy = vi.spyOn(fakeBrowser.storage.session, 'set').mockImplementation(async (v) => {
      const list = (v as { lookupCache?: unknown[] }).lookupCache;
      if (list && list.length > 2) throw new Error('QUOTA_BYTES quota exceeded');
      return real(v);
    });
    await lookupWork(ID);
    spy.mockRestore();
    expect([...(await readLookupCache()).keys()]).toEqual(['RJ00000003', ID]);
  });
});

describe('adoptLookup: tracking a work that was just looked up (§3.6)', () => {
  it('stores the result as the baseline without another request or a notification', async () => {
    const r = await lookupWork(ID);
    if (!r.ok) throw new Error('lookup failed');
    expect(await trackItem(ID, 'manual', { awaitPrice: true })).toEqual({ ok: true });
    await whenIdle();
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 1]);
    const item = (await readItems()).get(ID)!;
    expect(item).toMatchObject({ title: r.work.title, site: r.work.site, baselineAt: r.fetchedAt });
    expect((await readSnapshots()).get(ID)).toMatchObject({ price: r.snapshot.price, checkedAt: r.fetchedAt });
    expect(await readPriceLog(ID)).toHaveLength(1);
    expect((await readHistory(ID))?.fetchedAt).toBe(r.history!.fetchedAt);
    expect(await readRecentNotifications()).toEqual([]);
    // 下一輪查價是一般的第二次：價格沒變就不通知
    await startRun();
    await whenIdle();
    expect(await readRecentNotifications()).toEqual([]);
    expect(await readPriceLog(ID)).toHaveLength(1);
  });

  it('checks normally when the cached sale has already ended', async () => {
    const r = await lookupWork(ID);
    if (!r.ok) throw new Error('lookup failed');
    const list = (await fakeBrowser.storage.session.get('lookupCache')).lookupCache as { snapshot: object }[];
    const now = Date.now();
    await fakeBrowser.storage.session.set({
      lookupCache: list.map((e) => ({
        ...e,
        fetchedAt: new Date(now - 2 * HOUR).toISOString(),
        snapshot: { ...e.snapshot, isDiscount: true, discountEnd: new Date(now - HOUR).toISOString() },
      })),
    });
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    expect(calls('productInfo')).toBe(2);
    expect(calls('dlwatcher')).toBe(1);
    expect(await readHistory(ID)).toBeDefined();
  });

  it('looks up the price again after the sale has ended', async () => {
    await lookupWork(ID);
    const list = (await fakeBrowser.storage.session.get('lookupCache')).lookupCache as { snapshot: object }[];
    const now = Date.now();
    await fakeBrowser.storage.session.set({
      lookupCache: list.map((e) => ({
        ...e,
        fetchedAt: new Date(now - 2 * HOUR).toISOString(),
        snapshot: { ...e.snapshot, isDiscount: true, discountEnd: new Date(now - HOUR).toISOString() },
      })),
    });
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: { id: ID } });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([2, 1]);
  });

  it('hands the history over when the work is tracked while the lookup is running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let sent!: () => void;
    const dlwSent = new Promise<void>((r) => (sent = r));
    dlwatcher = () => {
      sent();
      return gate.then(() => ({ ok: true, status: 200, text: dlwText(ID) }));
    };
    const job = lookupWork(ID);
    await dlwSent;
    await trackItem(ID, 'manual', { awaitPrice: true });
    release();
    await job;
    await whenIdle();
    expect((await readSnapshots()).has(ID)).toBe(true);
    expect(await readHistory(ID)).toBeDefined();
    expect((await readDlwatcherLastRequest()).has(ID)).toBe(true);
    expect(calls('dlwatcher')).toBe(1); // 23 小時一次（§3.1）
  });

  it('a work tracked before keeps its old history as the lookup fallback', async () => {
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    await untrackItem(ID);
    apiGet.mockClear();
    const r = await lookupWork(ID);
    expect(r).toMatchObject({ ok: true, history: { id: ID } });
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1, 0]);
    expect((await readItems()).size).toBe(0);
  });
});

describe('M6 review fixes', () => {
  let doc = 0;
  const sender = (url: string) => ({
    id: 'a'.repeat(32),
    origin: 'https://www.dlsite.com',
    url,
    frameId: 0,
    tab: { id: 1 },
    documentId: `d${++doc}`,
    documentLifecycle: 'active',
  });
  const WORK = `https://www.dlsite.com/home/work/=/product_id/${ID}.html`;
  const CART = 'https://www.dlsite.com/home/cart/';
  const at = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: ms });

  it.each(['cartClicked', 'cartSnapshot'] as const)('%s after a lookup keeps the lowest price that was just shown', async (type) => {
    const shown = await lookupWork(ID);
    if (!shown.ok) throw new Error('lookup failed');
    if (type === 'cartClicked') await handleContentMessage({ type, id: ID }, sender(WORK));
    else await handleContentMessage({ type, ids: ['RJ00000009', ID] }, sender(CART));
    await whenIdle();
    expect((await readItems()).get(ID)).toMatchObject({ source: 'cart', title: shown.work.title, baselineAt: shown.fetchedAt });
    expect(await readHistory(ID)).toEqual(shown.history);
    expect(await getBadgeInfo(ID)).toMatchObject({ lowest: { source: 'dlwatcher', price: shown.history!.lowest!.price } });
    expect(await lookupWork(ID)).not.toHaveProperty('historyNote');
    // 查過的不再請求；同一次加入的其他作品照常查價
    const extra = type === 'cartClicked' ? 0 : 1;
    expect([calls('productInfo'), calls('dlwatcher')]).toEqual([1 + extra, 1 + extra]);
    expect((await readSnapshots()).has('RJ00000009')).toBe(extra === 1);
  });

  it.each([true, false])('re-adding a work never restores an older price or notifies twice (looked up before: %s)', async (looked) => {
    const none = { campaign_id: undefined, discount_end_date: undefined };
    const full = { ...none, price: 1386, official_price: 1386, is_discount: false, discount_rate: 0 };
    const sale = { ...none, price: 693, official_price: 1386, is_discount: true, discount_rate: 50 };
    const T0 = Date.parse('2026-12-22T01:00:00Z');
    at(T0);
    patch = full;
    if (looked) await lookupWork(ID);
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    expect((await readLookupCache()).size).toBe(0); // 轉存之後快取就不留了
    at(T0 + 6 * HOUR);
    patch = sale;
    await startRun();
    await whenIdle();
    const sent = (await readRecentNotifications()).length;
    expect(sent).toBe(1);
    at(T0 + 7 * HOUR);
    await untrackItem(ID);
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    expect((await readSnapshots()).get(ID)!.price).toBe(693);
    at(T0 + 29 * HOUR);
    await startRun();
    await whenIdle();
    expect(await readRecentNotifications()).toHaveLength(sent);
  });

  it('does not adopt a result older than the own price log', async () => {
    const T0 = Date.parse('2026-12-22T01:00:00Z');
    at(T0);
    const r = await lookupWork(ID);
    if (!r.ok) throw new Error('lookup failed');
    const { appendPriceObservations } = await import('../src/lib/db');
    await appendPriceObservations(
      [{ id: ID, at: new Date(T0 + HOUR).toISOString(), price: 1, officialPrice: 1386, isDiscount: false, discountRate: 0 }],
      HOUR,
    );
    at(T0 + 2 * HOUR);
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    expect(calls('productInfo')).toBe(2);
    expect((await readSnapshots()).get(ID)!.checkedAt).toBe(new Date(T0 + 2 * HOUR).toISOString());
    expect(await readHistory(ID)).toEqual(r.history); // 史低仍然轉存
    expect(calls('dlwatcher')).toBe(1);
  });

  it('an unusable DLWatcher answer is not reported as "not on DLWatcher"', async () => {
    dlwatcher = () => ({ ok: true, status: 200, text: 'garbage' });
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    expect(await lookupWork(ID)).toMatchObject({ ok: true, history: null, historyNote: 'recent' });
  });

  it('looking up a tracked work without a price shares the 10-minute cooldown', async () => {
    product = () => ({ ok: true, status: 200, text: '[]' });
    await trackItem(ID, 'manual', { awaitPrice: true });
    await whenIdle();
    for (let i = 0; i < 5; i++) expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'notFound' });
    expect((await readItems()).get(ID)!.notFoundCount).toBe(2);
    expect(calls('productInfo')).toBe(2);
    advance(11 * 60_000);
    product = () => undefined;
    expect(await lookupWork(ID)).toMatchObject({ ok: true, snapshot: { id: ID } });
  });

  it('gives the cooldown back when nothing was sent (backoff)', async () => {
    await writeStore({
      items: new Map([[ID, newTrackedItem(ID, 'manual')]]),
      backoff: { productInfo: { failures: 0, pausedUntil: new Date(Date.now() + HOUR).toISOString() }, dlwatcher: { failures: 0 } },
    });
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'failed' });
    expect((await storage.readRecheckAt()).size).toBe(0);
    expect(calls('productInfo')).toBe(0);
  });

  it('says so when a paused work has no price', async () => {
    await writeStore({ items: new Map([[ID, newTrackedItem(ID, 'manual')]]) });
    await setPaused(ID, true);
    expect(await lookupWork(ID)).toEqual({ ok: false, reason: 'paused' });
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('a scheduled run forgets looked up ids after 24 hours', async () => {
    await lookupWork(ID);
    advance(25 * HOUR);
    await startRun();
    await whenIdle();
    expect(JSON.stringify(await fakeBrowser.storage.local.get(null))).not.toContain(ID);
  });

  it('a work removed while DLWatcher is being asked keeps the answer and is not asked again', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    dlwatcher = () => gate.then(() => undefined);
    await trackItem(ID, 'manual', { awaitPrice: true });
    await vi.waitFor(() => expect(calls('dlwatcher')).toBe(1));
    await untrackItem(ID);
    const job = lookupWork(ID);
    release();
    expect(await job).toMatchObject({ ok: true, history: { id: ID } });
    await whenIdle();
    expect(calls('dlwatcher')).toBe(1);
  });
});

describe('one wave of failures (M6 review)', () => {
  const works = (n: number) => Array.from({ length: n }, (_, i) => `RJ0000${String(i + 1).padStart(4, '0')}`);
  const gated = (reply: () => unknown) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    product = () => gate.then(reply);
    return () => release();
  };

  it.each([
    ['429', http(429), { failures: 1 }],
    ['offline', { ok: false, kind: 'network' }, { failures: 0, networkFailures: 1 }],
  ])('%s: lookups already sent count once', async (_, reply, expected) => {
    const release = gated(() => reply);
    const jobs = works(5).map((id) => lookupWork(id));
    await vi.waitFor(() => expect(calls('productInfo')).toBe(5));
    release();
    for (const r of await Promise.all(jobs)) expect(r).toEqual({ ok: false, reason: 'failed' });
    expect((await readBackoff()).productInfo).toEqual(expected);
    expect(Date.parse((await readQueues()).productInfo.nextAt!) - Date.now()).toBeGreaterThan(50_000);
  });

  it('lookups still waiting for their slot are not sent once the source backs off', async () => {
    __setTimingForTest({ productIntervalMs: 400, dlwatcherIntervalMs: 0 });
    const release = gated(() => http(429));
    const jobs = works(5).map((id) => lookupWork(id));
    await vi.waitFor(() => expect(calls('productInfo')).toBe(1));
    release();
    for (const r of await Promise.all(jobs)) expect(r).toEqual({ ok: false, reason: 'failed' });
    expect(calls('productInfo')).toBe(1);
    expect((await readBackoff()).productInfo).toEqual({ failures: 1 });
  });

  it('a success sent before the failure does not clear the backoff', async () => {
    const release: Record<string, () => void> = {};
    product = ([id]) => new Promise((r) => (release[id!] = () => r(id === 'RJ00000001' ? http(429) : undefined)));
    const jobs = works(2).map((id) => lookupWork(id));
    await vi.waitFor(() => expect(calls('productInfo')).toBe(2));
    release.RJ00000001!();
    await jobs[0];
    release.RJ00000002!();
    expect(await jobs[1]).toMatchObject({ ok: true });
    expect((await readBackoff()).productInfo).toEqual({ failures: 1 });
  });

  it('splitting a rejected batch stops when a lookup makes the source back off, and keeps the queue (§4.1)', async () => {
    const batch = works(16);
    const LOOK = 'RJ00009999';
    __setTimingForTest({ productIntervalMs: 100, dlwatcherIntervalMs: 0 });
    product = (ids) => (ids.includes(LOOK) ? http(429) : ids.includes(batch[0]!) ? http(400) : undefined);
    await writeStore({ items: new Map(batch.map((id) => [id, newTrackedItem(id, 'manual')])) });
    await startRun();
    await vi.waitFor(() => expect(calls('productInfo')).toBe(1));
    expect(await lookupWork(LOOK)).toEqual({ ok: false, reason: 'failed' });
    const sent = calls('productInfo');
    await whenIdle();
    expect(calls('productInfo')).toBe(sent);
    expect((await readBackoff()).productInfo).toEqual({ failures: 1 });
    expect((await readQueues()).productInfo.ids).toEqual(batch);
    expect([...(await readItems()).values()].some((i) => i.notFoundCount !== undefined)).toBe(false);
  });
});

describe('shared request slots (§3.1)', () => {
  it('keeps the interval between the queue and lookups', async () => {
    __setTimingForTest({ productIntervalMs: 150, dlwatcherIntervalMs: 150 });
    const at: Record<string, number[]> = { productInfo: [], dlwatcher: [] };
    const impl = apiGet.getMockImplementation()!;
    apiGet.mockImplementation(async (key: string, p: unknown) => {
      at[key]!.push(performance.now());
      return impl(key, p) as unknown;
    });
    await Promise.all([
      trackItem('RJ00000001', 'manual', { awaitPrice: true }),
      lookupWork('RJ00000002'),
      lookupWork('RJ00000003'),
      trackItem('RJ00000004', 'manual', { awaitPrice: true }),
    ]);
    await whenIdle();
    for (const list of Object.values(at)) {
      expect(list.length).toBeGreaterThanOrEqual(3);
      // 計時器最多可能早 1、2 毫秒
      for (let i = 1; i < list.length; i++) expect(list[i]! - list[i - 1]!).toBeGreaterThan(140);
    }
  });
});
