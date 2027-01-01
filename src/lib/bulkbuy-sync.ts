// §3.1、§4.1 合購活動的讀取、寫入與刪除（background 專用，v0.42）。什麼時候讀由 queue.ts 決定，判斷在 bulkbuy.ts。
import { apiGet } from './api/endpoints';
import { parseBulkbuyResponse } from './api/product-detail';
import { afterBulkbuyRead, makeRoom, nextBulkbuyRead, pruneCampaigns, readAgainNow, type BulkbuyRead } from './bulkbuy';
import { isRetryStatus } from './price-check';
import { readBulkbuyCampaigns, readItems, readLastRunAt, readSnapshots, writeQueue, writeStore } from './storage';

export interface BulkbuyTarget {
  key: string;
  /** 用哪一件作品去查。 */
  id: string;
}

/**
 * 現在要讀哪一個活動。每次都由快照與存著的活動重新算，不另外記進度，service worker 被終止也不會漏掉；
 * 請求送出後、寫回之前被終止的那一個，下次會再送一次。
 */
export async function nextBulkbuyTarget(): Promise<BulkbuyTarget | undefined> {
  const [items, snapshots, campaigns, lastRunAt] = await Promise.all([
    readItems(),
    readSnapshots(),
    readBulkbuyCampaigns(),
    readLastRunAt(),
  ]);
  return nextBulkbuyRead(items, snapshots, campaigns, lastRunAt, Date.now());
}

async function requestBulkbuy({ key, id }: BulkbuyTarget): Promise<BulkbuyRead> {
  const res = await apiGet('productDetail', { id });
  if (!res.ok) return { kind: res.kind === 'network' || (res.kind === 'http' && isRetryStatus(res.status)) ? 'busy' : 'failed' };
  const r = parseBulkbuyResponse(res.text, id, key, Date.now());
  if (r.ok)
    return r.offer
      ? { kind: 'ok', offer: r.offer }
      : { kind: 'inactive', startsAt: r.startsAt, endsAt: r.endsAt, discountRate: r.discountRate };
  // 只記原因與欄位名稱，不記內容（§3.3）
  console.warn('[DL_Assistant] 合購活動的內容讀不到', r.reason, r.fields ?? []);
  return { kind: 'failed' };
}

/** 讀一個活動並寫回。呼叫端要先取得商品 API 的請求時段。結果不影響商品 API 的退避（§3.1）。 */
export async function readBulkbuy(target: BulkbuyTarget): Promise<void> {
  const r = await requestBulkbuy(target);
  await writeQueue(async () => {
    let campaigns = await readBulkbuyCampaigns();
    const now = Date.now();
    const next = afterBulkbuyRead(campaigns.get(target.key), target.key, r, now);
    if (!campaigns.has(target.key)) campaigns = makeRoom(await readItems(), await readSnapshots(), campaigns, now);
    campaigns.delete(target.key); // 最近讀過的放在最後面
    campaigns.set(target.key, next);
    await writeStore({ bulkbuyCampaigns: campaigns });
  });
}

/** 「重新抓取」：讀不到、還沒開始的活動不等間隔，下一次就讀（§3.1）。在 writeQueue 裡呼叫。 */
export async function expireBulkbuyWaitsInQueue(): Promise<void> {
  const campaigns = await readBulkbuyCampaigns();
  if (campaigns.size > 0) await writeStore({ bulkbuyCampaigns: readAgainNow(campaigns, Date.now()) });
}

/** 刪掉已經結束、也沒有作品帶著代號的活動（§4.2）。background 啟動與每一輪定時查價時呼叫。 */
export function deleteEndedCampaigns(): Promise<void> {
  return writeQueue(async () => {
    const campaigns = await readBulkbuyCampaigns();
    if (campaigns.size === 0) return;
    const kept = pruneCampaigns(campaigns, await readSnapshots(), Date.now());
    if (kept.size !== campaigns.size) await writeStore({ bulkbuyCampaigns: kept });
  });
}
