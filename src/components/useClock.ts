import { useEffect, useState } from 'react';

/**
 * 顯示用的「現在」：每分鐘更新一次，切回這個分頁、按鍵或點擊時也更新。試算用的時間另外算，才不會一直重算。
 * `nextChange`：畫面下一次要改變的時間（合購活動開始、結束），到了就更新，不用等下一分鐘。
 */
export function useClock(nextChange?: (nowMs: number) => number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 不到 1 秒就不更新
    const tick = () => setNow((prev) => (Math.abs(Date.now() - prev) < 1000 ? prev : Date.now()));
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    document.addEventListener('click', tick, true);
    document.addEventListener('keydown', tick, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      document.removeEventListener('click', tick, true);
      document.removeEventListener('keydown', tick, true);
    };
  }, []);
  useWakeAt(nextChange?.(now), now, setNow);
  return now;
}

/** setTimeout 的上限（約 24.8 天）；更久的先醒來一次再繼續等。 */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** 到 `next` 那個時間（券到期、特價截止…）時更新 `nowMs`。 */
export function useWakeAt(next: number | undefined, nowMs: number, setNowMs: (ms: number) => void): void {
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => setNowMs(Date.now()), Math.min(Math.max(next - Date.now(), 0) + 50, MAX_TIMEOUT_MS));
    // 電腦睡眠過後計時器會晚到：切回這個分頁時補看一次
    const onVisible = () => {
      if (Date.now() >= next) setNowMs(Date.now());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [next, nowMs, setNowMs]);
}
