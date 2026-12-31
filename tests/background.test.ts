// background 每次啟動時做的事（§4.2 的清理）。訊息、排程、選單各自有測試，這裡只確認真的有叫用。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { BulkbuyCampaign } from '../src/lib/models';

const apiGet = vi.fn();
vi.mock('../src/lib/api/endpoints', () => ({ apiGet: (...args: unknown[]) => apiGet(...args) }));

const background = (await import('../src/entrypoints/background')).default;
const { whenIdle } = await import('../src/lib/queue');
const { readBulkbuyCampaigns, writeStore } = await import('../src/lib/storage');

const HOUR = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const campaign = (key: string, endsIn: number): BulkbuyCampaign => ({
  key,
  offer: { minItems: 4, discountRate: 70, startsAt: at(-48 * HOUR), endsAt: at(endsIn) },
  checkedAt: at(-24 * HOUR),
  failures: 0,
});

const original = fakeBrowser.contextMenus;
beforeEach(() => {
  fakeBrowser.reset();
  apiGet.mockReset();
  // fakeBrowser 沒有這兩個；鎖定 storage 在 storage.test.ts 與實機驗證測
  Object.defineProperty(fakeBrowser, 'contextMenus', { value: { onClicked: { addListener: vi.fn() } }, configurable: true });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await whenIdle();
  Object.defineProperty(fakeBrowser, 'contextMenus', { value: original, configurable: true });
  vi.restoreAllMocks();
});

describe('background start', () => {
  it('deletes ended bulk-buy campaigns that no work carries, without waiting for the next round (§4.2)', async () => {
    await writeStore({
      lastRunAt: at(-HOUR), // 還不到下一輪：不會查價，也就不會由那一輪刪掉
      bulkbuyCampaigns: new Map([
        ['ended', campaign('ended', -HOUR)],
        ['running', campaign('running', HOUR)],
      ]),
    });
    background.main();
    await vi.waitFor(async () => expect([...(await readBulkbuyCampaigns()).keys()]).toEqual(['running']));
    expect(apiGet).not.toHaveBeenCalled();
  });
});
