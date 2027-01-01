# DL_Assistant

DLsite 的價格追蹤 Chrome 擴充功能。把作品加入購物車，它就會自動列入追蹤、定時查價，開始打折或到達史低時通知你；也能依你手上的優惠券，算出怎麼結帳最便宜。

這是個人專案，和 DLsite、DLWatcher 都沒有關係。它只給建議，不會替你下單、領券或更改帳號設定。

## 功能

- **自動追蹤**：在 DLsite 按「カートに入れる」或打開購物車頁，作品就會加入追蹤清單。也可以在 popup 輸入編號（例如 `RJ01014447`）加入。
- **史低與價格走勢**：史低取自 [DLWatcher](https://dlwatcher.com/)，和自己的查價紀錄並列。不想用 DLWatcher 可以在設定頁關閉。
- **通知**：特價、史低、低於目標價、即將截止、優惠券即將到期，五種可以分開開關。
- **儀表板**：集中看現價、史低、折扣截止時間、走勢圖、優惠券和最近的通知。可以用名稱搜尋，按漏斗只看現價是史低的或同一個合購活動的，依價格、折扣或發行日期排序（也可以按表格標題旁的 ▲▼），也能切換淺色、深色或跟隨系統。
- **臨時查史低**：還沒追蹤的作品也能查，查了不會加入追蹤。
- **合購活動**：追蹤的作品有「セット割」時，顯示要買滿幾件、打幾折、到什麼時候，也能用活動名稱篩選同一個活動的作品來湊件數，試算頁的封面會標出有合購的作品。達到件數的合購會算進購買試算，還沒開始的會註明開始日期。
- **購買試算**：從封面圖選最多 15 件作品，算出分幾筆結帳、每筆用哪張券最省，並和「全部一起買」比較。
- **台幣顯示**：金額以台幣為主、旁邊附日圓，例如「NT$282（¥1,386）」。匯率由 DLsite 商品 API 的台幣價格推算，每次查價時更新。作品頁上的徽章與優惠券的面額維持日圓。
- **匯出**：把追蹤清單和查價紀錄存成 JSON 檔。

## 安裝

還沒有上架 Chrome 線上應用程式商店，要自己建置。需要 Chrome 120 以上、[Node.js](https://nodejs.org/) 22.18 以上和 Git。

1. 下載並建置：

   ```sh
   git clone https://github.com/wangLJ1015/DL_Assistant.git
   cd DL_Assistant
   corepack pnpm install --frozen-lockfile
   corepack pnpm build
   ```

   `corepack` 會使用專案指定的 pnpm 版本，第一次執行時可能會問要不要下載。Node.js 25 起不再內附 corepack，要先執行 `npm install -g corepack`。

2. 在 Chrome 打開 `chrome://extensions`，開啟右上角的「開發人員模式」。
3. 按「載入未封裝項目」，選擇專案裡的 `.output/chrome-mv3` 資料夾。

**更新**：執行 `git pull`，重做安裝和建置那兩個指令，再到 `chrome://extensions` 按這個擴充功能的重新載入。

> [!WARNING]
> 資料只存在擴充功能裡。移除擴充功能會一起刪掉；專案資料夾搬到別的位置再載入，Chrome 也會當成另一個擴充功能，看不到原本的資料。目前只能匯出，還不能匯入。

## 使用方式

| 想做的事 | 怎麼做 |
|---|---|
| 追蹤作品 | 在 DLsite 加入購物車，或在 popup 輸入作品編號 |
| 看全部的作品與走勢 | popup →「開啟儀表板」，按作品那一列的「走勢」 |
| 設定目標價、暫停或移除 | 在儀表板展開那件作品。目標價用日圓輸入 |
| 查還沒追蹤的作品 | 在作品頁按「查史低」；在列表頁對作品連結按右鍵 →「DL_Assistant：查史低」 |
| 同步優惠券 | 登入 DLsite 後打開任何一頁商店頁面會自動同步，也可以按「立即同步」。過期的券會自動刪除 |
| 算怎麼買最便宜 | popup 或儀表板 →「購買試算」 |
| 改查價週期、通知、徽章 | popup 或儀表板 →「設定」。預設每 6 小時查價一次 |

從 DLsite 購物車刪掉作品，不會取消追蹤；要在 popup 或儀表板移除。

收不到通知時，請確認 Windows「設定 → 系統 → 通知」裡的 Google Chrome 已開啟。

## 隱私

追蹤清單、查價紀錄、優惠券和設定都只存在你電腦的 Chrome 裡，沒有自己的伺服器，也沒有使用統計。

擴充功能只會連到兩個網站：

| 對象 | 送出什麼 | 用途 |
|---|---|---|
| DLsite | 要查價的作品編號，不帶登入資訊 | 查現價 |
| DLsite | 有合購活動時，其中一件作品的編號，不帶登入資訊 | 讀活動的件數、折扣與截止時間 |
| DLsite | 用你已登入的狀態讀取優惠券清單 | 同步優惠券 |
| DLWatcher | 作品編號 | 查史低與走勢，每件作品一天最多一次 |

另外，作品縮圖從 DLsite 的圖片網域載入。

- 和一般網站一樣，對方看得到你的 IP 與查詢時間。
- 擴充功能不讀取、也不保存 cookie 與密碼，優惠券不會送給 DLWatcher，也不會匯出。
- 結帳、登入、註冊和「マイページ」的頁面不會載入擴充功能的程式。

完整說明在設定頁最下面，以及 [SPEC.md](SPEC.md) 的 §3.3。

### 權限

| 權限 | 為什麼需要 |
|---|---|
| `www.dlsite.com` | 偵測加入購物車、顯示徽章、查價、同步優惠券 |
| `dlwatcher.com` | 查史低與走勢 |
| `storage`、`unlimitedStorage` | 把追蹤清單與查價紀錄存在本機 |
| `alarms` | 定時查價 |
| `notifications` | 桌面通知 |
| `contextMenus` | 右鍵選單的「查史低」 |

## 目前的限制

- 只有 Chrome 開著時才會查價和通知。
- 優惠券同步與購買試算只用一件作品、兩張券和 DLsite 的金額核對過。券的說明只看得懂日文與中文，DLsite 介面是其他語言時，特價中的作品預設不會套用券。結帳前請以 DLsite 購物車顯示的金額為準。
- 台幣是換算的參考價，實際金額依結帳時的匯率與付款方式。
- 深色模式只有儀表板、購買試算和設定頁有，popup 與「查史低」的小視窗是淺色。
- 更新擴充功能之前就在追蹤的作品，下次查價後才會有發行日期。
- 只在 Windows 的 Chrome 上實測過。

## 開發

技術：[WXT](https://wxt.dev/)、React、TypeScript、Tailwind CSS、zod、Chart.js、Vitest。

下面的 `pnpm` 都可以換成 `corepack pnpm`。

| 指令 | 用途 |
|---|---|
| `pnpm dev` | 開發伺服器。到 `chrome://extensions` 載入 `.output/chrome-mv3-dev` |
| `pnpm build` | 正式建置，輸出到 `.output/chrome-mv3` |
| `pnpm check:all` | 格式、lint、型別、單元測試、正式建置、manifest 檢查 |
| `pnpm test` | 只跑單元測試 |
| `pnpm format` | 用 Prettier 整理格式 |

開發版放寬了內容安全政策（CSP），不要拿去發佈。

### 實機驗證

用本機的 Chrome 開臨時的使用者設定檔，實際操作擴充功能。要先執行 `pnpm build`，跑的途中不要重新建置，一次最多同時跑四支。

| 指令 | 檢查什麼 |
|---|---|
| `pnpm verify:chrome` | 載入、權限與查價。**會連網**：呼叫一次 DLsite 商品 API、一次作品資料 API 與一次 DLWatcher |
| `pnpm verify:m2` | 購物車的自動追蹤 |
| `pnpm verify:m3` | 史低、查價佇列、service worker 中途終止（約 4 分鐘） |
| `pnpm verify:m4` | 通知與寫入的一致性（約 2 分鐘） |
| `pnpm verify:m5` | 儀表板 |
| `pnpm verify:m6` | 作品頁徽章與臨時查詢 |
| `pnpm verify:m7` | 優惠券同步 |
| `pnpm verify:m8` | 購買試算 |
| `pnpm verify:m9` | 匯出、台幣顯示、popup 摘要 |
| `pnpm verify:m10` | 設定頁 |
| `pnpm verify:m11` | 儀表板、試算頁與設定頁的外觀與深淺色模式 |
| `pnpm verify:m12` | 清單的搜尋、篩選、排序與試算頁的封面圖 |
| `pnpm verify:m13` | 合購活動 |

除了 `verify:chrome`，其他都用假的 DLsite 頁面與回應，不連網。Chrome 不在預設位置時，用環境變數 `CHROME_PATH` 指定。

### 文件

程式照規格寫，改行為之前先改規格。

| 檔案 | 內容 |
|---|---|
| [SPEC.md](SPEC.md) | 功能、架構、資料模型、通知規則、里程碑 |
| [docs/security.md](docs/security.md) | 安全規則、對外請求的邊界、manifest、供應鏈 |
| [docs/planner.md](docs/planner.md) | 用券規則與購買試算的演算法 |
| [docs/verification.md](docs/verification.md) | 平台行為的實測結果與還沒確認的事 |
| [CHANGELOG.md](CHANGELOG.md) | 規格每一版的變更 |
| [AGENT.md](AGENT.md) | 給 AI agent 的接手說明與踩過的坑 |
