import type { PriceSnapshot } from '../lib/models';

/** F11 台幣參考價：DLsite 商品 API 給的 zh_TW 價格，和日圓現價同一次查到。沒有這個資料時不顯示。 */
export function TwdPrice({ snapshot: s, className = 'text-xs text-gray-500' }: { snapshot: PriceSnapshot; className?: string }) {
  if (!s.available || s.priceTwd === undefined) return null;
  return (
    <span className={className} title="DLsite 提供的參考價；實際金額依結帳時的匯率與付款方式" data-testid="twd-price">
      約 NT${s.priceTwd.toLocaleString('en-US')}
    </span>
  );
}
