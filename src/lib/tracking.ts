// 追蹤清單的加入／移除與查價（background 專用）。
// 查價本身排進 §4.1 的佇列（queue.ts），請求、寫入與通知規則（§6.1）在 price-check.ts。
import { expireBulkbuyWaitsInQueue } from './bulkbuy-sync';
import { isoToMs, nowIso } from './dates';
import { isWorkId } from './ids';
import { adoptLookup, readLookupCache } from './lookup';
import { MAX_TRACKED_ITEMS, WORK_RULES, type Settings, type TrackedItem } from './models';
import type { SettingsPartial, WriteReply } from './messages';
import { enqueueDlwatcher, isProductBackingOff, kick, rescheduleCheck, requestChecks, startRun } from './queue';
import { claimRecheckInQueue, releaseRecheck, type CooldownClaim } from './recheck-cooldown';
import { ruleStateKey, targetStateFor } from './rules';
import {
  readItems,
  readLastRunAt,
  readRuleState,
  readSettings,
  readSnapshots,
  readUntracked,
  RECHECK_COOLDOWN_MS,
  writeQueue,
  writeStore,
} from './storage';

export type TrackSource = TrackedItem['source'];

/** 新加入的追蹤項目。名稱、圖片、分站在第一次查價後補上（§5.3）。 */
export function newTrackedItem(id: string, source: TrackSource): TrackedItem {
  return {
    id,
    site: 'maniax',
    title: '',
    imageUrl: '',
    addedAt: nowIso(),
    source,
    autoAdded: source === 'cart' || source === 'page',
    paused: false,
  };
}

export interface TrackOptions {
  /** true：第一次查價做完才回覆（擴充功能頁面）。content script 的 track 不等（M2）。 */
  awaitPrice?: boolean;
}

export async function trackItem(id: string, source: TrackSource, opts: TrackOptions = {}): Promise<WriteReply> {
  if (!isWorkId(id)) return { ok: false, reason: 'invalidId' };
  const reply = await writeQueue(async (): Promise<WriteReply & { check?: boolean }> => {
    const items = await readItems();
    // 已在清單裡但還沒有價格（第一次查價失敗）時，再加一次就重新查價。
    if (items.has(id)) return { ok: true, check: !(await readSnapshots()).has(id) };
    if (items.size >= MAX_TRACKED_ITEMS) return { ok: false, reason: 'limit' };
    items.set(id, newTrackedItem(id, source));
    // 使用者自己加回來：清掉移除紀錄
    const untracked = await readUntracked();
    const hadTombstone = untracked.delete(id);
    await writeStore({ items, ...(hadTombstone ? { untracked } : {}) });
    return { ok: true, check: true };
  });
  if (reply.ok && reply.check) await startTracking([id], opts);
  return reply.ok ? { ok: true } : reply;
}

/**
 * 剛加入追蹤的作品（任何來源）取得第一次的價格：24 小時內臨時查過史低就直接用那次的結果（§3.6），其他的整批排進查價佇列。
 * 每一種加入方式都要經過這裡：查史低時 DLWatcher 的 23 小時額度已經用掉，不轉存的話史低要隔天才拿得到（M6 審查）。
 * 查價結果透過 storage.onChanged 更新畫面；失敗時畫面顯示「還沒有價格」與「重新查價」。
 */
export async function startTracking(ids: readonly string[], opts: TrackOptions = {}): Promise<void> {
  if (ids.length === 0) return;
  const cached = await readLookupCache().catch(() => new Map<string, unknown>());
  const adopted: string[] = [];
  const rest: string[] = [];
  for (const id of ids) {
    const ok =
      cached.has(id) &&
      (await adoptLookup(id).catch((e: unknown) => {
        console.error('[DL_Assistant] 查詢結果轉存失敗，改成重新查價', e);
        return false;
      }));
    (ok ? adopted : rest).push(id);
  }
  if (adopted.length > 0) {
    // 查詢時沒拿到 DLWatcher 的資料（關閉、失敗）才會真的再查；23 小時內請求過的會略過
    await enqueueDlwatcher(adopted, { front: true });
    void kick();
  }
  if (rest.length === 0) return;
  // 沒有 awaitPrice 時只等寫進佇列，不等請求
  await requestChecks(rest, { awaitProduct: opts.awaitPrice, dlwatcher: true }).catch((e: unknown) => {
    console.warn('[DL_Assistant] 加入追蹤後的查價失敗', e);
  });
}

export async function untrackItem(id: string): Promise<WriteReply> {
  return writeQueue(async () => {
    const [items, snapshots, untracked, ruleState] = await Promise.all([readItems(), readSnapshots(), readUntracked(), readRuleState()]);
    if (!items.delete(id)) return { ok: true };
    // §4.2 清理：快照與 RuleState 刪掉；priceLog 與 DLWatcher 的歷史保留（重新追蹤時還能用）。
    snapshots.delete(id);
    for (const rule of WORK_RULES) ruleState.delete(ruleStateKey('work', id, rule));
    // 移除紀錄：購物車頁同步不會再把它加回來（§5.3 untracked）
    untracked.delete(id);
    untracked.set(id, nowIso());
    await writeStore({ items, snapshots, untracked, ruleState });
    return { ok: true };
  });
}

/**
 * `setPaused {id, paused}`（F3）：暫停 = 不查價、不通知（§5.3）。恢復時清掉 baselineAt，
 * 下一次查價重新建立基準、不發通知（§6.1 第 6 步），並馬上排一次查價。
 */
export async function setPaused(id: string, paused: boolean): Promise<WriteReply> {
  const r = await writeQueue(async (): Promise<WriteReply & { resumed?: boolean }> => {
    const items = await readItems();
    const item = items.get(id);
    if (!item) return { ok: false, reason: 'notTracked' };
    if (item.paused === paused) return { ok: true };
    const { baselineAt: _, ...rest } = item;
    items.set(id, paused ? { ...item, paused: true } : { ...rest, paused: false });
    await writeStore({ items });
    return { ok: true, resumed: !paused };
  });
  if (r.ok && r.resumed) void requestChecks([id], { dlwatcher: true }).catch(() => undefined);
  return r.ok ? { ok: true } : r;
}

/**
 * `setTarget {id, price?}`（§3.2.4、§6）：設定或清掉目標價，並用目前的快照重算 `target` 的狀態：
 * 已經低於目標價就記成成立、不通知（剛設定就知道了）。
 */
export async function setTarget(id: string, price: number | undefined): Promise<WriteReply> {
  return writeQueue(async () => {
    const [items, snapshots, ruleState] = await Promise.all([readItems(), readSnapshots(), readRuleState()]);
    const item = items.get(id);
    if (!item) return { ok: false, reason: 'notTracked' };
    const { targetPrice: _, ...rest } = item;
    items.set(id, price === undefined ? rest : { ...rest, targetPrice: price });
    const key = ruleStateKey('work', id, 'target');
    const st = targetStateFor(snapshots.get(id), price, ruleState.get(key), nowIso());
    if (st) ruleState.set(key, st);
    else ruleState.delete(key);
    await writeStore({ items, ruleState });
    return { ok: true };
  });
}

export type RefreshResult = { ok: true; updated: number; missing: number; invalid: number } | { ok: false; reason: string };

/**
 * 立即查價：排到商品 API 佇列最前面，照樣套用請求間隔與退避（§3.2.4），等查完才回傳。
 * 暫停中與不在清單裡的作品略過（§4.1）。
 */
export async function refreshPrices(ids: readonly string[]): Promise<RefreshResult> {
  const items = await readItems();
  const targets = [...new Set(ids)].filter((id) => items.get(id)?.paused === false);
  if (targets.length === 0) return { ok: true, updated: 0, missing: 0, invalid: 0 };
  const outcomes = (await requestChecks(targets, { awaitProduct: true }))!;
  let updated = 0;
  let missing = 0;
  let invalid = 0;
  for (const o of outcomes.values()) {
    if (o.status === 'failed') return { ok: false, reason: o.reason };
    if (o.status === 'found') updated++;
    else if (o.status === 'missing') missing++;
    else invalid++;
  }
  return { ok: true, updated, missing, invalid };
}

/**
 * `recheck {ids}`（§3.2.4）：ids 都必須在追蹤清單裡，而且沒有暫停；同一件作品 10 分鐘內只重新查價一次。
 * 這次沒有真的送出請求（排隊中、退避中）時把冷卻還回去，使用者稍後可以再按。
 */
export async function recheck(ids: readonly string[]): Promise<WriteReply> {
  const due = await writeQueue(async (): Promise<CooldownClaim[] | WriteReply> => {
    const items = await readItems();
    if (!ids.every((id) => items.has(id))) return { ok: false, reason: 'notTracked' };
    if (ids.some((id) => items.get(id)?.paused)) return { ok: false, reason: 'paused' };
    const claims = await claimRecheckInQueue(ids);
    return claims.length > 0 ? claims : { ok: false, reason: 'cooldown' };
  });
  if (!Array.isArray(due)) return due;
  const r = await refreshPrices(due.map((d) => d.id));
  if (!r.ok && (r.reason === 'queued' || r.reason === 'backoff')) await releaseRecheck(due);
  if (!r.ok) return r;
  return r.invalid > 0 ? { ok: false, reason: 'invalidData' } : { ok: true };
}

/**
 * `recheckAll`（儀表板的「重新抓取」，v0.44）：馬上跑一輪查價，讀不到或還沒開始的合購活動也重讀。
 * 和定時查價共用 `lastRunAt`：10 分鐘內跑過就不再跑。退避中送不出請求，只排進佇列、不算用掉（v0.45）。
 * 只等價格查完；合購活動在商品 API 的佇列清空後才讀，回覆時可能還沒讀完。
 */
export async function recheckAll(): Promise<WriteReply> {
  if (await isProductBackingOff()) {
    await requestChecks([...(await readItems()).values()].filter((i) => !i.paused).map((i) => i.id));
    return { ok: false, reason: 'backoff' };
  }
  const claimed = await writeQueue(async () => {
    const last = await readLastRunAt();
    if (last && Math.abs(Date.now() - isoToMs(last)) < RECHECK_COOLDOWN_MS) return false;
    await writeStore({ lastRunAt: nowIso() });
    await expireBulkbuyWaitsInQueue();
    return true;
  });
  if (!claimed) return { ok: false, reason: 'cooldown' };
  const outcomes = [...(await startRun({ awaitProduct: true }))!.values()];
  const failed = outcomes.find((o) => o.status === 'failed');
  if (failed?.status === 'failed') return { ok: false, reason: failed.reason };
  return outcomes.some((o) => o.status === 'invalid') ? { ok: false, reason: 'invalidData' } : { ok: true };
}

export async function updateSettings(partial: SettingsPartial): Promise<WriteReply> {
  const { before, after } = await writeQueue(async () => {
    const cur = await readSettings();
    const next: Settings = { ...cur, rules: { ...cur.rules } };
    for (const [k, v] of Object.entries(partial)) {
      if (k !== 'rules' && v !== undefined) (next as Record<string, unknown>)[k] = v;
    }
    // rules 只有要改的那幾條（§3.2.4），在寫入佇列裡合併
    for (const [k, v] of Object.entries(partial.rules ?? {})) {
      if (v !== undefined) next.rules[k as keyof Settings['rules']] = v;
    }
    await writeStore({ settings: next });
    return { before: cur, after: next };
  });
  // §3.2.4：改查價週期時重建 alarm。失敗時 service worker 下次啟動會發現週期不對再重建（ensureSchedule）。
  if (after.checkIntervalHours !== before.checkIntervalHours) await afterSaved(rescheduleCheck(after));
  // 重新開啟 DLWatcher：補查 23 小時內沒請求過的作品（關閉時佇列由 queue.ts 清掉）。失敗時下一輪定時查價會補上。
  if (after.dlwatcherEnabled && !before.dlwatcherEnabled) await afterSaved(refillDlwatcher());
  return { ok: true };
}

/** 設定已經寫入之後的步驟：失敗只記錄，不能回覆失敗，否則畫面會說「沒有儲存」（M10 審查）。 */
async function afterSaved(step: Promise<void>): Promise<void> {
  await step.catch((e: unknown) => console.error('[DL_Assistant] 設定已儲存，但後續步驟失敗', e));
}

/** `resumeDlwatcher`（§3.6）：使用者手動重新開啟被自動暫停的 DLWatcher。 */
export async function resumeDlwatcher(): Promise<WriteReply> {
  await writeQueue(async () => {
    const { dlwatcherAutoPausedAt: _, ...rest } = await readSettings();
    await writeStore({ settings: rest, dlwatcherHealth: {} });
  });
  await afterSaved(refillDlwatcher());
  return { ok: true };
}

async function refillDlwatcher(): Promise<void> {
  const items = await readItems();
  await enqueueDlwatcher([...items.values()].filter((i) => !i.paused).map((i) => i.id));
  void kick();
}
