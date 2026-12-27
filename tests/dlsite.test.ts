import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { intIn, optionalText, truncateChars } from '../src/lib/schema';
import { exchangeRateFrom, parseProductInfoResponse, toSnapshot, unavailableSnapshot } from '../src/lib/api/dlsite';

const FIXTURE = readFileSync(resolve(import.meta.dirname, 'fixtures/product-info-RJ01014447-RJ99999999.json'), 'utf8');
const realEntry = (JSON.parse(FIXTURE) as Record<string, unknown>)['RJ01014447'];

describe('intIn', () => {
  const s = intIn(0, 100);
  it.each([
    [0, 0],
    [100, 100],
    ['30', 30],
    ['000000030', 30],
  ])('accepts %j', (v, out) => {
    expect(s.parse(v)).toBe(out);
  });
  it.each([
    -1,
    101,
    1.5,
    '101',
    '-1',
    '1.5',
    '1e2',
    ' 30',
    '30 ',
    '',
    '0x10',
    '1234567890', // 10 碼：字串分支限 9 碼
    '9'.repeat(400), // 不能變成 Infinity
    null,
    undefined,
    true,
    false,
    [],
    {},
    NaN,
    Infinity,
  ])('rejects %j', (v) => {
    expect(s.safeParse(v).success).toBe(false);
  });
  it('allows the full 1,000,000 price range', () => {
    expect(intIn(0, 1_000_000).parse('1000000')).toBe(1_000_000);
    expect(intIn(0, 1_000_000).safeParse(1_000_001).success).toBe(false);
  });
});

describe('optionalText', () => {
  it('turns empty / blank / null / missing into undefined', () => {
    const s = optionalText(10);
    for (const v of ['', '   ', '　', null, undefined]) expect(s.parse(v)).toBeUndefined();
    expect(s.parse(' t825ai ')).toBe('t825ai');
    expect(s.safeParse('x'.repeat(11)).success).toBe(false);
    expect(s.safeParse(1).success).toBe(false);
  });
});

describe('truncateChars', () => {
  it('does not split surrogate pairs', () => {
    expect(truncateChars('😀😀😀', 2)).toBe('😀😀');
    expect(truncateChars('abc', 5)).toBe('abc');
  });
});

describe('parseProductInfoResponse', () => {
  it('parses the real response (2026-11-23)', () => {
    const r = parseProductInfoResponse(FIXTURE, ['RJ01014447', 'RJ99999999']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.invalid).toEqual([]);
    expect(r.missing).toEqual([]);
    const a = r.found.get('RJ01014447')!;
    expect(a.imageUrl).toBe('https://img.dlsite.jp/modpub/images2/work/doujin/RJ01015000/RJ01014447_img_main.jpg');
    expect(a.siteId).toBe('home');
    expect(a.entry).toMatchObject({
      price: 1386,
      official_price: 1980,
      discount_rate: 30,
      is_discount: true,
      discount_end_date: '11/26 13:59',
      campaign_id: 't825ai',
      default_point_rate: 6,
      work_type: 'SOU',
      is_noreduction: false,
    });
    // 沒有打折的作品：discount_rate、campaign_id、discount_end_date 不出現；圖片不是 img.dlsite.jp → 空字串
    const b = r.found.get('RJ99999999')!;
    expect(b.imageUrl).toBe('');
    expect(b.entry.campaign_id).toBeUndefined();
    expect(b.entry.discount_end_date).toBeUndefined();
    expect(b.entry.discount_rate).toBeUndefined();
  });

  it('only keeps requested, valid ids', () => {
    const r = parseProductInfoResponse(FIXTURE, ['RJ01014447']);
    expect(r.ok && [...r.found.keys()]).toEqual(['RJ01014447']);
  });

  it('treats [] as "none of the ids exist" (measured 2026-11-23)', () => {
    const r = parseProductInfoResponse('[]', ['RJ00000001']);
    expect(r).toEqual({ ok: true, found: new Map(), missing: ['RJ00000001'], invalid: [] });
  });

  it('reports ids missing from the response', () => {
    const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: realEntry }), ['RJ01014447', 'RJ00000001']);
    expect(r.ok && r.missing).toEqual(['RJ00000001']);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('ignores the %s key without touching prototypes', (key) => {
    const text = `{"${key}":{"polluted":true,"price":1},"RJ01014447":${JSON.stringify(realEntry)}}`;
    const r = parseProductInfoResponse(text, ['RJ01014447', key]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...r.found.keys()]).toEqual(['RJ01014447']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(r.found.has(key)).toBe(false);
  });

  it('isolates one bad entry from the rest', () => {
    const bad = { ...(realEntry as object), price: '¥1,386' };
    const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: realEntry, RJ123456: bad }), ['RJ01014447', 'RJ123456']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...r.found.keys()]).toEqual(['RJ01014447']);
    expect(r.invalid).toEqual([{ id: 'RJ123456', path: 'price', code: expect.any(String) }]);
    expect(r.missing).toEqual([]);
    // 錯誤不含原始值（§3.3）
    expect(JSON.stringify(r.invalid)).not.toContain('1,386');
  });

  it('rejects non-object roots', () => {
    expect(parseProductInfoResponse('<!DOCTYPE html>', ['RJ01014447'])).toEqual({ ok: false, reason: 'unparsable' });
    expect(parseProductInfoResponse('null', ['RJ01014447'])).toEqual({ ok: false, reason: 'notObject' });
    expect(parseProductInfoResponse('"x"', ['RJ01014447'])).toEqual({ ok: false, reason: 'notObject' });
    expect(parseProductInfoResponse('[1]', ['RJ01014447'])).toEqual({ ok: false, reason: 'notObject' });
  });

  it('truncates long titles to 300 characters', () => {
    const e = { ...(realEntry as object), work_name: '😀'.repeat(400) };
    const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: e }), ['RJ01014447']);
    expect(r.ok && Array.from(r.found.get('RJ01014447')!.title).length).toBe(300);
  });

  it('rejects empty-string campaign ids as undefined, not ""', () => {
    const e = { ...(realEntry as object), campaign_id: '  ', discount_end_date: '' };
    const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: e }), ['RJ01014447']);
    expect(r.ok && r.found.get('RJ01014447')!.entry.campaign_id).toBeUndefined();
    expect(r.ok && r.found.get('RJ01014447')!.entry.discount_end_date).toBeUndefined();
  });
});

describe('exchangeRateFrom (F11)', () => {
  const AT = '2026-12-26T00:00:00.000Z';
  const rateOf = (...currency: unknown[]) => {
    const ids = currency.map((_, i) => `RJ0101444${i}`);
    const body = Object.fromEntries(ids.map((id, i) => [id, { ...(realEntry as object), currency_price: currency[i] }]));
    const r = parseProductInfoResponse(JSON.stringify(body), ids);
    if (!r.ok) throw new Error(r.reason);
    // 幣別資料有問題時，這一筆的其他欄位照用
    expect(r.invalid).toEqual([]);
    expect(r.found.size).toBe(ids.length);
    return exchangeRateFrom(r.found.values(), AT);
  };

  it('derives TWD per JPY from the real response; every work gives the same rate', () => {
    const r = parseProductInfoResponse(FIXTURE, ['RJ01014447', 'RJ99999999']);
    if (!r.ok) throw new Error(r.reason);
    const rate = exchangeRateFrom(r.found.values(), AT)!;
    expect(rate.at).toBe(AT);
    expect(rate.twdPerJpy).toBeCloseTo(0.207525, 6);
    for (const info of r.found.values()) expect(exchangeRateFrom([info], AT)!.twdPerJpy).toBeCloseTo(rate.twdPerJpy, 10);
  });

  it('uses the most expensive work and skips free or unusable ones', () => {
    expect(rateOf({ JPY: 0, TWD: 0 }, { JPY: 110, TWD: 23 }, { JPY: 2000, TWD: 400 }, null)?.twdPerJpy).toBe(0.2);
  });

  it.each([
    [null],
    [undefined],
    ['288'],
    [{}],
    [[1386, 288]],
    [{ JPY: 1386 }],
    [{ JPY: 1386, TWD: '288' }],
    [{ JPY: 1386, TWD: null }],
    [{ JPY: 1386, TWD: -288 }],
    [{ JPY: 0, TWD: 288 }],
    [{ JPY: 1386, TWD: 0 }],
    [{ JPY: 1386, TWD: 1386.1 }],
    [{ JPY: 1386, TWD: 69 }],
  ])('%j gives no rate', (currency) => {
    expect(rateOf(currency)).toBeUndefined();
  });

  it('one work with a broken amount does not hide the others, however expensive it is (v0.36)', () => {
    expect(rateOf({ JPY: 1000, TWD: 200 }, { JPY: 2000, TWD: 0 })?.twdPerJpy).toBe(0.2);
    expect(rateOf({ JPY: 5000, TWD: 9999 }, { JPY: 1000, TWD: 200 })?.twdPerJpy).toBe(0.2);
  });

  it('the same rate derived from different prices is the same number (v0.36)', () => {
    // 除法的最後一位會不同；數值一變，開著的走勢圖就會重建
    const rates = Array.from({ length: 300 }, (_, i) => (i + 1) * 11).map((yen) => rateOf({ JPY: yen, TWD: yen * 0.20374898125509372 })!);
    expect(new Set(rates.map((r) => r.twdPerJpy)).size).toBe(1);
  });

  it('no works → no rate', () => {
    expect(exchangeRateFrom([], AT)).toBeUndefined();
  });
});

describe('release date (regist_date, v0.37)', () => {
  const CHECKED = '2026-12-27T00:00:00.000Z';
  const snapOf = (regist_date: unknown, prev?: Parameters<typeof toSnapshot>[1]) => {
    const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: { ...(realEntry as object), regist_date } }), ['RJ01014447']);
    if (!r.ok) throw new Error('parse');
    return toSnapshot(r.found.get('RJ01014447')!, prev, CHECKED)!;
  };
  it('is Japan time', () => expect(snapOf('2023-01-16 00:00:00').releasedAt).toBe('2023-01-15T15:00:00.000Z'));
  it.each([null, undefined, '', '2023-02-30 00:00:00', '2023/01/16', 20230116, 'x'.repeat(100)])(
    '%j is ignored without losing the work',
    (v) => {
      expect(snapOf(v)).not.toHaveProperty('releasedAt');
      expect(snapOf(v).price).toBeGreaterThan(0);
    },
  );
  it('keeps the known date when a later reply has none', () => {
    expect(snapOf(null, snapOf('2023-01-16 00:00:00')).releasedAt).toBe('2023-01-15T15:00:00.000Z');
  });
});

describe('toSnapshot', () => {
  const parsed = parseProductInfoResponse(FIXTURE, ['RJ01014447', 'RJ99999999']);
  if (!parsed.ok) throw new Error('fixture');
  const info = parsed.found.get('RJ01014447')!;

  it('builds a snapshot with the year resolved (§5.5)', () => {
    const s = toSnapshot(info, undefined, '2026-11-23T06:00:00.000Z')!;
    expect(s).toEqual({
      id: 'RJ01014447',
      available: true,
      price: 1386,
      officialPrice: 1980,
      isDiscount: true,
      discountRate: 30,
      discountEnd: '2026-11-26T04:59:00.000Z',
      campaignId: 't825ai',
      bulkbuyKey: 'set20261120anniv65',
      pointRate: 6,
      couponFacts: { siteId: 'home', workType: 'SOU', customGenres: expect.any(Array), noReduction: false },
      releasedAt: '2023-01-15T15:00:00.000Z',
      checkedAt: '2026-11-23T06:00:00.000Z',
    });
  });

  it.each([[null], [undefined], [''], [123], [{ a: 1 }], ['x'.repeat(101)]])(
    'an unusable bulkbuy_key (%j) is ignored, not an error',
    (key) => {
      const r = parseProductInfoResponse(JSON.stringify({ RJ01014447: { ...(realEntry as object), bulkbuy_key: key } }), ['RJ01014447']);
      if (!r.ok) throw new Error(r.reason);
      expect(r.invalid).toEqual([]);
      expect(toSnapshot(r.found.get('RJ01014447')!, undefined, '2026-11-23T06:00:00.000Z')).not.toHaveProperty('bulkbuyKey');
    },
  );

  it('sold out keeps previous prices; without previous data writes nothing (§5.3)', () => {
    const soldOut = { ...info, entry: { ...info.entry, is_sold_out: true, price: 1 } };
    expect(toSnapshot(soldOut, undefined, '2026-11-23T06:00:00.000Z')).toBeUndefined();
    const prev = toSnapshot(info, undefined, '2026-11-23T06:00:00.000Z')!;
    const s = toSnapshot(soldOut, prev, '2026-11-23T12:00:00.000Z')!;
    expect(s.available).toBe(false);
    expect(s.price).toBe(1386);
    expect(s.checkedAt).toBe('2026-11-23T12:00:00.000Z');
    expect(unavailableSnapshot(undefined, '2026-11-23T12:00:00.000Z')).toBeUndefined();
  });
});
