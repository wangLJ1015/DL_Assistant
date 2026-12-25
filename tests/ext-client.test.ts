// 擴充功能頁面送訊息的共用函式（lib/ext-client.ts）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { reasonText, send, SETTINGS_TIMEOUT_MS } from '../src/lib/ext-client';

const MSG = { type: 'setSettings', partial: { showBadge: false } } as const;
const mockSend = (impl: () => Promise<unknown>) => vi.spyOn(browser.runtime, 'sendMessage').mockImplementation(impl as never);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('send', () => {
  it('passes the reply on, and turns a missing reply or an error into a reason', async () => {
    mockSend(async () => ({ ok: true }));
    expect(await send(MSG, SETTINGS_TIMEOUT_MS)).toEqual({ ok: true });
    mockSend(async () => undefined);
    expect(await send(MSG)).toEqual({ ok: false, reason: 'noReply' });
    mockSend(() => Promise.reject(new Error('x')));
    expect(await send(MSG)).toEqual({ ok: false, reason: 'failed' });
  });

  it('gives up on a message that is never answered only when a timeout is set (M10 review)', async () => {
    vi.useFakeTimers();
    mockSend(() => new Promise(() => undefined));
    const settled = vi.fn();
    void send(MSG).then(settled); // 查價要等的訊息不設逾時
    const timed = send(MSG, SETTINGS_TIMEOUT_MS);
    void timed.then(() => settled('timed'));
    await vi.advanceTimersByTimeAsync(SETTINGS_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled.mock.calls).toEqual([['timed']]);
    expect(await timed).toEqual({ ok: false, reason: 'timeout' });
    expect(reasonText('timeout')).toContain('不確定');
  });
});
