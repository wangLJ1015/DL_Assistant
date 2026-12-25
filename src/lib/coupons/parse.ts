// §5.4 優惠券 API 回應的解析（content script 使用）。逐筆驗證：一張解析失敗只影響那一張。
// 看得懂但不能確定怎麼算的券照樣保留供顯示，標成 plannerUsable: false 並寫明原因（§3.2.3）。
// 原始回應只存在於這裡的區域變數：不 log、不存、不放進錯誤訊息（§3.3）；encrypted_code 不在 schema 裡。
import { z } from 'zod';
import { isoToMs, parseJst, unixSecondsToIso } from '../dates';
import type { CouponSyncResult } from '../messages';
import type { CouponInput } from '../models';
import { intIn, MAX_COUPONS, optionalText, summarizeIssues, truncateChars, unixSecondsSchema } from '../schema';
import { htmlToText, normalizeSpaces } from '../text';

/** 最外層陣列的筆數上限；超過就當作 API 改版。 */
const MAX_ENTRIES = 10_000;
const CONDITION_TEXT_MAX = 2000;

const tag = z.string().min(1).max(100);

/** 型別另外判斷的欄位。zod 4 的 z.unknown() 會要求鍵存在，少一個欄位就讓整張券失敗，所以要 optional()。 */
const anything = z.unknown().optional();

/** 樓層旗標只用於顯示，型別不固定時當作 false，不讓整張券失敗。 */
const flag = anything.transform((v) => v === true || v === 1 || v === '1');

/** 各條件先不驗證型別：某一個條件看不懂時，這張券仍保留供顯示（plannerUsable: false）。 */
const conditionsSchema = z.object({
  custom_genre: anything,
  site_ids: anything,
  maximum_applicable_price: anything,
  price_sum: anything,
  post_condition: anything,
});
type RawConditions = Partial<z.infer<typeof conditionsSchema>>;

/** 種類的代號：不存在或型別不對時當作不認得的種類，不讓整張券失敗。 */
const typeName = anything.transform((v) => (typeof v === 'string' && v.length <= 50 ? v : ''));

const rawCouponSchema = z.object({
  // 引號、反斜線、控制字元會讓 JSON.stringify 組出的 key 變長或難以比對，正常的編號不會有
  coupon_id: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^"\\\p{Cc}]+$/u),
  coupon_name: z.string(),
  discount_type: typeName,
  discount: anything,
  is_multiple_use: z.boolean(),
  is_affect_to_payment: flag,
  limited_usage_count: anything,
  limited_usage_limit: anything,
  condition_type: typeName,
  conditions: anything,
  // 只用於顯示與判斷 appliesToDiscounted（看不出來是 null）；不是字串時當作沒有說明文字
  condition_info: anything.transform((v) => (typeof v === 'string' ? v : '')),
  distribute_targets: anything,
  start_date: z.string().max(30),
  end_date: optionalText(30),
  limit_date: unixSecondsSchema.nullish(),
  is_doujin_coupon: flag,
  is_books_coupon: flag,
  is_pc_coupon: flag,
  is_app_coupon: flag,
  is_ai_coupon: flag,
  is_adult_coupon: flag,
  is_female_coupon: flag,
});
type RawCoupon = z.infer<typeof rawCouponSchema>;

const tagsSchema = z.array(tag).min(1).max(500);
const yenSchema = intIn(0, 1_000_000);
const maxPriceSchema = yenSchema.nullish();
/** `null`、數字、`[]`、`[數字]`；`null` 與 `[]` 是 0。 */
const priceSumSchema = z
  .union([yenSchema, z.array(yenSchema).max(1)])
  .nullish()
  .transform((v) => (Array.isArray(v) ? (v[0] ?? 0) : (v ?? 0)));
const postConditionSchema = z.union([z.object({ count: intIn(0, 1000).nullish() }), z.array(z.unknown()).max(0)]).nullish();
const usageSchema = intIn(0, 1_000_000).nullish();

const DISCOUNT_SCHEMAS = { rate: intIn(1, 100), price: intIn(1, 100_000) } as const;

export const __regexForTest = {
  /** §5.3 appliesToDiscounted 第 1 步。字串先去掉所有空白。 */
  DISCOUNTED_NG: /割引中の作品(?:には|に|は)?.{0,3}(?:適用出来ません|適用できません|対象外|併用不可)/,
  DISCOUNTED_OK: /割引中の作品にも適用(?:出来|でき)ます/,
};

/** 打折中的作品能不能用這張券（§5.3）：先判否定，再判肯定，其他是 null（未知）。 */
export function detectAppliesToDiscounted(conditionText: string, name: string): boolean | null {
  const text = conditionText.replace(/\s+/g, '');
  if (__regexForTest.DISCOUNTED_NG.test(text)) return false;
  if (__regexForTest.DISCOUNTED_OK.test(text) || name.replace(/\s+/g, '').includes('【割引併用可】')) return true;
  return null;
}

function parseEligibility(raw: RawCoupon, conditions: RawConditions): CouponInput['eligibility'] {
  if (raw.condition_type === 'custom_genre') {
    const r = tagsSchema.safeParse(conditions.custom_genre);
    if (r.success) return { type: 'custom_genre', genres: r.data };
  } else if (raw.condition_type === 'site_ids') {
    const r = tagsSchema.safeParse(conditions.site_ids);
    if (r.success) return { type: 'site_ids', siteIds: r.data };
  } else if (raw.condition_type === 'payment') {
    const r = tagsSchema.safeParse(raw.distribute_targets);
    if (r.success) return { type: 'payment', siteIds: r.data };
  }
  return { type: 'unknown' };
}

/** 沒有條件：null、不存在、[]（PHP 的空物件會輸出成 []）。其他不是物件的形狀回傳 null（看不懂）。 */
function parseConditions(raw: unknown): RawConditions | null {
  if (raw == null || (Array.isArray(raw) && raw.length === 0)) return {};
  const r = conditionsSchema.safeParse(raw);
  return r.success ? r.data : null;
}

type Parsed = { ok: true; coupon: CouponInput } | { ok: false; path: string; code: string };

function toCoupon(raw: RawCoupon, toText: typeof htmlToText): Parsed {
  const startsAt = parseJst(raw.start_date);
  if (startsAt === null) return { ok: false, path: 'start_date', code: 'invalid_date' };
  let endsAt: string | undefined;
  if (raw.end_date !== undefined) {
    const iso = parseJst(raw.end_date);
    if (iso === null) return { ok: false, path: 'end_date', code: 'invalid_date' };
    endsAt = iso;
  }
  const limitAt = raw.limit_date == null ? undefined : unixSecondsToIso(raw.limit_date);
  // §5.5：expiresAt = min(limit_date, end_date)；兩者都沒有就當作這張券解析失敗
  const expiresAt = endsAt && limitAt ? (isoToMs(limitAt) < isoToMs(endsAt) ? limitAt : endsAt) : (limitAt ?? endsAt);
  if (expiresAt === undefined) return { ok: false, path: 'limit_date', code: 'missing' };

  // 第一個不能試算的原因（顯示給使用者看）
  let unusableReason: string | undefined;
  const unusable = (reason: string) => void (unusableReason ??= reason);

  let kind: CouponInput['kind'] = 'unknown';
  let value = 0;
  if (raw.discount_type === 'rate' || raw.discount_type === 'price') {
    const r = DISCOUNT_SCHEMAS[raw.discount_type].safeParse(raw.discount);
    if (!r.success) return { ok: false, path: 'discount', code: r.error.issues[0]?.code ?? 'invalid' };
    kind = raw.discount_type;
    value = r.data;
  } else unusable('不認得的折扣方式');

  const parsedConditions = parseConditions(raw.conditions);
  const conditions = parsedConditions ?? {};
  const eligibility = parseEligibility(raw, conditions);
  if (eligibility.type === 'unknown')
    unusable(['custom_genre', 'site_ids', 'payment'].includes(raw.condition_type) ? '適用範圍無法解析' : '不認得的適用條件');
  if (eligibility.type === 'payment' && kind === 'rate') unusable('整筆折抵的折扣率券，計算方式待確認');

  const maxItemPrice = maxPriceSchema.safeParse(conditions.maximum_applicable_price);
  const minSpend = priceSumSchema.safeParse(conditions.price_sum);
  const post = postConditionSchema.safeParse(conditions.post_condition);
  if (!parsedConditions || !maxItemPrice.success || !minSpend.success || !post.success) unusable('條件無法解析');
  const count = usageSchema.safeParse(raw.limited_usage_count);
  const limit = usageSchema.safeParse(raw.limited_usage_limit);
  // 有次數上限、卻不知道用了幾次：不能當成沒有限制的券
  if (!count.success || !limit.success || (limit.data != null && count.data == null)) unusable('使用次數無法解析');

  const conditionText = raw.condition_info === '' ? '' : toText(raw.condition_info, CONDITION_TEXT_MAX);
  const name = truncateChars(normalizeSpaces(raw.coupon_name), 300) || raw.coupon_id;
  const coupon: CouponInput = {
    id: raw.coupon_id,
    name,
    kind,
    value,
    multiUse: raw.is_multiple_use,
    eligibility,
    affectsPayment: raw.is_affect_to_payment,
    minSpend: minSpend.success ? minSpend.data : 0,
    minItems: post.success && post.data && !Array.isArray(post.data) ? Math.max(1, post.data.count ?? 1) : 1,
    appliesToDiscounted: detectAppliesToDiscounted(conditionText, name),
    floors: {
      doujin: raw.is_doujin_coupon,
      books: raw.is_books_coupon,
      pc: raw.is_pc_coupon,
      app: raw.is_app_coupon,
      ai: raw.is_ai_coupon,
      female: raw.is_female_coupon,
      adult: raw.is_adult_coupon,
    },
    startsAt,
    expiresAt,
    conditionText,
    plannerUsable: unusableReason === undefined,
  };
  if (maxItemPrice.success && maxItemPrice.data != null) coupon.maxItemPrice = maxItemPrice.data;
  if (count.success && limit.success && count.data != null && limit.data != null) coupon.usage = { count: count.data, limit: limit.data };
  if (unusableReason !== undefined) coupon.unusableReason = unusableReason;
  return { ok: true, coupon };
}

/**
 * 解析整份回應（§5.4「判斷同步結果」）。只回報「第幾張、哪個欄位、哪種錯誤」，不含任何原始值。
 * `toText`：測試用（Node 沒有 DOMParser）。
 */
export function parseCouponList(text: string, toText: typeof htmlToText = htmlToText): CouponSyncResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { status: 'unparsable' };
  }
  if (!Array.isArray(json) || json.length > MAX_ENTRIES) return { status: 'failed' };
  const coupons: CouponInput[] = [];
  const invalid: { index: number; path: string; code: string }[] = [];
  json.forEach((entry: unknown, index) => {
    // 超過上限的算成無法解析：計入張數，不會默默少掉
    if (coupons.length >= MAX_COUPONS) return void invalid.push({ index, path: '', code: 'too_many' });
    const r = rawCouponSchema.safeParse(entry);
    const parsed: Parsed = r.success
      ? toCoupon(r.data, toText)
      : { ok: false, ...(summarizeIssues(r.error)[0] ?? { path: '', code: 'invalid' }) };
    if (parsed.ok) coupons.push(parsed.coupon);
    else invalid.push({ index, path: parsed.path.slice(0, 200), code: parsed.code.slice(0, 50) });
  });
  return { status: 'ok', coupons, total: json.length, invalid };
}
