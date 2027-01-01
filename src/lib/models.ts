// §5.3 本機資料模型。storage 讀回的資料一律再跑這些 schema（§4.2）。
import { z } from 'zod';
import { isWorkId } from './ids';
import { isCanonicalIso } from './dates';

export const workIdSchema = z.string().refine(isWorkId, { message: 'invalid work id' });
export const isoSchema = z.string().refine(isCanonicalIso, { message: 'invalid iso date' });
const price = z.number().int().min(0).max(1_000_000);

export const rulesSchema = z
  .object({
    sale: z.boolean(),
    target: z.boolean(),
    lowest: z.boolean(),
    ending: z.boolean(),
    couponExpiring: z.boolean(),
  })
  .strict();

/** 儀表板與試算頁的外觀（F7，v0.35）。 */
export const themeSchema = z.enum(['system', 'light', 'dark']);
export type Theme = z.infer<typeof themeSchema>;

export const settingsSchema = z
  .object({
    checkIntervalHours: z.number().int().min(1).max(24),
    dlwatcherEnabled: z.boolean(),
    dlwatcherAutoPausedAt: isoSchema.optional(),
    usePointPaymentMethod: z.boolean(),
    treatUnknownDiscountedAsUsable: z.boolean(),
    hideTitlesInNotifications: z.boolean(),
    showBadge: z.boolean(),
    rules: rulesSchema,
    reservedCouponKeys: z.array(z.string().max(300)).max(1000),
    // 看不懂的值只換回預設的外觀，不能讓整份設定跟著變回預設值
    theme: themeSchema.catch('system'),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;

export function defaultSettings(): Settings {
  return {
    checkIntervalHours: 6,
    dlwatcherEnabled: true,
    usePointPaymentMethod: false,
    treatUnknownDiscountedAsUsable: false,
    hideTitlesInNotifications: false,
    showBadge: true,
    rules: { sale: true, target: true, lowest: true, ending: true, couponExpiring: true },
    reservedCouponKeys: [],
    theme: 'system',
  };
}

/** 連續查不到的次數上限（只是防止無限增加；達到 3 次就提示移除，§5.3）。 */
export const MAX_NOT_FOUND_COUNT = 999;
export const NOT_FOUND_SUGGEST_REMOVE = 3;

export const trackedItemSchema = z
  .object({
    id: workIdSchema,
    site: z.string().max(30),
    title: z.string().max(300),
    imageUrl: z.string().max(2000),
    addedAt: isoSchema,
    source: z.enum(['cart', 'page', 'manual', 'lookup']),
    autoAdded: z.boolean(),
    baselineAt: isoSchema.optional(),
    targetPrice: price.optional(),
    paused: z.boolean(),
    notFoundCount: z.number().int().min(1).max(MAX_NOT_FOUND_COUNT).optional(),
  })
  .strict();
export type TrackedItem = z.infer<typeof trackedItemSchema>;

export const couponFactsSchema = z
  .object({
    siteId: z.string().max(30),
    workType: z.string().max(20),
    customGenres: z.array(z.string().max(100)).max(200),
    noReduction: z.boolean(),
  })
  .strict();
export type CouponFacts = z.infer<typeof couponFactsSchema>;

export const priceSnapshotSchema = z
  .object({
    id: workIdSchema,
    available: z.boolean(),
    price,
    officialPrice: price,
    isDiscount: z.boolean(),
    discountRate: z.number().int().min(0).max(100),
    discountEnd: isoSchema.optional(),
    discountEndStale: z.literal(true).optional(),
    campaignId: z.string().min(1).max(100).optional(),
    episode: z
      .object({ key: z.string().min(1).max(200), startedAt: isoSchema })
      .strict()
      .optional(),
    pointRate: z.number().int().min(0).max(100),
    couponFacts: couponFactsSchema,
    /** 合購活動的代號（bulkbuy_key）；活動內容在 bulkbuyCampaigns。試算不計入，只提示。 */
    bulkbuyKey: z.string().min(1).max(100).optional(),
    /** 發行日（API 的 regist_date，v0.37）。日本時間的日期，顯示用 jstDate()。 */
    releasedAt: isoSchema.optional(),
    /** v0.34 起不再寫入（台幣改用 exchangeRate 換算）；以前存的快照還有，拿掉欄位會讓整筆驗證失敗。 */
    priceTwd: price.optional(),
    checkedAt: isoSchema,
  })
  .strict();
export type PriceSnapshot = z.infer<typeof priceSnapshotSchema>;

/** 1 日圓等於多少台幣（F11），由商品 API 的 currency_price 推算。範圍外的一定是資料有問題，不採用。 */
export const exchangeRateSchema = z.object({ twdPerJpy: z.number().min(0.05).max(1), at: isoSchema }).strict();
export type ExchangeRate = z.infer<typeof exchangeRateSchema>;

// ---- 合購活動（§5.1、§5.3，v0.42）----

export const BULKBUY_MAX_CAMPAIGNS = 50;

export const bulkbuyCampaignSchema = z
  .object({
    /** bulkbuy_key。外部字串：只當 Map 的 key 與比對用，不放進網址。 */
    key: z.string().min(1).max(100),
    /** 讀到才有；沒有就只寫「有合購活動」。 */
    offer: z
      .object({
        minItems: z.number().int().min(2).max(99),
        discountRate: z.number().int().min(1).max(99),
        startsAt: isoSchema,
        /** 不含：這個時間起就結束了。 */
        endsAt: isoSchema,
        /** 活動名稱（v0.44），已經用 cleanText() 清理。null：讀過，沒有可以用的名稱；沒有這個欄位：v0.43 以前存的，要補讀一次。 */
        title: z.string().min(1).max(200).nullable().optional(),
      })
      .strict()
      .refine((o) => o.startsAt < o.endsAt)
      .optional(),
    /** DLsite 說活動不在進行中：`until` 之後再讀一次。還沒開始的有 `upcoming`，畫面註明什麼時候開始（v0.44）。 */
    inactive: z
      .object({
        until: isoSchema,
        upcoming: z
          .object({ startsAt: isoSchema, endsAt: isoSchema.optional(), discountRate: z.number().int().min(1).max(99).optional() })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /** 最近一次請求的時間。 */
    checkedAt: isoSchema,
    /** 連續失敗次數，成功歸零。 */
    failures: z.number().int().min(0).max(10_000),
    /** 失敗後，這個時間之前不再請求。 */
    nextTryAt: isoSchema.optional(),
    /** 最近一次失敗是 429、5xx 或連不上：`nextTryAt` 之前，這一輪剩下的代號也不送（§3.1）。 */
    busy: z.literal(true).optional(),
  })
  .strict();
export type BulkbuyCampaign = z.infer<typeof bulkbuyCampaignSchema>;
export type BulkbuyUpcoming = NonNullable<NonNullable<BulkbuyCampaign['inactive']>['upcoming']>;
export type BulkbuyOffer = NonNullable<BulkbuyCampaign['offer']>;

// ---- 持有的優惠券（§5.3、§5.4）----

const couponTag = z.string().min(1).max(100);
const couponTags = z.array(couponTag).min(1).max(500);
export const COUPON_KEY_MAX = 300;

/** content script 解析後送來的券。background 收到時、從 storage 讀回時都用這份 schema 重新驗證。 */
const couponInputFields = {
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(600),
  /** unknown：不認得的 discount_type，只顯示、不參與試算。 */
  kind: z.enum(['rate', 'price', 'unknown']),
  value: z.number().int().min(0).max(100_000),
  multiUse: z.boolean(),
  usage: z
    .object({ count: z.number().int().min(0).max(1_000_000), limit: z.number().int().min(0).max(1_000_000) })
    .strict()
    .optional(),
  eligibility: z.discriminatedUnion('type', [
    z.object({ type: z.literal('custom_genre'), genres: couponTags }).strict(),
    z.object({ type: z.literal('site_ids'), siteIds: couponTags }).strict(),
    z.object({ type: z.literal('payment'), siteIds: couponTags }).strict(),
    /** 不認得的 condition_type，或適用範圍無法解析。 */
    z.object({ type: z.literal('unknown') }).strict(),
  ]),
  affectsPayment: z.boolean(),
  maxItemPrice: price.optional(),
  minSpend: price,
  minItems: z.number().int().min(1).max(1000),
  workFormats: couponTags.optional(),
  appliesToDiscounted: z.boolean().nullable(),
  floors: z
    .object({
      doujin: z.boolean(),
      books: z.boolean(),
      pc: z.boolean(),
      app: z.boolean(),
      ai: z.boolean(),
      female: z.boolean(),
      adult: z.boolean(),
    })
    .strict(),
  startsAt: isoSchema,
  expiresAt: isoSchema,
  conditionText: z.string().max(4000),
  plannerUsable: z.boolean(),
  unusableReason: z.string().min(1).max(200).optional(),
};

interface CouponConsistency {
  kind: 'rate' | 'price' | 'unknown';
  value: number;
  eligibility: { type: string };
  plannerUsable: boolean;
  unusableReason?: string | undefined;
}
/** 折扣數值的範圍；看不懂的券不能標成可以試算（不信任 content script 的判斷）。 */
function isConsistentCoupon(c: CouponConsistency): boolean {
  if (c.kind === 'rate' && (c.value < 1 || c.value > 100)) return false;
  if (c.kind === 'price' && c.value < 1) return false;
  if (c.plannerUsable !== (c.unusableReason === undefined)) return false;
  const cannotPlan = c.kind === 'unknown' || c.eligibility.type === 'unknown' || (c.eligibility.type === 'payment' && c.kind === 'rate');
  return !(cannotPlan && c.plannerUsable);
}

export const couponInputSchema = z.object(couponInputFields).strict().refine(isConsistentCoupon);
export type CouponInput = z.infer<typeof couponInputSchema>;

export const couponSchema = z
  .object({ ...couponInputFields, key: z.string().min(1).max(COUPON_KEY_MAX), syncedAt: isoSchema })
  .strict()
  .refine(isConsistentCoupon);
export type Coupon = z.infer<typeof couponSchema>;

/**
 * 優惠券同步狀態（§5.4）。empty：讀到 [] 但本機還有沒過期的券；unparsable：JSON.parse 失敗；unreadable：非空陣列但全部解析失敗。
 * 第一次同步還沒有結果時 lastResult 省略。
 */
/** 解析失敗的欄位與錯誤種類（只有名稱與代碼，沒有原始值，§3.3）。最多記幾種。 */
export const MAX_INVALID_FIELDS = 20;
export const couponSyncStateSchema = z
  .object({
    lastSuccessAt: isoSchema.optional(),
    /** 每次發出 syncToken 的時間。 */
    lastAttemptAt: isoSchema.optional(),
    /** 收到 lastResult 的時間（popup 用它判斷這次「立即同步」有沒有結果）。 */
    lastResultAt: isoSchema.optional(),
    lastResult: z.enum(['ok', 'empty', 'notLoggedIn', 'failed', 'unparsable', 'unreadable']).optional(),
    invalidCount: z.number().int().min(0).max(10_000),
    invalidFields: z
      .array(z.object({ path: z.string().max(60), code: z.string().max(50), count: z.number().int().min(1).max(10_000) }).strict())
      .max(MAX_INVALID_FIELDS)
      .optional(),
    /** lastResult 是 failed、而且 DLsite 有回應時的狀態碼。 */
    httpStatus: z.number().int().min(0).max(999).optional(),
  })
  .strict();
export type CouponSyncState = z.infer<typeof couponSyncStateSchema>;

// ---- 史低與歷史（IndexedDB "history"，§5.3）----

/** 走勢點總數上限（2026-11-23 實測：上架 3 年多的作品 84 點）。 */
export const MAX_CURVE_POINTS = 5000;
export const MAX_SALES = 50;

const periodSchema = z.object({ price, start: isoSchema, end: isoSchema }).strict();

export const historyRecordSchema = z
  .object({
    id: workIdSchema,
    lowest: periodSchema.nullable(),
    sales: z.array(z.object({ price, rate: z.number().int().min(0).max(100), start: isoSchema, end: isoSchema }).strict()).max(MAX_SALES),
    curve: z.array(z.object({ date: isoSchema, ratio: z.number().min(0).max(1) }).strict()).max(MAX_CURVE_POINTS),
    regularPrice: price,
    discountDaysLastYear: z.number().int().min(0).max(366).optional(),
    saleCount: z.number().int().min(0).max(1_000_000).optional(),
    /** §3.6：新的史低比上次低超過 50%，而且自己的紀錄沒看過相近的價格。畫面標示「DLWatcher 資料與自己的紀錄差異很大」。 */
    divergent: z.literal(true).optional(),
    fetchedAt: isoSchema,
  })
  .strict();
export type HistoryRecord = z.infer<typeof historyRecordSchema>;

// ---- 自己的查價紀錄（IndexedDB "priceLog"，key: [id, at]，§5.3）----

export const priceLogEntrySchema = z
  .object({
    id: workIdSchema,
    price,
    officialPrice: price,
    isDiscount: z.boolean(),
    discountRate: z.number().int().min(0).max(100),
    campaignId: z.string().min(1).max(100).optional(),
    at: isoSchema,
    lastSeenAt: isoSchema,
    status: z.literal('unavailable').optional(),
  })
  .strict();
export type PriceLogEntry = z.infer<typeof priceLogEntrySchema>;

// ---- 查價佇列與退避（§4.1）----

export const QUEUE_MAX_IDS = 2000;

const queueSchema = z
  .object({
    ids: z.array(workIdSchema).max(QUEUE_MAX_IDS),
    nextIndex: z.number().int().min(0).max(QUEUE_MAX_IDS),
    /** 這個來源下一次可以送出請求的時間（請求間隔與退避，§3.1）。 */
    nextAt: isoSchema.optional(),
  })
  .strict();
export type SourceQueue = z.infer<typeof queueSchema>;
export const queuesSchema = z.object({ productInfo: queueSchema, dlwatcher: queueSchema }).strict();
export type Queues = z.infer<typeof queuesSchema>;
export type QueueSource = keyof Queues;

const backoffEntrySchema = z
  .object({
    /** 429／5xx 連續失敗次數（§3.1）。 */
    failures: z.number().int().min(0).max(3),
    pausedUntil: isoSchema.optional(),
    /** 連不上（離線、逾時、DNS、轉址）的連續次數；重試間隔隨次數加長（§3.1）。 */
    networkFailures: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();
export type BackoffEntry = z.infer<typeof backoffEntrySchema>;
export const backoffSchema = z.object({ productInfo: backoffEntrySchema, dlwatcher: backoffEntrySchema }).strict();
export type Backoff = z.infer<typeof backoffSchema>;

export const dlwatcherHealthSchema = z
  .object({
    /** 這一段連續失敗從什麼時候開始（§3.6）。 */
    allFailingSince: isoSchema.optional(),
    /** 最近一次失敗；距離上一次失敗太久（中間沒有請求）就重新起算。 */
    lastFailureAt: isoSchema.optional(),
  })
  .strict();
export type DlwatcherHealth = z.infer<typeof dlwatcherHealthSchema>;

/** 追蹤清單總數上限（§3.2.4）。 */
export const MAX_TRACKED_ITEMS = 1000;

// ---- 自動加入（§3.2.4）----

/** content script 的 cartClicked、cartSnapshot、track 合計每天最多自動新增的件數。 */
export const DAILY_AUTO_ADD_LIMIT = 200;
/** 一次 cartSnapshot 最多新增的件數。 */
export const CART_SNAPSHOT_MAX_NEW = 50;

/** `dailyAutoAdd`：JST 日期、今天自動新增的件數、因為上限沒有加入的件數（popup 提示用）。 */
export const dailyAutoAddSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    count: z.number().int().min(0).max(100_000),
    skipped: z.number().int().min(0).max(100_000),
  })
  .strict();
export type DailyAutoAdd = z.infer<typeof dailyAutoAddSchema>;

/** `lastCart`：最近一次 cartSnapshot 讀到的作品（F15「從購物車選擇」）。 */
export const lastCartSchema = z.object({ ids: z.array(workIdSchema).max(200), at: isoSchema }).strict();
export type LastCart = z.infer<typeof lastCartSchema>;

// ---- 通知（§5.3、§6）----

/** 作品的通知規則（§6 規則表）。`couponExpiring` 是券的規則（M7）。 */
export const WORK_RULES = ['sale', 'target', 'lowest', 'ending'] as const;
export type WorkRule = (typeof WORK_RULES)[number];
export type RuleName = WorkRule | 'couponExpiring';
/** RecentNotification.rules 的值：通知規則，加上 §3.6 DLWatcher 自動暫停的系統通知。 */
export const NOTICE_KINDS = [...WORK_RULES, 'couponExpiring', 'dlwatcherPaused'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const ruleStateSchema = z
  .object({
    active: z.boolean(),
    since: isoSchema.optional(),
  })
  .strict();
export type RuleState = z.infer<typeof ruleStateSchema>;
/** `ruleState` 的 key：JSON.stringify([對象種類, 對象編號, rule])。 */
export const RULE_STATE_KEY_MAX = 400;
export const RULE_STATE_MAX = 20_000;

export const notifiedKeySchema = z.object({ key: z.string().min(1).max(600), at: isoSchema }).strict();
export type NotifiedKey = z.infer<typeof notifiedKeySchema>;
/** `notified` 最多保留的筆數（180 天的清理之外的硬上限，留最新的）。 */
export const NOTIFIED_MAX = 20_000;
export const NOTIFIED_TTL_MS = 180 * 24 * 60 * 60 * 1000;

export const recentNotificationSchema = z
  .object({
    notificationId: z.string().min(1).max(64),
    ids: z.array(workIdSchema).max(100),
    couponKeys: z.array(z.string().min(1).max(300)).max(100).optional(),
    rules: z.array(z.enum(NOTICE_KINDS)).min(1).max(NOTICE_KINDS.length),
    text: z.string().max(2000),
    at: isoSchema,
  })
  .strict();
export type RecentNotification = z.infer<typeof recentNotificationSchema>;
export const RECENT_NOTIFICATIONS_MAX = 50;
