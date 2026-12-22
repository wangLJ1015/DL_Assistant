// §3.2.1 含 HTML 的外部欄位（優惠券的 condition_info）轉成純文字。
// 只在 content script 使用（service worker 沒有 DOMParser）；整個專案只有這個檔案可以用 DOMParser（ESLint 強制）。
// 解析出的節點只讀 textContent，不能放進任何文件：節點一進入活的文件，<img onerror> 就會執行。
import { truncateChars } from './schema';

/** 解析前先截斷原始 HTML（整份回應的上限是 1 MB，單一欄位不該這麼長）。 */
const MAX_HTML_CHARS = 100_000;

/** 空白正規化：連續空白（含全形空白、換行）合併成一個半形空白。 */
export function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function htmlToText(html: string, maxChars: number): string {
  // textContent 不會替 <br>、</p> 補空白，兩行會黏在一起；先在標籤前補一個空白（只影響文字，結果不會再當成 HTML）。
  const spaced = html.slice(0, MAX_HTML_CHARS).replace(/<(?=br\b|\/(?:p|div|li|tr|td|th|h[1-6])\b)/gi, ' <');
  const doc = new DOMParser().parseFromString(spaced, 'text/html');
  for (const el of doc.querySelectorAll('script, style, template, noscript, iframe, object')) el.remove();
  return truncateChars(normalizeSpaces(doc.body.textContent), maxChars);
}
