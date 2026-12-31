// F14 優惠券同步（§5.4）與到期提醒（§6 couponExpiring）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { fetchCoupons, syncCoupons } from '../src/content/coupons';
import { isBackgroundSender, toContentMessageSchema } from '../src/content/sync-now';
import { apiGet } from '../src/lib/api/endpoints';
import { handleContentMessage } from '../src/lib/content-handlers';
import { couponAppliesTo } from '../src/lib/coupons/eligibility';
import { couponConditionSummary, couponUsageText, invalidFieldsText, syncStatusView } from '../src/lib/coupons/status';
import { checkExpiringCoupons, clearCoupons, deleteExpiredCoupons, setCouponReserved, syncCouponsNow } from '../src/lib/coupons/sync';
import {
  shouldSyncReplySchema,
  type ContentMessage,
  type CouponSyncResult,
  type SenderLike,
  type ShouldSyncReply,
} from '../src/lib/messages';
import {
  defaultSettings,
  type Coupon,
  type CouponInput,
  type CouponSyncState,
  type PriceSnapshot,
  type Settings,
  type TrackedItem,
} from '../src/lib/models';
import { buildCouponNotice, handleNotificationClick } from '../src/lib/notify';
import { ruleStateKey } from '../src/lib/rules';
import {
  readCoupons,
  readCouponSync,
  readItems,
  readRecentNotifications,
  readRuleState,
  readSettings,
  SESSION_KEYS,
  writeStore,
} from '../src/lib/storage';

vi.mock('../src/lib/api/endpoints', async (original) => ({ ...(await original<object>()), apiGet: vi.fn() }));

const T0 = Date.UTC(2026, 11, 22, 3, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(T0 + ms).toISOString();

let doc = 0;
const page = (tabId = 1, documentId = `doc-${++doc}`): SenderLike => ({
  id: 'ext',
  origin: 'https://www.dlsite.com',
  url: 'https://www.dlsite.com/home/',
  frameId: 0,
  tab: { id: tabId },
  documentId,
});
const ask = async (s: SenderLike) => {
  const r = await handleContentMessage({ type: 'shouldSyncCoupons' }, s);
  expect(shouldSyncReplySchema.safeParse(r).success).toBe(true);
  return r as ShouldSyncReply;
};
const report = (s: SenderLike, token: string, result: CouponSyncResult) =>
  handleContentMessage({ type: 'couponSyncResult', token, result }, s);
const okResult = (coupons: unknown[], invalid = 0): CouponSyncResult => ({
  status: 'ok',
  coupons,
  total: coupons.length + invalid,
  invalid: Array.from({ length: invalid }, (_, index) => ({ index, path: 'x', code: 'y' })),
});
/** 走完一次自動同步（時間要自己推進到允許同步）。 */
async function sync(result: CouponSyncResult) {
  const s = page();
  const r = await ask(s);
  if (!r.sync) throw new Error('not allowed to sync');
  expect(await report(s, r.token, result)).toEqual({ ok: true });
}

const input = (over: Partial<CouponInput> = {}): CouponInput => ({
  id: 'c1',
  name: '30%OFFクーポン',
  kind: 'rate',
  value: 30,
  multiUse: true,
  eligibility: { type: 'site_ids', siteIds: ['home'] },
  affectsPayment: false,
  minSpend: 0,
  minItems: 1,
  appliesToDiscounted: true,
  floors: { doujin: true, books: false, pc: false, app: false, ai: false, female: false, adult: false },
  startsAt: at(-10 * DAY),
  expiresAt: at(30 * DAY),
  conditionText: '',
  plannerUsable: true,
  ...over,
});
const names = async () => [...(await readCoupons()).values()].map((c) => c.name);

const ID = 'RJ01014447';
const snapshot = (over: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  id: ID,
  available: true,
  price: 1000,
  officialPrice: 1000,
  isDiscount: false,
  discountRate: 0,
  pointRate: 0,
  couponFacts: { siteId: 'home', workType: 'SOU', customGenres: ['g1'], noReduction: false },
  checkedAt: at(-HOUR),
  ...over,
});
const item = (over: Partial<TrackedItem> = {}): TrackedItem => ({
  id: ID,
  site: 'home',
  title: '作品',
  imageUrl: '',
  addedAt: at(-DAY),
  source: 'manual',
  autoAdded: false,
  paused: false,
  ...over,
});
const track = (s: Partial<PriceSnapshot> = {}, i: Partial<TrackedItem> = {}) =>
  writeStore({ items: new Map([[ID, item(i)]]), snapshots: new Map([[ID, snapshot(s)]]) });
const notifications = async () => Object.keys((await fakeBrowser.notifications.getAll()) as object);

beforeEach(() => {
  fakeBrowser.reset();
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sync schedule and lock (§5.4)', () => {
  it('only one of two tabs asking at the same time gets a token', async () => {
    const replies = await Promise.all([ask(page(1)), ask(page(2))]);
    expect(replies.filter((r) => r.sync)).toHaveLength(1);
  });

  it('syncs at most once per 6 hours after a success', async () => {
    await sync(okResult([input()]));
    vi.setSystemTime(T0 + 6 * HOUR - 1);
    expect(await ask(page())).toEqual({ sync: false });
    vi.setSystemTime(T0 + 6 * HOUR);
    expect((await ask(page())).sync).toBe(true);
  });

  it.each<CouponSyncResult>([{ status: 'notLoggedIn' }, { status: 'failed', httpStatus: 503 }, { status: 'unparsable' }])(
    'does not retry within 1 hour after $status',
    async (result) => {
      await sync(result);
      vi.setSystemTime(T0 + HOUR - 1);
      expect(await ask(page())).toEqual({ sync: false });
      vi.setSystemTime(T0 + HOUR);
      expect((await ask(page())).sync).toBe(true);
    },
  );

  it.each([
    ['the first sync ever', false],
    ['a sync 6 hours after a success', true],
  ])('a lost result (tab closed) counts as an attempt: no retry within 1 hour — %s (M10 review)', async (_, synced) => {
    if (synced) await sync(okResult([input()]));
    const start = T0 + (synced ? 6 * HOUR : 0);
    vi.setSystemTime(start);
    expect((await ask(page())).sync).toBe(true);
    // 鎖 2 分鐘就過期，但請求可能已經送出：照樣等滿 1 小時
    for (const wait of [2 * MIN - 1, 2 * MIN, HOUR - 1]) {
      vi.setSystemTime(start + wait);
      expect(await ask(page()), String(wait)).toEqual({ sync: false });
    }
    vi.setSystemTime(start + HOUR);
    const s = page();
    const r = await ask(s);
    expect(r.sync).toBe(true);
    // 收到結果之後回到 6 小時一次
    expect(await report(s, (r as { token: string }).token, okResult([input()]))).toEqual({ ok: true });
    vi.setSystemTime(start + 7 * HOUR - 1);
    expect(await ask(page())).toEqual({ sync: false });
    vi.setSystemTime(start + 7 * HOUR);
    expect((await ask(page())).sync).toBe(true);
  });

  it('refuses senders without a tab id or document id', async () => {
    expect(await ask({ ...page(), documentId: undefined })).toEqual({ sync: false });
    expect(await ask({ ...page(), tab: {} })).toEqual({ sync: false });
  });

  it('a clock moved back does not block syncing forever', async () => {
    await sync(okResult([input()]));
    vi.setSystemTime(T0 - 30 * DAY);
    expect((await ask(page())).sync).toBe(true);
  });
});

describe('syncToken (§5.4)', () => {
  it('rejects a wrong token, tab or document, and keeps the lock', async () => {
    const s = page(1, 'doc-a');
    const r = await ask(s);
    if (!r.sync) throw new Error();
    const bad = { ok: false, reason: 'badToken' };
    expect(await report(s, crypto.randomUUID(), okResult([input()]))).toEqual(bad);
    expect(await report({ ...s, tab: { id: 2 } }, r.token, okResult([input()]))).toEqual(bad);
    expect(await report({ ...s, documentId: 'doc-b' }, r.token, okResult([input()]))).toEqual(bad);
    expect((await readCoupons()).size).toBe(0);
    expect(await report(s, r.token, okResult([input()]))).toEqual({ ok: true });
  });

  it('rejects the same token the second time, and results without permission', async () => {
    const s = page();
    const r = await ask(s);
    if (!r.sync) throw new Error();
    await report(s, r.token, okResult([input({ name: 'first' })]));
    expect(await report(s, r.token, okResult([input({ name: 'second' })]))).toEqual({ ok: false, reason: 'badToken' });
    expect(await names()).toEqual(['first']);
  });

  it('rejects an expired token', async () => {
    const s = page();
    const r = await ask(s);
    if (!r.sync) throw new Error();
    vi.setSystemTime(T0 + 2 * MIN);
    expect(await report(s, r.token, okResult([input()]))).toEqual({ ok: false, reason: 'badToken' });
  });
});

describe('sync results (§5.4 table)', () => {
  const next = () => vi.setSystemTime(Date.now() + 6 * HOUR);

  it('replaces the whole list when at least one coupon is valid, and counts the rest', async () => {
    await sync(okResult([input({ name: 'old' })]));
    next();
    await sync(okResult([input({ name: 'new' }), { broken: true }], 2));
    expect(await names()).toEqual(['new']);
    expect(await readCouponSync()).toMatchObject({ lastResult: 'ok', invalidCount: 3, lastSuccessAt: new Date().toISOString() });
  });

  it.each<[string, CouponSyncResult, string]>([
    ['[]', okResult([]), 'empty'],
    ['all coupons unparsable', okResult([], 4), 'unreadable'],
    ['all coupons rejected by the background', okResult([{ a: 1 }]), 'unreadable'],
    ['not logged in', { status: 'notLoggedIn' }, 'notLoggedIn'],
    ['HTTP error', { status: 'failed', httpStatus: 500 }, 'failed'],
    ['not JSON', { status: 'unparsable' }, 'unparsable'],
  ])('keeps the local coupons: %s', async (_, result, want) => {
    await sync(okResult([input({ name: 'kept' })]));
    const { lastSuccessAt } = await readCouponSync();
    next();
    await sync(result);
    expect(await names()).toEqual(['kept']);
    expect(await readCouponSync()).toMatchObject({ lastResult: want, lastSuccessAt });
  });

  it('[] with no local coupons is a success', async () => {
    await sync(okResult([]));
    expect(await readCouponSync()).toMatchObject({ lastResult: 'ok', invalidCount: 0, lastSuccessAt: at(0) });
  });

  it('[] with only expired coupons left is a success and clears them, so it is asked again after 6 hours, not 1 (v0.23)', async () => {
    await sync(okResult([input({ expiresAt: at(HOUR) })]));
    const [key] = [...(await readCoupons()).keys()];
    await setCouponReserved(key!, true);
    next();
    await sync(okResult([]));
    expect((await readCoupons()).size).toBe(0);
    expect(await readCouponSync()).toMatchObject({ lastResult: 'ok', invalidCount: 0, lastSuccessAt: at(6 * HOUR) });
    expect((await readSettings()).reservedCouponKeys).toEqual([]);
    vi.setSystemTime(T0 + 6 * HOUR + 2 * HOUR);
    expect(await ask(page())).toEqual({ sync: false });
  });

  it('[] keeps everything while one coupon is still valid', async () => {
    await sync(okResult([input({ id: 'old', name: 'old', expiresAt: at(HOUR) }), input({ name: 'valid' })]));
    next();
    await sync(okResult([]));
    expect(await names()).toEqual(['old', 'valid']);
    expect((await readCouponSync()).lastResult).toBe('empty');
  });

  it('records which fields failed and why, without any raw value (§5.4, §3.3)', async () => {
    const invalid = [
      { index: 0, path: 'end_date', code: 'invalid_date' },
      { index: 1, path: 'end_date', code: 'invalid_date' },
      { index: 2, path: 'SECRET 値', code: 'SECRET VALUE' },
    ];
    await sync({ status: 'ok', coupons: [input(), { ...input(), value: 'SECRET' }], total: 5, invalid });
    const state = await readCouponSync();
    expect(state.invalidFields).toEqual([
      { path: 'end_date', code: 'invalid_date', count: 2 },
      { path: '?', code: '?', count: 1 },
      { path: 'value', code: expect.stringMatching(/^[a-z_]+$/), count: 1 },
    ]);
    expect(state.invalidCount).toBe(4);
    expect(JSON.stringify(state)).not.toContain('SECRET');
    expect(invalidFieldsText(state)).toContain('end_date（invalid_date）2 張');
    // 下一次成功後不留著
    next();
    await sync(okResult([input()]));
    expect(await readCouponSync()).not.toHaveProperty('invalidFields');
    expect(invalidFieldsText(await readCouponSync())).toBeNull();
  });

  it('keeps at most 20 kinds of failed fields', async () => {
    const invalid = Array.from({ length: 30 }, (_, index) => ({ index, path: `f${index}`, code: 'x' }));
    await sync({ status: 'ok', coupons: [], total: 30, invalid });
    expect(await readCouponSync()).toMatchObject({ lastResult: 'unreadable', invalidCount: 30 });
    expect((await readCouponSync()).invalidFields).toHaveLength(20);
  });

  it('records the HTTP status of a failure, and drops it after the next result', async () => {
    await sync({ status: 'failed', httpStatus: 503 });
    const state = await readCouponSync();
    expect(state).toMatchObject({ lastResult: 'failed', httpStatus: 503 });
    expect(syncStatusView(state, 0).text).toContain('同步失敗（HTTP 503）');
    next();
    await sync({ status: 'failed' });
    expect(await readCouponSync()).not.toHaveProperty('httpStatus');
  });

  it('a coupon that fails to parse once keeps its reserved mark until a complete sync (v0.23)', async () => {
    await sync(okResult([input(), input({ id: 'c2' }), input({ id: 'c3', expiresAt: at(HOUR) })]));
    const [k1, k2, k3] = [...(await readCoupons()).keys()] as [string, string, string];
    for (const k of [k1, k2, k3]) await setCouponReserved(k, true);
    next();
    await sync(okResult([input({ id: 'c2' })], 1)); // c1 這次解析失敗；c3 已經過期
    expect((await readSettings()).reservedCouponKeys).toEqual([k1, k2]);
    next();
    await sync(okResult([input(), input({ id: 'c2' })]));
    expect((await readSettings()).reservedCouponKeys).toEqual([k1, k2]);
    next();
    await sync(okResult([input({ id: 'c2' })]));
    expect((await readSettings()).reservedCouponKeys).toEqual([k2]);
  });

  it('identical coupons get different keys and are both kept (§10.2 l)', async () => {
    await sync(okResult([input(), input(), input({ expiresAt: at(20 * DAY) })]));
    expect([...(await readCoupons()).keys()]).toEqual([
      JSON.stringify(['c1', at(30 * DAY), 0]),
      JSON.stringify(['c1', at(30 * DAY), 1]),
      JSON.stringify(['c1', at(20 * DAY), 0]),
    ]);
  });

  it.each<[string, object]>([
    ['its own key', { ...input(), key: 'x', syncedAt: at(0) }],
    ['a rate over 100', input({ value: 101 })],
    ['a usable coupon of unknown kind', input({ kind: 'unknown', value: 0 })],
    ['a usable coupon of unknown eligibility', input({ eligibility: { type: 'unknown' } })],
    ['a usable payment rate coupon', input({ eligibility: { type: 'payment', siteIds: ['home'] } })],
    ['unusable without a reason', input({ plannerUsable: false })],
    ['encrypted_code', { ...input(), encrypted_code: 'x' }],
  ])('the background rejects a coupon with %s', async (_, c) => {
    await sync(okResult([c, input({ name: 'good' })]));
    expect(await names()).toEqual(['good']);
    expect((await readCouponSync()).invalidCount).toBe(1);
  });

  it('drops RuleState and reservedCouponKeys of coupons that are gone (§4.2)', async () => {
    await track();
    await sync(okResult([input({ expiresAt: at(3 * DAY) }), input({ id: 'c2' })]));
    const [k1, k2] = [...(await readCoupons()).keys()] as [string, string];
    await setCouponReserved(k1, true);
    await setCouponReserved(k2, true);
    expect((await readRuleState()).has(ruleStateKey('coupon', k1, 'couponExpiring'))).toBe(true);
    next();
    await sync(okResult([input({ id: 'c2' })]));
    expect((await readSettings()).reservedCouponKeys).toEqual([k2]);
    expect((await readRuleState()).size).toBe(0);
  });
});

describe('clearCoupons and setCouponReserved', () => {
  it('clears only after [] was read', async () => {
    await sync(okResult([input()]));
    expect(await clearCoupons()).toEqual({ ok: false, reason: 'notEmpty' });
    expect((await readCoupons()).size).toBe(1);
    vi.setSystemTime(T0 + 6 * HOUR);
    await sync(okResult([]));
    expect(await clearCoupons()).toEqual({ ok: true });
    expect((await readCoupons()).size).toBe(0);
    expect(await readCouponSync()).toMatchObject({ lastResult: 'ok', lastSuccessAt: at(6 * HOUR) });
  });

  it('setCouponReserved only accepts coupons on hand', async () => {
    await sync(okResult([input()]));
    const [key] = [...(await readCoupons()).keys()];
    expect(await setCouponReserved('nope', true)).toEqual({ ok: false, reason: 'unknownCoupon' });
    await setCouponReserved(key!, true);
    await setCouponReserved(key!, true);
    expect((await readSettings()).reservedCouponKeys).toEqual([key]);
    await setCouponReserved(key!, false);
    expect((await readSettings()).reservedCouponKeys).toEqual([]);
  });
});

describe('syncCouponsNow (F14)', () => {
  type Tab = { id: number; status?: string; discarded?: boolean; frozen?: boolean; active?: boolean; windowId?: number };
  const sent: number[] = [];
  /** `alive`：有 content script 的分頁；`stuck`：送得到但一直不回應的分頁。 */
  function tabs(list: Tab[], alive: number[], stuck: number[] = []) {
    sent.length = 0;
    vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue(list.map((t) => ({ status: 'complete', discarded: false, ...t })) as never);
    vi.spyOn(fakeBrowser.windows, 'getLastFocused').mockResolvedValue({ id: 7 } as never);
    vi.spyOn(fakeBrowser.tabs, 'sendMessage').mockImplementation((async (id: number, msg: unknown, opts: unknown) => {
      expect(msg).toEqual({ type: 'syncNow' });
      expect(opts).toEqual({ frameId: 0 });
      sent.push(id);
      if (stuck.includes(id)) return new Promise(() => undefined);
      if (!alive.includes(id)) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true };
    }) as never);
  }

  it('tries the active tab of the focused window first, skips loading and discarded tabs, and falls through dead tabs', async () => {
    tabs(
      [
        { id: 1 },
        { id: 2, status: 'loading' },
        { id: 3, discarded: true },
        { id: 4, active: true, windowId: 8 },
        { id: 5, active: true, windowId: 7 },
      ],
      [1],
    );
    expect(await syncCouponsNow()).toEqual({ ok: true });
    expect(sent).toEqual([5, 4, 1]);
    // 授權只給最後送成功的分頁
    expect(await fakeBrowser.storage.session.get(SESSION_KEYS.pendingManual)).toMatchObject({ [SESSION_KEYS.pendingManual]: { tabId: 1 } });
  });

  it('overrides the 6-hour rule once, only for the chosen tab', async () => {
    await sync(okResult([input()]));
    vi.setSystemTime(T0 + 10 * MIN);
    tabs([{ id: 9 }], [9]);
    expect(await syncCouponsNow()).toEqual({ ok: true });
    expect(await ask(page(1))).toEqual({ sync: false });
    const s = page(9);
    const r = await ask(s);
    expect(r.sync).toBe(true);
    if (r.sync) await report(s, r.token, okResult([input({ name: 'manual' })]));
    expect(await names()).toEqual(['manual']);
    expect(await ask(page(9))).toEqual({ sync: false }); // 用過就作廢
  });

  it('an expired pendingManual cannot override the 6-hour rule', async () => {
    await sync(okResult([input()]));
    tabs([{ id: 9 }], [9]);
    await syncCouponsNow();
    vi.setSystemTime(T0 + MIN);
    expect(await ask(page(9))).toEqual({ sync: false });
  });

  it('pressing it repeatedly sends one syncNow', async () => {
    tabs([{ id: 9 }], [9]);
    const replies = await Promise.all([syncCouponsNow(), syncCouponsNow(), syncCouponsNow()]);
    expect(replies.filter((r) => r.ok)).toHaveLength(1);
    expect(replies.filter((r) => !r.ok)).toEqual([
      { ok: false, reason: 'syncing' },
      { ok: false, reason: 'syncing' },
    ]);
    expect(sent).toEqual([9]);
  });

  it('is refused while another tab is syncing', async () => {
    expect((await ask(page())).sync).toBe(true);
    tabs([{ id: 9 }], [9]);
    expect(await syncCouponsNow()).toEqual({ ok: false, reason: 'syncing' });
    expect(sent).toEqual([]);
  });

  describe('tabs that never reply (v0.23)', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: T0 }));

    it('moves on after 3 seconds, and the grant goes to the tab that answered', async () => {
      tabs([{ id: 1, active: true, windowId: 7 }, { id: 2 }], [2], [1]);
      const reply = syncCouponsNow();
      await vi.advanceTimersByTimeAsync(2_999);
      expect(sent).toEqual([1]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await reply).toEqual({ ok: true });
      expect(sent).toEqual([1, 2]);
      // 卡住的分頁之後恢復，也不能用別人的授權
      expect(await fakeBrowser.storage.session.get(SESSION_KEYS.pendingManual)).toMatchObject({
        [SESSION_KEYS.pendingManual]: { tabId: 2 },
      });
    });

    it('gives up after 15 seconds in total and gives the cooldown back', async () => {
      const ids = Array.from({ length: 20 }, (_, i) => i + 1);
      tabs(
        ids.map((id) => ({ id })),
        [],
        ids,
      );
      const reply = syncCouponsNow();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await reply).toEqual({ ok: false, reason: 'noDlsiteTab' });
      expect(sent).toHaveLength(5);
      expect(await fakeBrowser.storage.session.get(SESSION_KEYS.pendingManual)).toEqual({});
      tabs([{ id: 30 }], [30]);
      expect(await syncCouponsNow()).toEqual({ ok: true });
    });

    it('a slow tab that did start syncing counts as started', async () => {
      tabs([{ id: 1 }], [], [1]);
      const reply = syncCouponsNow();
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await ask(page(1))).sync).toBe(true);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await reply).toEqual({ ok: true });
    });
  });

  it('skips tabs that Chrome reports as frozen (v0.23)', async () => {
    tabs(
      [
        { id: 1, active: true, windowId: 7, frozen: true },
        { id: 2, frozen: false },
      ],
      [1, 2],
    );
    expect(await syncCouponsNow()).toEqual({ ok: true });
    expect(sent).toEqual([2]);
  });

  it('without a usable tab: explains, revokes the grant and gives the cooldown back', async () => {
    tabs([{ id: 9 }], []);
    expect(await syncCouponsNow()).toEqual({ ok: false, reason: 'noDlsiteTab' });
    expect(await fakeBrowser.storage.session.get(SESSION_KEYS.pendingManual)).toEqual({});
    tabs([{ id: 9 }], [9]);
    expect(await syncCouponsNow()).toEqual({ ok: true });
  });
});

describe('content script flow', () => {
  it('syncNow is accepted only from the background of the same extension (§3.2.4)', () => {
    expect(isBackgroundSender({ id: 'ext' }, 'ext')).toBe(true);
    expect(isBackgroundSender({ id: 'other' }, 'ext')).toBe(false);
    expect(isBackgroundSender({ id: 'ext', tab: { id: 1 } }, 'ext')).toBe(false);
    expect(toContentMessageSchema.safeParse({ type: 'syncNow' }).success).toBe(true);
    expect(toContentMessageSchema.safeParse({ type: 'syncNow', force: true }).success).toBe(false);
  });

  it.each<[string, unknown, CouponSyncResult]>([
    ['redirect to login', { ok: false, kind: 'opaqueredirect' }, { status: 'notLoggedIn' }],
    ['HTTP error', { ok: false, kind: 'http', status: 503 }, { status: 'failed', httpStatus: 503 }],
    ['network error', { ok: false, kind: 'network' }, { status: 'failed' }],
    ['HTML with 200', { ok: true, status: 200, text: '<html>' }, { status: 'unparsable' }],
    ['[]', { ok: true, status: 200, text: '[]' }, { status: 'ok', coupons: [], total: 0, invalid: [] }],
  ])('fetchCoupons: %s', async (_, reply, want) => {
    vi.mocked(apiGet).mockResolvedValueOnce(reply as never);
    expect(await fetchCoupons()).toEqual(want);
    expect(apiGet).toHaveBeenCalledWith('couponList', {});
  });

  it('does nothing unless the background says so', async () => {
    const fetchList = vi.fn();
    for (const reply of [undefined, { sync: false }, { ok: false, reason: 'x' }]) await syncCoupons(async () => reply, fetchList);
    expect(fetchList).not.toHaveBeenCalled();
  });

  it('reports failed when the request throws, with the token it was given', async () => {
    const sent: ContentMessage[] = [];
    const token = crypto.randomUUID();
    await syncCoupons(
      async (m) => {
        sent.push(m);
        return m.type === 'shouldSyncCoupons' ? { sync: true, token } : { ok: true };
      },
      async () => {
        throw new Error('boom');
      },
    );
    expect(sent[1]).toEqual({ type: 'couponSyncResult', token, result: { status: 'failed' } });
  });
});

describe('couponAppliesTo (§12.2 E and B membership)', () => {
  const coupon = (over: Partial<CouponInput> = {}): Coupon => ({ ...input(over), key: 'k', syncedAt: at(0) });
  const applies = (c: Partial<CouponInput>, s: Partial<PriceSnapshot> = {}, unknownOk = false) =>
    couponAppliesTo(coupon(c), snapshot(s), T0, unknownOk);
  const sale = { isDiscount: true, discountRate: 50, price: 500 };

  it('checks eligibility by type', () => {
    expect(applies({})).toBe(true);
    expect(applies({ eligibility: { type: 'site_ids', siteIds: ['books'] } })).toBe(false);
    expect(applies({ eligibility: { type: 'custom_genre', genres: ['g1', 'g2'] } })).toBe(true);
    expect(applies({ eligibility: { type: 'custom_genre', genres: ['g2'] } })).toBe(false);
    expect(applies({ kind: 'price', value: 400, eligibility: { type: 'payment', siteIds: ['home'] } })).toBe(true);
    expect(applies({ eligibility: { type: 'unknown' } })).toBe(false);
  });

  it('checks price cap, noReduction, work format and availability', () => {
    expect(applies({ maxItemPrice: 1000 })).toBe(true);
    expect(applies({ maxItemPrice: 999 })).toBe(false);
    expect(applies({}, { couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: true } })).toBe(false);
    expect(applies({ workFormats: ['MNG'] })).toBe(false);
    expect(applies({}, { available: false })).toBe(false);
  });

  it('checks works on sale against appliesToDiscounted', () => {
    expect(applies({ appliesToDiscounted: true }, sale)).toBe(true);
    expect(applies({ appliesToDiscounted: false }, sale, true)).toBe(false);
    expect(applies({ appliesToDiscounted: null }, sale)).toBe(false);
    expect(applies({ appliesToDiscounted: null }, sale, true)).toBe(true);
    expect(applies({ appliesToDiscounted: false })).toBe(true); // 沒有打折就不受影響
  });
});

describe('couponExpiring (§6)', () => {
  const soon = input({ expiresAt: at(3 * DAY) });

  it('notifies once when a usable coupon expires within 7 days', async () => {
    await track();
    await sync(okResult([soon, input({ id: 'later' })]));
    expect(await notifications()).toHaveLength(1);
    const [recent] = await readRecentNotifications();
    expect(recent).toMatchObject({ ids: [], rules: ['couponExpiring'], couponKeys: [JSON.stringify(['c1', soon.expiresAt, 0])] });
    expect(recent!.text).toContain('30%OFFクーポン');
    expect(recent!.text).toContain('1 件追蹤作品適用');
    // 之後的同步與每輪排程都不重發
    vi.setSystemTime(T0 + 6 * HOUR);
    await sync(okResult([soon, input({ id: 'later' })]));
    await checkExpiringCoupons();
    expect(await readRecentNotifications()).toHaveLength(1);
  });

  it('the scheduled check notifies when the 7-day window starts', async () => {
    await track();
    await sync(okResult([input({ expiresAt: at(8 * DAY) })]));
    await checkExpiringCoupons();
    expect(await readRecentNotifications()).toHaveLength(0);
    vi.setSystemTime(T0 + DAY);
    await checkExpiringCoupons();
    expect(await readRecentNotifications()).toHaveLength(1);
  });

  it.each<[string, Partial<CouponInput>, Partial<PriceSnapshot>, Partial<TrackedItem>]>([
    ['already expired', { expiresAt: at(0) }, {}, {}],
    ['not started yet', { startsAt: at(DAY) }, {}, {}],
    ['cannot be planned with', { plannerUsable: false, unusableReason: 'x' }, {}, {}],
    ['no tracked work it applies to', { eligibility: { type: 'site_ids', siteIds: ['books'] } }, {}, {}],
    ['the only matching work is paused', {}, {}, { paused: true }],
    ['the only matching work is unavailable', {}, { available: false }, {}],
  ])('stays silent: %s', async (_, c, s, i) => {
    await track(s, i);
    await sync(okResult([{ ...soon, ...c }]));
    expect(await readRecentNotifications()).toHaveLength(0);
    expect((await readRuleState()).size).toBe(0);
  });

  it('true → false → true within the window does not notify again', async () => {
    await track();
    await sync(okResult([{ ...soon, appliesToDiscounted: false }]));
    await track({ isDiscount: true, discountRate: 50, price: 500 });
    await checkExpiringCoupons();
    expect((await readRuleState()).size).toBe(0);
    await track();
    await checkExpiringCoupons();
    expect((await readRuleState()).size).toBe(1);
    expect(await readRecentNotifications()).toHaveLength(1);
  });

  describe('coupons that do not say whether they work on sale items (v0.24)', () => {
    const sale = { isDiscount: true, discountRate: 50, price: 500 };
    const unknown = { ...soon, appliesToDiscounted: null };
    const text = async () => (await readRecentNotifications()).map((n) => n.text).join('|');

    it('still notifies when every matching work is on sale, and says it is uncertain', async () => {
      await track(sale);
      await sync(okResult([unknown]));
      expect(await text()).toContain('1 件追蹤作品可能適用（特價中能不能用不明');
      // 特價結束後變成確定適用：不再提醒一次
      await track();
      await checkExpiringCoupons();
      expect(await readRecentNotifications()).toHaveLength(1);
    });

    it('counts only the certain works when there are any', async () => {
      const other = 'RJ01014448';
      await writeStore({
        items: new Map([
          [ID, item()],
          [other, item({ id: other })],
        ]),
        snapshots: new Map([
          [ID, snapshot()],
          [other, snapshot({ id: other, ...sale })],
        ]),
      });
      await sync(okResult([unknown]));
      expect(await text()).toContain('1 件追蹤作品適用');
      expect(await text()).not.toContain('不明');
    });

    it('is certain when the user chose to treat unknown as usable', async () => {
      await writeStore({ settings: { ...defaultSettings(), treatUnknownDiscountedAsUsable: true } });
      await track(sale);
      await sync(okResult([unknown]));
      expect(await text()).toContain('1 件追蹤作品適用');
    });

    it('stays silent when the coupon says it does not work on sale items', async () => {
      await track(sale);
      await sync(okResult([{ ...soon, appliesToDiscounted: false }]));
      expect(await readRecentNotifications()).toHaveLength(0);
    });

    it('the coupon list says so', () => {
      const summary = (appliesToDiscounted: boolean | null) =>
        couponConditionSummary({ ...soon, appliesToDiscounted, key: 'k', syncedAt: at(0) });
      expect(summary(null)).toContain('特價中能不能用：不明');
      expect(summary(true)).toContain('特價中的作品也能用');
      expect(summary(false)).toContain('特價中的作品不能用');
    });
  });

  describe('coupons with a usage limit (v0.25, §10.2 i)', () => {
    it.each<[number, number, string]>([
      [3, 3, '次數 3／3（用完與否不明）'],
      [0, 3, '次數 0／3（用完與否不明）'],
      [4, 3, '次數 4／3（用完與否不明）'],
      [1, 3, '次數 1／3'],
    ])('%i of %i: still notifies and shows the numbers', async (count, limit, want) => {
      await track();
      await sync(okResult([{ ...soon, usage: { count, limit } }]));
      const [recent] = await readRecentNotifications();
      expect(recent!.text.split('\n')).toContain(want);
      expect(couponConditionSummary([...(await readCoupons()).values()][0]!).split('・')).toContain(want);
    });

    it('says nothing without a limit, and joins the notes when several coupons expire', () => {
      expect(couponUsageText({})).toBeNull();
      const hit = (name: string, usage?: Coupon['usage']) => ({
        coupon: { ...soon, name, key: name, syncedAt: at(0), ...(usage ? { usage } : {}) },
        workCount: 1,
        uncertain: false,
        reserved: usage !== undefined,
      });
      expect(
        buildCouponNotice([hit('a'), hit('b', { count: 3, limit: 3 })], false)
          .message.split('\n')
          .slice(1),
      ).toEqual(['・a 12/25 11:00', '・b 12/25 11:00（你設定為留著不用，次數 3／3，用完與否不明）']);
    });
  });

  it('keeps the RuleState of works', async () => {
    const key = ruleStateKey('work', ID, 'sale');
    await writeStore({ ruleState: new Map([[key, { active: true }]]) });
    await sync(okResult([soon]));
    expect((await readRuleState()).has(key)).toBe(true);
  });

  it('respects the rule switch', async () => {
    const settings: Settings = defaultSettings();
    settings.rules.couponExpiring = false;
    await writeStore({ settings });
    await track();
    await sync(okResult([soon]));
    expect(await readRecentNotifications()).toHaveLength(0);
    // 重新開啟：已經成立的不補發（F17）
    settings.rules.couponExpiring = true;
    await writeStore({ settings });
    await checkExpiringCoupons();
    expect(await readRecentNotifications()).toHaveLength(0);
  });

  it('builds the text: reserved coupons, several coupons, hidden names, hostile names', () => {
    const c = (name: string): Coupon => ({ ...soon, name, key: name, syncedAt: at(0) });
    const hit = (name: string, reserved = false, uncertain = false) => ({ coupon: c(name), workCount: 2, reserved, uncertain });
    const single = buildCouponNotice([hit(`A\nB${String.fromCharCode(0x202e)}`, true)], false);
    expect(single.title).toBe('DL_Assistant：優惠券即將到期');
    expect(single.message).toBe('A B\n30% OFF，到期 12/25 11:00\n2 件追蹤作品適用\n你設定為留著不用');
    const many = buildCouponNotice([hit('a'), hit('b', true), hit('c'), hit('d')], false);
    expect(many.message.split('\n')).toEqual([
      '4 張優惠券 7 天內到期',
      '・a 12/25 11:00',
      '・b 12/25 11:00（你設定為留著不用）',
      '・c 12/25 11:00',
      '…還有 1 張',
    ]);
    expect(buildCouponNotice([hit('a', false, true)], false).message.split('\n')[2]).toBe(
      '2 件追蹤作品可能適用（特價中能不能用不明，請看使用條件）',
    );
    expect(
      buildCouponNotice([hit('a', false, true), hit('b', true, true)], false)
        .message.split('\n')
        .slice(1),
    ).toEqual(['・a 12/25 11:00（特價中能不能用不明）', '・b 12/25 11:00（你設定為留著不用，特價中能不能用不明）']);
    expect(buildCouponNotice([hit('secret')], true).message).toBe('1 張優惠券 7 天內到期');
  });

  it('clicking opens the planner', async () => {
    await track();
    await sync(okResult([soon]));
    const create = vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
    await handleNotificationClick((await readRecentNotifications())[0]!.notificationId);
    expect(create).toHaveBeenCalledWith({ url: expect.stringMatching(/\/planner\.html$/) });
  });
});

describe('syncStatusView (§5.4 table)', () => {
  const view = (lastResult: NonNullable<CouponSyncState['lastResult']>, invalidCount = 0) =>
    syncStatusView({ lastResult, invalidCount, lastSuccessAt: at(0) }, 3);

  it('explains every result and offers clearing only for []', () => {
    expect(syncStatusView({ invalidCount: 0 }, 0).text).toContain('還沒有同步過');
    expect(view('ok')).toEqual({ text: '持有 3 張券（上次同步：2026-12-22 11:00）', tone: 'info', canClear: false });
    expect(view('ok', 2).text).toContain('有 2 張券無法解析');
    expect(view('notLoggedIn').text).toBe('未登入，上次同步：2026-12-22 11:00');
    expect(view('unparsable').text).toContain('無法讀取（未登入或 API 改版）');
    expect(view('unreadable', 5).text).toContain('讀到 5 張券，但全部無法解析');
    expect(view('empty').canClear).toBe(true);
    for (const r of ['ok', 'notLoggedIn', 'failed', 'unparsable', 'unreadable'] as const) expect(view(r).canClear).toBe(false);
  });
});

describe('coupons stored before the rules knew Chinese (v0.40)', () => {
  const stored = (over: Partial<CouponInput>) => ({ ...input(over), key: 'k', syncedAt: at(0) });
  const read = async (over: Partial<CouponInput>) => {
    await fakeBrowser.storage.local.set({ coupons: [stored(over)] });
    return (await readCoupons()).get('k')?.appliesToDiscounted;
  };
  it('judges an unknown again from the stored text, and keeps a known answer', async () => {
    expect(await read({ appliesToDiscounted: null, conditionText: '本優惠券還可用於打折中的作品。' })).toBe(true);
    expect(await read({ appliesToDiscounted: null, conditionText: '本優惠券不可用於打折中的作品。' })).toBe(false);
    expect(await read({ appliesToDiscounted: null, conditionText: '可用於所有作品' })).toBe(null);
    expect(await read({ appliesToDiscounted: false, conditionText: '本優惠券還可用於打折中的作品。' })).toBe(false);
  });
});

describe('expired coupons are deleted (v0.40)', () => {
  const stateKey = (key: string) => ruleStateKey('coupon', key, 'couponExpiring');
  /** 一張 1 小時後到期、一張還早的券，都勾了「留著不用」；追蹤的作品兩張都適用。 */
  const setup = async () => {
    await writeStore({ items: new Map([[ID, item()]]), snapshots: new Map([[ID, snapshot()]]) });
    await sync(okResult([input({ id: 'old', name: 'old', expiresAt: at(HOUR) }), input({ name: 'valid', expiresAt: at(5 * DAY) })]));
    const keys = [...(await readCoupons()).keys()] as [string, string];
    for (const k of keys) await setCouponReserved(k, true);
    expect([...(await readRuleState()).keys()]).toEqual(keys.map(stateKey));
    return keys;
  };

  it.each<[string, () => Promise<void>]>([
    ['when the service worker starts', deleteExpiredCoupons],
    ['on every scheduled run', checkExpiringCoupons],
  ])('%s: with the reserved mark and the rule state, and nothing else', async (_, run) => {
    const [, valid] = await setup();
    const before = await readRecentNotifications();
    vi.setSystemTime(T0 + HOUR - 1);
    await run();
    expect(await names()).toEqual(['old', 'valid']);
    vi.setSystemTime(T0 + HOUR);
    await run();
    expect(await names()).toEqual(['valid']);
    expect((await readSettings()).reservedCouponKeys).toEqual([valid]);
    expect([...(await readRuleState()).keys()]).toEqual([stateKey(valid)]);
    expect((await readItems()).size).toBe(1);
    // 刪除不會讓還沒到期的券再通知一次
    expect(await readRecentNotifications()).toEqual(before);
  });

  it('writes nothing when no coupon has expired', async () => {
    await setup();
    const set = vi.spyOn(fakeBrowser.storage.local, 'set');
    await deleteExpiredCoupons();
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps the mark of an unexpired coupon that failed to parse in the last sync', async () => {
    const [, valid] = await setup();
    vi.setSystemTime(T0 + 6 * HOUR);
    await sync(okResult([input({ id: 'short', expiresAt: at(7 * HOUR) })], 1)); // valid 這次解析失敗
    vi.setSystemTime(T0 + 8 * HOUR);
    await deleteExpiredCoupons();
    expect((await readCoupons()).size).toBe(0);
    expect((await readSettings()).reservedCouponKeys).toEqual([valid]);
  });

  it('a sync does not store expired coupons, and all expired is still a success', async () => {
    await sync(okResult([input({ name: 'gone', expiresAt: at(0) }), input({ name: 'valid' })]));
    expect(await names()).toEqual(['valid']);
    vi.setSystemTime(T0 + 6 * HOUR);
    await sync(okResult([input({ name: 'gone', expiresAt: at(0) })]));
    expect(await names()).toEqual([]);
    expect(await readCouponSync()).toMatchObject({ lastResult: 'ok', invalidCount: 0, lastSuccessAt: at(6 * HOUR) });
  });

  it('does not offer to clear when [] was read and the kept coupons have expired since', () => {
    const state = { lastResult: 'empty', invalidCount: 0 } as const;
    expect(syncStatusView(state, 1).canClear).toBe(true);
    expect(syncStatusView(state, 0)).toMatchObject({ canClear: false, tone: 'info', text: expect.stringContaining('持有 0 張券') });
  });
});
