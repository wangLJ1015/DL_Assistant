// 儀表板、試算頁與設定頁共用的樣式。
const BASE =
  'inline-flex items-center justify-center gap-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 aria-disabled:opacity-50';

/** 一般按鈕。 */
export const BUTTON = `${BASE} border border-line-strong bg-surface px-3 py-1.5 text-ink-soft hover:bg-raised hover:text-ink`;
/** 主要動作：一個區塊最多一個。 */
export const BUTTON_PRIMARY = `${BASE} bg-accent-solid px-3 py-1.5 text-white hover:brightness-110`;
/** 沒有外框的次要動作。 */
export const BUTTON_QUIET = `${BASE} px-2 py-1.5 text-ink-muted hover:bg-raised hover:text-ink`;
/** 三選一之類的分段切換：外框與每一個選項（裡面放 sr-only 的 radio）。 */
export const SEGMENTS = 'flex rounded-lg border border-line bg-raised p-0.5';
export const SEGMENT =
  'relative flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap text-ink-muted hover:text-ink has-checked:bg-surface has-checked:font-medium has-checked:text-ink has-checked:shadow-sm has-checked:ring-1 has-checked:ring-line-strong has-focus-visible:outline-2 has-focus-visible:outline-accent';
export const FIELD =
  'rounded-lg border border-line-strong bg-surface text-xs text-ink placeholder:text-ink-muted focus-visible:outline-2 focus-visible:outline-accent';

export const PAGE = 'mx-auto max-w-6xl px-4 py-6 text-sm text-ink sm:px-6';
export const CARD = 'rounded-xl border border-line bg-surface shadow-xs';
