// §5.1 作品資料 API：合購活動的內容（v0.42）。fixture 是 2026-12-31 的真實回應，只留用得到的欄位。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBulkbuyResponse } from '../src/lib/api/product-detail';

const read = (name: string) => readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8');
const BULKBUY = read('product-detail-RJ433581.json');
const NONE = read('product-detail-RJ01014447.json');
const ID = 'RJ433581';
const KEY = 'set20261225winter';
const NOW = Date.parse('2026-12-31T12:00:00.000Z');

const entry = (JSON.parse(BULKBUY) as Record<string, unknown>[])[0]!;
const parse = (over: Record<string, unknown> = {}, id = ID, key = KEY) =>
  parseBulkbuyResponse(JSON.stringify([{ ...entry, ...over }]), id, key, NOW);

describe('parseBulkbuyResponse', () => {
  it('reads the real response (across the new year)', () => {
    expect(parseBulkbuyResponse(BULKBUY, ID, KEY, NOW)).toEqual({
      ok: true,
      offer: {
        minItems: 4,
        discountRate: 70,
        startsAt: '2026-12-25T05:00:00.000Z',
        endsAt: '2027-01-07T05:00:00.000Z',
        title: '4本以上70%OFFセット割【2026年12月】',
      },
    });
  });
  it('a work without a campaign is unreadable, not 0 items and 0%', () => {
    const r = parseBulkbuyResponse(NONE, 'RJ01014447', KEY, NOW);
    expect(r).toMatchObject({ ok: false, reason: 'invalid' });
    expect(r.ok ? [] : r.fields).toEqual(
      expect.arrayContaining(['is_bulkbuy', 'bulkbuy_per_items', 'bulkbuy_discount_rate', 'bulkbuy_start', 'bulkbuy_end']),
    );
  });
  it.each([
    ['not JSON', '<html>', 'unparsable'],
    ['empty text', '', 'unparsable'],
    ['an object', '{}', 'unparsable'],
    ['null', 'null', 'unparsable'],
    ['a missing work', '[]', 'missing'],
    ['more than one work', JSON.stringify([entry, entry]), 'count'],
    ['an entry that is not an object', '[null]', 'invalid'],
  ])('%s', (_, text, reason) => expect(parseBulkbuyResponse(text, ID, KEY, NOW)).toMatchObject({ ok: false, reason }));

  it.each([
    ['another work', { workno: 'RJ01733143' }, 'workMismatch'],
    ['another campaign', { bulkbuy_key: 'set20261120anniv65' }, 'keyMismatch'],
    ['no campaign key', { bulkbuy_key: null }, 'keyMismatch'],
    ['is_bulkbuy false for another campaign', { is_bulkbuy: false, bulkbuy_key: 'other' }, 'invalid'],
    ['is_bulkbuy 1', { is_bulkbuy: 1 }, 'invalid'],
    ['0 items', { bulkbuy_per_items: 0 }, 'invalid'],
    ['1 item', { bulkbuy_per_items: 1 }, 'invalid'],
    ['100 items', { bulkbuy_per_items: 100 }, 'invalid'],
    ['a list of item counts', { bulkbuy_per_items: [3, 5] }, 'invalid'],
    ['0%', { bulkbuy_discount_rate: 0 }, 'invalid'],
    ['100%', { bulkbuy_discount_rate: 100 }, 'invalid'],
    ['12.5%', { bulkbuy_discount_rate: 12.5 }, 'invalid'],
    ['no discount rate', { bulkbuy_discount_rate: undefined }, 'invalid'],
    ['no end', { bulkbuy_end: null }, 'invalid'],
    ['a date that does not exist', { bulkbuy_end: '2027-02-30 14:00:00' }, 'dates'],
    ['a date without a year', { bulkbuy_end: '01/07 14:00' }, 'dates'],
    ['the start after the end', { bulkbuy_start: '2027-01-07 14:00:01' }, 'dates'],
    ['the start equal to the end', { bulkbuy_start: '2027-01-07 14:00:00' }, 'dates'],
    ['an end more than 400 days away', { bulkbuy_end: '2028-03-01 14:00:00' }, 'dates'],
  ])('rejects the whole entry: %s', (_, over, reason) => expect(parse(over)).toMatchObject({ ok: false, reason }));

  it('accepts numbers sent as strings, the limits, and a campaign that has already ended', () => {
    expect(parse({ bulkbuy_per_items: '2', bulkbuy_discount_rate: '99' })).toMatchObject({
      ok: true,
      offer: { minItems: 2, discountRate: 99 },
    });
    expect(parse({ bulkbuy_start: '2026-11-20 14:00:00', bulkbuy_end: '2026-12-01 14:00:00' })).toMatchObject({ ok: true });
  });
  // 2027-01-01 的真實回應（RJ295434）：代號提早三週放進商品資料，購物車裡還沒有這個活動
  it('a campaign that has not started: only its start time', () => {
    const upcoming = {
      is_bulkbuy: false,
      bulkbuy_key: 'set20270122winter',
      bulkbuy_title: null,
      bulkbuy_per_items: 0,
      bulkbuy_discount_rate: 60,
      bulkbuy_start: '2027-01-22 14:00:00',
      bulkbuy_end: '2027-02-04 14:00:00',
    };
    const at = (over: object = {}) => parse({ ...upcoming, ...over }, ID, 'set20270122winter');
    expect(at()).toEqual({ ok: true, startsAt: '2027-01-22T05:00:00.000Z', endsAt: '2027-02-04T05:00:00.000Z', discountRate: 60 });
    expect(at({ bulkbuy_end: 'x', bulkbuy_discount_rate: 0 })).toEqual({ ok: true, startsAt: '2027-01-22T05:00:00.000Z' });
    for (const bulkbuy_start of [null, undefined, 5, 'soon', '2028-03-01 14:00:00'])
      expect(at({ bulkbuy_start })).toEqual({ ok: true, startsAt: null });
    expect(at({ workno: 'RJ01733143' })).toMatchObject({ ok: false });
  });
  // 名稱只是標籤：不能用時是 null，數字照樣採用（v0.44）
  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['only spaces and invisible characters', ` \n${String.fromCharCode(0x200b, 0x202e, 0x3000)}`],
    ['a number', 70],
    ['an object', { text: 'x' }],
    ['longer than 2,000 characters', 'x'.repeat(2001)],
  ])('a name that cannot be used does not affect the numbers: %s', (_, bulkbuy_title) =>
    expect(parse({ bulkbuy_title })).toMatchObject({ ok: true, offer: { minItems: 4, discountRate: 70, title: null } }),
  );
  it('cleans the name: no control or direction-changing characters, at most 100 characters', () => {
    const title = (bulkbuy_title: string) => {
      const r = parse({ bulkbuy_title });
      return r.ok ? r.offer?.title : r;
    };
    const directions = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c];
    expect(title(`冬${String.fromCharCode(...directions)}の\n\tセット割${String.fromCharCode(0)}`)).toBe('冬の セット割');
    expect(title('<b>割</b>')).toBe('<b>割</b>'); // 不是 HTML，照原文當文字顯示
    expect(title('😀'.repeat(150))).toBe('😀'.repeat(100));
  });
  it('the campaign key is only compared, never used as an object key', () => {
    expect(parse({ bulkbuy_key: '__proto__' }, ID, '__proto__')).toMatchObject({ ok: true });
    expect(parse({ bulkbuy_key: '__proto__' })).toMatchObject({ ok: false, reason: 'keyMismatch' });
    // JSON 的 "__proto__" 欄位不會讓缺少的欄位通過
    const text = `[{"workno":"${ID}","__proto__":${JSON.stringify(entry)}}]`;
    expect(parseBulkbuyResponse(text, ID, KEY, NOW)).toMatchObject({ ok: false, reason: 'invalid' });
  });
  it('reports field names only, never the values', () => {
    expect(JSON.stringify(parse({ bulkbuy_end: 12345, bulkbuy_per_items: 'secret-value' }))).not.toMatch(/12345|secret-value/);
  });
});
