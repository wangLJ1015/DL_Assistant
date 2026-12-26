// F11 金額的顯示：台幣為主、日圓放旁邊。擴充功能頁面的金額一律用 <Money>，匯率由 <RateProvider> 讀一次、跟著 storage 更新。
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { isoToMs, localMonthDayTime } from '../lib/dates';
import type { ExchangeRate } from '../lib/models';
import { formatTwd, formatYen, toTwd } from '../lib/money';
import { readExchangeRate, STORAGE_KEYS } from '../lib/storage';

const RateContext = createContext<ExchangeRate | undefined>(undefined);
/** 目前的匯率；還沒查過價時是 undefined。 */
export const useRate = (): ExchangeRate | undefined => useContext(RateContext);

/** 匯率超過這麼久沒有更新就標示出來（沒有查價就不會更新）。 */
const RATE_STALE_MS = 24 * 3_600_000;

/** 放在每個頁面的最外層。讀到匯率（或確定沒有）才畫內容，金額不會先閃一下日圓。 */
export function RateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ rate: ExchangeRate | undefined }>();
  useEffect(() => {
    let alive = true;
    const load = () =>
      void readExchangeRate()
        .catch(() => undefined)
        .then((rate) => {
          if (alive) setState({ rate });
        });
    load();
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && STORAGE_KEYS.exchangeRate in changes) load();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  if (!state) return null;
  return <RateContext.Provider value={state.rate}>{children}</RateContext.Provider>;
}

interface MoneyProps {
  /** 日圓金額。 */
  yen: number;
  /** 放在金額前面的符號（+、−）。 */
  sign?: string;
  /** 主要金額的樣式。 */
  className?: string;
  /** 日圓放在下一行（表格）。 */
  stacked?: boolean;
}

/** 「NT$282（¥1,386）」；還不知道匯率時只寫日圓。 */
export function Money({ yen, sign = '', className, stacked = false }: MoneyProps) {
  const rate = useRate();
  const main = `whitespace-nowrap ${className ?? ''}`;
  if (!rate)
    return (
      <span className={main} data-testid="money">
        {`${sign}${formatYen(yen)}`}
      </span>
    );
  return (
    <span data-testid="money">
      <span className={main}>{`${sign}${formatTwd(toTwd(yen, rate))}`}</span>
      {stacked ? (
        // 換行放的時候不畫括號，才會和上面的台幣對齊；文字還在，複製與螢幕閱讀器讀到的都一樣
        <span className="block text-xs font-normal whitespace-nowrap text-ink-muted">
          <span className="sr-only">（</span>
          {formatYen(yen)}
          <span className="sr-only">）</span>
        </span>
      ) : (
        <span className="text-xs font-normal whitespace-nowrap text-ink-muted">{`（${formatYen(yen)}）`}</span>
      )}
    </span>
  );
}

/** 用的是哪一次的匯率。每個有金額的頁面放一次。 */
export function RateNote({ className = 'mt-2 text-xs text-ink-muted' }: { className?: string }) {
  const rate = useRate();
  if (!rate)
    return (
      <p className={className} data-testid="rate-note">
        還沒有匯率，金額先以日圓顯示，下次查價後會換算成台幣。
      </p>
    );
  const stale = Date.now() - isoToMs(rate.at) > RATE_STALE_MS;
  return (
    <p className={className} data-testid="rate-note">
      台幣以 1 日圓 = NT${rate.twdPerJpy.toFixed(4)} 換算（DLsite 的匯率，{localMonthDayTime(rate.at)} 查到）
      {stale && <span className="text-warn">，超過 24 小時沒有更新</span>}
      。每個金額各自四捨五入，相加可能和合計差幾元；實際金額依結帳時的匯率與付款方式。
    </p>
  );
}
