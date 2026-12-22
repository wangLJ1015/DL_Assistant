// §3.2.4 重新查價的冷卻（background 專用）：同一件作品 10 分鐘內只重新查價一次。
// `recheck` 與「已追蹤但還沒有價格的作品查史低」（lookup.ts）共用，連按才不會一直累加「查不到」的次數。
import { isoToMs, nowIso } from './dates';
import type { IdOutcome } from './price-check';
import { readRecheckAt, RECHECK_COOLDOWN_MS, writeQueue, writeStore } from './storage';

export interface CooldownClaim {
  id: string;
  at: string;
}

/** 在 writeQueue 裡呼叫：回傳不在冷卻中的作品，並記下這次的時間。 */
export async function claimRecheckInQueue(ids: readonly string[]): Promise<CooldownClaim[]> {
  const recheckAt = await readRecheckAt();
  const now = Date.now();
  const at = nowIso();
  const due = [...new Set(ids)].filter((id) => {
    const last = recheckAt.get(id);
    return !last || now - isoToMs(last) >= RECHECK_COOLDOWN_MS;
  });
  if (due.length === 0) return [];
  for (const id of due) {
    recheckAt.delete(id);
    recheckAt.set(id, at);
  }
  await writeStore({ recheckAt });
  return due.map((id) => ({ id, at }));
}

/** 這次沒有真的送出請求（排隊中、退避中）：把冷卻還回去，使用者稍後可以再按。 */
export async function releaseRecheck(claims: readonly CooldownClaim[]): Promise<void> {
  await writeQueue(async () => {
    const recheckAt = await readRecheckAt();
    for (const c of claims) if (recheckAt.get(c.id) === c.at) recheckAt.delete(c.id);
    await writeStore({ recheckAt });
  });
}

export const wasNotSent = (o: IdOutcome | undefined) => o?.status === 'failed' && (o.reason === 'queued' || o.reason === 'backoff');
