// F14 優惠券同步（background 專用，§5.4）：同步排程、同步鎖與 token、結果的判斷與寫入、「立即同步」。
// background 不發優惠券的請求：請求只由 content script 在 DLsite 頁面上發（§3.4）。
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { isoToMs, msToIso, nowIso } from '../dates';
import type { ContentMessage, SenderLike, ShouldSyncReply, ToContentMessage, WriteReply } from '../messages';
import {
  COUPON_KEY_MAX,
  couponInputSchema,
  isoSchema,
  type Coupon,
  type CouponInput,
  type CouponSyncState,
  type RuleState,
  type Settings,
} from '../models';
import { buildCouponNotice, newNotificationId, showNotification, toRecent, type NoticeContent } from '../notify';
import {
  readCoupons,
  readCouponSync,
  readItems,
  readLastManualSyncAt,
  readNotified,
  readRecentNotifications,
  readRuleState,
  readSettings,
  readSnapshots,
  SESSION_KEYS,
  STORAGE_KEYS,
  writeQueue,
  writeStore,
  type StorePatch,
} from '../storage';
import { evaluateCoupons } from './expiring';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 自動同步：上次成功之後至少隔這麼久。 */
export const SYNC_INTERVAL_MS = 6 * HOUR;
/** 上次結果不是 ok：至少隔這麼久才再試（未登入時每開一頁都會問一次）。 */
export const SYNC_RETRY_MS = HOUR;
export const SYNC_LOCK_MS = 2 * MIN;
export const PENDING_MANUAL_MS = MIN;
/** 「立即同步」的冷卻。 */
export const MANUAL_COOLDOWN_MS = MIN;

const lockSchema = z.object({ token: z.uuid(), tabId: z.number().int(), documentId: z.string().min(1), expiresAt: isoSchema }).strict();
const pendingSchema = z.object({ tabId: z.number().int(), expiresAt: isoSchema }).strict();

async function readSession<T>(key: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const got = await browser.storage.session.get(key);
  const r = schema.safeParse(got[key]);
  return r.success ? r.data : undefined;
}
/** 還沒過期的同步鎖。期限不可能比現在多 2 分鐘以上：時鐘往回調時當作過期，不會一直擋住。 */
async function readLock() {
  const lock = await readSession(SESSION_KEYS.couponSyncLock, lockSchema);
  return lock && isLive(lock.expiresAt, SYNC_LOCK_MS) ? lock : undefined;
}
async function readPending() {
  const p = await readSession(SESSION_KEYS.pendingManual, pendingSchema);
  return p && isLive(p.expiresAt, PENDING_MANUAL_MS) ? p : undefined;
}
function isLive(expiresAt: string, maxMs: number): boolean {
  const left = isoToMs(expiresAt) - Date.now();
  return left > 0 && left <= maxMs;
}
/** `at` 距離現在不到 `ms`（未來的時間不算，時鐘往回調時不會一直擋住）。 */
function within(at: string | undefined, ms: number): boolean {
  if (at === undefined) return false;
  const elapsed = Date.now() - isoToMs(at);
  return elapsed >= 0 && elapsed < ms;
}
const after = (ms: number) => msToIso(Date.now() + ms);

/** 分頁編號與文件編號：同步鎖要記住是哪一個文件拿到 token。 */
function documentOf(sender: SenderLike): { tabId: number; documentId: string } | undefined {
  const tabId = (sender.tab as { id?: number } | undefined)?.id;
  return tabId === undefined || !sender.documentId ? undefined : { tabId, documentId: sender.documentId };
}

/** `shouldSyncCoupons`：§5.4 同步排程的 4 個步驟，整段在 writeQueue 裡，兩個分頁同時問時只有一個拿到 token。 */
export function requestCouponSync(sender: SenderLike): Promise<ShouldSyncReply> {
  return writeQueue(async (): Promise<ShouldSyncReply> => {
    const doc = documentOf(sender);
    if (!doc) return { sync: false };
    // 1. 其他分頁正在同步
    if (await readLock()) return { sync: false };
    const state = await readCouponSync();
    // 2. 「立即同步」：只認 background 自己記下的 pendingManual，用一次就作廢
    if ((await readPending())?.tabId === doc.tabId) {
      await browser.storage.session.remove(SESSION_KEYS.pendingManual);
    } else {
      // 3. 6 小時內同步過，或 1 小時內失敗過
      if (within(state.lastSuccessAt, SYNC_INTERVAL_MS)) return { sync: false };
      if (state.lastResult !== undefined && state.lastResult !== 'ok' && within(state.lastAttemptAt, SYNC_RETRY_MS)) return { sync: false };
    }
    // 4. 發 token，同時就是同步鎖
    const token = crypto.randomUUID();
    await browser.storage.session.set({
      [SESSION_KEYS.couponSyncLock]: { token, ...doc, expiresAt: after(SYNC_LOCK_MS) } satisfies z.infer<typeof lockSchema>,
    });
    await writeStore({ couponSync: { ...state, lastAttemptAt: nowIso() } });
    return { sync: true, token };
  });
}

/** 產生 key（§5.3）：同一種券、同一個到期時間的依 API 順序編號。 */
function toCoupons(inputs: readonly CouponInput[], syncedAt: string): { coupons: Map<string, Coupon>; dropped: number } {
  const seen = new Map<string, number>();
  const coupons = new Map<string, Coupon>();
  let dropped = 0;
  for (const c of inputs) {
    const group = JSON.stringify([c.id, c.expiresAt]);
    const seq = seen.get(group) ?? 0;
    seen.set(group, seq + 1);
    const key = JSON.stringify([c.id, c.expiresAt, seq]);
    if (key.length > COUPON_KEY_MAX) dropped++;
    else coupons.set(key, { ...c, key, syncedAt });
  }
  return { coupons, dropped };
}

type SyncOutcome = Pick<CouponSyncState, 'invalidCount'> & {
  lastResult: NonNullable<CouponSyncState['lastResult']>;
  /** 有值時整批取代本機的券；沒有就保留。 */
  replace?: Map<string, Coupon>;
};

/** §5.4「判斷同步結果」的表格。只有「至少一張解析成功」才取代本機的券。 */
export function judgeSyncResult(
  result: Extract<ContentMessage, { type: 'couponSyncResult' }>['result'],
  hadCoupons: boolean,
  now: string,
): SyncOutcome {
  if (result.status !== 'ok') return { lastResult: result.status, invalidCount: 0 };
  // 不信任 content script：每張券重新驗證，key 與 syncedAt 由這裡產生
  const valid: CouponInput[] = [];
  let invalidCount = result.invalid.length;
  for (const raw of result.coupons) {
    const r = couponInputSchema.safeParse(raw);
    if (r.success) valid.push(r.data);
    else invalidCount++;
  }
  const { coupons, dropped } = toCoupons(valid, now);
  invalidCount = Math.min(invalidCount + dropped, 10_000);
  if (coupons.size > 0) return { lastResult: 'ok', invalidCount, replace: coupons };
  if (invalidCount > 0) return { lastResult: 'unreadable', invalidCount };
  return { lastResult: hadCoupons ? 'empty' : 'ok', invalidCount: 0 };
}

/** 已經不存在的券：從「留著不用」拿掉（§4.2）。沒有變動時回傳原本的物件。 */
function pruneReserved(settings: Settings, coupons: ReadonlyMap<string, Coupon>): Settings {
  const kept = settings.reservedCouponKeys.filter((k) => coupons.has(k));
  return kept.length === settings.reservedCouponKeys.length ? settings : { ...settings, reservedCouponKeys: kept };
}

type Notice = { id: string; content: NoticeContent };

/** 在 writeQueue 裡呼叫：判斷 couponExpiring（§6），回傳要一起寫入的內容與要送的通知。 */
async function evaluateExpiringInQueue(
  coupons: ReadonlyMap<string, Coupon>,
  settings: Settings,
  prevState: ReadonlyMap<string, RuleState>,
  now: string,
): Promise<{ patch: StorePatch; notice: Notice | undefined }> {
  const [items, snapshots, notified, recent] = await Promise.all([readItems(), readSnapshots(), readNotified(), readRecentNotifications()]);
  const { ruleState, hits } = evaluateCoupons({ coupons, items, snapshots, settings, ruleState: prevState, notified, now });
  if (hits.length === 0) return { patch: { ruleState }, notice: undefined };
  for (const h of hits) notified.set(h.dedupKey, now);
  const notice = { id: newNotificationId(), content: buildCouponNotice(hits, settings.hideTitlesInNotifications) };
  const keys = hits.map((h) => h.coupon.key).slice(0, 100);
  return { patch: { ruleState, notified, recentNotifications: [toRecent(notice.id, notice.content, [], now, keys), ...recent] }, notice };
}

/**
 * `couponSyncResult`：token、分頁、文件都要和同步鎖一致，接受後立刻刪掉鎖，所以同一個 token 只有一次有效。
 * 一次寫入 storage（券、同步狀態、規則狀態、通知紀錄），寫完才送通知（§4.2）。
 */
export async function acceptCouponSyncResult(
  msg: Extract<ContentMessage, { type: 'couponSyncResult' }>,
  sender: SenderLike,
): Promise<WriteReply> {
  const r = await writeQueue(async (): Promise<{ reply: WriteReply; notice?: Notice | undefined }> => {
    const doc = documentOf(sender);
    const lock = await readLock();
    if (!doc || !lock || lock.token !== msg.token || lock.tabId !== doc.tabId || lock.documentId !== doc.documentId)
      return { reply: { ok: false, reason: 'badToken' } };
    await browser.storage.session.remove(SESSION_KEYS.couponSyncLock);
    const now = nowIso();
    const [state, local] = await Promise.all([readCouponSync(), readCoupons()]);
    const { lastResult, invalidCount, replace } = judgeSyncResult(msg.result, local.size > 0, now);
    const couponSync: CouponSyncState = { ...state, lastResult, lastResultAt: now, invalidCount };
    if (lastResult === 'ok') couponSync.lastSuccessAt = now;
    if (!replace) {
      await writeStore({ couponSync });
      return { reply: { ok: true } };
    }
    const [before, ruleState] = await Promise.all([readSettings(), readRuleState()]);
    const settings = pruneReserved(before, replace);
    const { patch, notice } = await evaluateExpiringInQueue(replace, settings, ruleState, now);
    await writeStore({ ...patch, coupons: replace, couponSync, ...(settings !== before ? { settings } : {}) });
    return { reply: { ok: true }, notice };
  });
  if (r.notice) await showNotification(r.notice.id, r.notice.content);
  return r.reply;
}

/** 每一輪定時查價時判斷一次到期提醒（§6.1）：週期最長 24 小時，所以至少每天一次。 */
export async function checkExpiringCoupons(): Promise<void> {
  const notice = await writeQueue(async () => {
    const coupons = await readCoupons();
    if (coupons.size === 0) return undefined;
    const [settings, ruleState] = await Promise.all([readSettings(), readRuleState()]);
    const r = await evaluateExpiringInQueue(coupons, settings, ruleState, nowIso());
    await writeStore(r.patch);
    return r.notice;
  });
  if (notice) await showNotification(notice.id, notice.content);
}

/**
 * `syncCouponsNow`（F14「立即同步」）：找一個已開啟的 DLsite 分頁，請它的 content script 同步。
 * 回覆 ok 只代表已經開始；結果寫進 couponSync，popup 從 storage 更新。
 */
export async function syncCouponsNow(): Promise<WriteReply> {
  const claimed = await writeQueue(async () => {
    if (within(await readLastManualSyncAt(), MANUAL_COOLDOWN_MS) || (await readPending()) || (await readLock())) return false;
    await writeStore({ lastManualSyncAt: nowIso() });
    return true;
  });
  if (!claimed) return { ok: false, reason: 'syncing' };

  const [tabs, focused] = await Promise.all([
    browser.tabs.query({ url: 'https://www.dlsite.com/*' }),
    browser.windows.getLastFocused().catch(() => undefined),
  ]);
  const usable = tabs.filter((t) => t.id !== undefined && t.status === 'complete' && !t.discarded);
  const rank = (t: (typeof usable)[number]) => (t.active ? (t.windowId === focused?.id ? 0 : 1) : 2);
  usable.sort((a, b) => rank(a) - rank(b));
  for (const tab of usable) {
    const pending: z.infer<typeof pendingSchema> = { tabId: tab.id!, expiresAt: after(PENDING_MANUAL_MS) };
    await writeQueue(() => browser.storage.session.set({ [SESSION_KEYS.pendingManual]: pending }));
    try {
      const msg: ToContentMessage = { type: 'syncNow' };
      const reply = (await browser.tabs.sendMessage(tab.id!, msg, { frameId: 0 })) as { ok?: boolean } | undefined;
      if (reply?.ok === true) return { ok: true };
    } catch {
      // 沒有 content script（exclude_matches 的頁面、擴充功能更新前就開著的分頁）：試下一個
    }
  }
  // 沒有送出任何請求：授權作廢、冷卻還回去，使用者開了 DLsite 頁面就能馬上再按
  await writeQueue(async () => {
    await browser.storage.session.remove(SESSION_KEYS.pendingManual);
    await browser.storage.local.remove(STORAGE_KEYS.lastManualSyncAt);
  });
  return { ok: false, reason: 'noDlsiteTab' };
}

/** `clearCoupons`：只在上次同步讀到 []、本機原本有券時接受（使用者確認券真的都用完了，§5.4）。 */
export function clearCoupons(): Promise<WriteReply> {
  return writeQueue(async (): Promise<WriteReply> => {
    const [state, settings, ruleState] = await Promise.all([readCouponSync(), readSettings(), readRuleState()]);
    if (state.lastResult !== 'empty') return { ok: false, reason: 'notEmpty' };
    const none = new Map<string, Coupon>();
    const { patch } = await evaluateExpiringInQueue(none, settings, ruleState, nowIso());
    const couponSync: CouponSyncState = { ...state, lastResult: 'ok', invalidCount: 0 };
    // 這次的 [] 確認是對的：從讀到的時間起算 6 小時
    if (state.lastResultAt) couponSync.lastSuccessAt = state.lastResultAt;
    await writeStore({ ...patch, coupons: none, couponSync, settings: pruneReserved(settings, none) });
    return { ok: true };
  });
}

/** `setCouponReserved`（F16「這張券留著不用」）：key 必須是目前持有的券。 */
export function setCouponReserved(key: string, reserved: boolean): Promise<WriteReply> {
  return writeQueue(async (): Promise<WriteReply> => {
    const [coupons, settings] = await Promise.all([readCoupons(), readSettings()]);
    if (!coupons.has(key)) return { ok: false, reason: 'unknownCoupon' };
    const others = settings.reservedCouponKeys.filter((k) => k !== key);
    await writeStore({ settings: { ...settings, reservedCouponKeys: reserved ? [...others, key] : others } });
    return { ok: true };
  });
}
