import { useEffect, useState } from 'react';

/** 顯示用的「現在」：每分鐘更新一次，切回這個分頁、按鍵或點擊時也更新。試算用的時間另外算，才不會一直重算。 */
export function useClock(): number {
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
  return now;
}
