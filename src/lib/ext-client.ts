// 擴充功能頁面（popup、儀表板、lookup.html）共用：送訊息給 background、操作失敗的說明文字。
import { browser } from 'wxt/browser';
import type { ExtMessage, LookupReply, WriteReply } from './messages';

/** 設定的訊息最多等這麼久：只寫 storage，不等對外請求。 */
export const SETTINGS_TIMEOUT_MS = 10_000;

/** `timeoutMs`：超過就回覆 `timeout`（那則訊息之後還是可能生效）。會等查價的訊息（`track`、`recheck`）不要設。 */
export async function send(msg: ExtMessage, timeoutMs?: number): Promise<WriteReply> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sent = browser.runtime.sendMessage(msg) as Promise<WriteReply | undefined>;
    const reply = await (timeoutMs === undefined
      ? sent
      : Promise.race([
          sent,
          new Promise<WriteReply>((resolve) => {
            timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), timeoutMs);
          }),
        ]));
    return reply ?? { ok: false, reason: 'noReply' };
  } catch {
    return { ok: false, reason: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

/** `fresh`：快取的現價超過 10 分鐘就重查（試算頁的「重新查價」）。 */
export async function sendLookup(id: string, fresh = false): Promise<LookupReply> {
  try {
    const reply = (await browser.runtime.sendMessage(
      (fresh ? { type: 'lookup', id, fresh } : { type: 'lookup', id }) satisfies ExtMessage,
    )) as LookupReply | undefined;
    return reply ?? { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export const REASON_TEXT: Record<string, string> = {
  limit: '追蹤清單已達 1,000 件上限',
  invalidId: '作品編號格式不正確',
  noReply: '背景程式沒有回應，請稍後再試',
  timeout: '背景程式沒有回應，不確定有沒有存下來',
  failed: '操作失敗，請稍後再試',
  network: '連不上 DLsite，請稍後再試',
  tooLarge: 'DLsite 回應異常',
  unparsable: 'DLsite 回應異常',
  notObject: 'DLsite 回應異常',
  invalidData: 'DLsite 回傳的資料格式不符',
  cooldown: '10 分鐘內已經重新查價過，請稍後再試',
  queued: '已排入查價佇列，稍後會自動查價',
  backoff: 'DLsite 暫時無法連線，稍後會自動重試',
  notTracked: '這個作品不在追蹤清單裡',
  paused: '這個作品已暫停追蹤',
  syncing: '同步進行中，請稍後再試',
  noDlsiteTab: '請先開啟（或重新整理）任一 DLsite 頁面再同步',
  notEmpty: '同步狀態已經改變，沒有清空',
  unknownCoupon: '這張券已經不在了',
};
export const reasonText = (reason: string) =>
  REASON_TEXT[reason] ?? (/^http\d+$/.test(reason) ? `DLsite 回應錯誤（${reason.slice(4)}）` : REASON_TEXT.failed);
