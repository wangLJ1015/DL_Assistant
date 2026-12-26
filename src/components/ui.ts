// 儀表板共用的按鈕樣式。
const BASE =
  'inline-flex items-center justify-center gap-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 aria-disabled:opacity-50';

/** 一般按鈕。 */
export const BUTTON = `${BASE} border border-line-strong bg-surface px-3 py-1.5 text-ink-soft hover:bg-raised hover:text-ink`;
/** 主要動作：一個區塊最多一個。 */
export const BUTTON_PRIMARY = `${BASE} bg-accent-solid px-3 py-1.5 text-white hover:brightness-110`;
/** 沒有外框的次要動作。 */
export const BUTTON_QUIET = `${BASE} px-2 py-1.5 text-ink-muted hover:bg-raised hover:text-ink`;
