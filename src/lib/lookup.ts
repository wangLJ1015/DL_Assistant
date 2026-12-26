// §3.5 臨時查史低（F12、F13）。background 專用。
// 結果只放在 storage.session 的 lookupCache（24 小時、最多 200 件），不寫進追蹤清單、快照、priceLog 與 history；
// 使用者按「加入追蹤」時才用 adoptLookup() 轉存成正式資料。
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { exchangeRateFrom, toSnapshot } from './api/dlsite';
import { appendPriceObservations, readHistory, readPriceLog, writeHistory } from './db';
import { isoToMs, nowIso } from './dates';
import { isDlwatcherActive } from './history';
import { HISTORY_NOTES, type HistoryNote, type LookupReply } from './messages';
import { historyRecordSchema, isoSchema, priceSnapshotSchema, workIdSchema, type HistoryRecord, type TrackedItem } from './models';
import { fetchLookupHistory, fetchProduct } from './price-check';
import { observationFromSnapshot, priceLogGapMs } from './price-log';
import {
  DLWATCHER_MIN_INTERVAL_MS,
  dlwatcherRequestedRecently,
  lookupDlwatcherRequest,
  lookupProductRequest,
  requestChecks,
} from './queue';
import { claimRecheckInQueue, releaseRecheck, wasNotSent } from './recheck-cooldown';
import { evaluateWork } from './rules';
import {
  readItems,
  readNotified,
  readRuleState,
  readSettings,
  readSnapshots,
  RECHECK_COOLDOWN_MS,
  SESSION_KEYS,
  writeQueue,
  writeStore,
} from './storage';

export const LOOKUP_TTL_MS = 24 * 3_600_000;
export const LOOKUP_CACHE_MAX = 200;

const lookupEntrySchema = z
  .object({
    id: workIdSchema,
    work: z.object({ title: z.string().max(300), imageUrl: z.string().max(2000), site: z.string().max(30) }).strict(),
    snapshot: priceSnapshotSchema,
    history: historyRecordSchema.nullable(),
    historyNote: z.enum(HISTORY_NOTES).optional(),
    /** 商品 API 查到的時間。 */
    fetchedAt: isoSchema,
  })
  .strict()
  .refine((e) => e.snapshot.id === e.id && (e.history === null || e.history.id === e.id));
export type LookupEntry = z.infer<typeof lookupEntrySchema>;

// ---- 快取 ----

/** 24 小時內的查詢結果，舊的在前。 */
export async function readLookupCache(): Promise<Map<string, LookupEntry>> {
  const got = await browser.storage.session.get(SESSION_KEYS.lookupCache);
  const raw: unknown = got[SESSION_KEYS.lookupCache];
  const out = new Map<string, LookupEntry>();
  if (!Array.isArray(raw)) return out;
  const now = Date.now();
  for (const v of raw.slice(-LOOKUP_CACHE_MAX)) {
    const r = lookupEntrySchema.safeParse(v);
    if (r.success && Math.abs(now - isoToMs(r.data.fetchedAt)) < LOOKUP_TTL_MS) out.set(r.data.id, r.data);
  }
  return out;
}

async function writeLookupEntry(entry: LookupEntry): Promise<void> {
  await writeQueue(async () => {
    const cache = await readLookupCache();
    cache.delete(entry.id);
    cache.set(entry.id, entry);
    // 走勢點特別多的作品很多件時可能超過 session 的 10 MB：丟掉較舊的一半再試，最後只留這一件
    for (let keep = LOOKUP_CACHE_MAX; keep >= 1; keep = Math.floor(Math.min(keep, cache.size) / 2)) {
      try {
        await browser.storage.session.set({ [SESSION_KEYS.lookupCache]: [...cache.values()].slice(-keep) });
        return;
      } catch (e) {
        if (keep <= 1) console.warn('[DL_Assistant] 查詢結果無法放進快取', e);
      }
    }
  });
}

/** 在 writeQueue 裡呼叫：刪掉一件的查詢結果。 */
async function deleteLookupEntryInQueue(id: string): Promise<void> {
  const cache = await readLookupCache();
  if (cache.delete(id)) await browser.storage.session.set({ [SESSION_KEYS.lookupCache]: [...cache.values()] });
}

/** 查到之後這段優惠已經截止：快取的價格一定不對，要重新查現價。 */
function saleEndedSince(e: LookupEntry): boolean {
  const end = e.snapshot.discountEnd;
  return e.snapshot.isDiscount && end !== undefined && isoToMs(end) <= Date.now() && isoToMs(end) > isoToMs(e.fetchedAt);
}

// ---- 查詢 ----

const inflight = new Map<string, Promise<LookupReply>>();

/** `lookup {id}`：同一件作品同時被查兩次（連按、兩個分頁）時共用同一次查詢。頻率上限由呼叫端檢查。
 * `fresh`：快取的現價超過 10 分鐘（和重新查價的冷卻相同）就重查；DLWatcher 仍照 23 小時的規則。 */
export function lookupWork(id: string, opts: { fresh?: boolean } = {}): Promise<LookupReply> {
  const running = inflight.get(id);
  if (running) return running;
  const job = runLookup(id, opts.fresh === true).finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

/** 重查才發現已經下架：快取的舊價格也不能再用。 */
async function notFound(id: string, cached: LookupEntry | undefined): Promise<LookupReply> {
  if (cached) await writeQueue(() => deleteLookupEntryInQueue(id));
  return { ok: false, reason: 'notFound' };
}

async function runLookup(id: string, fresh: boolean): Promise<LookupReply> {
  const item = (await readItems()).get(id);
  if (item) return trackedReply(item);

  const cached = (await readLookupCache()).get(id);
  let entry = cached;
  if (!entry || saleEndedSince(entry) || (fresh && Date.now() - isoToMs(entry.fetchedAt) >= RECHECK_COOLDOWN_MS)) {
    const r = await lookupProductRequest(() => fetchProduct(id));
    if (!r) return { ok: false, reason: 'failed' };
    if (r.kind === 'missing') return notFound(id, cached);
    if (r.kind !== 'found') return { ok: false, reason: 'failed' };
    const fetchedAt = nowIso();
    const snapshot = toSnapshot(r.info, undefined, fetchedAt);
    if (!snapshot) return notFound(id, cached); // 已停止販售（§5.3：is_sold_out 視同查不到）
    // F11：匯率不是作品資料，照樣更新（沒有追蹤任何作品時也要能換算）；寫不進去不影響查詢
    const exchangeRate = exchangeRateFrom([r.info], fetchedAt);
    if (exchangeRate)
      await writeQueue(() => writeStore({ exchangeRate })).catch((e: unknown) => console.warn('[DL_Assistant] 匯率無法寫入', e));
    entry = {
      id,
      work: { title: r.info.title, imageUrl: r.info.imageUrl, site: r.info.siteId },
      snapshot,
      history: cached?.history ?? null,
      historyNote: cached ? cached.historyNote : 'failed',
      fetchedAt,
    };
  }

  const active = isDlwatcherActive(await readSettings());
  if (active && needsHistory(entry)) entry = { ...entry, ...(await lookupHistory(entry)) };
  if (entry !== cached) await writeLookupEntry(entry);
  // 查詢途中被加入追蹤：DLWatcher 的 23 小時額度已經用掉了，把結果交給追蹤清單
  if ((await readItems()).has(id)) await adoptLookup(id).catch(() => false);
  return toReply(entry, active);
}

/** 還沒拿到 DLWatcher 的結果（關閉、暫時失敗、23 小時內請求過），或拿到的已經超過 23 小時。404 不用再問。 */
function needsHistory(e: LookupEntry): boolean {
  if (e.history) return Date.now() - isoToMs(e.history.fetchedAt) >= DLWATCHER_MIN_INTERVAL_MS;
  return e.historyNote !== 'notFound';
}

async function lookupHistory(entry: LookupEntry): Promise<Pick<LookupEntry, 'history' | 'historyNote'>> {
  const { id } = entry;
  let record: HistoryRecord | null = null;
  const r = await lookupDlwatcherRequest(id, async () => {
    const got = await fetchLookupHistory(id, entry.snapshot);
    record = got.record;
    return got.outcome;
  });
  // 查不到新的就用手上有的：這次的快取，或以前追蹤過留在本機的資料（§3.6，畫面標示取得時間）
  const history = record ?? entry.history ?? (await readHistory(id).catch(() => undefined)) ?? null;
  if (history) return { history, historyNote: undefined };
  return { history: null, historyNote: r.kind === 'recent' ? 'recent' : r.kind === 'notFound' ? 'notFound' : 'failed' };
}

function toReply(e: LookupEntry, dlwatcherActive: boolean): LookupReply {
  const history = dlwatcherActive ? e.history : null;
  const note: HistoryNote | undefined = dlwatcherActive ? e.historyNote : 'disabled';
  return {
    ok: true,
    work: e.work,
    snapshot: e.snapshot,
    history,
    ...(history === null ? { historyNote: note ?? 'failed' } : {}),
    fetchedAt: e.fetchedAt,
  };
}

/**
 * 已經在追蹤清單裡的作品：用本機資料回覆，不另外發請求；還沒有價格時照一般流程排進查價佇列，
 * 和「重新查價」共用 10 分鐘冷卻（連按不會一直累加「查不到」的次數）。暫停中的不查價（§4.1）。
 */
async function trackedReply(item: TrackedItem): Promise<LookupReply> {
  const { id } = item;
  let snapshot = (await readSnapshots()).get(id);
  if (!snapshot) {
    if (item.paused) return { ok: false, reason: 'paused' };
    const claims = await writeQueue(() => claimRecheckInQueue([id]));
    if (claims.length > 0) {
      const outcome = (await requestChecks([id], { awaitProduct: true, dlwatcher: true }))?.get(id);
      if (wasNotSent(outcome)) await releaseRecheck(claims);
      snapshot = (await readSnapshots()).get(id);
      if (!snapshot) return { ok: false, reason: outcome?.status === 'missing' ? 'notFound' : 'failed' };
    } else {
      // 冷卻中：不再查，用上一次的結果說明（notFoundCount 有值代表上一次就查不到）
      snapshot = (await readSnapshots()).get(id);
      if (!snapshot) return { ok: false, reason: item.notFoundCount ? 'notFound' : 'failed' };
    }
  }
  const [settings, items, history, asked] = await Promise.all([
    readSettings(),
    readItems(),
    readHistory(id).catch(() => undefined),
    dlwatcherRequestedRecently(id),
  ]);
  const cur = items.get(id) ?? item;
  const entry: LookupEntry = {
    id,
    work: { title: cur.title, imageUrl: cur.imageUrl, site: cur.site },
    snapshot,
    history: history ?? null,
    // 請求時間只記「問過」，分不出是沒有這件作品還是資料不能用：不能寫成「沒有這件作品」（M6 審查）
    historyNote: history ? undefined : asked ? 'recent' : 'failed',
    fetchedAt: snapshot.checkedAt,
  };
  return toReply(entry, isDlwatcherActive(settings));
}

// ---- 加入追蹤時轉存（§3.5、§3.6）----

/**
 * 剛加入追蹤的作品如果 24 小時內查過史低，就用查詢結果寫第一筆快照、priceLog 與 history，不用再查一次。
 * 建立基準、不通知（§6.1 第 6 步，和第一次查價相同），時間用查詢當時的時間。
 * 回傳 false：沒有可用的結果（已經有快照、優惠已截止、自己的紀錄比查詢結果新），呼叫端照一般流程查價。
 * 處理過的查詢結果就從快取刪掉：之後移除再加入時，不能用它蓋回比較舊的價格（M6 審查）。
 */
export function adoptLookup(id: string): Promise<boolean> {
  return writeQueue(async () => {
    const entry = (await readLookupCache()).get(id);
    if (!entry) return false;
    const [items, snapshots, settings, ruleState, notified, existing, log] = await Promise.all([
      readItems(),
      readSnapshots(),
      readSettings(),
      readRuleState(),
      readNotified(),
      readHistory(id),
      readPriceLog(id),
    ]);
    const item = items.get(id);
    if (!item) return false;
    let history = existing;
    if (entry.history && (!existing || existing.fetchedAt < entry.history.fetchedAt)) {
      history = entry.history;
      await writeHistory(history);
    }
    const lastSeen = log.at(-1)?.lastSeenAt;
    const outdated = lastSeen !== undefined && isoToMs(lastSeen) >= isoToMs(entry.fetchedAt);
    if (snapshots.has(id) || item.paused || saleEndedSince(entry) || outdated) {
      await deleteLookupEntryInQueue(id);
      return false;
    }
    const ev = evaluateWork({
      item,
      prev: undefined,
      snap: entry.snapshot,
      now: entry.fetchedAt,
      dlwatcher: isDlwatcherActive(settings) ? history : undefined,
      log,
      ruleState,
      rules: settings.rules,
      notified,
    });
    snapshots.set(id, ev.snapshot);
    for (const [k, v] of ev.ruleState) {
      if (v) ruleState.set(k, v);
      else ruleState.delete(k);
    }
    items.set(id, { ...item, ...entry.work, ...(ev.baseline ? { baselineAt: entry.fetchedAt } : {}) });
    await writeStore({ items, snapshots, ruleState });
    await appendPriceObservations([observationFromSnapshot(ev.snapshot)], priceLogGapMs(settings.checkIntervalHours));
    await deleteLookupEntryInQueue(id);
    return true;
  });
}
