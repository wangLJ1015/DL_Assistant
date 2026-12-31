// §5.4 優惠券 API 回應的解析。fixture 是依規格的欄位表寫的假資料，不是真的帳號回應。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CSS_FETCH_RE } from '../scripts/manifest-policy';
import { couponInputSchema, type CouponInput } from '../src/lib/models';
import { parseCouponList } from '../src/lib/coupons/parse';
import { __regexForTest, detectAppliesToDiscounted } from '../src/lib/schema';
import { couponSyncResultSchema } from '../src/lib/messages';

const FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures/coupon-list.json'), 'utf8');
const RAW = JSON.parse(FIXTURE) as Record<string, unknown>[];
/** Node 沒有 DOMParser；htmlToText 由 text.test.ts（linkedom）與 verify:m7（Chrome）測。 */
const toText = (html: string, max: number) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const parse = (v: unknown) => parseCouponList(typeof v === 'string' ? v : JSON.stringify(v), toText);
function parseOk(v: unknown) {
  const r = parse(v);
  if (r.status !== 'ok') throw new Error(r.status);
  return { ...r, coupons: r.coupons as CouponInput[] };
}
/** 以第 `base` 張券為底，改幾個欄位。 */
const one = (over: Record<string, unknown>, base = 0) => parseOk([{ ...RAW[base], ...over }]);
const cond = (over: Record<string, unknown>, base = 0) => one({ conditions: { ...(RAW[base]!.conditions as object), ...over } }, base);

describe('parseCouponList', () => {
  it('converts the documented fields (§5.3, §5.4)', () => {
    const { coupons, total, invalid } = parseOk(RAW);
    expect({ total, invalid }).toEqual({ total: 3, invalid: [] });
    expect(coupons[0]).toMatchObject({
      id: 'dojin_30peroff_20261116',
      kind: 'rate',
      value: 30,
      multiUse: true,
      eligibility: { type: 'custom_genre', genres: ['20261116coupon30'] },
      maxItemPrice: 2749,
      minSpend: 0,
      minItems: 1,
      appliesToDiscounted: true,
      expiresAt: '2026-11-28T14:59:59.000Z',
      plannerUsable: true,
    });
    expect(coupons[1]).toMatchObject({ eligibility: { type: 'site_ids' }, minItems: 3, appliesToDiscounted: null, plannerUsable: true });
    expect(coupons[1]).not.toHaveProperty('maxItemPrice'); // null 是「沒有上限」，不是 0
    // 定額券：price_sum 是陣列；limit_date 比 end_date 早（§5.5）
    expect(coupons[2]).toMatchObject({
      kind: 'price',
      value: 400,
      multiUse: false,
      affectsPayment: true,
      minSpend: 1200,
      eligibility: { type: 'payment', siteIds: ['home', 'maniax', 'books', 'girls'] },
      expiresAt: '2026-12-02T15:58:36.000Z',
      plannerUsable: true,
    });
  });

  it('every parsed coupon passes the background schema and the message schema', () => {
    const r = parse(RAW);
    expect(couponSyncResultSchema.safeParse(r).success).toBe(true);
    for (const c of parseOk(RAW).coupons) expect(couponInputSchema.safeParse(c).success).toBe(true);
  });

  it('never carries encrypted_code or unknown fields', () => {
    const r = one({ encrypted_code: 'SECRET-CODE', member_id: 'SECRET-MEMBER' });
    expect(r.coupons).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });

  it('reports only the index, path and code of an invalid coupon, never its values (§3.3)', () => {
    const r = parseOk([{ ...RAW[0], limit_date: 'SECRET-VALUE' }, RAW[1]]);
    expect(r.coupons).toHaveLength(1);
    expect(r.invalid).toEqual([{ index: 0, path: 'limit_date', code: expect.any(String) }]);
    expect(JSON.stringify(r.invalid)).not.toContain('SECRET');
  });

  it.each<[string, Record<string, unknown>]>([
    ['limit_date in milliseconds', { limit_date: 1796227116000 }],
    ['a date that does not exist', { end_date: '2026-02-30 00:00:00' }],
    ['no expiry at all', { end_date: null, limit_date: null }],
    ['rate over 100', { discount: '101' }],
    ['rate 0', { discount: '0' }],
    ['a non-numeric discount', { discount: '1e2' }],
    ['is_multiple_use missing', { is_multiple_use: undefined }],
    ['a coupon id with quotes', { coupon_id: 'a"b' }],
  ])('fails only that coupon: %s', (_, over) => {
    const r = parseOk([{ ...RAW[0], ...over }, RAW[1]]);
    expect(r.coupons.map((c) => c.id)).toEqual(['site_15peroff_3items']);
    expect(r.invalid).toHaveLength(1);
    expect(r.total).toBe(2);
  });

  it.each([null, 1, 'x', []])('a non-object entry (%j) is invalid, not a crash', (entry) => {
    expect(parseOk([entry, RAW[1]])).toMatchObject({ total: 2, invalid: [{ index: 0 }] });
  });

  it.each<[unknown, number | null]>([
    [null, 0],
    [undefined, 0],
    [0, 0],
    ['1200', 1200],
    [[], 0],
    [[1200], 1200],
    [['1200'], 1200],
    [[1200, 2000], null],
    ['abc', null],
    [-1, null],
  ])('price_sum %j → %j', (price_sum, want) => {
    const c = cond({ price_sum }).coupons[0]!;
    if (want === null) expect(c).toMatchObject({ plannerUsable: false, unusableReason: '條件無法解析' });
    else expect(c).toMatchObject({ minSpend: want, plannerUsable: true });
  });

  it('keeps coupons it cannot plan with, and says why', () => {
    const why = (r: ReturnType<typeof one>) => [r.coupons[0]!.plannerUsable, r.coupons[0]!.unusableReason];
    expect(why(one({ discount_type: 'point' }))).toEqual([false, '不認得的折扣方式']);
    expect(why(one({ condition_type: 'brand' }))).toEqual([false, '不認得的適用條件']);
    expect(why(cond({ custom_genre: null }))).toEqual([false, '適用範圍無法解析']);
    expect(why(cond({ maximum_applicable_price: 'x' }))).toEqual([false, '條件無法解析']);
    expect(why(cond({ post_condition: { count: 'x' } }))).toEqual([false, '條件無法解析']);
    expect(why(one({ limited_usage_limit: 3 }))).toEqual([false, '使用次數無法解析']);
    // 整筆折抵的折扣率券（§10.2 k）、樓層的形狀看不懂
    expect(why(one({ discount_type: 'rate', discount: '10' }, 2))).toEqual([false, '整筆折抵的折扣率券，計算方式待確認']);
    expect(why(one({ distribute_targets: [{ name: 'x' }] }, 2))).toEqual([false, '適用範圍無法解析']);
    expect(why(one({ conditions: [] }))).toEqual([false, '適用範圍無法解析']);
    for (const r of [one({ discount_type: 'point' }), one({ distribute_targets: 1 }, 2)])
      expect(couponInputSchema.safeParse(r.coupons[0]).success).toBe(true);
  });

  it.each<[string, Record<string, unknown>, string | undefined]>([
    ['condition_info false', { condition_info: false }, undefined],
    ['condition_info []', { condition_info: [] }, undefined],
    ['condition_info null', { condition_info: null }, undefined],
    ['conditions as a string', { conditions: 'x' }, '適用範圍無法解析'],
    ['conditions as a non-empty array', { conditions: [1] }, '適用範圍無法解析'],
    ['condition_type null', { condition_type: null }, '不認得的適用條件'],
    ['condition_type missing', { condition_type: undefined }, '不認得的適用條件'],
    ['discount_type null', { discount_type: null }, '不認得的折扣方式'],
    ['discount_type missing', { discount_type: undefined }, '不認得的折扣方式'],
  ])('an unexpected shape never drops the whole coupon: %s (§5.4)', (_, over, reason) => {
    const r = one(over);
    expect(r.invalid).toEqual([]);
    expect(r.coupons[0]).toMatchObject({ plannerUsable: reason === undefined });
    expect(r.coupons[0]!.unusableReason).toBe(reason);
    expect(couponInputSchema.safeParse(r.coupons[0]).success).toBe(true);
  });

  it('a payment coupon with unreadable conditions is not treated as having no conditions', () => {
    // 樓層讀最外層的 distribute_targets，和 conditions 無關；門檻看不懂就不能試算
    expect(one({ conditions: 'x' }, 2).coupons[0]).toMatchObject({ plannerUsable: false, unusableReason: '條件無法解析' });
    expect(one({ conditions: null }, 2).coupons[0]).toMatchObject({ plannerUsable: true, minSpend: 0 });
  });

  it('usage is kept only when both numbers are known (§10.2 i)', () => {
    expect(one({ limited_usage_count: 1, limited_usage_limit: '3' }).coupons[0]!.usage).toEqual({ count: 1, limit: 3 });
    expect(one({}).coupons[0]).not.toHaveProperty('usage');
  });

  it('judges the outer shape (§5.4)', () => {
    expect(parse('<!doctype html><title>login</title>')).toEqual({ status: 'unparsable' });
    expect(parse('')).toEqual({ status: 'unparsable' });
    expect(parse({ error: 'x' })).toEqual({ status: 'failed' });
    expect(parse('null')).toEqual({ status: 'failed' });
    expect(parse([])).toEqual({ status: 'ok', coupons: [], total: 0, invalid: [] });
    expect(parse(Array.from({ length: 10_001 }, () => 0))).toEqual({ status: 'failed' });
  });

  it('coupons over the limit are counted as unparsed, not dropped silently', () => {
    const r = parseOk(Array.from({ length: 502 }, (_, i) => ({ ...RAW[1], coupon_id: `c${i}` })));
    expect(r.coupons).toHaveLength(500);
    expect(r.invalid).toHaveLength(2);
    expect(couponSyncResultSchema.safeParse(r).success).toBe(true);
  });

  it('is not affected by __proto__ keys', () => {
    const r = parse(`[{"__proto__":{"coupon_id":"x"},"constructor":1,"prototype":2}]`);
    expect(r).toMatchObject({ status: 'ok', coupons: [], invalid: [{ index: 0 }] });
    expect(({} as Record<string, unknown>).coupon_id).toBeUndefined();
  });
});

describe('detectAppliesToDiscounted (§5.3)', () => {
  it.each<[string, string, boolean | null]>([
    ['割引中の作品にも適用出来ます', '', true],
    ['割引中の作品にも適用できます', '', true],
    ['割引中の 作品にも　適用出来ます', '', true],
    ['', '【割引併用可】30%OFF', true],
    ['割引中の作品にも適用出来ます。※一部対象外の作品があります', '', true],
    ['割引中の作品にも適用出来ません', '', false],
    ['割引中の作品には適用できません', '', false],
    ['割引中の作品は対象外です', '', false],
    ['割引中の作品は併用不可', '【割引併用可】', false],
    ['割引対象作品を3本以上ご購入の場合', '', null],
    ['', '', null],
    // 中文介面的券文（v0.40）。前三句是使用者帳號裡的券的原文（2026-12-31）
    [
      '購買1部作品即可使用本優惠券。 每次購買均可享有15％OFF的優惠。 本優惠券也可用於正在打折的作品。 不適用於全年齡PC軟體專區的作品。 本優惠券適用於同人專區（全年齡、男性向、乙女向/TL、BL、手機遊戲、AI生成）內含稅價格2,749日圓以內的作品。',
      '對象作品15%OFF優惠券【可用於最高2,749日圓的同人作品】',
      true,
    ],
    ['每次購買均可享有18%OFF的優惠。 本優惠券還可用於打折中的作品。 請注意，本優惠券無法用於部分週刊連載作品。', '', true],
    [
      '本優惠券是可用於翻譯作品的30%OFF優惠券。 購買3部作品即可使用本優惠券。 請注意，無法用於日文版原作。 部分作品不適用本優惠券。',
      '',
      null,
    ],
    ['本优惠券还可用于打折中的作品。', '', true],
    ['適用於特價中的作品', '', true],
    ['本優惠券也可用於正在打折的作品 不適用於全年齡PC軟體專區的作品', '', true],
    ['本優惠券可用於打折中的作品。部分打折中的作品不適用。', '', true],
    ['本優惠券不可用於打折中的作品。', '', false],
    ['無法用於正在打折的作品', '', false],
    ['不適用於折扣中的作品', '', false],
    ['本優惠券無法適用於特價作品', '', false],
    ['本优惠券不能用于打折中的作品', '', false],
    ['打折中的作品無法使用', '', false],
    ['打折中的作品除外', '', false],
    ['本優惠券可用於打折中的作品以外的作品', '', null],
    ['本優惠券可用於所有作品', '', null],
  ])('%s / %s → %s', (text, name, want) => {
    expect(detectAppliesToDiscounted(text, name)).toBe(want);
  });

  it('the regexes finish quickly on 100,000 hostile characters (§3.2.6)', () => {
    for (const re of Object.values(__regexForTest)) {
      for (const unit of [
        '割引中の作品',
        '割引中の作品には',
        '割',
        '適用出来',
        '不可以使用於正在打折中的',
        '打折中的作品',
        '適用於',
        '不',
        '打折',
      ]) {
        const s = unit.repeat(Math.ceil(100_000 / unit.length));
        const t = performance.now();
        re.test(s);
        expect(performance.now() - t).toBeLessThan(50);
      }
    }
  });
});

describe('content script bundle scan: CSS_FETCH_RE (§3.2.5)', () => {
  it.each([
    'url(x)',
    'a{background:url(//x/y)}',
    'URL ("x")',
    '`url(${e})`',
    'url(e)',
    'url(e);{',
    'url("e"){',
    'url(a.b){',
    '@import "x"',
    'image-set(x)',
  ])('flags %s', (s) => expect(CSS_FETCH_RE.test(s)).toBe(true));
  it.each(['new URL(e)', 'url(e){return 1}', 'base64url(e){return 1}', 'buildThing(e)'])('ignores %s', (s) =>
    expect(CSS_FETCH_RE.test(s)).toBe(false),
  );
});
