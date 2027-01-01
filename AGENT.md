# AGENT.md：給接手的 agent

DL_Assistant 是一個 Chrome（MV3）擴充功能：把 DLsite 加入購物車的作品自動列入追蹤、定時查價、顯示史低與走勢、出現優惠時通知，也能依手上的優惠券試算最划算的買法。規格是唯一的依據，程式照規格寫。

**先讀這份，再依任務只讀規格裡相關的章節。** SPEC.md 加上 `docs/` 很長，不要整份讀，用 `grep -n "§4.1\|### 4.1"` 之類的方式找到章節再讀那一段。

## 1. 目前狀態（2027-01-01）

| 里程碑 | 狀態 |
|---|---|
| M1 骨架 | ✅ 完成，依審查修正（v0.9） |
| M2 自動追蹤（購物車偵測、購物車頁同步） | ✅ 完成，依審查修正（v0.11）；popup 作品縮圖（v0.12） |
| M3 史低（DLWatcher、IndexedDB 歷史、自己的 priceLog、查價佇列與退避、`check` alarm 定時查價） | ✅ 完成，依審查修正（v0.14），PR #1 已合併 |
| M4 通知（規則引擎、去重、一批一次寫入再通知、DLWatcher 自動暫停通知、`setPaused`／`setTarget`） | ✅ 完成，依審查修正（v0.16），PR #2 已合併 |
| M5 儀表板（表格、走勢圖、等待建議、最近的通知、`dashboard.html?n=` 篩選、列內管理） | ✅ 完成，依審查修正（v0.18），PR #3 已合併；走勢圖用 Chart.js |
| M6 作品頁徽章與臨時查詢（徽章、「查史低」、popup 查詢、右鍵選單與 `lookup.html`） | ✅ 完成，依審查修正（v0.20），PR #4 已合併；徽章讓購買按鈕消失的問題已修正（v0.39），PR #13 已合併 |
| M7 優惠券同步（content script 呼叫優惠券 API、同步鎖、立即同步、到期提醒、儀表板的券清單） | ✅ 完成，依審查修正（v0.25），PR #5 已合併；還沒有用登入的帳號核對 |
| M8 購買試算（分單＋用券最佳化、`planner.html`、比較表、「留著不用」） | ✅ 完成，依審查修正（v0.27），PR #6 已合併；中文券文在特價作品上用不到的問題已修正（v0.40）；只有 1 件作品、2 張券和 DLsite 的金額核對過 |
| M9 匯出、台幣參考價（v0.34 起改成金額以台幣為主）、popup 的優惠摘要與最近的通知 | ✅ 完成，依審查修正（v0.31），PR #7 已合併 |
| M10 設定頁 `options.html`（查價週期、通知開關、不顯示作品名稱、隱私說明） | ✅ 完成，依審查修正（v0.33），PR #8 已合併 |
| M11 儀表板的外觀（版面、摘要數字、淺色／深色／跟隨系統） | ✅ 完成，依審查修正（v0.36），PR #10 已合併 |
| M12 清單的搜尋、篩選、排序與試算頁的封面圖、深淺色 | ✅ 完成，依審查修正（v0.38），PR #12 已合併 |
| M13 合購活動（作品資料 API、儀表板的標示與篩選、試算頁的提示） | ✅ 完成，依審查修正（v0.43），PR #16 已合併；v0.44（活動名稱、漏斗篩選、封面標示、合購算進試算）依審查修正（v0.45），PR #17 還沒有合併；真的有活動的作品由使用者在擴充功能裡看過，試算和購物車核對過一次 |

v1 的里程碑到 M9 為止，M10 補上規格有寫、但一直沒有介面的設定，M11、M12、M13 是使用者要求的改進；之後是 SPEC.md §9 的「第二階段（選做）」，要做哪一項由使用者決定。

- **目前的工作**（2027-01-01）：PR #1～#16 全部合併（到 v0.43）。v0.44（漏斗篩選、合購活動的名稱與開始時間、合購算進試算、「重新抓取」）在分支 `claude/bulkbuy-filter-panel`，PR #17，已依審查修正（v0.45），等使用者決定合併。之後的下一步由使用者決定；要等使用者親自核對的是第 8 節的登入狀態、優惠券、試算金額、合購。
- 開工前先 `git fetch`，從 `origin/main` 開新分支：本機的 `main` 常常落後，舊的功能分支都已經合併，不要接著用。
- 規格版本：看 SPEC.md 第 3 行；每一版改了什麼看 CHANGELOG.md 最上面幾條。
- `main` 在 GitHub（`wangLJ1015/DL_Assistant`）。CI（`.github/workflows/ci.yml`）在 push 與 PR 時跑格式、lint、型別、單元測試、建置、manifest 檢查，平常約 1 分鐘。一直停在 queued 時先看 githubstatus.com 的 Actions（2026-12-31 因為 GitHub 故障排了 4 個多小時），不要跳過 CI 合併。repo 沒有開 auto-merge，合併用 merge commit，使用者說了才合併。
- 已知但還沒處理的事，見第 8 節。

## 2. 依任務要讀的規格

規格分四個檔案，章節編號跨檔案沿用（SPEC.md 開頭有對照）：

| 檔案 | 內容 |
|---|---|
| `SPEC.md` | §1～§2 功能、§3.1 請求節制、§3.3 隱私、§3.5～§3.7、§4 架構與背景工作、§5 資料來源與資料模型、§6 通知規則、§8 專案結構、§9 里程碑、§11 風險 |
| `docs/security.md` | §3.2 安全（外部資料、URL、回應驗證、訊息、content script）、§3.4 對外請求與帳號操作的邊界、§7.1 manifest、§7.2 建置與供應鏈 |
| `docs/verification.md` | §10.3 各里程碑要實測確認的平台行為（含已確認的結果） |
| `docs/planner.md` | §10.1、§10.2 用券規則、§12 購買試算演算法 |
| `CHANGELOG.md` | 每一版的變更摘要 |

- 碰到徽章或臨時查詢：SPEC.md §3.5、§3.6 最後幾條、§4.1（共用請求時段），security.md §3.2.4、§3.2.5。
- 碰到優惠券：SPEC.md §2 F14、§5.3（`Coupon`、`CouponSyncState`）、§5.4、§6 的 `couponExpiring`，security.md §3.2.1、§3.2.4、§3.4。
- 碰到購買試算：planner.md §12（演算法、測試清單）、§10.1、§10.2，SPEC.md §2 F15、F16。
- 碰到儀表板：SPEC.md §2 F7、§3.6（史低並列、走勢圖的虛線）、§6.2（`dashboard.html?n=` 的檢查、等待建議、最近的通知）、§5.3，security.md §3.2.2、§3.4（連結與圖片元件）。
- 碰到合購活動：SPEC.md §2「F7、F15 合購活動」、§3.1、§4.1、§5.1（作品資料 API）、§5.3（`BulkbuyCampaign`），planner.md §10.2 q～u。
- 碰到通知：SPEC.md §6、§6.1（規則引擎在 `lib/rules.ts`，單元測試照步驟寫）、§6.2（`lib/notify.ts`）、§4.2（一批一次寫入再通知）。
- 碰到 content script：security.md §3.2.4、§3.2.5（規則很多，改之前一定要讀）。
- 碰到任何對外請求：security.md §3.4、§3.1，以及 `src/lib/api/endpoints.ts`。

## 3. 指令

本機的 pnpm 不在 PATH，一律用 corepack，並設環境變數避免互動提示：

```sh
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm check:all     # 格式、lint、型別、單元測試、正式建置、manifest 與打包檢查
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:chrome # M1 實機驗證（先 build；會打一次 DLsite 商品 API、一次作品資料 API 與一次 DLWatcher）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m2     # M2 實機驗證（DLsite 頁面全是 CDP 回應的假頁面，不連網）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m3     # M3 實機驗證（約 4 分鐘，不連網）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m4     # M4 實機驗證（通知＋強制結束 Chrome 的寫入一致性，約 2 分鐘，不連網；M4_PART=notify 或 atomic 只跑一半）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m5     # M5 實機驗證（儀表板，不到 1 分鐘，不連網；M5_SCREENSHOT=<png 路徑> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m6     # M6 實機驗證（徽章與臨時查詢，約 1 分鐘，不連網；M6_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m7     # M7 實機驗證（優惠券同步，約 15 秒，不連網；M7_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m8     # M8 實機驗證（購買試算與 n=15 的計算時間，約 1 分鐘，不連網；M8_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m9     # M9 實機驗證（匯出、台幣顯示、popup 摘要，約 15 秒，不連網；M9_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m10    # M10 實機驗證（設定頁，約 40 秒，不連網；M10_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m11    # M11 實機驗證（儀表板、試算頁與設定頁的外觀與深淺色，不到 1 分鐘，不連網；M11_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m12    # M12 實機驗證（清單的搜尋、篩選、排序與試算頁的封面圖，約 30 秒，不連網；M12_SCREENSHOT=<資料夾> 另存畫面）
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm verify:m13    # M13 實機驗證（合購活動，約 30 秒，不連網；M13_SCREENSHOT=<資料夾> 另存畫面）
node tests/e2e/check-context-menu.ts                           # 原生右鍵選單（Windows 桌面，會跳出 Chrome 視窗約 20 秒，不連網）
```

- `check:all` 不能用 `pnpm ci`（那是 pnpm 內建的乾淨安裝指令）。
- 只跑單一測試：`./node_modules/.bin/vitest run tests/xxx.test.ts`；只跑 lint 自我測試：`tests/lint-selftest.test.ts`。
- 實機驗證用本機 Chrome（M1～M3 時是 157，2026-12-31 是 159，會自動更新；`C:\Program Files\Google\Chrome\Application\chrome.exe`，可用 `CHROME_PATH` 換），臨時 profile，跑完刪除。`HEADLESS=0` 可以看到視窗。
- 每個 `verify:*` 都要先 `build`（`check:all` 會順便建置）。可以同時跑，但一次最多四支：七支一起跑時 m2、m6 會因為等不到畫面而失敗（2026-12-26），單獨重跑就過。`verify:m6` 有幾項只等徽章 1.5 秒，電腦很忙時可能誤判失敗，先單獨重跑再查。跑的途中不要重新建置，它們用的是同一份 `.output`。
- 實機驗證不會再無聲卡住（2026-11-24）：`tests/e2e/cdp.ts` 的每個 CDP 指令都有逾時（`CDP_TIMEOUT_MS`，預設 60 秒），每支腳本有整體上限（`VERIFY_TIMEOUT_MS`）。附加 service worker 一律用 `attachServiceWorker()`（剛載入時 `chrome` 還沒定義、被停掉的 worker 不會回應指令，見 verification.md「CDP 附加 service worker」）；關閉、強制結束 Chrome 用 `closeChrome()`、`killChrome()`。

## 4. 絕對不能做的事

- **不要請求 `GET /home/mypage/coupon`**（少了 `/list/ajax`）。那是**領券**端點，打開就會嘗試發券。也不要在任何瀏覽器打開它。
- 不要在真的 DLsite 上加入購物車、結帳、改帳號設定。要看頁面結構時用內建瀏覽器唯讀查看；真的需要購物車裡有東西，只能用未登入的訪客購物車，看完移除，並告訴使用者。
- 不要把 `ENDPOINTS`（`src/lib/api/endpoints.ts`）以外的網址加進程式；所有對外請求只能透過 `apiGet()`。
- 不要放寬 CSP、權限、`exclude_matches`、content script 的 import 白名單或 ESLint 規則來讓東西「能動」。這些都是規格定的防線，要改就先改規格。
- 不要裝 puppeteer（pnpm 的 `trustPolicy` 擋下了它的相依套件），實機驗證一律用 `tests/e2e/cdp.ts` 的 CDP pipe。
- 不要自己 commit 或 push：使用者說了才做。commit 訊息用英文，結尾加 `Co-Authored-By` 行（依當時的系統提示）。
- 使用者的 email 與個人資料不要放進任何對外請求。

## 5. 工作流程

使用者習慣的節奏，照著做：

1. **規格優先。** 實作前先讀相關章節。發現規格錯誤、矛盾或實測結果和規格不同時，改規格並在回報裡講清楚，不要默默照自己的想法做。決策屬於使用者時（例如行為取捨），用提問讓使用者選。
2. **實作 + 測試。** 單元測試放 `tests/*.test.ts`（Vitest，`fakeBrowser`，時區固定 `Asia/Taipei`）。安全規則要有 lint fixture（`tests/lint-fixtures/`，檔頭 `// @lint-as:` 與 `// @expect:`），而且要有一個 `@expect: none` 的反例確認不會誤擋。
3. **實機驗證。** 新里程碑寫一支 `tests/e2e/verify-mN.ts`（參考 verify-m2／m3：假頁面由 CDP `Fetch.fulfillRequest` 回應，不連網）。§10.3 標為這個里程碑的項目要實測，結果寫回 `docs/verification.md`。
4. **寫回規格。** 版本號 +0.01（SPEC.md 第 3 行），CHANGELOG.md 最上面加一條，§9 里程碑標 ✅ 並誠實註明沒驗證到的部分（例如「只用假頁面驗證」）。
5. **跑完整檢查**：`check:all` 和相關的 `verify:*` 全部通過才回報完成。失敗就照實說。
6. **審查。** 里程碑做完、使用者要求時，開一個 subagent 當獨立審查者，依規格檢查（唯讀、離線、不准碰 mypage/coupon）。審查者的每一條發現都要自己重現或對照程式碼確認，才轉告使用者；審查者說錯的也要講。
7. 修正審查發現後，同樣寫回規格（再 +0.01）並重跑全部檢查。
8. M3 起用功能分支加 PR（`m3-lowest-price` → PR #1）。新里程碑照這個方式：從最新的 `main` 開分支。

## 6. 架構重點與踩過的坑

（細節都在規格裡，這裡只列容易踩錯、從程式碼不一定看得出來的事。）

- **技術棧**：WXT 0.21（`srcDir: 'src'`、`imports: false`、`webExt.disabled`）、React 19、Tailwind 4、zod 4（`jitless`，每個進入點第一個 import `lib/zod-setup.ts`）、TypeScript 6.0（typescript-eslint 還不支援 TS 7）、ESLint 9（eslint-plugin-react 不支援 ESLint 10）、Vitest、pnpm 12.21（`minimumReleaseAge`、`trustPolicy: no-downgrade`、`strictDepBuilds`）。換主要版本前先確認相容性。
- **content script**：
  - 用 `defineUnlistedScript`，不用 `defineContentScript`：後者會對頁面派送 `CustomEvent`、`postMessage`，頁面能讓它自我停用。manifest 的 `content_scripts` 在 `wxt.config.ts` 自己寫。
  - `run_at: document_start`，一開始就取出 `chrome.runtime.sendMessage`：頁面放 `<form id="chrome">` 或 `<form id="browser">` 會蓋掉 isolated world 的這兩個全域（DOM clobbering，實測過）。content script 不能用 `wxt/browser`、`browser` 全域。
  - 不用 React、不讀頁面文字、不碰 storage、不發請求（優惠券同步 M7 例外，見 §5.4）。import 白名單與打包後的模組清單由 ESLint 和 `check-manifest`（比對 `scripts/content-modules.baseline.json`）雙重檢查。
- **storage**：只有 background 寫入，所有讀改寫都經過 `writeQueue`。`storage.local` 用 `setAccessLevel('TRUSTED_CONTEXTS')` 鎖住，失敗會記在 `storage.session` 的 `storageLock`。讀回的資料一律再跑 zod 驗證。
- **對外請求**：`apiGet(key, params)` → `assertAllowed()` 完全比對 origin、path、參數。CSP 的 `connect-src` 寫到路徑。DLsite 的 WAF 對奇怪的參數回 403 HTML。
- **退避的「波」**（`queue.ts` 的 `waves`、`Slot`，M6 審查）：送請求一律先 `acquireSlot()`，回傳 null 就不能送；記錄結果時把 slot 一起傳進去，同一波的失敗才不會重複計算。DLWatcher 只能經過 `requestDlwatcher()`（同一件同時只有一個請求）。
- **優惠券**（M7）：請求只由 content script 發（`src/content/coupons.ts`），要不要同步只由 background 決定（`requestCouponSync()`）。任何一頁 DLsite 都可能觸發一次，所以開 DLsite 假頁面的實機驗證腳本都要回應 `/home/mypage/coupon/list/ajax`。券適不適用某件作品用 `couponAppliesTo()`，M8 沿用。解析失敗的欄位記在 `couponSync.invalidFields`（只有名稱與代碼），儀表板會列出來，核對真的帳號時先看這裡。過期的券會自動刪除（v0.40，`deleteExpiredCoupons()`；頁面由 `useCoupons()` 先拿掉），實機驗證放過期的券時不會出現在畫面上。
- **券文有中文也有日文**（v0.40）：使用者的 DLsite 是中文介面，券名與使用條件是中文。比對券文的規則（`schema.ts` 的 `detectAppliesToDiscounted()`）兩種都要寫，只用日文 fixture 測會漏掉。
- **變數不要取名 `storage`**（v0.40 踩到）：`imports: false` 也擋不住，函式參數叫 `storage` 時，`wxt/storage` 會整包打進那一頁，`check-manifest` 會報 `unexpected https host wxt.dev`。改名就好，不要放寬檢查。
- **購買試算**（M8）：`optimize()` 是純函式，試算頁與 worker 共用；改演算法一定要讓 `tests/planner.test.ts` 的暴力窮舉通過，標準答案不能呼叫程式裡的計算函式。13 件以上而且定額的一次性券超過 8 次時是近似（planner.md §12.2 第 6 步），畫面會說明。storage 的 `snapshots`、`items`、`coupons` 都是**陣列**，實機驗證直接寫 storage 時寫成物件會被整份丟掉。 合購（v0.44）成立時省下的金額可能是負的，也會讓「全部放在一起」的效果不是最大，不要再假設只增不減。
- **送訊息給分頁一定要有逾時**（M7 審查）：被 Chrome 凍結或停在 `alert()` 的分頁，`tabs.sendMessage` 不回覆也不報錯，`await` 會一直等。
- **設定頁寫的行為要對照程式**（M10 審查）：隱私與查價時機的說明直接抄規格，結果有兩句和實際不符。改了請求的時機（查價、臨時查詢、優惠券同步）時，要一起改 `options/App.tsx`、`SettingToggle.tsx` 的說明與 SPEC.md §3.3。
- **金額**（v0.34）：儲存與計算一律用日圓，只在顯示時換算。頁面用 `<Money yen={…} />`，通知用 `moneyText()`；匯率在 storage 的 `exchangeRate`，還沒有時只寫日圓。實機驗證的假商品 API 只要有 `currency_price`，查價後畫面就會變成台幣；要核對日圓金額的腳本（m3、m8）把它拿掉。
- **清單的篩選與排序**（v0.37）：儀表板與試算頁共用 `lib/work-list.ts`、`lib/search.ts`，表格標題的排序按鈕（v0.41，`dashboard/SortHeader.tsx`）和排序選單是同一個狀態，現價是不是史低一律用 `lowestState()`，不要各寫一份。清單最多 1,000 件：每一列（`Row`）與封面（`Cover`）都是 `memo`，傳進去的函式與物件要固定，不然每次打字都全部重畫；時間傳 `saleClock()`，不要直接傳 `nowMs`（按鍵、點擊都會更新）。
- **合購活動**（v0.42）：要不要顯示、文字、下一個要讀的代號都在 `lib/bulkbuy.ts`（純函式），讀寫在 `lib/bulkbuy-sync.ts`，由 `queue.ts` 在商品 API 的佇列清空後叫用。失敗不能動到商品 API 的退避。重試與再讀的間隔是 23 小時，不要改成 24（v0.43，和 DLWatcher 相同的理由）；測這種間隔時要讓假時鐘在請求途中前進（`bulkbuy-queue.test.ts` 的 `latency`），時鐘不動測不出來。存滿 50 個時由 `makeRoom()` 決定丟哪些，還有作品帶著的不能丟，否則會變回「有合購活動」並一直重讀。頁面用 `useBulkbuyClock()` 取代 `useClock()`，活動到期時才會自己更新；`campaigns` 是 null 時（還沒讀到）不顯示。商品 API 的 fixture 帶著 `bulkbuy_key`，實機驗證與佇列測試不想多一次請求時要設成 null。活動名稱 `offer.title`（v0.44）有三種值：文字、`null`（讀過但沒有可以用的名稱）、不存在（v0.43 以前存的，會補讀一次）；寫測試資料時漏掉 `title` 就會多一次請求，改成用 `== null` 判斷會一直重讀。
- **商品 API 有代號不代表活動開始了**（v0.44，使用者回報）：下一個活動的代號會提早好幾週出現，要看作品資料 API 的 `is_bulkbuy`。`false` 存成 `inactive`，有開始時間時註明「幾月幾日起」；不要當成讀取失敗。
- **漏斗篩選**（v0.44）：`WorkFilterBar` 的 `FilterMenu`。面板收合時裡面的控制項不在頁面上，實機驗證要先按 `filter-toggle`（`verify-m12.ts` 的 `toggleLowest()`、`verify-m13.ts` 的 `choose()`）。768px 以下面板對齊整個篩選列，不要改成對齊按鈕，會超出畫面。按鈕的 `BUTTON` 已經有邊框與文字顏色，要換顏色得用 `border-accent!` 這種寫法才蓋得過。
- **發行日期**（v0.37）：`releasedAt` 是日本時間的 0 點，顯示用 `jstDate()`；用 `localDate()` 在台灣會變成前一天。
- **顏色**（v0.35）：儀表板、試算頁、設定頁（v0.40）與共用元件用 `theme.css` 的語意顏色（`bg-surface`、`text-ink-muted`、`text-sale`…），不要直接寫 `text-gray-500`，深色模式換不掉。改顏色後跑 `tests/theme.test.ts` 與 `verify:m11`。儀表板預設跟隨系統，實機驗證要看顏色時先用 `Emulation.setEmulatedMedia` 固定深淺色。要讓別的頁面也有深色：`<html data-theme="system">` 加上 `ThemeProvider`，再把那一頁的灰階換掉。
- **`sr-only` 是絕對定位**（v0.35 踩到）：放在會捲動的區塊裡時，外層要有 `relative`，不然窄視窗時整頁會跟著左右捲。
- **拿掉存過的欄位**（v0.34）：storage 的 schema 是 `.strict()`，直接刪掉欄位會讓舊資料整筆驗證失敗、被丟掉。停用的欄位要留在 schema 裡（例如 `priceTwd`）。
- **zod 4 的 `z.unknown()` 會要求鍵存在**：外部資料裡可以省略的欄位要寫 `.optional()`。
- **加入追蹤**：每一種加入方式都要經過 `startTracking()`（它會先試 `adoptLookup()`），不要直接呼叫 `requestChecks()`。
- **導覽**：儀表板、試算、設定互相切換用 `goToPage()`（同一個分頁，v0.40），popup、通知、徽章用 `openTab()`。開分頁、連結只能用 `lib/nav.ts`、`WorkLink`、`NavLink`（品牌型別 `DlsiteNavUrl`／`ExtPageUrl`）；圖片只能用 `WorkImage`。ESLint 強制。
- **實機驗證抓 CSP 違規**（M9 審查）：要 `Log.enable` 並看 `Log.entryAdded` 的 `source: 'security'`；`Runtime.exceptionThrown` 與 console.error 都看不到。開了別的分頁之後，截圖與滑鼠點擊前要先 `Page.bringToFront`，否則背景分頁會一直等。
- **實機驗證「不帶 Cookie」**（v0.43）：全新的 profile 本來就沒有 cookie，`credentials` 改錯也會通過。要先用 `Storage.setCookies` 放一個假的，並用一個故意帶 cookie 的請求當對照組（`verify-m13.ts`）。
- **日期**：只能在 `lib/dates.ts` 解析；DLsite 的時間是 JST、沒有年份（§5.5）。
- **實機驗證**：Chrome 137 起正式版不支援 `--load-extension`，改用 CDP 的 `Extensions.loadUnpacked` 加 `--enable-unsafe-extension-debugging`。WXT 會在 `generateBundle` 之後再改寫檔案，需要最終檔案內容時用 `writeBundle`。
- **測試不要依賴真的時鐘**（2026-12-26，`main` 的 CI 偶爾失敗）：連續查價的單元測試用假時鐘（`vi.useFakeTimers({ toFake: ['Date'] })`），每次查價前後往前走。兩次查價落在同一毫秒時，後一筆不會寫進 priceLog。截止日不要寫死成「現在之後的某一天」，過了那天測試就會失敗；實機驗證用 `verify-m4.ts` 的 `endAfterDays()` 這種相對日期。
- **`useEffect` 的箭頭函式要用大括號**（v0.22 踩到）：Chrome 159 的 `scrollIntoView()` 回傳 Promise，寫成 `useEffect(() => el.scrollIntoView())` 會被 React 當成清理函式呼叫，整頁當掉，而 TypeScript 看不出來。
- **Windows 環境**：`.gitattributes` 強制 LF。bash 的 heredoc 遇到反斜線、反引號很容易壞，複雜的檔案修改用 Edit 工具或寫成腳本檔再執行。
- **反斜線 u 的跳脫寫法會被工具換成真的字元**（M4 踩到）：用 Write、Edit 或 heredoc 寫 U+2028、U+202E 這類字元的跳脫寫法時，檔案裡常常變成實際的字元，而 U+2028 放在 regex 字面裡是語法錯誤（§6.2 特別警告過）。寫完要用 node 以 `String.fromCharCode()` 檢查或替換；測試裡要用這些字元就寫 `String.fromCharCode(0x202e)`。
- **WXT 的 `public/` 在專案根目錄**（不是 `src/public`）：圖示在 `public/icon/`。新增檔案後要 `wxt prepare`，`browser.runtime.getURL()` 的型別才認得。
- **通知**：每批一次 `storage.local.set`（`snapshots`、`ruleState`、`notified`、`recentNotifications` 一起），priceLog 一個 transaction，寫完才 `notifications.create`（§4.2）。查不到時規則狀態維持上次的結果（§6.1 第 4 步，v0.15）。
- **DLsite 實測過的結構**（2026-11-23，未登入）：作品頁的加入購物車是 `button.btn_cart[data-ga4-ref="cart_add"]`（送 `POST /api/cart/<分站>/add`）；列表頁是 `a.btn_cart[href="/<分站>/cart/=/product_id/<ID>.html"]`；購物車頁 `/<分站>/cart/` 各分站共用，作品在 `ul.cart_list > li.cart_list_item[data-product-id]`。都集中在 `src/lib/selectors.ts`。
- **作品頁是 Vue（Nuxt）**（2026-12-22 實測）：價格區塊是 `.c-purchaseBox__main`，側欄只有約 186px 寬。徽章等 `load` 之後才插入，但 hydration 可能更晚完成：**不要把自己的元素插在頁面既有元素之間**，Vue 會沿用標籤相同的節點，v0.38 以前因此讓購買按鈕消失。只能放在外層最後面（security.md §3.2.5）。第一次打開會跳出語言選擇視窗（`.c-overlay--localeSuggest`）蓋住整頁，自動化點擊前要先移掉。

## 7. 檔案地圖

```
src/entrypoints/background.ts       唯一的 storage 寫入者；訊息分派、alarms
src/entrypoints/dlsite-content.ts   content script 入口（F1、F2）
src/entrypoints/popup/              popup（React）
src/entrypoints/dashboard/          儀表板頁面（React＋Chart.js，M5）：表格、走勢圖、等待建議、最近的通知
src/entrypoints/lookup/             右鍵查史低的小視窗 lookup.html（M6）
src/entrypoints/planner/            購買試算頁 planner.html（M8）：App.tsx、WorkPicker.tsx（封面圖與資訊卡，M12）、selection.ts（選好的作品記在 sessionStorage）、usePlannerData.ts（資料與臨時查價）、usePlan.ts（何時重算）
src/entrypoints/options/            設定頁 options.html（M10；目錄名稱是 WXT 產生 options_ui 的約定）
src/content/                        content script 的邏輯（原生 DOM）：cart.ts（F1、F2）、badge.ts（F8、F12 徽章）、coupons.ts（F14 請求）、sync-now.ts
src/lib/api/endpoints.ts            apiGet、assertAllowed、端點表；唯一可以 fetch 的檔案
src/lib/api/dlsite.ts, dlwatcher.ts API 回應的 zod schema 與轉換
src/lib/api/product-detail.ts       作品資料 API（合購活動的內容，M13）的驗證與轉換
src/lib/bulkbuy.ts, bulkbuy-sync.ts 合購活動（M13）：判斷與文字（純函式）、讀取與刪除（background）
src/lib/price-check.ts, queue.ts    查價流程、查價佇列與退避（§4.1）
src/lib/db.ts, history.ts, price-log.ts   IndexedDB、DLWatcher 歷史、自己的 priceLog
src/lib/tracking.ts, auto-track.ts, content-handlers.ts   追蹤清單、自動加入、content 訊息處理
src/lib/storage.ts, models.ts       storage 存取層、§5.3 資料模型
src/lib/messages.ts                 訊息 schema 與來源檢查（快照測試鎖住）
src/lib/lookup.ts                   臨時查史低的快取與查詢、加入追蹤時轉存 adoptLookup()（M6）
src/lib/recheck-cooldown.ts          重新查價的 10 分鐘冷卻（recheck 與 lookup 共用）
src/lib/badge-info.ts, rate-limit.ts, context-menu.ts   badgeInfo 的回覆、每分鐘上限、右鍵選單（background 專用）
src/lib/coupons/                    優惠券（M7）：parse.ts（content script）、sync.ts（background）、eligibility.ts、expiring.ts、status.ts（純函式）
src/lib/work-list.ts, search.ts      清單的篩選與排序、名稱的模糊搜尋（M12，純函式）
src/lib/planner/                    購買試算（M8）：optimize.ts（DP，純函式）、candidates.ts（哪些券列入）、run.ts（要不要用 worker）、worker.ts
src/lib/text.ts                     htmlToText（唯一用 DOMParser 的地方，content script 專用）
src/lib/money.ts                    日圓換算台幣與金額文字（F11，純函式）
src/lib/deals.ts, export.ts         popup 的優惠摘要、匯出檔的內容（M9，純函式）
src/lib/rules.ts                    isOnSale、§6.1 通知規則引擎（純函式）
src/lib/chart.ts                    走勢線段 → Chart.js 資料點與虛線旗標（純函式，不 import Chart.js）
src/lib/notify.ts                   通知內容、chrome.notifications、點擊（§6.2）
src/lib/ids.ts, nav.ts, selectors.ts, dates.ts, schema.ts
src/lib/ext-client.ts               擴充功能頁面送訊息的共用函式
src/components/                     WorkLink、NavLink、ExportButton（只有這三個可以寫 <a>）、WorkImage、Money（金額一律用它）、Theme 與 theme.css（深淺色）、ui.ts（按鈕、卡片等樣式）、WorkFilterBar（搜尋、漏斗篩選、排序）、Logo、useClock（顯示用的現在）、useBulkbuy（合購活動與到期時間）、SettingToggle、LookupPanel、CouponPanel
scripts/manifest-policy.ts          權限、CSP、content script 設定的唯一來源
scripts/check-manifest.ts           manifest 與打包結果檢查
eslint.config.js                    安全規則（每條都有 lint fixture）
tests/e2e/                          CDP 實機驗證腳本
```

## 8. 未決事項（不要擅自決定，需要時問使用者）

- `minimum_chrome_version` 是 120，但 `setAccessLevel` 只在 Chrome 157～159 實測過（2026-12-31 `verify:chrome` 在 159 通過）。使用者用的是自動更新的最新版 Chrome（目前 159），曾考慮把下限改成 157，還沒決定。
- M2 沒在真的 DLsite（尤其登入狀態）上端到端測過；登入後才出現的帳號頁路徑、按「購入手続きへ」之後的付款頁網址還沒確認。
- 徽章沒有在登入狀態的頁面上實際看過（未登入的電腦版與手機版在 v0.39 看過），要請使用者重新載入擴充功能後確認購買按鈕都在；電腦版用 Tab 鍵移動時會先到購買按鈕、再到徽章，和畫面順序不同（v0.39 審查的選做建議，沒有改）；真正的 popup 視窗沒有測過（只測過開在分頁裡的 `popup.html`）。
- `limited_usage_count` 是已用次數還是剩餘次數還沒確認（planner.md §10.2 i），不能直接拿 `count >= limit` 當成用完。目前有次數上限的券照樣提醒、只寫出數字（v0.25，使用者決定）；使用者拿到這種券、比對用一次前後的數字之後，再改成用完就不提醒。
- M7 的優惠券同步沒有用登入的帳號測過：要請使用者在自己的 Chrome 載入擴充功能，核對儀表板的券和「マイページ → クーポン管理」是否一致（verification.md「優惠券 API」）。不要為了核對去要使用者的登入資料，也不要打開 `/home/mypage/coupon`。
- 購買試算的規則（planner.md §10.2）大多還是預設值；和 DLsite 購物車比對過的只有 1 件特價作品配 2 張折扣率券（2026-12-31，§10.1）。最值得先確認的是 a（超過單價上限是不是整件不適用）、p（單價上限是不是只限同人作品）、b（沒寫清楚的券能不能用在特價中的作品）、h（整筆折抵券的門檻）。點數的算法也沒有核對過。
- 合購活動（M13）：v0.44 起算進試算（使用者決定）。「原價打折、之後還能用一張券、券從合購價逐件折」和使用者的購物車核對過一次（2027-01-01，4 件加 18% 券，planner.md §10.1）；還沒確認的是單件特價比合購便宜時怎麼算、有上限或門檻或不能用在打折作品的券（planner.md §10.2 r～u）。
- 從 DLsite 購物車刪除作品**不會**取消追蹤：這是使用者確認過的行為（§2 F1），不是 bug。
- repo 是公開的，但沒有 LICENSE；README 也還沒有畫面截圖。兩件都還沒問出結論，不要自己加。
- 其他各里程碑的待確認項目見 `docs/verification.md` 裡的「未確認」。

## 9. 和使用者溝通

- 使用者用繁體中文（台灣用語）。回覆、規格、程式註解都用繁體中文；commit 訊息用英文。
- 回報要誠實：沒跑過的測試、沒驗證到的部分要直接講，不要寫得比實際驗證的多。
- 需要使用者決定的事，一次問一件，附上建議選項。
