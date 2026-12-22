// F13 從連結查史低（§4.1、§7.1）。background 專用。
import { browser } from 'wxt/browser';
import { workIdFromUrl } from './ids';
import { extPageUrl, openPopupWindow } from './nav';

export const LOOKUP_MENU_ID = 'lookup';

/** 只在 runtime.onInstalled 呼叫：右鍵選單會保留，重複建立同一個 id 會出錯（§4.1）。 */
export async function installContextMenu(): Promise<void> {
  await browser.contextMenus.removeAll();
  browser.contextMenus.create(
    {
      id: LOOKUP_MENU_ID,
      title: 'DL_Assistant：查史低',
      contexts: ['link'],
      documentUrlPatterns: ['https://www.dlsite.com/*'],
      targetUrlPatterns: ['https://www.dlsite.com/*/work/=/product_id/*'],
    },
    () => {
      const e = browser.runtime.lastError;
      if (e) console.error('[DL_Assistant] 右鍵選單建立失敗', e.message);
    },
  );
}

/** 只從連結網址取作品編號，不 fetch 也不開啟 linkUrl 本身（§7.1）。不是作品頁的連結不做任何事。 */
export async function handleContextMenuClick(info: { menuItemId: string | number; linkUrl?: string }): Promise<void> {
  if (info.menuItemId !== LOOKUP_MENU_ID || info.linkUrl === undefined) return;
  const id = workIdFromUrl(info.linkUrl);
  if (id) await openPopupWindow(extPageUrl('lookup', { id }));
}
