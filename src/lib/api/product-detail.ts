// §5.1 作品資料 API（product.json）：只讀合購活動（セット割）的內容，v0.42。
import { z } from 'zod';
import { isoToMs, parseJst } from '../dates';
import type { BulkbuyOffer } from '../models';
import { cleanText, intIn, optionalText, summarizeIssues } from '../schema';

/** 結束時間最多在多久之後；更久的當作資料有問題。 */
const MAX_END_MS = 400 * 24 * 3_600_000;

/** 活動名稱最多幾個字。 */
const TITLE_MAX_CHARS = 100;

/** 沒有活動時是 `false`／`null`／`0`，所以件數與折扣的 0 不能當成有效值。 */
const bulkbuySchema = z.object({
  workno: z.string().max(20),
  is_bulkbuy: z.literal(true),
  bulkbuy_key: optionalText(100),
  bulkbuy_per_items: intIn(2, 99),
  bulkbuy_discount_rate: intIn(1, 99),
  bulkbuy_start: z.string().max(40),
  bulkbuy_end: z.string().max(40),
  /** 只是標籤：形狀不對時當作沒有名稱，不影響數字（v0.44）。 */
  bulkbuy_title: z.string().max(2000).nullish().catch(null),
});

/** 代號提早放進商品資料、活動還沒開始時是這個樣子（v0.44）：件數是 0，名稱是 null，起訖時間已經有了。 */
const inactiveSchema = z.object({
  workno: z.string().max(20),
  is_bulkbuy: z.literal(false),
  bulkbuy_key: z.string().max(100),
  bulkbuy_start: z.string().max(40).nullish().catch(null),
  bulkbuy_end: z.string().max(40).nullish().catch(null),
  bulkbuy_discount_rate: intIn(1, 99).optional().catch(undefined),
});

export type ParseBulkbuyResult =
  | { ok: true; offer: BulkbuyOffer }
  /** DLsite 說這個活動現在沒有在進行。`startsAt`：讀得懂的開始時間；結束時間與折扣只供還沒開始時預告。 */
  | { ok: true; offer?: undefined; startsAt: string | null; endsAt?: string; discountRate?: number }
  /** `fields`：不符的欄位名稱（不含值，§3.3）。 */
  | { ok: false; reason: 'unparsable' | 'missing' | 'count' | 'workMismatch' | 'keyMismatch' | 'dates' | 'invalid'; fields?: string[] };

/**
 * 解析作品資料 API 的回應。`id` 是查的那一件，`key` 是要讀的活動代號。
 * 除了活動名稱，任何一項不符就整個當作讀不到，不回傳一部分的數字（§5.1）。
 */
export function parseBulkbuyResponse(text: string, id: string, key: string, nowMs: number): ParseBulkbuyResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'unparsable' };
  }
  if (!Array.isArray(raw)) return { ok: false, reason: 'unparsable' };
  if (raw.length === 0) return { ok: false, reason: 'missing' };
  if (raw.length !== 1) return { ok: false, reason: 'count' };
  const off = inactiveSchema.safeParse(raw[0]);
  if (off.success && off.data.workno === id && off.data.bulkbuy_key === key) {
    const start = parseJst(off.data.bulkbuy_start ?? '');
    if (start === null || isoToMs(start) > nowMs + MAX_END_MS) return { ok: true, startsAt: null };
    const end = parseJst(off.data.bulkbuy_end ?? '');
    const rate = off.data.bulkbuy_discount_rate;
    return {
      ok: true,
      startsAt: start,
      ...(end !== null && end > start && isoToMs(end) <= nowMs + MAX_END_MS ? { endsAt: end } : {}),
      ...(rate !== undefined ? { discountRate: rate } : {}),
    };
  }
  const r = bulkbuySchema.safeParse(raw[0]);
  if (!r.success) return { ok: false, reason: 'invalid', fields: summarizeIssues(r.error).map((i) => i.path) };
  const d = r.data;
  if (d.workno !== id) return { ok: false, reason: 'workMismatch' };
  if (d.bulkbuy_key !== key) return { ok: false, reason: 'keyMismatch' };
  const startsAt = parseJst(d.bulkbuy_start);
  const endsAt = parseJst(d.bulkbuy_end);
  if (startsAt === null || endsAt === null || startsAt >= endsAt || isoToMs(endsAt) > nowMs + MAX_END_MS)
    return { ok: false, reason: 'dates' };
  const title = cleanText(d.bulkbuy_title ?? '', TITLE_MAX_CHARS) || null;
  return { ok: true, offer: { minItems: d.bulkbuy_per_items, discountRate: d.bulkbuy_discount_rate, startsAt, endsAt, title } };
}
