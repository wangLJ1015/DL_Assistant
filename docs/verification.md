# DL_Assistant 待驗證事項

> 本文件是 [SPEC.md](../SPEC.md) 的一部分。章節編號沿用 SPEC.md，文中的「§x.y」可能在 SPEC.md 或 `docs/` 的其他檔案裡（對照見 SPEC.md 開頭）。

## 10. 待驗證事項（實作前要先確認）


| 項目 | 要確認的事 |
|---|---|
| 加入購物車按鈕 | 各分站（maniax、home、books…）按鈕的 DOM 結構是否一致；是否用 AJAX 加入、不換頁；加入購物車是不是 GET 連結 |
| 列表頁的加入購物車按鈕 | 搜尋、排行榜頁的按鈕結構，以及作品編號在哪個元素 |
| 購物車頁面 | 網址與作品編號在 DOM 裡的位置 |
| 分站差異 | 用 `maniax` 路徑查 `home` 的作品是否都查得到（目前實測可以） |
| 預購與套組作品 | `is_reserve_work`、套組作品的價格欄位是否不同 |
| `discount_end_date` | 用年底跨年的活動實測 §5.5 的補年份規則 |
| DLWatcher 覆蓋率 | 冷門或新作品是否查得到（查不到時只用自己的紀錄）。M3 抽查 3 件 2026 年的新作品，2 件 404 |
| ~~優惠券頁面~~ | ✅ 已確認：有 JSON API，見 §5.4 |
| **用券規則**（試算正確性的關鍵） | 見 §10.1 與 §10.2 |
| ~~作品類型欄位~~ | ✅ 已確認：商品 API 有 `site_id`、`work_type`、`custom_genres` |
| まとめ買い（組合折扣） | API 的 `bulkbuy_key` 代表有組合折扣活動，試算不計入，只提示「這幾件有組合折扣」（M8 已實作） |

> 用券規則會先從 DLsite 的說明頁與優惠券頁面上的文字確認，再用購物車實際操作驗證（由你自己操作）。§12 的演算法把這些規則都做成參數，確認後只要改設定，不用改演算法。

用券規則的已確認與未確認事項（§10.1、§10.2）見 [planner.md](planner.md)。

### 10.3 實作時要確認的平台行為

| 項目 | 要確認的事 | 時機 |
|---|---|---|
| ~~收緊的 CSP~~ | ✅ M1（Chrome 157）：manifest 被接受；`<form>` 送出、外部 CSS、`img.dlsite.jp` 以外的圖片、對 `/home/mypage/coupon` 的 fetch 都被擋（請求沒有送出）；service worker 對白名單外路徑的 fetch 也被擋；`img.dlsite.jp` 的作品圖片可以載入（v0.9 補上正向檢查）。`pnpm verify:chrome` 重跑 | M1 |
| ~~`minimum_chrome_version`~~ | ✅ M1：manifest 被接受 | M1 |
| `storage.local` 存取層級 | ✅ M1（Chrome 157）：設定後 content script 的 `chrome.storage.local.get` 失敗（「Access to storage is not allowed from this context.」），`storage.session` 也一樣。background 記在 `storageLock` 的結果是成功。**未確認**：Chrome 120 本身（實測用 157；MDN 寫這個方法只支援 `storage.session`，必須實測）、重開瀏覽器後存取層級是否保留。v0.8 寫「每次啟動都會重設，結果不影響安全性」不成立：當時沒有 `onStartup`，瀏覽器重開後到 service worker 第一次被喚醒之前沒有人重設。v0.9 加上 `onStartup`，並在失敗時記錄、popup 顯示警告 | M1 |
| ~~開發模式 CSP~~ | ✅ M1：**會擋**。開發模式下 `connect-src` 擋住 HMR 的 `ws://localhost:3000`，`style-src 'self'` 擋住 Vite 注入的 `<style>`（樣式完全沒套用）。改成只在開發伺服器放寬（§7.1 `DEV_MANIFEST_CSP`），放寬後沒有違規；`check-manifest` 確認發佈版沒有 `'unsafe-inline'` | M1 |
| ~~`meta refresh`~~ | ✅ M1：以程式插入擴充功能頁面的 `<meta http-equiv=refresh>` **會導覽**（CSP 擋不住），lint 規則必須保留 | M1 |
| ~~`externally_connectable`~~ | ✅ M1：manifest 被接受 | M1 |
| ~~zod 4~~ | ✅ M1：popup 與 background 跑完整的解析流程，沒有任何 CSP 違規或例外。v0.9：`verify:chrome` 改成只排除刻意觸發違規的區段（以發生先後判斷，不比對訊息內容）；改了之後抓到測試自己的 `*.css` 攔截規則擋掉了 popup 本身的樣式表，已修正 | M1 |
| ~~fetch 與 User-Agent~~ | ✅ M1：在擴充功能頁面 fetch 時指定 `User-Agent`，實際送出的仍是瀏覽器的 UA（無法覆寫） | M1 |
| ~~pnpm~~ | ✅ M1：固定 `pnpm@12.21.0`。`minimumReleaseAge`、`trustPolicy: no-downgrade`、`strictDepBuilds`、`allowBuilds` 都生效（`trustPolicy` 擋下了 puppeteer → `chromium-bidi` 的信任降級，因此不使用 puppeteer） | M1 |
| ~~content script 模組清單~~ | ✅ M2：WXT 的 unlisted script 建置中，Vite plugin 的 `generateBundle` 取得到 chunk 的 `modules`（含每個模組的 `renderedLength`），輸出 `.output/content-modules.json` | M2 |
| ~~service worker 的 `location`~~ | ✅ M1：WXT 輸出的 background 裡 `globalThis instanceof ServiceWorkerGlobalScope` 為 true、`location.protocol` 是 `chrome-extension:` | M1 |
| ~~作品編號~~ | ✅ 分站（M1，2026-11-23）：`maniax`、`home`、`books`、`pro`、`soft`、`girls`、`girls-pro`、`girls-drama`、`bl`、`bl-pro`、`bl-drama`、`appx` 的作品頁網址都留在 www.dlsite.com；`comic` 轉址到 `www.comipo.app`（排除）；`aix`、`ecchi-eng` 不是作品頁；分站名稱含連字號，§3.2.2 的路徑 regex 已放寬。`maniax` 路徑能開 `home` 的作品。✅ M6（2026-12-22，未登入、唯讀）：`home`、`books`、`soft`、`pro`、`app`、`appx`、`girls`、`bl`、`girls-drama`、`girls-pro-touch` 的排行榜只出現 `RJ`、`BJ`、`VJ`（6 或 8 碼），沒有其他前綴；`RE` 這次沒看到，保留。手機版是 `/<分站>-touch/work/=/product_id/<ID>.html`，對電腦版 User-Agent 也回 200（在電腦瀏覽器打開 `home-touch` 會由前端轉回電腦版）。這是抽查排行榜，不是完整的清單 | M1、M6 |
| 擴充功能來源 | ✅ M1：以分頁開啟的 popup.html 送訊息時 `sender.origin` 是 `chrome-extension://<id>`、`sender.url` 以 `getURL('')` 開頭（帶 `tab`）。✅ M6（Chrome 159）：`windows.create` 開的 `lookup.html` 視窗與分頁裡的 `lookup.html`，訊息都被接受。**未確認**：真正的 popup 視窗（headless 無法開啟，CDP 也點不到工具列；`verify:m6` 把 `popup.html` 開在背景分頁來測「查詢這個作品」） | M1、M6 |
| ~~商品 API~~ | ✅ M1（2026-11-23）：最外層是以編號為 key 的物件；**全部編號都不存在時是 `[]`**；不存在的編號直接不出現（不是 `null`、也不會整批錯誤）；沒有打折時 `campaign_id`、`discount_rate`、`discount_end_date` 不出現；`%2C` 接受。另外：`product_id` 含 `__proto__` 時回 403 HTML（WAF），`assertAllowed` 不會送出這種請求；沒有圖的作品 `work_image` 是 `//www.dlsite.com/images/web/home/no_img_main.gif`（依 §3.2.2 換成預設圖）。`RJ99999999` 是 DLsite 的測試作品（「TestWork839」），不能當作「不存在的編號」測試 | M1 |
| ~~content script 排除路徑~~ | ✅ M2（2026-11-23，未登入）：立即購買 `/<分站>/pay/member/=/relayout/cart/buynow/…`、マイページ `/<分站>/mypage/…`、登入 `/<分站>/login/…`、註冊 `/<分站>/regist/user`，寫進 `exclude_matches`（v0.11 起結尾不要求斜線，見 §3.2.5）；購物車頁 `/<分站>/cart/`（各分站共用），作品是 `ul.cart_list > li.cart_list_item[data-product-id]`（推薦區也有 `data-product_id`，不能用）；加入購物車：列表頁 `a.btn_cart[href="/<分站>/cart/=/product_id/<ID>.html"]`（GET）、作品頁 `button.btn_cart[data-ga4-ref="cart_add"]`（沒有 href，送 `POST /api/cart/<分站>/add`），寫進 `selectors.ts` 與打包掃描。`verify:m2` 確認 9 個排除網址（`/home/mypage`、`/home/mypage/`、`/home/mypage/setting`、`/home/pay`、立即購買、`/home/login`、`/home/login/=/…`、`/home/regist`、`/home/regist/user`）都沒有注入 content script（v0.10 只測了 2 個，`/home/mypage` 這種沒有結尾斜線的其實沒擋到）。**未確認**：登入後才出現的帳號頁路徑、從購物車頁按「購入手続きへ」（表單 POST 到 `/<分站>/cart`）之後的付款頁網址 | M2 |
| ~~`onMessage` 非同步回應~~ | ✅ M2：用 `ServiceWorker.stopAllWorkers` 停掉 service worker 後，content script 的 `cartSnapshot` 會喚醒它並正常處理（`return true`＋`sendResponse`）。✅ M6（Chrome 159 headless、假頁面）：`load` 之後徽章出現的時間（含 `badgeInfo` 的回覆），service worker 執行中 15～24 毫秒，冷啟動 33～44 毫秒（v0.20 起每次都先確認 service worker 的 target 已經消失才量）。✅ v0.20：重新載入擴充功能後，舊分頁的 `runtime.sendMessage` 失敗，徽章顯示請重新整理頁面。**未確認**：已追蹤與未追蹤的作品，`badgeInfo` 的回覆時間差（程式讀同樣的資料，但沒有量測過差距） | M2、M6 |
| ~~`sender.url`~~ | ✅ M2（Chrome 157）：頁面 `history.pushState` 到 `/home/cart/` 之後，content script 送的訊息 `sender.url` 仍是文件載入時的網址（不會改變），頁面無法讓 `cartSnapshot` 的頁面檢查誤判。v0.11 起 `verify:m2` 把它當成檢查項目（v0.10 只印出來） | M2 |
| service worker | ✅ M3（Chrome 157，2026-11-23）：用 CDP 在瀏覽器層級攔住 DLWatcher 請求、不附加到 service worker、清掉 `drain` alarm，請求 75 秒沒有回應時 service worker **沒有**被終止。Chrome 文件寫「fetch 回應超過 30 秒」可能被終止，所以設計不依賴這個行為：`apiGet` 30 秒逾時、處理中一直有 `drain` alarm、進度每一步寫回（§3.1、§4.1）。`verify:m3` 確認：處理到第 3/10 件時 `stopAllWorkers`，`drain` alarm 叫醒後從中斷處做完、每件只請求一次；一直不回應的請求 30 秒後放棄、約 90 秒後重試並存好（v0.14 起瀏覽器層級攔截不到時這一項算失敗，不會什麼都沒測就顯示成功） | M3 |
| ~~DLWatcher 日期~~ | ✅ M3（2026-11-23）：`toISOString()` 格式的 UTC 字串；欄位在 `lowestPrice.start／end`（不在 `priceInfo` 裡）；進行中的特價，`end` 是**最後一次看到這個價格的時間**（不是未來的結束時間）。走勢點 `x`、`y` 是字串；不存在的作品回 404 HTML（§5.2） | M3 |
| `storage.local.set` 多個 key | ✅ M4（Chrome 158，2026-11-24）：`verify:m4` 在 service worker 裡不停用一次 `set` 寫兩個各約 1 MB 的 key（版本號遞增），1.5～3.5 秒後用 `taskkill /F /T` 強制結束整個 Chrome，同一個 profile 重開後讀回，4 輪兩個 key 的版本都一致（每輪約寫了 20～100 次）。這是實測，不是證明；Chrome 的 `storage.local` 底層是 LevelDB，一次 `set` 以一個 write batch 寫入，和實測結果相符。§4.2 的「一批一次 `set`」維持不變。另外確認：CDP `Extensions.loadUnpacked` 載入的擴充功能重開瀏覽器後不會保留，同一個路徑重新載入得到同一個 ID，`storage.local` 的資料還在 | M4 |
| DLsite 圖片 | ✅（popup，Chrome 157）：擴充功能頁面以 `referrerPolicy="no-referrer"` 載入 `img.dlsite.jp` 的作品圖片成功（`verify:chrome`）。**仍未確認**：儀表板一次載入大量作品縮圖時是否被 DLsite 限流（`verify:m5` 的圖片是 CDP 回應的 1×1 GIF，沒有真的連 `img.dlsite.jp`，離線測不到限流）。`WorkImage` 已 `loading="lazy"`，載入失敗換預設圖，先降低風險；真要確認得在登入狀態、真的追蹤清單較多時，看 DLsite 是否回 429／空圖 | M5 |
| M5 儀表板 | ✅ M5（Chrome 159，2026-12-22）：`verify:m5` 以 CDP 回應假資料，13/13 通過（v0.23）。15 件作品、1024×813 的視窗下，走勢圖在展開的那一列下面而且看得到；`scrollIntoView()` 在 Chrome 159 回傳 Promise（TypeScript 的型別是 `void`），不能直接當 `useEffect` 的回傳值。確認 popup 的「開啟儀表板」按鈕會開啟 `dashboard.html`；表格列出全部 3 件追蹤作品、等待建議、最近的通知；點「走勢」後 Chart.js 沒有拋錯，而且 canvas 上有線條顏色的像素；`?n=<存在的 ID>` 只顯示通知涵蓋的 2 件、排除第 3 件，`?n=<不存在的 ID>` 顯示全部、不報錯。`M5_SCREENSHOT=<路徑>` 可以另存畫面。**未確認**：虛線（沒查價的期間）在畫面上的樣子只有 `lib/chart.ts` 的單元測試；列內的設定目標價／暫停／重新查價／移除沒有實機點過 | M5 |
| ~~注入 UI 的樣式~~ | ✅ M6（2026-12-22）：真實的 DLsite 作品頁沒有 CSP（回應標頭與 meta 都沒有）。`verify:m6` 另外用 `style-src 'self'` 的假頁面確認：頁面自己插入的 `<style>` 被擋，content script 放進 closed shadow root 的 `<style>` 仍然有效（Chrome 159），所以不需要改用 `adoptedStyleSheets` | M6 |
| ~~作品頁的價格區塊~~ | ✅ M6（2026-12-22，未登入）：`.c-purchaseBox__main`，在 `.c-purchaseSide__main` 裡，寬約 186px；`books`、`soft` 與 `*-touch` 的 HTML 也有；預告頁 `/announce/` 沒有。用建置好的擴充功能在一件作品的真實頁面測過：`load` 後約 2 毫秒插入，之後 6 秒沒有被 Vue 移除，擴充功能沒有發出請求；按「查史低」後只發出商品 API 與 DLWatcher 各一次（由 CDP 攔下回應）。推薦區的作品連結是整頁載入，沒有看到不換頁的導覽。❗ v0.39（2026-12-31，Chrome 159 headless，一件作品的真實頁面，未登入，付款與帳號頁的請求都擋下）更正：上面「沒有被移除」只代表那一次 hydration 比徽章早。把 `DOMContentLoaded` 之後的腳本與資料延後 5 秒，v0.38 的徽章 3 次都讓購買按鈕消失（按鈕變成徽章的子節點、高度 0）；手機版不延後也會讓價格旁邊那一塊消失。改放最後面之後，電腦版延後 8 次、不延後 1 次按鈕都在；徽章被移除時 1 毫秒內補回。同時跑四個 Chrome 時徽章最晚在 `load` 之後約 10 秒才出現，有一輪截圖時電腦版與手機版都還沒出現徽章（重跑都有，推測是還沒插入，沒有查證）。`.c-purchaseSide__main` 是直向 flex、價格區塊是 `display: contents`、靠 `order` 排列，所以 v0.38 的徽章也跑到價格上方。**未確認**：登入狀態 | M6 |
| ~~右鍵選單~~ | ✅ M6（Chrome 159，Windows）：`tests/e2e/check-context-menu.ts` 開有視窗的 Chrome，用 Windows UI Automation 讀原生選單。含 `/=/` 的作品連結有「DL_Assistant：查史低」，按下去開啟 `lookup.html?id=<連結的作品>`；社團頁連結沒有這一項。`verify:m6` 另外用同一個 match pattern 的 `tabs.query` 間接檢查（不需要桌面環境） | M6 |
| 優惠券 API（M7） | ✅ 未登入（2026-12-22，在 DLsite 首頁以頁面的 `fetch` 加 `redirect: 'manual'` 試一次）：`type` 是 `opaqueredirect`、狀態 0，判定為未登入；頁面沒有註冊 service worker，請求不會經過它。✅ 券文的語言（2026-12-31，使用者提供的「クーポン管理」頁面與購物車內容，中文介面，持有 20 張）：券名與使用條件是中文，活動廠商的券名仍是日文；沒有看過 API 的原始回應。**未確認**（需要登入的帳號）：真的回應能不能全部解析、儀表板的張數與內容是否和「クーポン管理」一致；登入但沒有券時是否回傳 `[]`；`payment` 型的 `distribute_targets` 在最外層還是 `conditions` 裡、是不是字串陣列（程式只接受最外層的字串陣列，不符時標成「適用範圍無法解析」）；手機版頁面 | M7 |
| ~~Resource Timing~~ | ✅ M7（Chrome 159，`verify:m7`）：content script 的優惠券請求**不會**出現在頁面的 `performance.getEntriesByType('resource')`；對照組（同一頁由頁面自己發的 fetch，同樣由 CDP 回應）會出現。頁面改寫過的 `window.fetch`、`message` 事件、`MutationObserver` 也都沒有看到同步 | M7 |
| ~~`tabs.sendMessage` 的 `sender`~~ | ✅ M7（Chrome 159）：background 送的是 `{ id, url: …/background.js, origin }`，分頁裡的 `popup.html` 送的是 `{ id, url: …/popup.html, origin }`，兩者都沒有 `tab`，不能用 `sender.tab` 分辨（影響見 security.md §3.2.4） | M7 |
| ~~不回應的分頁~~ | ✅ M7（Chrome 159.0.8154.113，2026-12-25，`verify:m7`）：被凍結的分頁對 `tabs.sendMessage` 不回覆、也不報錯（送出後 4 秒沒有任何結果；審查時等了 340 秒），`tabs.query` 的 `frozen` 會是 `true`（凍結後要等一下才更新）；停在 `alert()` 的分頁同樣不回應，要靠 3 秒逾時才會換下一個。**未確認**：凍結是用 CDP 的 `Page.setWebLifecycleState` 強制的，Chrome 自己多常凍結分頁不知道；`tabs.frozen` 在較舊的 Chrome 沒有，那時只靠逾時 | M7 |
| ~~WXT worker~~ | ✅ M8（WXT 0.21、Chrome 159，2026-12-25）：`new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` 打包成獨立的 `assets/worker-*.js`，在擴充功能頁面、現在的 CSP 下可以執行（`verify:m8`）。另外看到：頁面裡的程式用 `blob:` 網址建立 worker 也沒有被 `script-src 'self'` 擋下；程式沒有用到，這也要先能在頁面裡執行程式才做得到 | M8 |
| ~~blob 下載~~ | ✅ M9（Chrome 159，2026-12-25，`verify:m9`）：擴充功能頁面在現在的 CSP 下，用真的滑鼠點擊 `<a download>` 的 `blob:` 網址可以下載，檔名照 `download` 屬性，沒有 CSP 違規（CSP 違規只出現在 CDP 的 `Log.entryAdded`、`source: 'security'`，不是例外也不是 console.error；v0.29 起腳本有監聽，並以故意違規一次當對照組）；`URL.revokeObjectURL()` 之後那個網址就讀不到 | M9 |
| ~~設定頁~~ | ✅ M10（Chrome 159，2026-12-25，`verify:m10`）：WXT 由 `src/entrypoints/options/` 產生 `options_ui`，`chrome.runtime.openOptionsPage()` 會在分頁開啟 `options.html`。`chrome.storage` 讀回的物件，欄位順序和寫入時不同（依字母排序），測試不能用 `JSON.stringify` 比對。縮短查價週期之後，如果已經超過新的週期，service worker 停掉後開一個 DLsite 頁面就會查一次；沒超過就不會（v0.33）。**未確認**：在 `chrome://extensions` 按「擴充功能選項」（只用 `openOptionsPage()` 測過） | M10 |
| `declarativeNetRequest` | 擴充功能發起的導覽（`location.href`、`tabs.create`）的 `initiator` 是什麼，能否只擋擴充功能自己對 `/home/mypage/coupon` 的導覽，而不影響你自己手動開啟 | 第二階段 |
| ~~CDP 附加 service worker（實機驗證工具）~~ | ✅（Chrome 158.0.8127.37 headless，2026-11-24，探測腳本 5 次）：`Extensions.loadUnpacked` 回傳時，擴充功能的 service worker target 可能還沒出現（約 30～50 毫秒後才有 `Target.targetCreated`）；附加後第一次 `Runtime.evaluate` 每次都是 `ReferenceError: chrome is not defined`，約 50～100 毫秒後才有 `chrome.storage`。附加中的 service worker 被 `ServiceWorker.stopAllWorkers` 停止時，target 從 `Target.getTargets` 消失，但**沒有** `Target.targetDestroyed`，也沒有 `Target.detachedFromTarget`；送到那個 session 的指令（已送出的和之後送的）一直沒有回應，也沒有錯誤。`verify:*` 偶爾沒有輸出、一直不結束，最可能就是這個原因（附加的 service worker 在指令進行中被停止或替換）。因此 `tests/e2e/cdp.ts` 改成：每個指令都有逾時（預設 60 秒，可用 `CDP_TIMEOUT_MS` 調整）；送到 session 的指令等超過 3 秒，就用 `Target.getTargets` 確認 target 還在；`attachServiceWorker()` 重試到 `chrome.storage.local` 可以用才回傳；每支腳本有整體時間上限（`VERIFY_TIMEOUT_MS`）。**未確認**：原本那兩次卡住都沒有重現（m2 舊版連跑 10 次、新版 11 次，m1、m3、m4 新版各 3～6 次，全部通過），所以 m1 卡在哪一個指令、m2 為什麼完全沒有輸出，都還不確定 | 實機驗證工具 |
| 台幣匯率（F11） | ✅（2026-12-26，Chrome 159，`verify:chrome`）：真的商品 API 回應推算得出匯率 0.20375，popup 以台幣顯示現價。同一件作品 2026-11-23 的 fixture 是 0.20752，表示 DLsite 會更新匯率。**未確認**：DLsite 多久更新一次、和結帳時信用卡或其他付款方式實際用的匯率差多少 | v0.34 |
| 發行日期（F7、F15） | ✅（2026-12-27，未登入，唯讀）：商品 API 的 `regist_date` 就是商品資料的販売日，日本時間。比對 4 件（`RJ01014447` 與 3 件當天的新作），伺服器回傳的 HTML 都相同。**DLsite 的作品頁在瀏覽器裡會換成使用者的時區**：時區是台灣時，`2023-01-16 00:00` 顯示成 2023 年 1 月 15 日。擴充功能一律顯示日本的日期。`RJ99999999`（名稱是 TestWork839、沒有封面的測試作品）是 null |
