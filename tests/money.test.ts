// F11 金額的顯示（lib/money.ts）與匯率的儲存。
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { formatTwd, formatYen, moneyText, toTwd } from '../src/lib/money';
import { readExchangeRate, readSnapshots, STORAGE_KEYS, writeStore } from '../src/lib/storage';

const RATE = { twdPerJpy: 0.2037, at: '2026-12-26T00:00:00.000Z' };

describe('money', () => {
  it('formats with thousands separators', () => {
    expect(formatYen(0)).toBe('¥0');
    expect(formatYen(1980)).toBe('¥1,980');
    expect(formatYen(1234567)).toBe('¥1,234,567');
    expect(formatTwd(1234567)).toBe('NT$1,234,567');
  });

  it('converts and rounds to whole dollars', () => {
    expect(toTwd(1386, RATE)).toBe(282); // 282.33
    expect(toTwd(990, RATE)).toBe(202); // 201.66
    expect(toTwd(0, RATE)).toBe(0);
    expect(toTwd(1, RATE)).toBe(0);
  });

  it('TWD first with the yen amount; yen only while the rate is unknown', () => {
    expect(moneyText(1386, RATE)).toBe('NT$282（¥1,386）');
    expect(moneyText(1386, undefined)).toBe('¥1,386');
  });
});

describe('stored exchange rate', () => {
  beforeEach(() => fakeBrowser.reset());

  it('is undefined before the first price check and survives a round trip', async () => {
    expect(await readExchangeRate()).toBeUndefined();
    await writeStore({ exchangeRate: RATE });
    expect(await readExchangeRate()).toEqual(RATE);
  });

  it.each([[null], [0.2], [{ twdPerJpy: 0.2 }], [{ ...RATE, twdPerJpy: 0 }], [{ ...RATE, twdPerJpy: 20 }], [{ ...RATE, at: 'today' }]])(
    'ignores a malformed value (%j)',
    async (value) => {
      await fakeBrowser.storage.local.set({ [STORAGE_KEYS.exchangeRate]: value });
      expect(await readExchangeRate()).toBeUndefined();
    },
  );

  it('snapshots saved before v0.34 (with priceTwd) are still readable', async () => {
    const old = {
      id: 'RJ01014447',
      available: true,
      price: 1386,
      officialPrice: 1980,
      isDiscount: true,
      discountRate: 30,
      pointRate: 6,
      couponFacts: { siteId: 'home', workType: 'SOU', customGenres: [], noReduction: false },
      priceTwd: 288,
      checkedAt: '2026-12-25T00:00:00.000Z',
    };
    await fakeBrowser.storage.local.set({ [STORAGE_KEYS.snapshots]: [old] });
    expect((await readSnapshots()).get('RJ01014447')?.price).toBe(1386);
  });
});
