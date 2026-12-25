import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { localMonthDayTime, nowIso } from '../lib/dates';
import { readPriceLogsForExport } from '../lib/db';
import { buildExport, exportFileName, summarizeExport, type ExportSummary } from '../lib/export';
import { readItemsForExport, STORAGE_KEYS } from '../lib/storage';

interface Ready extends ExportSummary {
  /** URL.createObjectURL() 產生的 blob: 網址。 */
  url: string;
  name: string;
  at: string;
}

/** 這些 key 變動代表追蹤清單或查價紀錄可能變了（IndexedDB 沒有變動事件，同 popup 與儀表板）。 */
const WATCHED_KEYS = [STORAGE_KEYS.items, STORAGE_KEYS.snapshots, STORAGE_KEYS.queues] as const;

// F10 匯出（§3.7）。§3.4 第 2 層：可以寫 <a href> 的三個元件之一；href 只能是這裡產生的 blob: 網址。
// 分兩步：按「匯出」先讀資料並顯示提醒（§3.3），再由使用者按下載連結。
export function ExportButton() {
  const [state, setState] = useState<Ready | 'loading' | 'failed' | null>(null);
  /** 開始讀取之後，資料又變了：下載的會是舊內容。 */
  const [changed, setChanged] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const url = typeof state === 'object' ? state?.url : undefined;
  const open = state !== null && state !== 'loading';
  // 換掉、關閉或離開頁面時釋放
  useEffect(() => {
    if (url === undefined) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);

  useEffect(() => {
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && WATCHED_KEYS.some((k) => k in changes)) setChanged(true);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const close = () => {
    setState(null);
    // 面板消失後焦點會掉到 <body>，放回按鈕
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setState(null);
      button.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const prepare = async () => {
    if (state === 'loading') return;
    setState('loading');
    setChanged(false);
    try {
      // 整份讀不到就算失敗；只有幾筆讀不出來時照樣匯出，但要寫明缺了多少（§3.7）
      const [items, logs] = await Promise.all([readItemsForExport(), readPriceLogsForExport()]);
      const file = buildExport(items.items.values(), logs.logs);
      const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
      const at = nowIso();
      setState({
        ...summarizeExport(file, items.unreadable, logs.unreadable),
        url: URL.createObjectURL(blob),
        name: exportFileName(at),
        at,
      });
    } catch (e) {
      console.error('[DL_Assistant] 匯出失敗', e);
      setState('failed');
    }
  };

  return (
    <div className="relative">
      {/* 讀取中用 aria-disabled，不用 disabled：disabled 會讓鍵盤焦點掉到 <body> */}
      <button
        ref={button}
        type="button"
        className="rounded border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-100 aria-disabled:opacity-50"
        aria-disabled={state === 'loading'}
        aria-expanded={open}
        data-testid="export"
        onClick={() => void prepare()}
      >
        匯出
      </button>
      {state !== null && state !== 'loading' && (
        <div
          role="status"
          className="absolute right-0 z-10 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded border border-gray-300 bg-white p-3 text-sm shadow-lg"
          data-testid="export-panel"
        >
          {state === 'failed' ? (
            <p className="text-red-600">讀不到追蹤清單或查價紀錄，沒有匯出。請重新整理這個頁面再試。</p>
          ) : (
            <>
              <p className="rounded bg-amber-100 px-2 py-1 text-amber-900">這份檔案包含你的追蹤清單（可能含 R18 作品），請小心保管。</p>
              <p className="mt-2 text-gray-700">
                {state.items} 件追蹤作品、{state.entries} 筆查價紀錄
                {state.untracked > 0 && `（含 ${state.untracked} 件已經移除的作品）`}。不包含優惠券、設定和通知。
              </p>
              {(state.unreadableItems > 0 || state.unreadableEntries > 0) && (
                <p className="mt-2 text-red-600" data-testid="export-incomplete">
                  這份檔案不完整：
                  {[
                    ...(state.unreadableItems > 0 ? [`${state.unreadableItems} 件追蹤作品`] : []),
                    ...(state.unreadableEntries > 0 ? [`${state.unreadableEntries} 筆查價紀錄`] : []),
                  ].join('、')}
                  的資料損壞，讀不出來，沒有包含在內。
                </p>
              )}
              <p className="mt-2 text-xs text-gray-500">{localMonthDayTime(state.at)} 產生</p>
              {changed && (
                <p className="text-xs text-amber-800" data-testid="export-changed">
                  之後資料有更新，要最新的內容請再按一次「匯出」。
                </p>
              )}
              <a
                href={state.url}
                download={state.name}
                className="mt-2 inline-block rounded bg-blue-600 px-3 py-1 text-white"
                data-testid="export-download"
              >
                下載 JSON 檔
              </a>
            </>
          )}
          <button type="button" className="mt-2 ml-2 text-xs text-gray-500 hover:underline" onClick={close}>
            關閉
          </button>
        </div>
      )}
    </div>
  );
}
