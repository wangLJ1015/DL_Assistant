// §3.2.4 訊息白名單與來源檢查。訊息清單是完整的：新增訊息要改規格與快照測試。
import { z } from 'zod';
import { isWorkId } from './ids';
import { intIn, MAX_COUPONS } from './schema';
import { historyRecordSchema, isoSchema, priceSnapshotSchema, rulesSchema, themeSchema } from './models';

const workId = z.string().refine(isWorkId, { message: 'invalid work id' });

// ---- content script → background ----

export const couponSyncResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('ok'),
      // 每張券的完整驗證在 background 重做（lib/coupons/sync.ts，§5.4）；這裡只限制形狀與數量。
      coupons: z.array(z.unknown()).max(MAX_COUPONS),
      total: z.number().int().min(0).max(10_000),
      invalid: z
        .array(z.object({ index: z.number().int().min(0), path: z.string().max(200), code: z.string().max(50) }).strict())
        .max(10_000),
    })
    .strict(),
  z.object({ status: z.literal('notLoggedIn') }).strict(),
  z.object({ status: z.literal('failed'), httpStatus: z.number().int().min(0).max(999).optional() }).strict(),
  z.object({ status: z.literal('unparsable') }).strict(),
]);

export type CouponSyncResult = z.infer<typeof couponSyncResultSchema>;

export const contentMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cartClicked'), id: workId }).strict(),
  z.object({ type: z.literal('cartSnapshot'), ids: z.array(workId).max(200) }).strict(),
  z.object({ type: z.literal('track'), id: workId }).strict(),
  z.object({ type: z.literal('badgeInfo'), id: workId }).strict(),
  z.object({ type: z.literal('lookup'), id: workId }).strict(),
  z.object({ type: z.literal('openPage'), page: z.enum(['dashboard', 'lookup']), id: workId.optional() }).strict(),
  z.object({ type: z.literal('shouldSyncCoupons') }).strict(),
  z.object({ type: z.literal('couponSyncResult'), token: z.uuid(), result: couponSyncResultSchema }).strict(),
]);
export type ContentMessage = z.infer<typeof contentMessageSchema>;

// ---- 擴充功能頁面 → background ----

/** setSettings 只接受使用者可以編輯的欄位（§3.2.4）。 */
export const settingsPartialSchema = z
  .object({
    checkIntervalHours: z.number().int().min(1).max(24),
    dlwatcherEnabled: z.boolean(),
    usePointPaymentMethod: z.boolean(),
    treatUnknownDiscountedAsUsable: z.boolean(),
    hideTitlesInNotifications: z.boolean(),
    showBadge: z.boolean(),
    theme: themeSchema,
    /** 只送要改的規則，background 合併（v0.32）：兩個頁面同時改不同的規則才不會互相蓋掉。 */
    rules: rulesSchema.partial(),
  })
  .partial()
  .strict();
export type SettingsPartial = z.infer<typeof settingsPartialSchema>;

export const extMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('track'), id: workId, from: z.enum(['manual', 'lookup']) }).strict(),
  z.object({ type: z.literal('untrack'), id: workId }).strict(),
  z.object({ type: z.literal('setPaused'), id: workId, paused: z.boolean() }).strict(),
  z.object({ type: z.literal('setTarget'), id: workId, price: intIn(0, 1_000_000).optional() }).strict(),
  // fresh：試算頁的「重新查價」。快取的現價超過 10 分鐘就重查（lib/lookup.ts）
  z.object({ type: z.literal('lookup'), id: workId, fresh: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal('recheck'), ids: z.array(workId).min(1).max(100) }).strict(),
  z.object({ type: z.literal('recheckAll') }).strict(),
  z.object({ type: z.literal('syncCouponsNow') }).strict(),
  z.object({ type: z.literal('clearCoupons') }).strict(),
  z.object({ type: z.literal('setCouponReserved'), key: z.string().min(1).max(300), reserved: z.boolean() }).strict(),
  z.object({ type: z.literal('setSettings'), partial: settingsPartialSchema }).strict(),
  z.object({ type: z.literal('resumeDlwatcher') }).strict(),
]);
export type ExtMessage = z.infer<typeof extMessageSchema>;

// ---- background → content script ----
// 定義在 src/content/sync-now.ts：content script 執行時 import 這個檔案的話，會把 models.ts 也打包進去（§3.2.5 白名單不允許）。

export { isBackgroundSender, toContentMessageSchema, type ToContentMessage } from '../content/sync-now';

// ---- 回覆 ----
// badgeInfo、lookup、shouldSyncCoupons 的回覆也寫成 schema：形狀用快照測試鎖住（§3.2.4），單元測試用它們檢查實際的回覆。
// 送出與接收時不再驗證一次（兩端都是擴充功能自己的程式）。

export type WriteReply = { ok: true } | { ok: false; reason: string };

/** `shouldSyncCoupons`：要不要同步由 background 決定（§5.4 同步排程），要同步時附上一次性的 token。 */
export const shouldSyncReplySchema = z.discriminatedUnion('sync', [
  z.object({ sync: z.literal(false) }).strict(),
  z.object({ sync: z.literal(true), token: z.uuid() }).strict(),
]);
export type ShouldSyncReply = z.infer<typeof shouldSyncReplySchema>;

const lowestPeriod = { price: z.number().int().min(0), start: isoSchema, end: isoSchema };
/** `badgeInfo` 的史低：DLWatcher 的要標示取得時間，自己的紀錄要標示從哪天開始（§3.6）。 */
const badgeLowestSchema = z.discriminatedUnion('source', [
  z.object({ ...lowestPeriod, source: z.literal('dlwatcher'), fetchedAt: isoSchema }).strict(),
  z.object({ ...lowestPeriod, source: z.literal('own'), since: isoSchema }).strict(),
]);
export type BadgeLowest = z.infer<typeof badgeLowestSchema>;
/** `hidden`：設定關閉了徽章（Settings.showBadge），content script 什麼都不插入。 */
export const badgeInfoReplySchema = z.union([
  z.object({ hidden: z.literal(true) }).strict(),
  z.object({ tracked: z.literal(false) }).strict(),
  z.object({ tracked: z.literal(true), paused: z.boolean(), lowest: badgeLowestSchema.optional() }).strict(),
]);
export type BadgeInfoReply = z.infer<typeof badgeInfoReplySchema>;

/**
 * 臨時查詢沒有 DLWatcher 資料的原因。disabled：使用者關閉或自動暫停；recent：23 小時內請求過、但手上沒有資料
 * （沒有這件作品、資料不能用、或已經不在，分不出是哪一種）；notFound：確定 DLWatcher 沒有這件作品；failed：暫時查不到。
 */
export const HISTORY_NOTES = ['disabled', 'recent', 'notFound', 'failed'] as const;
export type HistoryNote = (typeof HISTORY_NOTES)[number];

export const lookupReplySchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
      work: z.object({ title: z.string(), imageUrl: z.string(), site: z.string() }).strict(),
      snapshot: priceSnapshotSchema,
      history: historyRecordSchema.nullable(),
      /** history 為 null 時的原因。 */
      historyNote: z.enum(HISTORY_NOTES).optional(),
      fetchedAt: isoSchema,
    })
    .strict(),
  /** paused：已追蹤、暫停中，而且還沒有價格（恢復追蹤才會查價）。 */
  z.object({ ok: z.literal(false), reason: z.enum(['rateLimited', 'notFound', 'failed', 'paused']) }).strict(),
]);
export type LookupReply = z.infer<typeof lookupReplySchema>;

// ---- 來源檢查 ----

/** chrome.runtime.MessageSender 會用到的欄位。 */
export interface SenderLike {
  id?: string;
  origin?: string;
  url?: string;
  frameId?: number;
  tab?: unknown;
  documentId?: string;
  documentLifecycle?: string;
}

export const DLSITE_ORIGIN = 'https://www.dlsite.com';

/**
 * content script 的訊息：同一個擴充功能、來自 www.dlsite.com 的主框架分頁、文件仍在作用中。
 */
export function isContentSender(sender: SenderLike, runtimeId: string): boolean {
  return (
    sender.id === runtimeId &&
    sender.origin === DLSITE_ORIGIN &&
    sender.frameId === 0 &&
    sender.tab !== undefined &&
    sender.tab !== null &&
    (sender.documentLifecycle === undefined || sender.documentLifecycle === 'active')
  );
}

/**
 * 擴充功能頁面的訊息。來源不用 new URL(...).origin 判斷（非特殊 scheme 會得到 "null"），
 * 也不看有沒有 sender.tab（儀表板開在分頁裡也會帶 tab）。
 * `extBaseUrl` 是 chrome.runtime.getURL('')，例如 `chrome-extension://<id>/`。
 */
export function isExtPageSender(sender: SenderLike, runtimeId: string, extBaseUrl: string): boolean {
  const extOrigin = `chrome-extension://${runtimeId}`;
  return (
    sender.id === runtimeId &&
    sender.origin === extOrigin &&
    typeof sender.url === 'string' &&
    extBaseUrl === `${extOrigin}/` &&
    sender.url.startsWith(extBaseUrl)
  );
}

export type Classified = { from: 'content'; msg: ContentMessage } | { from: 'ext'; msg: ExtMessage } | { from: 'rejected' };

/** 依來源選擇該組的 schema 驗證；來源不符或格式不符一律拒絕。 */
export function classifyMessage(raw: unknown, sender: SenderLike, runtimeId: string, extBaseUrl: string): Classified {
  if (isExtPageSender(sender, runtimeId, extBaseUrl)) {
    const r = extMessageSchema.safeParse(raw);
    return r.success ? { from: 'ext', msg: r.data } : { from: 'rejected' };
  }
  if (isContentSender(sender, runtimeId)) {
    const r = contentMessageSchema.safeParse(raw);
    return r.success ? { from: 'content', msg: r.data } : { from: 'rejected' };
  }
  return { from: 'rejected' };
}
