// content script 等待頁面狀態的小工具。

/** document_start 時 DOM 還沒解析完；等 DOMContentLoaded。 */
export function domReady(): Promise<void> {
  if (document.readyState !== 'loading') return Promise.resolve();
  return new Promise((resolve) => document.addEventListener('DOMContentLoaded', () => resolve(), { once: true }));
}

/** 頁面的資源都載入完（load 事件），最多等 `maxMs`。 */
export function pageLoaded(maxMs: number): Promise<void> {
  if (document.readyState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, maxMs);
    window.addEventListener(
      'load',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** 預渲染中的頁面送的訊息會被 background 拒絕（documentLifecycle 不是 active），等使用者真的打開再送。 */
export function whenVisible(): Promise<void> {
  const doc = document as Document & { prerendering?: boolean };
  if (doc.prerendering !== true) return Promise.resolve();
  return new Promise((resolve) => document.addEventListener('prerenderingchange', () => resolve(), { once: true }));
}

/** 等選擇器選到的元素出現；逾時回傳 false。 */
export function waitForElement(selector: string, timeoutMs: number): Promise<boolean> {
  if (document.querySelector(selector)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(selector)) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve(true);
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      resolve(false);
    }, timeoutMs);
    observer.observe(document, { childList: true, subtree: true });
  });
}
