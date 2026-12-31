// F7、F15 合購活動（v0.42）：從 storage 讀存著的活動內容，並提供到了開始、結束時間會自己更新的「現在」。
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { nextBulkbuyChange, type Campaigns } from '../lib/bulkbuy';
import { readBulkbuyCampaigns, STORAGE_KEYS } from '../lib/storage';
import { useClock } from './useClock';

/** `campaigns` 還沒讀到時是 null：先不顯示合購，才不會先閃一下「有合購活動」。`nowMs` 同 useClock()。 */
export function useBulkbuyClock(): { campaigns: Campaigns | null; nowMs: number } {
  const [campaigns, setCampaigns] = useState<Campaigns | null>(null);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      void readBulkbuyCampaigns()
        .catch((): Campaigns => new Map())
        .then((c) => {
          if (alive && mine === seq) setCampaigns(c);
        });
    };
    load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && STORAGE_KEYS.bulkbuyCampaigns in changes) load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  const nowMs = useClock((now) => (campaigns ? nextBulkbuyChange(campaigns, now) : undefined));
  return { campaigns, nowMs };
}
