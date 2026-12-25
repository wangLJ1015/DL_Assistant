// background → content script 的訊息（§3.2.4）：只有 `syncNow`。lib/messages.ts 會轉出這裡的定義。
import { z } from 'zod';

export const toContentMessageSchema = z.discriminatedUnion('type', [z.object({ type: z.literal('syncNow') }).strict()]);
export type ToContentMessage = z.infer<typeof toContentMessageSchema>;

/**
 * 只接受同一個擴充功能、不是從 content script 來的訊息。擴充功能頁面用 tabs.sendMessage 送的也沒有 tab（實測），
 * 會被接受；沒有影響：能不能略過 6 小時只看 background 自己記下的 pendingManual。
 */
export function isBackgroundSender(sender: { id?: string; tab?: unknown }, runtimeId: string): boolean {
  return sender.id === runtimeId && sender.tab === undefined;
}
