// §3.2.4 每分鐘的頻率上限（background 專用）。計數存在 storage.session 的 rateCounters，service worker 重啟後仍有效。
import { browser } from 'wxt/browser';
import { z } from 'zod';
import { isoToMs, nowIso } from './dates';
import { isoSchema } from './models';
import { SESSION_KEYS, writeQueue } from './storage';

const WINDOW_MS = 60_000;
const MAX_COUNTERS = 500;

export const RATE_LIMITS = {
  lookupContent: 10,
  lookupExt: 30,
  openPage: 5,
  badgeInfoPerTab: 30,
} as const;

/** `[key, 這一分鐘的開始時間, 次數][]`。 */
const countersSchema = z.array(z.tuple([z.string().min(1).max(50), isoSchema, z.number().int().min(0).max(1000)])).max(MAX_COUNTERS);

/** 這一分鐘還沒到上限就記一次並回傳 true；到了就回傳 false（不記）。`suffix`：依分頁分開計數。 */
export function takeRate(kind: keyof typeof RATE_LIMITS, suffix = ''): Promise<boolean> {
  const key = suffix === '' ? kind : `${kind}:${suffix}`;
  return writeQueue(async () => {
    const got = await browser.storage.session.get(SESSION_KEYS.rateCounters);
    const r = countersSchema.safeParse(got[SESSION_KEYS.rateCounters]);
    const now = Date.now();
    // 時鐘往回調時（at 在未來）也當作過期，不會一直擋住
    const live = (r.success ? r.data : []).filter(([, at]) => Math.abs(now - isoToMs(at)) < WINDOW_MS);
    const cur = live.find(([k]) => k === key);
    if (cur && cur[2] >= RATE_LIMITS[kind]) return false;
    if (cur) cur[2]++;
    else live.push([key, nowIso(), 1]);
    await browser.storage.session.set({ [SESSION_KEYS.rateCounters]: live.slice(-MAX_COUNTERS) });
    return true;
  });
}
