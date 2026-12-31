# DL_Assistant 專案規格書

> 版本：v0.43（草案，M13 依審查修正）　日期：2027-01-01
> 一句話說明：Chrome 擴充功能。把 DLsite 加入購物車的作品自動列入追蹤，定時查價、顯示史低與價格走勢，出現優惠時跳出通知；也能隨時查任一作品的史低，並依你手上的優惠券算出最划算的買法。
>
> 變更紀錄見 [CHANGELOG.md](CHANGELOG.md)。規格分成四個檔案，章節編號跨檔案沿用：
> - 本檔：§1～§2、§3.1、§3.3、§3.5～§3.7、§4～§6、§7 技術棧表、§8、§9、§11
> - [docs/security.md](docs/security.md)：§3.2、§3.4、§7.1、§7.2
> - [docs/planner.md](docs/planner.md)：§10.1、§10.2、§12
> - [docs/verification.md](docs/verification.md)：§10 待驗證表格、§10.3

---

## 1. 目標與範圍

### 1.1 目標
1. **自動追蹤**：在 DLsite 把作品加入購物車時，自動加入追蹤清單，不用另外操作。
2. **史低資訊**：每個追蹤作品都要看得到歷史最低價、最低價出現的期間，以及過去的價格走勢。
3. **優惠通知**：開始打折、低於目標價或達到史低時，跳出桌面通知。
4. **視覺化**：用一個儀表板頁面集中顯示所有追蹤作品的現價、史低和走勢圖。
5. **臨時查詢**：瀏覽任何作品時都能查史低，不必先加入追蹤清單。
6. **購買試算**：讀取自己帳號裡的優惠券，輸入想買的作品後，算出「怎麼分單、每單用哪張券」最便宜。

### 1.2 不做的事（v1 範圍外）
- 不自動下單、不操作結帳流程，也不替你在購物車套用優惠券。試算只給建議，實際套用由你自己操作。
- 優惠券只讀不寫：不領券、不兌換、不改帳號設定。
- 帳號資料只讀兩樣：**購物車裡的作品編號**（只讀你自己打開的購物車頁面）和**持有的優惠券**（§5.4 API）。地址、付款方式、購買紀錄、點數餘額一律不讀。
- 不爬整個 DLsite，只查追蹤清單裡的作品。
- 瀏覽器關閉時不查價（24 小時監控放在第二階段，見 §9）。

---

## 2. 功能需求

| 編號 | 功能 | 說明 | 優先度 |
|---|---|---|---|
| F1 | 加入購物車自動追蹤 | content script 偵測「カートに入れる」按鈕被點擊，取出作品編號並加入追蹤清單（偵測方式見下方） | P0 |
| F2 | 購物車同步 | 你打開購物車頁面時，讀取頁面 DOM 裡的作品編號，把漏抓的作品補進追蹤清單（F1 的備援）。**不發 fetch 讀購物車** | P1 |
| F3 | 手動管理 | 在作品頁或 popup 一鍵加入追蹤；在 popup 或儀表板移除、暫停追蹤、設定目標價 | P0 |
| F4 | 定時查價 | 每 6 小時批次查詢 DLsite 現價（可在設定調整，最短 1 小時） | P0 |
| F5 | 史低與歷史 | 從 DLWatcher 取得史低、特價紀錄和每年走勢，一天最多更新一次；設定頁可以關閉 DLWatcher，只用自己的查價紀錄 | P0 |
| F6 | 優惠通知 | 依通知規則（§6）跳出 Windows 通知。點擊後，單一作品開啟作品頁；多件合併的通知開啟 `dashboard.html?n=<notificationId>`，儀表板從 `recentNotifications` 讀出這則通知的作品並篩選（網址裡不放作品編號） | P0 |
| F7 | 儀表板 | 追蹤清單表格（現價、原價、折扣、史低、距史低差距、折扣截止）＋單一作品的價格走勢圖（畫在展開的那一列下面，展開時捲到看得到；沒有任何價格時顯示說明，v0.22）＋最近的通知；popup 提供「開啟儀表板」按鈕（`openTab(extPageUrl('dashboard'))`，§3.4）；儀表板、試算頁、設定頁互相切換都在同一個分頁（`goToPage()`，v0.40，使用者要求） | P0 |
| F8 | 作品頁徽章 | 已追蹤的作品：在 DLsite 作品頁的價格區塊下方（手機版在購買按鈕下方，v0.39）用**本機資料**顯示「史低 ¥xxx（期間）」和「追蹤中」狀態，並標示「資料來源：DL_Assistant」。未追蹤的作品只顯示「查史低」按鈕（F12）。徽章本身不發任何網路請求 | P1 |
| F9 | Popup | 點擊擴充功能圖示，顯示目前有優惠的追蹤作品摘要和最近的通知（v0.28，內容見下方） | P1 |
| F10 | 匯出 | 追蹤清單與查價紀錄匯出成 JSON（§3.7）。**匯入移到第二階段**：匯入要處理惡意檔案、合併與預覽，規則多、v1 用處小 | P2 |
| F11 | 台幣顯示 | 金額以台幣為主、旁邊附日圓，匯率由商品 API 的 `currency_price` 推算，每次查價更新（v0.34，內容見下方） | P2 |
| F12 | 臨時查史低 | 在**尚未追蹤**的作品頁，點擊頁面上的「查史低」按鈕或 popup 的「查詢這個作品」，顯示史低、期間、最近特價和走勢小圖。**不會加入追蹤清單**，結果旁邊另有「加入追蹤」按鈕可以選擇加入 | P0 |
| F13 | 從連結查史低 | 在搜尋結果、排行榜等列表頁，對作品連結按右鍵 →「DL_Assistant：查史低」，開啟擴充功能自己的小視窗（`lookup.html`）顯示結果，一樣不加入追蹤 | P1 |
| F14 | 優惠券同步 | 在 DLsite 頁面上（已登入時），content script 以同源請求呼叫優惠券 API（§5.4），把持有的券存到本機；6 小時最多同步一次，popup 也有「立即同步」按鈕（流程見下方） | P0 |
| F15 | 購買試算 | 選擇想買的作品（從購物車、追蹤清單或手動輸入編號，最多 15 件；「購物車」是最近一次打開購物車頁面時讀到的作品，存在 `lastCart`，畫面標示讀取時間），算出最便宜的「分單＋用券」組合，並列出每一單要放哪些作品、用哪張券、付多少。從 popup 或儀表板的「購買試算」按鈕開啟 `planner.html`（v0.26，頁面行為見下方） | P0 |
| F16 | 試算比較 | 同時列出「全部一起買不用券」「全部一起買用最好的一張券」和「最佳方案」的金額，讓你看出省了多少；也可以勾選「這張券留著不用」再重算 | P1 |
| F17 | 設定頁 | `options.html`：查價週期、每種通知的開關、「通知不顯示作品名稱」、DLWatcher 與徽章的開關，以及 §3.3 的隱私說明（v0.32，內容見下方） | P1 |

**F7 儀表板的「距史低」（v0.30）**
- 現價等於史低時：有 DLWatcher 的史低寫「與史低同價」；只有自己的紀錄寫「追蹤以來最低」，而且要有別的價格可以比（`hasOtherPrice()`：優惠中要有這段優惠之前的紀錄，沒有優惠時要出現過不同的價格），否則寫「—」。
- 特價已經截止、還沒重新查價時寫「—」（v0.37）：手上的可能還是特價時的價格。判斷集中在 `lib/deals.ts` 的 `lowestState()`，「只看現價是史低」的篩選與試算頁（v0.38）用同一個。

**F7、F15 清單的搜尋、篩選與排序（v0.37，使用者要求）**
- 儀表板的表格與試算頁的封面圖共用 `components/WorkFilterBar.tsx`；規則在 `lib/work-list.ts` 與 `lib/search.ts`（純函式）。選的條件只留在這個頁面，重新整理就恢復。
- 排序：加入時間（預設新到舊）、價格（現價）、折扣 %、發行日期，各有高到低（新到舊）與低到高（舊到新）。沒有打折的折扣當 0%；目前查不到、還沒有價格或沒有發行日期的，兩個方向都排在最後，並寫出件數。
- **表格標題的排序按鈕**（v0.41，使用者要求）：儀表板的現價、原價、折扣、史低、距史低、折扣截止旁邊各有一個按鈕，圖示是上下排成一直行的兩個正三角形，按標題文字也可以。每按一次依序是低到高（▲ 亮）、高到低（▼ 亮）、回到預設（加入時間新到舊）；換一欄時從低到高開始（`nextColumnOrder()`）。和上方的排序選單是同一個狀態，按哪一邊另一邊都跟著變；儀表板的選單因此多了原價、史低、距史低、折扣截止（`TABLE_SORT_OPTIONS`），試算頁沒有表格，維持原本的 8 種。螢幕閱讀器由 `aria-sort` 讀出方向。
- 按標題排序時用那一欄顯示的內容（v0.41）：原價與史低在目前查不到時照樣顯示，也照樣排；距史低比的是差幾日圓，同價是 0、創新低是負數；距史低與折扣截止寫「—」的，以及截止時間不明或異常的，兩個方向都排在最後並寫出件數。折扣沿用上面的規則，沒有打折的當 0%。
- 發行日期是商品 API 的 `regist_date`（§5.1），存在快照的 `releasedAt`。更新前就在追蹤的作品，下次查價後才會有；暫停追蹤的不查價，所以不會有。畫面寫日本的日期（`jstDate()`），和 DLsite 商品資料的販売日相同；DLsite 的作品頁在瀏覽器裡會換成使用者的時區，台灣看到的會早一天（verification.md）。
- 只看現價是史低：「距史低」寫「與史低同價」「創新低」「追蹤以來最低」的那些，不論有沒有打折。
- 搜尋名稱或作品編號，多個關鍵字用空白隔開、都要符合、順序不拘。全形半形、大小寫、平假名片假名、繁體字與日文漢字（「貓」和「猫」，常用字對照表）視為相同，空白與符號不算。作品編號只比對像編號的關鍵字（`RJ…`／`BJ…`／`VJ…`，或 4 位以上的數字），「催眠 2」才不會列出編號裡有 2 的每一件（v0.38）。
- 名稱完全包含關鍵字的優先；**一件都沒有時**才列出相近的並說明：4 個字以上容許錯 1 個字、8 個字以上 2 個字；中日文另外容許中間隔著別的字（「猫店員」→「猫カフェ店員」），整段不超過關鍵字的 3 倍長。

**F7、F15 合購活動（セット割，v0.42，使用者要求）**
- 追蹤的作品有合購活動（一次買滿幾件就打折）時，顯示門檻件數、折扣、截止時間，也能只看同一個活動的作品來湊件數。活動內容來自作品資料 API（§5.1），每個活動在結束前只讀一次（§3.1）。判斷與文字集中在 `lib/bulkbuy.ts`（純函式），各頁共用。
- 儀表板表格上方每個活動一行：「合購：4 部以上 70% OFF，1/7 12:59 截止（清單裡有 12 件）」加上「只看這些作品」按鈕，按下後變成「顯示全部作品」。沒有活動時整行不出現；超過 5 個活動時只列 5 行，其他的用選單篩選。每一行的按鈕同名，用 `aria-describedby` 指到同一行的活動文字，螢幕閱讀器才分得出是哪一個活動（v0.43）。
- 「折扣」欄的第二行放短標籤「合購 70%」，滑鼠停留與螢幕閱讀器讀得到完整內容（使用者決定：一個活動常有很多件，每列重複整句會讓列變高）。不新增表格欄位，也不新增排序方式。
- 「合購」選單在 `WorkFilterBar`，儀表板與試算頁共用，和搜尋、只看史低、排序可以同時用。清單裡沒有合購的作品時不顯示。篩選中的活動到期（或清單裡已經沒有它的作品）時，自動恢復成全部作品。
- 截止時間寫**最後還有效的那一分鐘**：API 的結束時間 14:00（日本時間）是「不含」，畫面寫日本 13:59，也就是台灣 12:59，和 DLsite 活動頁、「折扣截止」欄一致。
- 只在 `startsAt ≤ 現在 < endsAt` 時顯示；頁面開著時到了開始或結束的時間會自己更新（`useClock()`）。
- **內容讀不到或有任何一項不符時只寫「有合購活動」**，不猜數字，也不從活動代號推測。已知活動已經結束、但商品 API 還回傳同一個代號時什麼都不寫，不會變回「有合購活動」。
- 暫停追蹤的作品不再查價，代號可能是舊的：只有活動內容已知而且還沒結束時才顯示。目前查不到的作品不顯示。
- 臨時查詢（popup 的「查詢這個作品」、右鍵的 `lookup.html`）的結果也有一行：已經存著內容的活動寫完整內容，沒有的只寫「有合購活動」，**不為了臨時查詢去讀**（使用者決定，§3.5）。查的是暫停追蹤的作品時照上一條，內容不明就不寫（v0.43 修正）。作品頁徽章不寫（大小固定，content script 也讀不到儲存資料）。
- 合購的折扣不算進試算金額，也沒有通知。

**F7 儀表板的外觀（v0.35）**
- 右上角三選一：淺色、深色、跟隨系統（預設）。存成 `settings.theme`，送 `setSettings` 給 background 寫入（§4.2），下次開啟沿用，其他開著的儀表板、試算頁與設定頁分頁跟著變。沒有存成功時恢復成原本的並顯示原因。
- 套用在儀表板、試算頁（v0.37）與設定頁（v0.40，使用者要求），三頁都能切換，用同一個設定。popup、臨時查詢與作品頁徽章維持淺色；這三頁用到的元件，顏色一律用 `components/theme.css` 的語意名稱；沒有用到的（`LookupPanel`）還是直接寫灰階，要讓別的頁面也有深色時再換。只有 `<html>` 帶 `data-theme` 的頁面才會變深色。
- 文字和底色的對比至少 4.5:1，走勢線至少 3:1（`tests/theme.test.ts` 檢查顏色表，`verify:m11` 在展開走勢、匯出面板、通知篩選、錯誤橫幅這幾種畫面，以及試算頁的結果與資訊卡、設定頁，檢查實際顯示的文字；按鈕與連結滑鼠停留時的顏色沒有檢查）。
- 走勢圖跟著換色。DLWatcher 的走勢是紫色、自己的紀錄是青色（原本是藍色，和紫色對色覺異常的人幾乎一樣）。
- 選的模式和系統不同時，讀到設定之前的空白頁會先用系統的底色，內容不會先以另一種顏色出現。
- 表格上方的摘要數字：追蹤中（不含暫停的）、有優惠、史低特價（含追蹤以來最低）、24 小時內截止。「有優惠」用 popup 的同一個判斷（F9 的 `findDeals()`），兩邊件數才會一致；有暫停的作品時註明不含。用 `?n=` 篩選時不顯示。頁面一直開著時，摘要與特價標示每分鐘跟著時間更新，切回分頁、點擊、按鍵時也更新（`components/useClock.ts`，和試算頁共用，v0.36）。
- 優惠券與最近的通知在寬視窗並排；通知在自己的區塊裡捲動。視窗變窄時只有表格左右捲，整頁不會；「走勢」按鈕固定在右邊，展開的走勢圖跟著看得到的寬度縮。

**F17 設定頁（v0.32）**
- 開啟方式：popup 的「設定」按鈕（`openTab(extPageUrl('options'))`，開新分頁）、儀表板的「設定」按鈕（`goToPage(extPageUrl('options'))`，同一個分頁，v0.40），以及 Chrome 自己的「擴充功能選項」（manifest 的 `options_ui`，開在分頁裡，security.md §7.1）。popup 的「常用設定」保留 DLWatcher 與徽章兩個開關。
- 改了就儲存，沒有「儲存」按鈕；一律送 `setSettings`，失敗時顯示原因並恢復成實際存著的值；訊息固定在畫面上方，在頁面下面改設定時也看得到（v0.33）。連續改好幾項時依序送出；通知規則只送改動的那一條，由 background 在寫入佇列裡合併，兩個頁面同時改不同的規則也不會互相蓋掉。儲存中不停用控制項（停用會讓鍵盤焦點消失）。
- 一則訊息失敗不能擋住後面的修改（v0.33）：10 秒沒有回覆就說明「不確定有沒有存下來」並繼續送下一則；重讀設定失敗時說明畫面上的可能不是實際存著的，一開始就讀不到時請使用者重新整理，不停在「載入中…」。設定寫入之後的步驟（重建 alarm、補查 DLWatcher）失敗時只記錄、照樣回覆成功：設定已經存了，alarm 由 §4.1 的啟動檢查補上，DLWatcher 由下一輪查價補上。
- 查價週期的選項是 1、2、3、4、6、8、12、24 小時；存著的值不在裡面時（schema 允許 1～24 的任何整數）也列出來。改了之後 alarm 從當下重新計時；但距離上次查價已經超過新的週期時，service worker 下次啟動就會先查一次（§4.1），可能是你打開 DLsite 頁面的時候。畫面照這樣寫（v0.33 更正：原本只寫「從當下重新計算下一次」，和 §4.1 矛盾）。
- 通知規則重新開啟時，**已經成立的不補發**（關閉期間規則狀態照樣更新，§6.1 第 7 步），畫面寫明。「DLWatcher 已暫停」的通知沒有開關，畫面也寫明。
- 試算用的兩個設定留在試算頁，設定頁只放按鈕連過去。
- 深淺色跟著儀表板的設定，右上角也能切換（F7，v0.40）；沒有存成功時和其他設定用同一個訊息說明。

**F9 popup 的優惠摘要與最近的通知（v0.28）**
- 優惠摘要（`lib/deals.ts` 的 `findDeals()`）：打折中（`isOnSale`，§6）或現價不高於目標價的追蹤作品，寫出件數，最多列 5 件。暫停追蹤、查不到的不算；特價已經截止的也不算（手上的可能還是特價時的價格，不能拿來和目標價比）。例外（v0.29）：`discountEndStale`（截止日比查價時間早 7 天以上，§5.5）是日期本身不可信，價格是剛查到的，照樣和目標價比。
- §6 的 `target` 通知不看截止日（查到的當下就比），所以 DLsite 回傳剛過期的特價時，可能收到「低於目標價」的通知，但摘要不列；下一次查到新的價格後就一致（v0.29）。
- 順序：24 小時內截止 → 史低 → 低於目標價 → 折扣大的。沒有 DLWatcher 資料時不寫「史低」，寫「追蹤以來最低」，而且要有這段優惠開始之前的查價紀錄才寫（同 §6.1 第 4 步，否則只是在和自己比，v0.29）。
- 最近的通知列最新 3 則，有涵蓋作品的可以按「在儀表板查看」（`dashboard.html?n=`，§6.2），下面附上收不到通知時的說明。沒有追蹤作品時不顯示優惠摘要，沒有通知時不顯示最近的通知。
- 沒有優惠時分清楚（v0.29）：有現價可以判斷的才寫「追蹤的作品目前沒有優惠」，都還沒有價格寫「還沒有價格資料」，都暫停寫「追蹤的作品都已暫停」。另外註明有幾件還沒有價格、不含幾件暫停追蹤的。

**F11 台幣顯示（v0.34，取代 v0.28 的「台幣參考價」）**
- 金額寫成「NT$282（¥1,386）」：台幣為主、日圓用小字放旁邊（使用者決定；結帳與優惠券門檻都是日圓，要留著核對）。套用到 popup、儀表板、臨時查詢、試算頁的所有金額（現價、原價、史低、距史低、折扣、小計、實付）、走勢圖的縱軸與提示框，以及通知內文（§6.2）。頁面一律用 `components/Money.tsx` 的 `<Money>`，不自己組字串。
- 匯率 = `currency_price.TWD ÷ currency_price.JPY`，取同一次回應裡日圓金額最大、而且比值合理（0.05～1）的一件，取到小數 8 位，存成 `exchangeRate`（§5.3，v0.36）。和價格同一次寫入（§4.2），臨時查詢查到時也更新。不另外向匯率服務請求，也不增加權限。DLsite 的匯率會變動（2026-11-23 是 0.2075、12-26 是 0.2037），但多久更新一次沒有文件。
- 只在顯示時換算：價格、史低、目標價、試算、匯出都照樣用日圓儲存與計算。史低與過去的走勢也用目前的匯率換算，走勢圖上寫明。每個金額各自四捨五入到元，相加可能和合計差幾元（v0.36 更正，原本寫 1 元：每一筆最多差 0.5 元，15 件會差到 7 元）。
- 目標價用日圓輸入，旁邊寫「約 NT$…」：用台幣的話，價格沒變、匯率變了也會達標。
- 每個有金額的頁面寫一次用的匯率與取得時間（試算頁還沒選作品時也要，v0.36），超過 24 小時沒有更新就標示。還沒有匯率（更新後第一次查價之前，或讀不到 `currency_price`）時只寫日圓並說明；這次讀不到就沿用上一次的。
- 不換算的：作品頁徽章（content script 不碰儲存資料）、優惠券的面額與使用條件（要和 DLsite 的「クーポン管理」核對）。

**F15 選作品的封面圖（v0.37，使用者要求）**
- 由上到下三塊：選擇想買的作品（封面圖）、試算作品、試算結果。封面排成格子，放在自己的捲動區裡，4:3（DLsite 主圖的比例；其他比例的整張縮進格子裡，不裁切）；點一下選取、再點一下取消，選取的有外框與勾。
- 可以切換「全部／購物車／追蹤清單」，各自寫件數；「全部」是兩者加上手動輸入的，不重複。搜尋、篩選、排序同 F7。「加入整個購物車」把還沒選的都加入（最多 15 件）。用編號加入時切回「全部」並清掉搜尋與史低條件，才看得到那一件（v0.38）。
- 畫面上只有封面。滑鼠移上去，或用鍵盤移到時，旁邊顯示資訊卡：名稱、編號、發行日期、在不在購物車與追蹤清單、現價、原價、折扣、截止時間、史低與現價的差距。資訊卡固定在視窗裡，不會被捲動區切掉；滑鼠穿得過去，不擋住要點的封面；按 Esc 關掉。封面被篩掉或捲出捲動區時，資訊卡跟著消失（v0.38）。
- 觸控沒有「移上去」：點一下就選取並顯示資訊卡，點別的地方關掉。選滿 15 件後，沒選的封面不能再選，但滑鼠與鍵盤都還移得到、看得到資訊（v0.38）。
- 沒有封面（或載入失敗）的寫名稱。每張封面是一個核取方塊，名稱、價格、折扣與史低另外提供給螢幕閱讀器。

**F15、F16 試算頁（v0.26）**
- 作品清單裡現價等於史低時（v0.31，判斷同 F7 的「距史低」）：有 DLWatcher 的史低寫「現價就是史低」；只有自己的紀錄寫「現價是追蹤以來最低」，沒有別的價格可以比時寫「還沒有別的價格可以比」。特價已經截止、還沒重新查價時不比（v0.38）。
- 選好作品就自動計算，沒有「計算」按鈕；作品、券、設定改變，或頁面開著時有券到期、開始、特價截止，都會自動重算。選了哪些作品記在這個分頁的 `sessionStorage`（只有作品編號，`planner/selection.ts`）：在同一個分頁切到儀表板、設定再回來，或重新整理後都還在，關掉分頁就清空；從 popup 另外打開的是新的一份（v0.40，改成同分頁切換後需要；原本重新整理就清空）。讀回時照樣檢查編號與 15 件上限。沒有追蹤的作品回來時再送一次 `lookup`，24 小時內查過的由快取回覆。
- 沒有追蹤的作品（手動輸入，或購物車裡已經移除追蹤的）用 `lookup` 查一次現價與史低，一件一件查，不加入追蹤（§3.5）。追蹤中的用本機資料。
- 沒有價格、查不到（下架）的作品不算進去，結果上方標示「還有 N 件沒有算進去」。查價當時在特價、但特價已經截止的作品照算，另外警告價格可能不對。每件都標示查價時間（v0.27）。
- 「重新查價」（v0.27）：追蹤中的走 `recheck`；沒有追蹤的送 `lookup {id, fresh: true}`，10 分鐘內查過的沿用並說明，超過就真的重查（§3.5）；暫停追蹤的不查，說明要先恢復追蹤。查詢途中與失敗時留著上一次的價格繼續算，另外寫出原因；查到已經下架時才拿掉。
- 「留著不用」送 `setCouponReserved`；設定的「我用特定付款方式」「沒寫清楚的券當成可以用在特價中的作品」也在這一頁勾選（`setSettings`）。
- 有合購活動（`bulkbuy_key`）的作品只提示，不算進去，每個活動一則（v0.42）：內容、試算的作品裡有幾件、還差幾件（或已經達到件數）、是哪幾件，並說明折扣沒有算進試算金額、要一起結帳才適用、單件折扣較高的作品合購不一定比較便宜。內容不明時寫「這幾件有合購活動，一起買可能更便宜，試算沒有算進去」。
- 頁面說明一筆結帳只能用一張券、以 DLsite 購物車的金額為準、結帳失敗券會退回；不操作購物車，也不提供優惠券管理頁的連結（§3.4）。

**F1 偵測方式**
- content script 在 `document` 上以 capture 階段監聽 `click` 與 `auxclick`（中鍵、Ctrl＋點擊開新分頁也要偵測），用 `selectors.ts` 的選擇器判斷目標是不是加入購物車按鈕。用事件委派，動態載入的按鈕也偵測得到。只處理 `event.isTrusted === true` 的事件。
- 作品編號：列表頁的 `a.btn_cart` 從 `href` 取（只接受加入購物車的路徑 `/<分站>/cart/=/product_id/<ID>.html`）；作品頁本身的 `button.btn_cart[data-ga4-ref="cart_add"]` 沒有 `href`，用文件載入時的頁面網址；都取不到就放棄，不掃頁面文字。不從 `<button>` 讀 `href`，也不單獨比對 `[data-ga4-ref]`。
- 從點擊目標往上最多找 3 層，而且按鈕裡的子孫元素不能超過 5 個：頁面把 `<html>` 改成購物車按鈕、或把整頁包進購物車連結時，點擊其他地方不會被當成加入購物車（v0.11，M2 審查重現了「任何一次點擊都變成加入頁面指定的作品」）。
- 點擊就當作「想買」並加入追蹤（`source: 'cart'`），不等待加入成功。漏掉的由 F2 在你打開購物車頁面時補上。從購物車移除作品不會自動取消追蹤（2026-11-23 確認維持：加入購物車＝想買，刪掉後仍持續追蹤價格，要在擴充功能裡移除）。
- 你在擴充功能裡移除的作品記在 `untracked`（§5.3）：F2 不會把它加回來；你再按一次加入購物車或手動加入時才清掉這筆紀錄。
- F2 等購物車清單元素（`ul.cart_list`）出現才讀，最多等 10 秒；一直沒出現（頁面還沒渲染完或選擇器失效）就不送，不覆蓋 `lastCart`。預渲染中的頁面等真的顯示後才送。
- F1／F2 自動加入的作品在追蹤清單標示「自動加入」，提供一鍵移除（頁面腳本可以在你點擊前改寫按鈕，讓清單多出你沒看過的作品）。
- 儀表板說明：在其他裝置或 App 加入購物車的作品，要打開一次網頁版購物車才會同步。

**F14「立即同步」流程**
- popup 送 `syncCouponsNow` 給 background。background 找已開啟的 `https://www.dlsite.com/*` 分頁（`chrome.tabs.query`），依序嘗試 `status === 'complete'`、`discarded === false`、沒有被 Chrome 凍結（`frozen !== true`）的分頁（目前視窗的作用中分頁優先）。
- 對選到的分頁，background 先在 `chrome.storage.session` 記下 `pendingManual: { tabId, expiresAt: 現在 + 1 分鐘 }`，再送 `chrome.tabs.sendMessage(tabId, { type: 'syncNow' }, { frameId: 0 })`。收到「Receiving end does not exist」（例如 `exclude_matches` 排除的頁面沒有 content script）就試下一個。
- 分頁 3 秒內沒有回應（被凍結、或停在 `alert()` 之類的視窗）也試下一個，全部加起來最多試 15 秒（v0.23）。凍結中的分頁不會回覆，也不會報錯，只等回覆的話會一直卡住。那個分頁之後恢復時會照一般流程問一次，但授權已經給了別的分頁或作廢，不能略過 6 小時。
- content script 收到 `syncNow` 後照一般流程送 `shouldSyncCoupons`。「略過 6 小時」的授權只來自 background 自己記下的 `pendingManual`，content script 不能自己要求略過（§5.4「同步排程」）。
- 按一次後 1 分鐘內（`lastManualSyncAt`）、`pendingManual` 還有效、或其他分頁正在同步時，回覆 `syncing`，不再送 `syncNow`；連按只會有一次請求。
- 全部失敗或沒有 DLsite 分頁時，回覆 `noDlsiteTab`，popup 顯示「請先開啟（或重新整理）任一 DLsite 頁面再同步」。這時沒有送出請求，所以 `pendingManual` 作廢、1 分鐘的冷卻還回去，開了頁面可以馬上再按（v0.21）。不自動開分頁，也**不從 background 發帶 cookie 的請求**。
- 自動同步的時機由 background 決定（§5.4「同步排程」）。content script 在 `load` 之後（最多等 10 秒）才問，不和頁面搶載入；預渲染中的頁面等真的打開才問。在背景開啟的分頁也會問（v0.23 更正：原本寫「頁面看得見」才問，和實作不符；次數由 background 限制，不需要另外擋）。
- 按下「立即同步」後馬上顯示「同步中…」並停用按鈕；50 秒內沒有結果就恢復按鈕，提示重新整理 DLsite 頁面後再試（v0.23）。
- 介面（v0.21）：popup 顯示張數、同步狀態與「立即同步」；儀表板另外列出每一張券（折扣、名稱、到期時間、適用條件、使用條件原文、不能試算的原因；`appliesToDiscounted` 是 `null` 時寫「特價中能不能用：不明」，v0.24；`usage` 有值時寫出次數，v0.25），用來和 DLsite 的「マイページ → クーポン管理」核對。「留著不用」的勾選在試算頁（F16）。

---

## 3. 非功能需求

### 3.1 對外請求的節制
- DLsite 商品 API 一次最多查 100 個作品 ID，請求之間間隔至少 1 秒。
- DLWatcher 每個作品 23 小時內最多請求一次（對方回傳 `Cache-Control: max-age=86400`），請求之間間隔至少 2 秒。每件作品最近一次請求 DLWatcher 的時間存在 `chrome.storage.local` 的 `dlwatcherLastRequest`（只存編號與時間），追蹤查價與臨時查詢都先檢查它，瀏覽器重開也不會在 23 小時內重複請求。（v0.14：原本是 24 小時。定時查價每 6 或 24 小時一輪，一件作品在一輪裡可能晚幾十分鐘才輪到，用 24 小時的話下一輪會差一點點而被跳過，實際變成 30～48 小時才更新一次；留 1 小時的餘裕。請求時間記「送出的時候」。）
- 商品 API、作品資料 API 與 DLWatcher **只由 background 呼叫**，頻率限制、退避與快取才能集中管理（§3.4）。
- **合購活動（作品資料 API，v0.42；v0.43 依審查修正）**：
  - 什麼時候讀：追蹤中（沒有暫停）、查得到的作品帶著 `bulkbuy_key`，而且這個代號沒有存過，或到了可以重試的時間。商品 API 的佇列清空後才讀，一個代號只用一件作品查一次。讀到之後，到活動結束前都不再請求。
  - 和商品 API 共用同一個請求時段（至少隔 1 秒）；商品 API 退避中時也不送。
  - 失敗只影響這個代號，**不讓查價跟著退避**。429、5xx、連不上：1 小時後才能重試，連續失敗時每次加倍，最長 23 小時；還不能重試的這段時間裡，這一輪剩下的代號也不送，時間到了就照常讀（v0.43：原本擋住整輪，要等到下一次定時查價）。其他（其他 4xx、看不懂、代號不符、作品不存在）：23 小時後才能重試，並換另一件作品查。不另外設 alarm，時間到了之後由下一次查價（定時查價或手動重新查價）順便重試。
  - 每一輪（從上一次定時查價算起）最多讀 5 個代號，避免資料異常時大量請求。
  - 活動已經結束、商品 API 卻還回傳同一個代號（快取沒更新，或活動延長）：距離上次請求滿 23 小時才再讀一次，而且只採用**結束之後查過價**的作品。結束之前的快照都帶著舊代號，拿來讀只會多送一次沒有用的請求（v0.43）。
  - 上面的 23 小時原本是 24 小時（v0.43）：時間從收到回應算起，剛好 24 小時後的那一輪會差不到一秒而被跳過，實際變成 30～48 小時。和上面 DLWatcher 的 23 小時理由相同。
  - 最多存 50 個代號。存滿時先丟掉已經結束、而且沒有會查價的作品帶著的；還是滿的就**不讀新的**（只寫「有合購活動」），等有位置再讀。原本是擠掉最久沒讀的，被擠掉的又當成沒讀過，每一輪都會重讀 5 個（v0.43）。
- 不自訂 User-Agent（瀏覽器不允許 fetch 改這個標頭，也不值得為此多要權限）。用頻率限制與快取節制流量。
- 間隔以**實際送出**的時間計算：前一個請求晚了幾十毫秒才送出時，下一個也跟著往後延（v0.20）。
- 遇到 HTTP 429 或 5xx（以及商品 API 整批被 4xx 拒絕，§4.1）就用指數退避：依次在 1 分、2 分、4 分後重試，三次重試都失敗（連續第 4 次失敗）就暫停該來源 6 小時；成功一次就清掉。退避狀態存在 `chrome.storage.local`，service worker 重啟後還記得（§4.1）。（v0.13 寫「連續失敗 3 次就暫停」，4 分鐘那一步永遠用不到，v0.14 改成上面的說法。）
- 連不上（離線、逾時、DNS 失敗、轉址）不計入上面的退避、也不會暫停來源（離線不代表對方有問題，計入的話斷網幾分鐘就會停 6 小時），但重試間隔隨連續次數加倍：1 分、2 分、4 分……最長 1 小時，對方有任何回應就歸零（`backoff.*.networkFailures`）。
- **同一波失敗只算一次**（v0.20，M6 審查）：臨時查詢可能好幾個請求同時在路上，一起收到 429 時只記一次失敗，否則連查 4 件就會暫停 6 小時。失敗之前就送出、之後才收到的回應，不論成功或失敗都不改變退避狀態。等時段的途中來源進入退避時，還沒送出的一律不送。
- 每個請求連同讀取回應最多等 30 秒（`apiGet` 的 `AbortSignal.timeout`），逾時當作連不上。
- `dlwatcherLastRequest` 在對方有回應時記錄（含 404、驗證失敗、不通過合理性檢查），處理回應時自己這邊出錯（IndexedDB 寫入失敗等）也記錄；429、5xx、連不上不記錄，退避後要能重試。因為收到回應才記錄，同一件作品「正在請求」的狀態另外記在 background 的記憶體裡：查價佇列與臨時查詢同時要查同一件時，後來的等前一個做完再判斷，不會請求兩次（v0.20）。

### 3.2 安全
完整規則見 [docs/security.md](docs/security.md)（§3.2.1～§3.2.6）。摘要：
- 外部資料只當純文字；含 HTML 的欄位只在 content script 用 `DOMParser` 轉成純文字（§3.2.1）。
- URL 一律由程式自己組；圖片只接受 `https://img.dlsite.jp`（§3.2.2）。
- 所有回應用 zod 逐筆驗證，禁止 `z.coerce`，外部字串不當一般物件的 key（§3.2.3）。
- 訊息依方向與來源分組，清單是完整的，參數、回覆形狀與頻率上限都有定義（§3.2.4）。
- content script 只放最少的程式碼，不用 React、不碰 storage，DOM 寫法有專用 lint 規則（§3.2.5）。
- 頁面文字只用選擇器讀特定元素，regex 都有 ReDoS 測試（§3.2.6）。

### 3.3 隱私
- 所有資料只存在本機（`chrome.storage.local` / IndexedDB），不上傳到任何伺服器。
- 優惠券資料**永遠不離開本機**：不送給 DLWatcher，也不匯出。
- content script 讀不到任何擴充功能的儲存資料（`storage.local` 也鎖住，§4.2）。
- 讀取帳號資料只用你瀏覽器裡已登入的狀態。擴充功能不保存、不讀取 cookie 或密碼。
- `encrypted_code` 不在 schema 裡，不儲存。原始回應字串只存在於解析函式的區域變數，**不 log、不存、不放進錯誤訊息**。錯誤訊息只記錄「哪個欄位不符」與 HTTP 狀態碼。
- 測試 fixture 進 repo 前必須去掉 `encrypted_code`、任何帳號 ID、email、暱稱和個人時間戳。另加一個測試掃描 `tests/fixtures/**`，出現 `encrypted_code` 或 email 格式的字串就失敗。
- zod 解析不使用 `reportInput` 之類會把原始值帶進錯誤物件的選項；錯誤只記錄 `issue.path` 與 `issue.code`。
- 送給 DLWatcher 的只有作品編號，不送 cookie、帳號、購物車或優惠券內容。但對方仍會知道：你的 IP、查詢的作品編號與時間，也可能從請求辨識出這是本擴充功能；網域日後若換了持有者，新的持有者也會知道。送出的時機只有三種：作品在追蹤清單裡、你按了「查史低」、在購買試算加入還沒有價格的作品（F15，走 §3.5 的臨時查詢）。設定頁與 popup 的開關說明都照這樣寫（v0.33 更正：原本漏了購買試算），並提供「關閉 DLWatcher」選項。
- 設定頁也寫明 DLsite 與頁面腳本能知道的事：
  - DLsite 每次查價會收到要查的作品編號：追蹤清單，以及按「查史低」或在購買試算加入的作品（商品 API 不帶登入資訊，但 IP 和你瀏覽時相同），也可能從請求認出這是本擴充功能。追蹤的作品有合購活動時，會再用其中一件的編號讀一次活動內容，同一個活動在結束前只讀一次（讀取失敗時會再試）；結束之後，如果 DLsite 還把作品列在同一個活動，隔 23 小時以上會再讀一次（v0.43 補上）。一樣不帶登入資訊（v0.42）。
  - 頁面上的廣告與分析腳本可能偵測到本擴充功能已安裝（徽章的外框在頁面 DOM 裡；content script 的優惠券請求不會出現在頁面的 Resource Timing 紀錄，§10.3）。關閉徽章可以減少這類資訊。
- 瀏覽作品頁本身不會去查那件作品的價格或史低（§3.5）。開啟 DLsite 頁面時可能發生的請求有三種，設定頁都寫明（v0.33 更正：原本寫唯一的例外是優惠券同步）：
  - 優惠券同步（F14）：任何 DLsite 頁面都可能觸發，成功後 6 小時內、失敗、未登入或沒有收到結果後 1 小時內不會自動再請求；「立即同步」不受這個限制。
  - 定時查價：頁面會叫醒 service worker，距離上次查價超過週期時就在這時查追蹤清單（§4.1）。查的是追蹤清單，和你打開哪一頁無關。
  - 打開購物車頁或按加入購物車（F1、F2）：新加入追蹤的作品會查價。
- 匯出時提醒「這份檔案包含你的追蹤清單（可能含 R18 作品）」。

### 3.4 對外請求與帳號操作的邊界
完整規則見 [docs/security.md](docs/security.md)（§3.4）。摘要：
- 所有對外請求只能透過 `apiGet`，路徑完全比對；只有 content script 的 `couponList` 會帶 cookie，商品 API、作品資料 API 與 DLWatcher 只由 background 呼叫。
- 開分頁、連結、通知點擊只能用 `buildWorkUrl()` 與 `nav.ts` 的常數，以型別、元件、語法規則、打包掃描四層防線**降低機率**（相依套件仍是已知風險，見 §11）。
- ⚠️ **不要呼叫 `GET /home/mypage/coupon`**（少了 `/list/ajax`），這是**領券**端點。

### 3.5 臨時查詢的資料處理
- 臨時查史低（F12、F13）的結果只放在 `chrome.storage.session`（瀏覽器關閉就清空），快取 24 小時，**不寫進追蹤清單和查價紀錄**。
- 查過哪些作品，唯一會留在 `chrome.storage.local` 的是 `dlwatcherLastRequest` 裡的作品編號與請求時間（§3.1 的 23 小時限制要跨瀏覽器重開）。每次寫入與每輪定時查價時刪掉超過 24 小時的，所以查過的編號最多留 24 小時再加一個查價週期（瀏覽器沒開的時間另計，v0.20）。
- 試算頁選好的作品（含沒有追蹤的）記在那個分頁的 `sessionStorage`，關掉分頁就清空（F15，v0.40）。
- 查到時一併更新 `exchangeRate`（F11，v0.34）：只有匯率與時間，看不出查了哪一件。
- 臨時查到的作品有合購活動時，**不讀活動內容**（v0.42，使用者決定）：已經存著的照樣顯示，沒有的只寫「有合購活動」。作品加入追蹤後才照 §3.1 讀。
- 作品頁徽章**不主動發任何網路請求**。已追蹤的作品，徽章只用本機資料（`snapshots`、`history`、`priceLog`）；未追蹤的作品，徽章只顯示「查史低」按鈕。
- 只有你真的點擊「查史低」（`isTrusted`）時，content script 才送 `lookup {id}`，background 才查 DLsite 與 DLWatcher。
- `chrome.storage.session` 維持預設存取層級（content script 讀不到），只有 background 讀寫；查詢結果由 background 回覆給 content script。
- 快取存在 `chrome.storage.session` 的 `lookupCache`，形狀是 `Array<{ id, work: { title, imageUrl, site }, snapshot: PriceSnapshot, history: HistoryRecord | null, historyNote?, fetchedAt }>`（載入後放進 `Map`），最多保留 200 件，超過時刪掉最舊的（session 配額 10 MB；真的超過配額時丟掉較舊的一半再試）。`work` 是顯示結果與轉存時要用的名稱、圖片、分站（v0.19）。
- 沒有 DLWatcher 資料時照樣回覆現價，並用 `historyNote` 說明原因：`disabled`（使用者關閉或自動暫停）、`recent`（23 小時內請求過、但手上沒有資料：沒有這件作品、資料不能用、或已經不在，分不出是哪一種）、`notFound`（這次查詢收到 404，確定 DLWatcher 沒有這件作品）、`failed`（暫時查不到）。以前追蹤過的作品，查不到新的就用留在本機的 `history`（畫面標示取得時間）。
- 查詢之後優惠已經截止的，快取的現價一定不對：重新查現價（DLWatcher 仍照 23 小時的規則）。
- `lookup` 帶 `fresh: true` 時（只有擴充功能頁面能送，試算頁的「重新查價」用），快取的現價超過 10 分鐘就重查，DLWatcher 仍照 23 小時的規則；每分鐘 30 次的上限照樣適用。重查才發現已經下架時，把快取刪掉（v0.27）。
- 已經在追蹤清單裡的作品，`lookup` 用本機資料回覆，不另外發請求；還沒有價格時照一般流程排進查價佇列，並和 `recheck` 共用 10 分鐘冷卻（§3.2.4；冷卻中用上一次的結果回覆，不再查。否則連按會一直累加 `notFoundCount`，很快就建議移除）。暫停中又沒有價格的回覆 `paused`，畫面說明恢復追蹤後才會查價（v0.20）。
- 同一件作品同時被查兩次（連按、兩個分頁）時共用同一次查詢。
- 作品加入追蹤時（**不論哪一種方式**：「加入追蹤」、popup 手動加入、按 DLsite 的加入購物車、購物車頁同步），才把快取結果轉存為正式資料：名稱、圖片、分站、快照、第一筆 `priceLog`、`history`，並建立通知的基準（`baselineAt` 用查詢當時的時間，不通知，§6.1 第 6 步）。查詢途中被加入追蹤的也一樣轉存（DLWatcher 的 23 小時額度已經用掉了；v0.19 漏了加入購物車與購物車頁同步，史低要隔天才會出現）。
- 自己的 `priceLog` 最後一筆比查詢結果新時，只轉存 `history`，現價重新查。處理過的查詢結果就從快取刪掉。否則「查詢 → 追蹤 → 降價 → 24 小時內移除再加入」會蓋回降價前的價格，同一段優惠再通知一次（v0.20，M6 審查重現）。

### 3.6 容錯
- DLsite 和 DLWatcher 都是非官方介面，隨時可能改版。任一來源壞掉時，其他功能要能繼續運作。
- **自己的價格紀錄**：每次查價（F4 排程、手動重新查價）都寫進 `priceLog`（§5.3），不論 DLWatcher 是否可用。DLWatcher 停止服務或被關閉時：
  - 史低 = 自己紀錄的最低價，畫面標示「自 YYYY-MM-DD 開始追蹤以來的最低價」（自己的紀錄只從加入追蹤那天開始）。
  - 走勢圖改用 `priceLog` 畫階梯折線；沒有查價的期間（上一筆的 `lastSeenAt` 到下一筆的 `at`）畫成虛線，不假裝價格沒變。
  - 史低與通知基準只計算 `status` 為空的紀錄（排除「查不到」）。
  - 「開始追蹤」的日期用 `status` 為空的第一筆 `priceLog.at`，不用 `TrackedItem.addedAt`。
- **DLWatcher 的歷史保留在本機**：`HistoryRecord` 只在新的回應驗證成功、而且通過下面的合理性檢查時才覆蓋；請求失敗、404、驗證失敗或檢查不通過時，保留上一次的資料並標示取得時間，不能用空資料或可疑資料蓋掉。保留下來的資料照常算進史低基準，畫面一律標示「DLWatcher 資料取得於 YYYY-MM-DD」（不只在資料舊的時候）；只有在設定裡關閉 DLWatcher 時才完全不用。
- **DLWatcher 資料的合理性檢查**（防「格式正確但內容是假的」資料，例如網域換了持有者）：
  - `regularPrice` 也是 DLWatcher 自己給的，不能單獨當基準（v0.14，M3 審查：假資料寫原價 ¥20、史低 ¥1 就能通過）。DLsite 給的原價（自己 `priceLog` 的 `officialPrice` 與目前快照的 `officialPrice`）有值時，`regularPrice` 必須在它們的最小值 × 0.5 到最大值 × 2 之間。
  - 令 `參考原價 = max(regularPrice, DLsite 給過的最大 officialPrice)`（原價可能調降過）：`lowest.price ≤ 參考原價`，而且 `lowest.price ≥ floor(參考原價 × 0.05)`。
  - 史低與每一筆最近特價的期間都要 `start ≤ end`、`start ≤ 現在 + 1 天`、`end ≤ 現在 + 400 天`。走勢點的 `x`、`y` 都在 0～1。（M3 實測：進行中的特價，`end` 是 DLWatcher 最後一次看到這個價格的時間，不是未來的結束時間，§5.2；上限照樣保留 400 天。）
  - 新的 `lowest.price` 比上次低超過 50%，而且自己的 `priceLog` 沒有看過差距 5% 以內的價格時，標示「DLWatcher 資料與自己的紀錄差異很大」。
- 畫面同時顯示「DLWatcher 史低」與「自己紀錄的最低價」兩個數字，不只顯示合併後的值。例外：作品頁的徽章（F8）空間只有約 186×104px，只顯示較低的那一個並標示來源，也不顯示「差異很大」；點徽章開啟的儀表板有完整資料（v0.20 註明）。
- DLWatcher 連續 7 天對所有作品都失敗或都不通過檢查時，自動暫停 DLWatcher，並通知「DLWatcher 似乎已停止服務，已改用自己的紀錄」；要你手動重新開啟。做法：
  - 任何一件成功就清掉 `dlwatcherHealth`。
  - 失敗（驗證失敗、不通過檢查、429／5xx、其他 4xx，以及**商品 API 同時連得上時**的 DLWatcher 連不上）時記下 `lastFailureAt`；`allFailingSince` 沒有值、或距離上一次失敗超過 2 天（中間沒有請求，例如瀏覽器關著，不能算「連續」）就從現在重新起算。距離 `allFailingSince` 滿 7 天就設定 `Settings.dlwatcherAutoPausedAt` 並清空 DLWatcher 佇列。
  - 商品 API 也連不上（多半是自己離線）時，DLWatcher 連不上不算；網域失效或整站轉址（`redirect: 'error'` 會讓 fetch 失敗）時商品 API 照常，所以會算進去並在 7 天後自動暫停。
  - 404 與處理時自己這邊出錯不算成功也不算失敗（冷門或太新的作品本來就查不到）。popup、儀表板、設定頁顯示暫停提示與「重新開啟」（`resumeDlwatcher`，M3）。使用者自己也關掉 DLWatcher 時不顯示：「重新開啟」只清掉自動暫停，不會打開那個開關（v0.33）。
  - 系統通知（M4）：標題「DL_Assistant：DLWatcher 已暫停」，內文「DLWatcher 似乎已停止服務，已改用自己的紀錄。要重新開啟，請到擴充功能的 popup 按「重新開啟」。」。和 `Settings.dlwatcherAutoPausedAt` 同一次寫入 `recentNotifications`（`rules: ['dlwatcherPaused']`、`ids: []`），寫完才送（§4.2）；點擊只關掉通知，不開任何頁面。
- 臨時查詢（F12、F13）的結果不寫進 `priceLog`。作品以任何方式加入追蹤時，若 `lookupCache` 有這件作品而且未滿 24 小時，就用它寫第一筆 `priceLog` 與快照（條件見 §3.5）；否則照一般流程排進查價佇列。
- F10 匯出包含 `priceLog`，換電腦或重裝時可以帶走自己的紀錄。
- DOM 選擇器集中在 `selectors.ts`，改版時只要改一處。

### 3.7 匯出（F10）
- v1 只做匯出。擴充功能頁面直接讀 storage 組成檔案（不經過訊息），由 `components/ExportButton.tsx` 用 `URL.createObjectURL(blob)` 產生的網址建立 `<a download>` 下載。這是 §3.4 第 2 層允許寫 `<a>` 的第三個元件，`href` 只能是這個 `blob:` 網址。
- 放在儀表板右上角（v0.28）。popup 一失去焦點就會關閉，下載可能中斷，所以不放。按「匯出」先讀資料、顯示提醒（§3.3）與件數，再由使用者按「下載 JSON 檔」（檔名 `dl-assistant-export-YYYY-MM-DD.json`）；程式不自己觸發點擊。關閉面板或離開頁面時 `URL.revokeObjectURL()`。追蹤清單或查價紀錄整份讀不到（含追蹤清單不是陣列）時顯示失敗，不匯出。只有幾筆驗證不過時照樣匯出讀得出來的，但面板要寫明檔案不完整、缺幾件作品與幾筆紀錄（v0.29）；這時分辨不出哪些作品是已經移除的，不寫移除的件數。
- 面板寫產生時間；開著時追蹤清單、快照或查價佇列有變動，就提示再按一次「匯出」，不自動換掉檔案（v0.29）。可以用 Esc 關閉，關閉後焦點回到「匯出」按鈕。
- 匯出格式帶 `format: "dl-assistant-export"` 與 `version` 欄位，一律用陣列（`items: TrackedItem[]`、`priceLog: PriceLogEntry[]`），不用以編號為 key 的物件。
- 匯出的內容只有追蹤清單與 `priceLog`；設定、通知紀錄、**優惠券**一律不匯出。`priceLog` 包含已經移除追蹤、但紀錄還留在本機的作品（§4.2），畫面寫出有幾件（v0.28）。匯出時的提醒見 §3.3。

**第二階段匯入的規則草案**（v1 不實作；實作前要重新審查）：
- 匯入時版本不認得就拒絕。
- 匯入檔上限 5 MB，超過直接拒絕（一筆 `priceLog` 約 200 字元，約 2 萬 5 千筆就會超過；實作前要重新決定上限，v0.28）。用 `file.text()` 讀取後 `JSON.parse`，再用 `.strict()` 的 zod schema 驗證整份檔案，任何一筆不符就整份拒絕並顯示錯誤位置。
- 可以匯入的只有：追蹤清單（`id`、`targetPrice`、`paused`、`addedAt`）與自己的查價紀錄（`priceLog`）。`id` 必須通過 `isWorkId()`；數字有範圍（價格 0～1,000,000 的整數）。
- **新增的作品**：`source: 'import'`、`autoAdded: false`、`title: ''`、`imageUrl: ''`、`site: 'maniax'`、`baselineAt` 為空（下次查價只建立基準並更新名稱、圖片、分站，§6.1）。
- **已存在的作品**：只覆蓋 `targetPrice`、`paused`；`addedAt` 取兩者中較早的值；`baselineAt` 與其他欄位不變。
- `priceLog` 匯入規則：
  - v1 **只對本機完全沒有紀錄的作品**匯入 `priceLog`。本機已有紀錄的作品整份略過，摘要顯示「N 件已有本機紀錄，未匯入查價紀錄」（避免合併與重疊的邊界問題）。
  - `at`、`lastSeenAt` 必須通過 `lib/dates.ts` 的 `isCanonicalIso(s)`（符合 `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`，而且轉回 ISO 字串和原字串相同）；`at ≤ lastSeenAt ≤ 匯入當下`。（格式不一致會打亂 IndexedDB key 的字典序。）
  - 同一作品的紀錄依 `at` 排序後不能重疊；每件作品最多 5,000 筆。
  - 匯入的紀錄一律加上 `origin: 'import'`。史低若來自匯入紀錄，畫面標示「來自匯入的資料」；史低基準與 `lowest` 通知不使用匯入紀錄（一份檔案就能偽造 ¥1 的史低）。
- 匯入分兩步：預覽與確認。預覽結果要存在 `storage.session`（service worker 閒置 30 秒就會被終止），確認時要帶同一個預覽 ID、來自同一個頁面，並在寫入當下**重新套用**匯入規則；結果和預覽不同時要再確認一次。
- 匯入的 `paused` 變更照一般的暫停／恢復規則處理；`addedAt` 要通過 `isCanonicalIso` 而且不晚於現在；匯入後的追蹤清單總數不能超過 1,000 件，超過的在摘要顯示「N 件因超過上限未匯入」。
- **不匯入**：`title`、`imageUrl`（下次查價時從 API 重新取得）、設定、通知紀錄、**優惠券**。優惠券只能來自 F14 同步，避免假券影響試算。
- 匯入資料一樣適用 §3.2.3 的原型污染規則。
- 實作時需要的資料模型變更：`TrackedItem.source` 加 `'import'`、`PriceLogEntry` 加 `origin?: 'import'`、`priceLog` 新增條件加上「最後一筆是匯入紀錄」、訊息清單加 `importPreview`／`importCommit`。

---

## 4. 系統架構

```
┌──────────────── DLsite 頁面 ────────────────┐
│ content script（isolated world）            │
│  ├─ 偵測加入購物車 → 傳作品編號給 background│
│  ├─ 購物車頁面：讀 DOM 裡的作品編號         │
│  ├─ 作品頁：史低徽章／「查史低」按鈕        │
│  └─ 任何頁面：呼叫優惠券 API（F14）         │
└──────────────────┬──────────────────────────┘
                   │ chrome.runtime 訊息（§3.2.4 白名單）
┌──────────────────▼──────────────────────────┐
│ background service worker                   │
│  ├─ chrome.alarms 排程＋查價佇列（§4.1）    │
│  ├─ apiGet：商品 API / DLWatcher（只在這裡呼叫）│
│  ├─ 臨時查詢（session 快取，不進追蹤清單）  │
│  ├─ 右鍵選單「查史低」→ 開 lookup.html      │
│  ├─ 通知規則引擎 → chrome.notifications     │
│  └─ storage 存取層（唯一的寫入者）          │
└──────────────────┬──────────────────────────┘
                   │
     ┌─────────────┼──────────────┬────────────────┐
┌────▼─────┐ ┌─────▼──────┐ ┌─────▼──────────┐ ┌───▼────────┐
│ popup    │ │ 儀表板頁面 │ │ 購買試算頁面   │ │ lookup.html│
│ 優惠摘要 │ │ 表格＋走勢 │ │ 分單＋用券建議 │ │ 右鍵查史低 │
│ 查這個作品│ └────────────┘ │（頁面內計算）  │ └────────────┘
└──────────┘                └────────────────┘
```

### 4.1 背景工作
MV3 service worker 閒置 30 秒會被終止，記憶體裡的狀態會消失。
- 查價佇列存在 `chrome.storage.local`，兩個來源各自一條：`queues: { productInfo: { ids[], nextIndex, nextAt? }, dlwatcher: { ids[], nextIndex, nextAt? } }`，一個來源在退避時不會卡住另一個。每處理完一件（或一批）就把進度寫回 storage。
- 每次喚醒最多處理 60 秒（處理途中又被叫到、再跑一次時沿用同一個期限，不重新計算），還有剩就把 `drain` alarm 設在下一次可以送請求的時間（至少 30 秒後）繼續；處理中的 `drain` alarm 見下方。service worker 被終止也能從 `nextIndex` 接著做。
- 某一步處理時發生非預期的例外（IndexedDB 或 storage 寫入失敗等）：這一批（這一件）這一輪跳過，DLWatcher 照樣記下請求時間，不能讓 30 秒後的 `drain` alarm 重送同一個請求（v0.14，M3 審查重現了每 30 秒重送一次）。例外發生在處理步驟之外（例如讀不到佇列）時，`drain` alarm 改到 5 分鐘後。
- 退避狀態（每個來源的連續失敗次數、暫停到何時）存在 `chrome.storage.local`。
- 商品 API 整批回傳 4xx（429 以外）時，把這批拆成兩半各送一次，找出壞的編號：只有「一半成功、一半被拒絕」才證明是某個編號的問題，往被拒絕的那一半繼續拆，拆到剩一件就記成 `unavailable`（§5.3），成功的那一半照常寫回。兩半都被拒絕、一開始就只有一件、或多送的請求超過 16 個，都代表整批被擋（WAF、改版），整批照 429／5xx 退避，不把作品記成查不到。拆半途中臨時查詢讓這個來源進入退避時立刻中止，整批留在佇列，退避結束後重來（v0.20）。（M1 實測不存在的編號只會從回應裡消失、不會讓整批失敗，§10.3；唯一看過的 4xx 是 WAF 的 403。v0.13 對任何 4xx 都拆到底，整批被擋時 100 件會送出 199 個請求並把全部作品記成查不到，v0.14 依 M3 審查修正。）
- 暫停追蹤的作品（`paused: true`）不放進查價佇列。
- `runtime.onInstalled`、`runtime.onStartup`，以及 service worker 每次啟動時，都用 `chrome.alarms.get` 檢查排程是否存在，不在就重建（alarms 在瀏覽器重啟時可能被清除）。另外記錄 `lastRunAt`，啟動時若距離上次超過週期就立刻排一次。
- 處理中每送出一步就把 `drain` alarm 設成 30 秒後（chrome.alarms 的最短間隔），像「沒人按就會響」的開關：service worker 在某一步中途被終止時，30 秒後由 alarm 叫醒接著做。alarm 在處理途中觸發時（一步等很久），再設一次。佇列清空時清掉 `drain`。（M3 實測：處理到第 3/10 件時用 `stopAllWorkers` 終止，42 秒後做完，每件只請求一次。）
- 佇列的寫法：`ids` 是待處理的作品，`nextIndex` 之前的已完成。新加入追蹤、按「重新查價」的作品排到最前面（同時把已完成的部分清掉、`nextIndex` 歸零）；處理完一步時，佇列沒被改過就把 `nextIndex` 往後移，被改過就把做完的作品從剩下的裡面拿掉。`nextAt` 是這個來源下一次可以送請求的時間（請求間隔、退避都寫在這裡）。臨時查詢（§3.5）不排進佇列，但和佇列共用同一個 `nextAt`：送請求之前先在 `writeQueue` 裡預約一個時段（把 `nextAt` 往後推），所以兩邊同時送也維持 §3.1 的間隔，退避與失敗次數也一起算。前面要等超過 15 秒（退避中）就不送，直接回覆暫時查不到（v0.19）；等到時段時再確認一次來源沒有在等待途中進入退避（v0.20）。
- 一輪查價（`check` alarm，週期是 `checkIntervalHours`）：所有沒有暫停的追蹤作品排進 `productInfo`；DLWatcher 使用中時，23 小時內沒請求過的排進 `dlwatcher`。`check` alarm 與 `lastRunAt` 在 M3 就實作（`priceLog` 要有定時查價才累積得起來）；M4 在同一個流程加上通知規則。
- **合購活動**（v0.42，`lib/bulkbuy-sync.ts`）：商品 API 的佇列清空後，檢查有沒有要讀的活動代號（§3.1），有的話當成 `productInfo` 時段裡的一步，一次一個，同樣受 60 秒期限與 `drain` alarm 管理；不排進佇列，要讀哪一個每次由快照與 `bulkbuyCampaigns` 重新算出來，所以 service worker 被終止也不會漏掉；請求送出後、寫回之前被終止的那一個，下次會再送一次。寫入失敗時記錄錯誤，1 小時內不再試；這個時間只記在記憶體裡，service worker 重新啟動後就會再試（v0.43 更正說法）。
- 所有事件監聽器（`alarms.onAlarm`、`runtime.onMessage`、`contextMenus.onClicked`、`notifications.onClicked`）都在 `background.ts` 最上層同步註冊。
- 右鍵選單在 `runtime.onInstalled` 先 `chrome.contextMenus.removeAll()` 再 `create`，不在 service worker 每次啟動時建立（重複的 `id` 會出錯）。

### 4.2 資料寫入
- **content script 不能碰儲存資料**：`chrome.storage.local` 預設對 content script 開放（只有 `storage.session` 預設不開放）。background 在最上層（每次 service worker 啟動）、`runtime.onInstalled` 與 `runtime.onStartup`（瀏覽器啟動時就喚醒 service worker，不必等到第一則訊息）都呼叫 `chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })`，讓 content script（以及打包進去的套件、被攻破的分頁程序）無法直接讀寫券、追蹤清單與設定，繞過訊息驗證。呼叫失敗時不丟例外：結果記在 `storage.session` 的 `storageLock`、輸出 `console.error`，popup 顯示「這個 Chrome 版本無法限制網頁程式讀取擴充功能的資料」。要在 Chrome 120 確認對 `storage.local` 有效（§10.3；MDN 寫這個方法只支援 `storage.session`，Chrome 文件則列在 `storage.local` 底下）；若不支援，把 `minimum_chrome_version` 提高到支援的版本，或把 `coupons`、`items`、`settings` 改存擴充功能來源的 IndexedDB。
- 所有寫入都經過 background（單一寫入者）。其他頁面與 content script 用訊息要求修改。background 內部用一個 Promise 佇列讓寫入依序執行，避免「讀 → 改 → 寫」互相覆蓋。
- background 從 storage 讀回的資料一律再跑 zod 驗證後放進 `Map`（§3.2.3）。
- 擴充功能頁面讀取資料時直接讀 `chrome.storage.local` 與 IndexedDB，並用 `chrome.storage.onChanged` 更新畫面。content script 讀不到 IndexedDB 的擴充功能資料，徽章需要的資料由 background 回覆 `badgeInfo`。
- IndexedDB 連線處理 `versionchange` 事件：收到就關閉連線並提示重新整理頁面。
- 同步鎖與 `syncToken` 的「讀取、判斷、寫入」也放在同一個 Promise 佇列裡執行，兩個分頁同時送 `shouldSyncCoupons` 時只有一個拿到 token。
- **寫入與通知的先後**：以 §4.1 的一批（商品 API 一次最多 100 件）為單位。整批每件作品依 §6.1 處理完後，用**一次** `chrome.storage.local.set({...})` 寫入 `snapshots`、`ruleState`、`notified`、`recentNotifications`、`exchangeRate`（F11），`priceLog` 用一個 IndexedDB transaction 寫入，然後才把這批的候選合併成一則通知並呼叫 `chrome.notifications.create`。service worker 若在中間被終止，寧可漏發也不重複發；漏發的通知仍在「最近的通知」看得到。跨批次不合併（一輪查價最多 10 批，可能出現多則通知）。§4.1 拆半找壞編號時，每一個成功寫回的一半各算一批（v0.15）。（每件各寫一次的話，1,000 件要序列化 1,000 次整份資料；一次 `set` 寫多個 key 是否不可分割，見 §10.3。）
- **清理**：移除追蹤時刪掉該作品的 `RuleState`、`snapshots`（`priceLog` 與 `history` 保留，重新追蹤時還能用；`history` 有 `dlwatcherLastRequest` 擋著，23 小時內重新追蹤不會再請求；DLWatcher 查詢途中被移除的，查到的 `history` 也照存，v0.20）；每次同步優惠券後，刪掉已不存在的 `coupon.key` 的 `RuleState` 與 `Settings.reservedCouponKeys`；過期的券自動刪除（§5.4，v0.40）；已經結束（或沒有讀到內容）、而且沒有任何快照帶著代號的合購活動，在 background 啟動與每一輪查價時刪除（還在等重試的留著，v0.42；存滿 50 個時的處理見 §3.1）。

---

## 5. 資料來源與資料模型

### 5.1 DLsite 商品資訊 API（現價，已實測）

```
GET https://www.dlsite.com/maniax/product/info/ajax?product_id=RJ001,RJ002,...&cdn_cache_min=1
```
- 不用登入，用逗號分隔可以一次查多個 ID（最多 100 個）。
- 回應形狀（2026-11-23 實測）：以編號為 key 的物件；不存在的編號直接不出現；**全部都不存在時是 `[]`**。沒有打折的作品，`discount_rate`、`campaign_id`、`discount_end_date` 三個欄位不出現（不是 `null`）。
- 會用到的欄位：

| 欄位 | 範例 | 用途 |
|---|---|---|
| `work_name` | 作品名稱 | 顯示 |
| `work_image` | `//img.dlsite.jp/...` | 縮圖。協定相對網址，存入前依 §3.2.2 正規化 |
| `price` / `official_price` | 1386 / 1980 | 現價、原價（日圓含稅） |
| `discount_rate` | 30 | 折扣 % |
| `is_discount` | true | 是否正在打折 |
| `discount_end_date` | `11/26 13:59` | 折扣截止（沒有年份，日本時間，補年份規則見 §5.5） |
| `campaign_id` | `t825ai` | 判斷是不是同一檔活動；可能是空的（§6） |
| `default_point_rate` | 6 | 點數回饋率 |
| `currency_price` | `{ "JPY": 1386, "TWD": 287.6294436258742, ... }` | 各幣別換算值（沒有四捨五入），對應 `price`。只讀 `JPY` 與 `TWD` 推算匯率（F11，v0.34）；形狀不對時當作沒有，不影響同一筆的其他欄位。同一次回應裡每件作品的比值相同（2026-11-23 實測 2 件） |
| `regist_date` | `2023-01-16 00:00:00`／null | 販売日（發行日期，日本時間），用來排序與顯示（v0.37）。形狀不對時當作沒有，不影響同一筆的其他欄位；這次沒有就沿用上一次的 |
| `is_sold_out` / `sales_end_info` | | 下架或停售判斷 |
| `site_id` / `work_type` | `home` / `SOU` | 樓層與作品形式，用來比對券的適用範圍。試算以這裡的 `site_id` 為準，不用網址判斷的分站 |
| `custom_genres` | `["20261016coupon50", ...]` | **作品被列入哪些活動分類**。券的 `custom_genre` 條件就是比對這裡 |
| `is_noreduction` | false | 推測是「不能用券」，待確認（§10.2 f） |
| `bulkbuy_key` | `"set20261120anniv65"`／null | 合購活動（セット割、まとめ買い）的代號，活動結束後變成 null。形狀不對時當作沒有，不影響同一筆的其他欄位（v0.26）；活動內容由下面的作品資料 API 讀（v0.42） |

**作品資料 API（合購活動的內容，v0.42，2026-12-31 實測）**

```
GET https://www.dlsite.com/maniax/api/=/product.json?workno=RJ433581
```
- 不用登入，一次一件；`maniax` 路徑查得到其他分站的作品。最外層是陣列，剛好 1 筆；作品不存在時是 `[]`。一筆有兩百多個欄位，24～38 KB，只讀下面幾個。和商品 API 一樣沒有文件。

| 欄位 | 有活動 | 沒有活動 | 驗證 |
|---|---|---|---|
| `workno` | `"RJ433581"` | 同左 | 等於查的那一件 |
| `is_bulkbuy` | true | false | 是 true |
| `bulkbuy_key` | `"set20261225winter"` | null | 等於要查的代號 |
| `bulkbuy_per_items` | 4 | 0 | 2～99 |
| `bulkbuy_discount_rate` | 70 | 0 | 1～99 |
| `bulkbuy_start`／`bulkbuy_end` | `"2026-12-25 14:00:00"`／`"2027-01-07 14:00:00"` | null | 日本時間，用 `parseJst()`；開始早於結束，結束不晚於現在 + 400 天 |

- **任何一項不符就整個當作讀不到**，不顯示一部分的數字。`bulkbuy_title`、`bulkbuy_price` 不存。
- 活動代號不放進任何網址，只拿來和回應比對。

### 5.2 DLWatcher（史低與歷史，已實測）

```
GET https://dlwatcher.com/product/{作品編號}.json
```
- 不用登入，`robots.txt` 允許 `/product/`，沒有 CORS 標頭（要從 background 發請求）。
- 2026-11-23 實測：`Content-Type: application/json`、`Cache-Control: max-age=86400`；不存在的作品（含 DLsite 的測試作品 `RJ99999999`）回 **404 `text/html`**；有些新作品也還沒有資料（404）。
- 會用到的欄位：

| 欄位 | 內容 |
|---|---|
| `lowestPrice.priceInfo.price` / `.start` / `.end` | 史低價格與期間 |
| `recentSalePriceLog[]` | 最近 5 次特價（價格、折扣、開始／結束時間） |
| `priceLogGraph.graphs.{年}.points[]` | 每年走勢點：x 是年內進度（0～1），y 是現價除以原價 |
| `priceLogGraph.regularPrice` | 原價 |
| `discountDaysOfLastYear` | 過去一年打折的天數 |
| `ebmInput.sale_count` | 累計打折次數 |

- `priceLogGraph` 的 x 要換算回日期：`日期 = 該年 JST 1/1 00:00 + x × 該年天數`，誤差大約一天。價格 = `Math.round(y × regularPrice)`。
- 日期欄位（`lowestPrice.start／end`、`recentSalePriceLog[].start／end`）：M3 實測是 `toISOString()` 格式的 UTC 字串（`2024-07-11T13:40:03.000Z`）。`parseDlwatcherDate()` 只接受通過 `isCanonicalIso()` 的字串，其他當作解析失敗（整份回應不用）。進行中的特價，`end` 是最後一次看到這個價格的時間（例：15:05 UTC 取得的回應，`end` 是當天 10:32 UTC，DLsite 的截止日在 3 天後），所以 `end` 不能當成「特價截止」。
- 實際的欄位位置：史低是 `lowestPrice.priceInfo.price` 與 `lowestPrice.start／end`（`start／end` 在 `lowestPrice` 底下，不在 `priceInfo` 裡）；`priceInfo.discountRate` 是浮點數（`30.000000000000004`），存成四捨五入的整數。
- 走勢點的 `x`、`y` 是**字串**（`"0.1221"`、`"0.8000"`）：schema 接受數字或最多 20 字的十進位字串，轉成數字後由合理性檢查判斷範圍（§3.6）。`graphs` 的 key 是年份，用 `Object.entries` 逐一檢查（4 位數、2000～2100），不符就整份不用。走勢點總數上限 5,000（實測上架 3 年多的作品 84 點）。
- 任何一個用到的欄位驗證失敗，整份回應都不用（保留上一次的 `HistoryRecord`，§3.6）；`productId` 必須等於請求的編號。
- 不使用 DLWatcher 提供的任何網址（圖片、連結）。

### 5.3 本機資料模型

時間欄位一律存 UTC 的 ISO 字串（`2026-12-02T15:58:36.000Z`），轉換規則見 §5.5。

**storage key 一覽**（寫入者一律是 background，§4.2）

| key | 位置 | 型別 | 匯出 |
|---|---|---|---|
| `settings` | `storage.local` | `Settings` | 否 |
| `items` | `storage.local` | `TrackedItem[]` | 是 |
| `snapshots` | `storage.local` | `PriceSnapshot[]`（載入後放進 `Map`） | 否 |
| `coupons` | `storage.local` | `Coupon[]` | **否** |
| `couponSync` | `storage.local` | `CouponSyncState` | 否 |
| `ruleState` | `storage.local` | `[string, RuleState][]`（載入後放進 `Map`） | 否 |
| `notified` | `storage.local` | `NotifiedKey[]` | 否 |
| `recentNotifications` | `storage.local` | `RecentNotification[]`（最多 50 則） | 否 |
| `queues` | `storage.local` | §4.1 的查價佇列 | 否 |
| `backoff` | `storage.local` | `{ productInfo, dlwatcher }` 各自的 `{ failures: number; pausedUntil?: string; networkFailures?: number }`（§3.1） | 否 |
| `lastRunAt` | `storage.local` | `string` | 否 |
| `dlwatcherHealth` | `storage.local` | `{ allFailingSince?: string; lastFailureAt?: string }`（§3.6 的 7 天自動暫停） | 否 |
| `dlwatcherLastRequest` | `storage.local` | `[id, at][]`（§3.1；含臨時查過的作品，§3.5） | 否 |
| `dailyAutoAdd` | `storage.local` | `{ date: string; count: number; skipped: number }`（§3.2.4 每日上限；`date` 是 JST 日期，`skipped` 是今天因為上限沒有加入的件數，popup 提示用） | 否 |
| `lastCart` | `storage.local` | `{ ids: string[]; at: string }`（最近一次 `cartSnapshot`，F15「從購物車選擇」用） | 否 |
| `untracked` | `storage.local` | `[id, at][]`（你在擴充功能裡移除的作品，F2 不加回來；最多 1,000 筆、保留 180 天） | 否 |
| `lastManualSyncAt` | `storage.local` | `string`（§3.2.4 `syncCouponsNow` 冷卻） | 否 |
| `exchangeRate` | `storage.local` | `ExchangeRate`（F11，v0.34） | 否 |
| `bulkbuyCampaigns` | `storage.local` | `BulkbuyCampaign[]`（載入後以 `key` 放進 `Map`，最多 50 筆，v0.42） | 否 |
| `recheckAt` | `storage.local` | `[id, at][]`（§3.2.4 `recheck` 冷卻；查已追蹤但沒有價格的作品也共用，§3.5） | 否 |
| `seenDocuments` | `storage.session` | `{ badge, cart, track }`，各是 `[documentId, at][]`（§3.2.4） | 否 |
| `rateCounters` | `storage.session` | `[key, 這一分鐘的開始時間, 次數][]`，每種訊息的每分鐘計數（§3.2.4；`badgeInfo` 依分頁分開） | 否 |
| `lookupCache` | `storage.session` | §3.5（`Array`，舊的在前） | 否 |
| `couponSyncLock` | `storage.session` | `{ token, tabId, documentId, expiresAt }`（§5.4） | 否 |
| `pendingManual` | `storage.session` | `{ tabId, expiresAt }`（F14） | 否 |
| `storageLock` | `storage.session` | `{ ok: boolean; at: string }`（§4.2 `setAccessLevel` 的結果） | 否 |
| `history` | IndexedDB | `HistoryRecord` | 否 |
| `priceLog` | IndexedDB | `PriceLogEntry` | 是 |

```ts
// 設定（chrome.storage.local，key: "settings"）
interface Settings {
  checkIntervalHours: number;              // F4，1～24，預設 6
  dlwatcherEnabled: boolean;               // F5 使用者開關，預設 true
  dlwatcherAutoPausedAt?: string;          // §3.6 自動暫停的時間；有值時不請求，直到使用者送 resumeDlwatcher
  usePointPaymentMethod: boolean;          // §10.1 ⑥「我用特定付款方式」，預設 false
  treatUnknownDiscountedAsUsable: boolean; // §12.2 appliesToDiscounted 為 null 時視為可用，預設 false
  hideTitlesInNotifications: boolean;      // §6.2，預設 false
  showBadge: boolean;                      // §3.2.5，預設 true
  rules: { sale: boolean; target: boolean; lowest: boolean; ending: boolean; couponExpiring: boolean };  // §6 預設欄
  reservedCouponKeys: string[];            // F16「這張券留著不用」
  theme: 'system' | 'light' | 'dark';      // F7 儀表板的外觀，預設 'system'（v0.35）；看不懂的值當成 'system'，不影響其他設定
}

// 追蹤清單（chrome.storage.local，key: "items"）
interface TrackedItem {
  id: string;              // RJ01014447，通過 isWorkId()
  site: string;            // 加入時從網址暫填，第一次查價後改成 API 的 site_id
  title: string;           // 最多 300 字
  imageUrl: string;        // 依 §3.2.2 正規化的 https://img.dlsite.jp/ 網址；不符時為空字串（顯示預設圖）
  addedAt: string;
  source: 'cart' | 'page' | 'manual' | 'lookup';
  // cart：F1／F2；page：作品頁裡的「加入追蹤」（含作品頁內查史低結果的按鈕）；manual：popup 或儀表板；lookup：popup 與 lookup.html 的查詢結果
  autoAdded: boolean;      // cart 與 page 為 true，追蹤清單標示「自動加入」或「從作品頁加入」，可一鍵移除
  baselineAt?: string;     // 建立基準的時間；為空時查價只建立基準、不發通知（§6.1）
  targetPrice?: number;    // 使用者設定的目標價（日圓）
  paused: boolean;         // 暫停 = 不查價、不通知；恢復時清掉 baselineAt，下一次查價重新建立基準
  notFoundCount?: number;  // 連續查不到（API 沒回傳、is_sold_out）的次數，1～999；查得到就省略。資料驗證失敗不算查不到（§3.2.3）
}

// 最新狀態（key: "snapshots"，以 id 為 key；載入後放進 Map）
interface PriceSnapshot {
  id: string;
  available: boolean;      // false：這次查不到（API 沒回傳、is_sold_out），其他價格欄位沿用上一次
  price: number;
  officialPrice: number;
  isDiscount: boolean;
  discountRate: number;
  discountEnd?: string;    // 依 §5.5 補上年份；截止時間不明時省略
  discountEndStale?: true; // §5.5 第 4 步：截止日早於查價時間 7 天以上，isOnSale() 回傳 false
  campaignId?: string;
  episode?: { key: string; startedAt: string };  // 目前這段優惠（§6.1）；key 建立後不重算，規則表的 episodeKey 一律指它；沒有打折時省略（查不到時保留，§6.1 第 3 步）
  pointRate: number;
  couponFacts: CouponFacts;
  bulkbuyKey?: string;     // 合購活動的代號（bulkbuy_key，v0.26）；活動內容在 bulkbuyCampaigns（v0.42）
  releasedAt?: string;     // 發行日（API 的 regist_date，v0.37）
  priceTwd?: number;       // v0.34 起不再寫入也不使用；schema 還留著，以前存的快照才不會整筆驗證失敗
  checkedAt: string;
}

// 匯率（key: "exchangeRate"，F11，v0.34）
interface ExchangeRate {
  twdPerJpy: number;       // 1 日圓等於多少台幣，0.05～1；範圍外的一定是資料有問題，不採用
  at: string;              // 查到的時間，和同一次查價的 checkedAt 相同
}

// 合購活動（key: "bulkbuyCampaigns"，§5.1 作品資料 API，v0.42）。哪些作品屬於這個活動看 PriceSnapshot.bulkbuyKey
interface BulkbuyCampaign {
  key: string;             // bulkbuy_key，1～100 字
  offer?: {                // 讀到才有；沒有就只寫「有合購活動」。再讀一次失敗時留著上一次的
    minItems: number;      // 2～99
    discountRate: number;  // 1～99
    startsAt: string;
    endsAt: string;        // 不含：2027-01-07 14:00 JST 起就結束了
  };
  checkedAt: string;       // 最近一次請求的時間
  failures: number;        // 連續失敗次數，成功歸零
  nextTryAt?: string;      // 失敗後，這個時間之前不再請求
  busy?: true;             // 最近一次失敗是 429、5xx 或連不上：nextTryAt 之前，這一輪剩下的代號也不送（§3.1）
}

// 作品的用券相關資訊（來自 §5.1 商品 API，存在 PriceSnapshot.couponFacts）
interface CouponFacts {
  siteId: string;          // site_id，例："home"
  workType: string;        // work_type，例："SOU"（音聲）
  customGenres: string[];  // custom_genres，用來比對 custom_genre 型的券
  noReduction: boolean;    // is_noreduction（推測是「不能用券」，待確認）
}

// 史低與歷史（IndexedDB "history"，以 id 為 key）
interface HistoryRecord {
  id: string;
  lowest: { price: number; start: string; end: string } | null;
  sales: { price: number; rate: number; start: string; end: string }[];
  curve: { date: string; ratio: number }[];   // 由 priceLogGraph 換算
  regularPrice: number;    // priceLogGraph.regularPrice，走勢換算用；它也是 DLWatcher 給的，合理性檢查要和 DLsite 的原價比對（§3.6）
  discountDaysLastYear?: number;
  saleCount?: number;      // ebmInput.sale_count，儀表板顯示「累計打折 N 次」
  divergent?: true;        // §3.6：新的史低比上次低超過 50%，而且自己的紀錄沒看過相近的價格；史低沒變時沿用上次的標示
  fetchedAt: string;
}

// 自己的查價紀錄（IndexedDB "priceLog"，key: [id, at]）
// 這份紀錄不依賴 DLWatcher，DLWatcher 停止服務或被關閉時，史低、走勢圖與通知都改用它（§3.6）。
// 作品查不到（API 沒回傳、is_sold_out）時，這次的值是 { status: 'unavailable'，價格等欄位沿用最後一筆 }。
// 以下任一情況新增一筆，否則只更新最後一筆的 lastSeenAt：
//   1. status（有值／沒值）、price、officialPrice、isDiscount、discountRate、campaignId 任一和最後一筆不同
//   2. 這次查價時間 − 最後一筆的 lastSeenAt > 2 × 查價週期（預設 12 小時）
//      → 代表中間有一段沒查價；畫圖時「上一筆 lastSeenAt 到這一筆 at」畫虛線
// 因此連續查不到只更新同一筆的 lastSeenAt；恢復販售時 status 改變，一定新增一筆。
// 第一次查價就查不到（例如手動輸入了不存在的編號）時沒有可沿用的資料：不寫 PriceSnapshot 與 priceLog，
// 追蹤清單顯示「查不到這個作品」；連續 3 次查不到（TrackedItem.notFoundCount ≥ 3）時提示移除。
// 查價請求本身失敗（網路、HTTP 錯誤）時什麼都不寫；還沒有快照的作品顯示「還沒有價格」與「重新查價」。
interface PriceLogEntry {
  id: string;
  price: number;
  officialPrice: number;
  isDiscount: boolean;
  discountRate: number;
  campaignId?: string;
  at: string;              // 這一筆第一次被查到的時間（toISOString() 格式）
  lastSeenAt: string;      // 最後一次查到還是同樣內容的時間
  status?: 'unavailable';  // 查不到；不參與史低
}

// 持有的優惠券（chrome.storage.local，key: "coupons"）
// 欄位對應 §5.4 優惠券 API 的實際回應
interface Coupon {
  key: string;                   // 本機唯一識別：JSON.stringify([coupon_id, expiresAt, 同組序號])，由 background 產生，最長 300 字。儲存、「留著不用」、couponExpiring 都用 key
                                 // （v0.21：原本用 limit_date ?? end_date，但 CouponInput 沒有這兩個欄位，background 組不出來）
                                 // 同組序號依 API 回傳順序；順序改變時只會影響完全相同的券，可以接受
  id: string;                    // coupon_id，例："dojin_30peroff_20261116"；只用來顯示和比對（同一種券可能有多張，見 §10.2 l）
  name: string;                  // coupon_name
  kind: 'rate' | 'price' | 'unknown';  // discount_type：折扣率 "rate"／定額 "price"（兩種都已實測）；不認得的是 'unknown'，value 為 0、plannerUsable 為 false（v0.21）
  value: number;                 // discount：rate 是 1～100 的整數（30 代表 30%）；price 是 1～100,000 的整數（日圓）
  multiUse: boolean;             // is_multiple_use：false 代表每人只能用一次（實測定額券是 false）
  usage?: { count: number; limit: number };   // limited_usage_count / limited_usage_limit，語意待確認（§10.2 i）
  eligibility:
    | { type: 'custom_genre'; genres: string[] }   // 作品的 custom_genres 有交集才適用
    | { type: 'site_ids'; siteIds: string[] }      // 作品的 site_id 在清單內才適用
    | { type: 'payment'; siteIds: string[] }       // 整筆結帳折抵：distribute_targets 的樓層
    | { type: 'unknown' };                         // condition_type 不認得，或範圍解析不出來：plannerUsable 為 false（v0.21）
  affectsPayment: boolean;       // is_affect_to_payment：只用於顯示；試算判斷整筆折抵一律看 eligibility.type === 'payment'（不一致時見 §10.2 n）
  maxItemPrice?: number;         // conditions.maximum_applicable_price；API 為 null 時是 undefined（沒有上限），不是 0
  minSpend: number;              // conditions.price_sum 正規化後的值（§5.4），0 代表沒有門檻
  minItems: number;              // conditions.post_condition.count，沒有就是 1
  workFormats?: string[];        // 指定作品形式的券（實際欄位名待確認，§10.2 j）
  appliesToDiscounted: boolean | null;  // 判斷規則見下方註解
  floors: { doujin: boolean; books: boolean; pc: boolean; app: boolean; ai: boolean; female: boolean; adult: boolean };  // 只用於顯示，不參與 save 與 couponExpiring（§12.2、§10.2 m）
  startsAt: string;              // 由 start_date（JST）轉換
  expiresAt: string;             // min(limit_date, end_date)，規則見 §5.5
  conditionText: string;         // condition_info 轉成的純文字（§3.2.1），最多 2,000 字
  plannerUsable: boolean;        // false：條件無法解析或類型不認得，只顯示、不參與試算
  unusableReason?: string;       // plannerUsable 為 false 的原因，顯示給使用者
  syncedAt: string;
}
// appliesToDiscounted 的判斷（比對前先去掉全形與半形空白）：
//   1. 否定說法 → false：「割引中の作品」（後面可接「に」「には」「は」）之後 3 個字以內緊接「適用出来ません」「適用できません」「対象外」「併用不可」
//      （不能只看「割引中」後 20 字：「割引中の作品にも適用出来ます。※一部対象外の作品があります」會被誤判成 false）
//   2. 肯定說法 → true：「割引中の作品にも適用出来ます」「割引中の作品にも適用できます」，或券名含【割引併用可】
//   3. 其他 → null（未知）
// 一定要先判否定：「割引中の作品にも適用出来ません」也包含「割引中の作品にも適用」。
// 中文（v0.40）：券文的語言跟著 DLsite 的介面語言，以前只認日文，中文帳號的券全部變成 null，特價中的作品都用不到券。
//   「特價作品」指「（正在）打折／折扣／特價／降價（中）的作品（商品）」，繁簡都認。
//   否定：「不可用於／無法用於／不適用於…」＋特價作品，或特價作品＋「不適用／無法使用／除外…」。前面是「部分」的不算；
//         「不適用於」接在特價作品後面時是下一句的開頭（「…打折的作品 不適用於全年齡PC軟體專區」），也不算
//   肯定：「可用於／可使用於／適用於」＋特價作品，後面不能接「以外」
//   實際的券文：「本優惠券也可用於正在打折的作品。」「本優惠券還可用於打折中的作品。」（2026-12-31，使用者的帳號）
// 其他語言（英文、韓文…）沒有看過券文，仍是 null。
// 規則在 lib/schema.ts 的 detectAppliesToDiscounted()。readCoupons() 讀到 null 時用存著的 conditionText 再判斷一次，
// 規則更新後不必等下次同步；已經是 true／false 的不改。

// 優惠券同步狀態（key: "couponSync"）
interface CouponSyncState {
  lastSuccessAt?: string;
  lastAttemptAt?: string;        // 每次發出 syncToken 時寫入（§5.4 同步排程第 3 步）
  lastResultAt?: string;         // 收到 lastResult 的時間；popup 用它判斷這次「立即同步」有沒有結果（v0.21）
  lastResult?: 'ok' | 'empty' | 'notLoggedIn' | 'failed' | 'unparsable' | 'unreadable';  // 還沒同步過時省略
  // empty：讀到 [] 但本機還有沒過期的券；unparsable：JSON.parse 失敗；unreadable：非空陣列但全部解析失敗（§5.4）
  invalidCount: number;          // 這次有幾張券解析失敗
  invalidFields?: { path: string; code: string; count: number }[];  // 解析失敗的欄位與錯誤種類，最多 20 種，不含任何原始值（v0.23）
  httpStatus?: number;           // lastResult 是 failed、而且 DLsite 有回應時的狀態碼（v0.23）
}

// 每個對象每條規則的上次判定結果（key: "ruleState"，載入後放進 Map）
// Map 的 key 為 JSON.stringify([對象種類, 對象編號, rule])，對象種類是 'work' 或 'coupon'
// 不成立的不存（從 Map 刪掉，和「上次不成立」等價），1,000 件 × 4 條規則不會讓每批的 set 變大（v0.15）
// 讀回時檢查 key 是 JSON.stringify(['work', 作品編號, 作品的規則]) 或 (['coupon', coupon.key, 'couponExpiring'])，不符的丟棄；
// 超過 20,000 筆時留最新加入的（Map 新加入的在後面，v0.16）
interface RuleState {
  active: boolean;               // 上次判定時條件是否成立
  since?: string;                // 這次成立的開始時間
}

// 已送出的通知（key: "notified"），超過 180 天的在每次排程時刪除
interface NotifiedKey {
  key: string;                   // 依 §6 規則表的去重 key，用 JSON.stringify([...]) 組成，不直接串接字串
  at: string;
}

// 最近的通知（key: "recentNotifications"，保留 50 則），popup 與儀表板顯示
interface RecentNotification {
  notificationId: string;        // crypto.randomUUID()（36 字，§6.2 的 ≤ 64）
  ids: string[];                 // 這則通知涵蓋的作品；DLWatcher 自動暫停的通知是 []
  couponKeys?: string[];         // couponExpiring 的券，最多 100 個；點擊開啟的頁面見 §6.2
  rules: ('sale' | 'target' | 'lowest' | 'ending' | 'couponExpiring' | 'dlwatcherPaused')[];  // dlwatcherPaused：§3.6 的系統通知
  text: string;
  at: string;
}
```

### 5.4 DLsite 優惠券 API（持有的券，2026-11-23 實測，需登入）

```
GET https://www.dlsite.com/home/mypage/coupon/list/ajax
```
- 優惠券管理頁面（`/home/mypage/coupon/list`）就是呼叫這支 API 拿資料，回傳持有券的陣列。由 content script 以同源請求呼叫（§3.4 的 `couponList`），不用解析 HTML。
- ⚠️ 回應內容是 JSON，但 `Content-Type` 是 `text/html`。程式要用 `response.text()` 再 `JSON.parse`，**不能**用 Content-Type 判斷。
- 一次回傳全部樓層、包含 R18 的券（實測 7 張全部回傳），頁面上的樓層篩選與 R18 勾選只是前端過濾。
- 會用到的欄位：

| 欄位 | 範例 | 說明 |
|---|---|---|
| `coupon_id` / `coupon_name` | `dojin_30peroff_20261116` | 識別碼與名稱 |
| `discount_type` / `discount` | `rate` / `"30"`，`price` / `"400"` | 折扣方式與數值（字串，用 `intIn()` 轉數字） |
| `is_multiple_use` | true / false | true：期間內可以重複使用；false：每人限用一次 |
| `is_affect_to_payment` | true | 折抵整筆結帳金額（定額券實測為 true） |
| `limit_date` | 1796227116 | **實際到期時間**（Unix **秒**，範圍檢查見 §5.5）。定額券是領券後 10 天，比 `end_date` 早 |
| `encrypted_code` | 一串編碼 | 不需要，**不在 schema 裡、不儲存、不記錄** |
| `limited_usage_count` / `limited_usage_limit` | null | 有次數限制的券才有值 |
| `condition_type` | `custom_genre`、`site_ids` 或 `payment` | 適用範圍的判斷方式。`payment` 是整筆結帳折抵 |
| `conditions.custom_genre` | `["20261116coupon30"]` | 對應作品的 `custom_genres` |
| `conditions.site_ids` | `["home", "maniax", ...]` | 對應作品的 `site_id`（含 `touch` 版） |
| `conditions.maximum_applicable_price` | `"2749"` | 單價上限，同人作品超過就不適用（`planner.md` §10.2 p）；可能是 `null` |
| `conditions.price_sum` | `0` 或 `[1200]` | 金額門檻。型別不固定，正規化規則見下方 |
| `conditions.post_condition` | `{ "count": 3, "price": 1 }` | 至少買 3 件適用作品（`price` 的意思待確認） |
| `condition_info` | HTML 文字 | 使用條件說明，例如「割引中の作品にも適用出来ます」。語言跟著帳號的介面語言（中文介面是「本優惠券也可用於正在打折的作品」，v0.40）。依 §3.2.1 轉成純文字 |
| `start_date` / `end_date` | `2026-11-28 23:59:59` | 有效期間（日本時間，沒有時區標記，解析規則見 §5.5） |
| `is_doujin_coupon` / `is_books_coupon` / `is_pc_coupon` / `is_app_coupon` / `is_ai_coupon` / `is_adult_coupon` / `is_female_coupon` | | 適用樓層旗標 |

**`price_sum` 正規化**：接受 `null`、`intIn(0, 1_000_000)`、`[]`、`[intIn(0, 1_000_000)]`。`null` 或 `[]` 視為 0。陣列超過 1 個元素時，這張券標成 `plannerUsable: false`（「條件無法解析」）。

**其他欄位的處理**（v0.21）：
- 用不到或可以省略的欄位不存在時，不影響這張券（zod 4 的 `z.unknown()` 會要求鍵存在，所以要加 `.optional()`；單元測試抓到過）。樓層旗標型別不對時當作 false。`condition_info` 不是字串時當作沒有說明文字（v0.23）。
- **整張券解析失敗**：`coupon_id`（1～200 字，不能有引號、反斜線、控制字元）、`coupon_name`、`is_multiple_use`、`discount`、日期不合法，或沒有任何到期時間。
- **保留但 `plannerUsable: false`，並寫明原因**：不認得的 `discount_type`、不認得的 `condition_type`（兩者不存在或不是字串也算，v0.23）、適用範圍解析不出來、`conditions` 不是物件（`null`、不存在、`[]` 當作沒有條件；其他形狀算「條件無法解析」，v0.23）、其他條件（單價上限、`price_sum`、`post_condition`）解析不出來、有 `limited_usage_limit` 卻沒有 `limited_usage_count`（不能當成沒有限制）、`payment` 型的折扣率券（§10.2 k）。
- `payment` 型的樓層讀最外層的 `distribute_targets`，只接受非空的字串陣列。**它的實際位置與形狀還沒有用真的回應確認**（§10.3）；不符時這張券標成「適用範圍無法解析」，不會用猜的。
- 最多存 500 張，超過的計入「無法解析」的張數；最外層超過 10,000 筆當作 API 改版。

**判斷同步結果**（請求設定 `redirect: 'manual'`，不會跟隨轉址）：

| 結果 | 判定 | 本機資料 |
|---|---|---|
| `response.type === 'opaqueredirect'` | 未登入 | 保留，標示「未登入，上次同步：…」 |
| fetch 丟例外、HTTP 狀態不是 200、內容超過 1 MB | 同步失敗 | 保留，標示失敗 |
| `JSON.parse` 失敗 | 未登入或 API 改版（兩者無法區分） | 保留，標示 `unparsable`，popup 顯示「無法讀取（未登入或 API 改版）」 |
| 最外層是非空陣列，至少一張解析成功 | 成功 | 以解析成功的券**整批取代**本機的券；有失敗的就計數，popup 顯示「有 N 張券無法解析」 |
| 最外層是非空陣列，**全部**解析失敗 | API 可能改版 | **保留**本機的券，標示 `unreadable`，popup 顯示「這次同步讀到 N 張券，但全部無法解析，已保留上次的資料」 |
| 最外層是 `[]`，本機還有沒過期的券 | 可能未登入，也可能券都用完了 | **保留**，標示 `empty`；popup 顯示「這次同步沒有讀到任何券。如果你已登入而且券確實都用完了，按『清空本機的券』」；留著的券之後都過期刪掉時，改寫「持有 0 張券」（v0.40） |
| 最外層是 `[]`，本機沒有券，或剩下的都過期了（v0.23） | 成功 | 清掉過期的券 |
| 最外層不是陣列 | API 改版 | 保留，標示失敗 |

> 一次網路錯誤或一次登出，都不能把本機還能用的券清空。只剩過期的券時，讀到 `[]` 是正常的結果；v0.22 以前當成 `empty`，會一直警告，而且每小時請求一次（應該是 6 小時一次）。未登入時實測是 `opaqueredirect`（2026-12-22，§10.3）；其他幾種仍照上表處理。
> 「清空本機的券」（`clearCoupons`）只在 `lastResult` 是 `empty` 時接受，否則回覆 `notEmpty`（v0.21）。清空後 `lastResult` 改成 `ok`，6 小時從讀到 `[]` 的時間起算。
> background 不信任 content script 送來的結果：每張券用 `couponInputSchema` 重新驗證，`key`、`syncedAt` 由 background 產生，不合格的計入無法解析的張數。整批取代時，已經不存在的券一併從 `Settings.reservedCouponKeys` 與 `ruleState` 拿掉，和券、同步狀態、通知紀錄同一次寫入（§4.2）。這次有券解析失敗時，不知道少掉的是哪一張，所以還沒過期的 `reservedCouponKeys` 先留著，等全部解析成功的那次再清（v0.23）。
> 解析失敗時把欄位名稱與錯誤種類（`invalidFields`）、HTTP 狀態碼（`httpStatus`）存進 `couponSync`，儀表板的券清單會列出來，用來找出 API 哪裡和規格不同（v0.23）。只存名稱與代碼，不存原始值（§3.3）；background 只接受 `[A-Za-z0-9_.]` 組成的欄位名稱與小寫底線的代碼，其他寫成 `?`。
> **過期的券自動刪除**（v0.40，使用者要求；以前同步時照存、儀表板標示「已過期」，試算時才排除）：
> - 同步時不存已經過期的券。讀到的券全部過期時照樣算成功，本機清空。
> - `deleteExpiredCoupons()` 在 service worker 每次啟動、每一輪定時查價時，把本機 `expiresAt ≤ 現在` 的券刪掉，連同它的 `reservedCouponKeys` 與 `ruleState` 一次寫入（§4.2）；沒有過期的券時不寫入。`notified` 與「最近的通知」照原本的期限保留。所以 storage 裡最晚留到下一輪定時查價（週期最長 24 小時）。
> - popup、儀表板、試算頁不等 background：`useCoupons()` 一到期就不列出來，頁面開著時也會自動更新。
> - 時鐘調錯而誤刪時，下次同步會補回來；「留著不用」的標記要重新勾選。

**同步排程**：background 的 `requestCouponSync(sender)` 處理 `shouldSyncCoupons`，整段在 §4.2 的 Promise 佇列裡執行，步驟如下：
1. `couponSyncLock` 存在而且還沒過期 → 回覆「不同步」（其他分頁正在同步）。
2. `pendingManual` 存在、`tabId === sender.tab.id`、還沒過期 → 這次是「立即同步」，略過第 3 步，並把 `pendingManual` 作廢。`pendingManual` 是唯一能略過 6 小時檢查的來源（F14）。
3. 距離 `couponSync.lastSuccessAt` 不到 6 小時，**或**上次結果不是 `ok`、或最近一次 token 沒有收到結果（`lastAttemptAt` 晚於 `lastResultAt`），而且距離 `lastAttemptAt` 不到 1 小時 → 回覆「不同步」。（未登入時 `lastSuccessAt` 不會更新，沒有第二個條件的話，每開一個 DLsite 頁面就會請求一次。）
4. 產生一次性的 `syncToken`（`crypto.randomUUID()`），寫入 `couponSync.lastAttemptAt` 與 `couponSyncLock: { token, tabId: sender.tab.id, documentId: sender.documentId, expiresAt: 現在 + 2 分鐘 }`，回覆 token。這筆紀錄同時就是同步鎖。
- `couponSyncResult` 必須帶同一個 `token`，而且 `sender.tab.id`、`sender.documentId` 一致才接受，接受後立即刪掉 `couponSyncLock`。沒有經過允許、token 不符、或重複送同一個 token 的結果一律丟棄（不影響現有的鎖），回覆 `badToken`。
- 拿到 token 之後分頁被關掉、結果一直沒送回時，鎖 2 分鐘後過期，但請求可能已經送出，所以照第 3 步等 1 小時才自動再試；急的話可以按「立即同步」（v0.33：原本上次結果是 `ok` 時 2 分鐘後就會再請求一次）。
- 時鐘往回調時，未來的時間與超過期限長度的鎖都不算數，不會一直擋住同步（v0.21）。

> ⚠️ **不要呼叫 `GET /home/mypage/coupon`**（少了 `/list/ajax`）。這是**領券**端點，實測打開會嘗試發券（這次因為沒有可領的券而顯示「クーポン発行 エラー」）。§3.4 的行為測試會擋住這個網址。

### 5.5 日期解析規則（`lib/dates.ts`）
- DLsite 的日期字串一律視為 **JST**。`parseJst()` 處理 `YYYY-MM-DD HH:mm:ss`：
  1. 用 `^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$` 嚴格比對。
  2. 用 `Date.UTC(y, m − 1, d, h, mi, s) − 9 × 3,600,000` 算出時間。
  3. 把結果加回 9 小時，用 `getUTC*()` 換算回年月日時分秒，必須和原字串完全相同，而且 `h ≤ 23`；不同就當作解析失敗。（直接交給 `new Date()` 會把 `02-30` 變成 3/1、`24:00` 變成隔天，而且不報錯。）
- **禁止把沒有時區的字串直接丟給 `new Date()`**：在台灣時區，`new Date("2026-11-28 23:59:59")` 會被當成本機時間，比 JST 晚 1 小時。除了 `lib/dates.ts`，其他檔案禁止單一參數的 `new Date(x)` 與 `Date.parse`，用 ESLint `no-restricted-syntax` 強制。
- 本機一律存 UTC 的 ISO 字串，顯示時轉成使用者時區，可以加註「日本時間 12/3 00:58」。
- `limit_date`：Unix 秒，schema 用 `z.number().int().min(946684800).max(4102444800)`（2000～2100 年），乘 1000 後轉 ISO。超出範圍只讓這張券解析失敗，不會讓整次同步失敗。`expiresAt = min(limit_date, end_date)`；`limit_date` 為 `null` 時用 `end_date`；兩者都沒有就當作這張券解析失敗。
- `discount_end_date`（`MM/DD HH:mm`）：
  1. 用 `^(\d{2})\/(\d{2}) (\d{2}):(\d{2})$` 比對。
  2. 以 `checkedAt` 在 JST 的年份 `y` 建立 `y − 1`、`y`、`y + 1` 三個候選，日期不存在的候選直接略過（例如非閏年的 2/29），取**最接近 `checkedAt`** 的一個。
  3. 選出的日期早於 `checkedAt`、而且相差不超過 7 天：這段折扣已經結束（CDN 快取的舊資料）。照存，`onSale` 為 false（§6.1）。
  4. 選出的日期早於 `checkedAt` 超過 7 天，或晚於 `checkedAt + 180 天`，或三個候選都不存在：當作「截止時間不明」，`discountEnd` 省略，不顯示也不觸發 `ending`。其中「早於 7 天以上」另外記下 `discountEndStale: true`：`isOnSale()` 遇到它回傳 false，儀表板顯示「截止時間異常」（避免 `is_discount: true`、截止日是 8 天前的錯誤資料被當成正在打折而發出 `sale`）。（「取最接近」會讓半年以後才結束的長期折扣選到去年的日期，所以早太多的一律當作不明。）
  5. 如果 API 回傳含年份的完整格式，直接用 `parseJst()` 解析。
- DLWatcher 的日期用 `parseDlwatcherDate()`：只接受 `isCanonicalIso()` 的 UTC 字串（M3 實測，§5.2）。走勢點的日期用 `curvePointDate(year, x)`。
- 單元測試：
  - 2026-12-30 查價看到 `12/31 23:59` → 2026-12-31
  - 2026-12-30 查價看到 `01/02 23:59` → 2027-01-02
  - JST 2027-01-01 00:30 查價看到 `12/31 23:59`（CDN 快取的舊資料）→ 2026-12-31（已結束）
  - 2026-11-23 查價看到 `11/20 13:59` → 2026-11-20（已結束）
  - 2027-12-20 查價看到 `02/29 23:59` → 2028-02-29
  - 2027-03-01 查價看到 `02/29 23:59` → 不明
  - 2026-06-01 查價看到 `12/15 23:59`（197 天後結束的長期折扣）→ 不明
  - `parseJst('2026-02-30 00:00:00')`、`parseJst('2026-11-28 24:00:00')` → 解析失敗
  - `2026-11-28 23:59:59` 在 `TZ=Asia/Taipei` 下解析成 `2026-11-28T14:59:59.000Z`
  - `limit_date: 1796227116` → `2026-12-02T15:58:36.000Z`；`limit_date: 1796227116000`（誤當毫秒）→ 這張券解析失敗

---

## 6. 通知規則

| 規則 | 條件（`RuleState.active`） | 通知時機 | 去重 key | 預設 |
|---|---|---|---|---|
| `sale` | `onSale` | 不成立→成立（新的一段優惠時重新上膛） | `[id, 'sale', episodeKey]` | 開 |
| `target` | `available` 而且現價 ≤ 目標價 | 不成立→成立 | `[id, 'target', targetPrice, episodeKey ?? 跌破目標價的 JST 日期]` | 開 |
| `lowest` | `onSale` 而且現價 ≤ 史低基準 | 不成立→成立（新的一段優惠時重新上膛） | `[id, 'lowest', episodeKey]` | 開 |
| `ending` | `onSale` 而且 `discountEnd − 現在 ≤ 24 小時` | 不成立→成立（新的一段優惠時重新上膛） | `[id, 'ending', episodeKey]` | 開 |
| `couponExpiring` | `現在 < expiresAt ≤ 現在 + 7 天`、`startsAt ≤ 現在`、`plannerUsable` 為 true，而且至少一件追蹤作品適用這張券（屬於 §12.2 的 `E(c, {p})`；`payment` 型看是否屬於 `B` 的成員） | 不成立→成立 | `['coupon', coupon.key, expiresAt]` | 開 |

- 本表與儀表板、試算、popup 說的「打折中」都是 `onSale`，由 `lib/rules.ts` 的 `isOnSale(snapshot, now)` 統一計算：`onSale = available && isDiscount && !discountEndStale && !(discountEnd && discountEnd ≤ now)`（`discountEndStale` 見 §5.5 第 4 步）。
- `episodeKey` 一律是 `PriceSnapshot.episode.key`（建立後不重算）。
- 每條規則可在設定裡開關（`Settings.rules`）。
- 「折扣又加深」（`deeper`）規則移到第二階段：v1 不通知同一段優惠中的折扣加深。
- `couponExpiring`：勾了「留著不用」的券照樣提醒（留著不用正是怕它過期），內文標示「你設定為留著不用」。只看沒有暫停的追蹤作品（和其他規則一致，v0.21）；券沒寫清楚能不能用在特價中的作品（`appliesToDiscounted` 是 `null`）時照樣提醒（v0.24，使用者決定）：確定適用的作品有幾件就寫幾件；一件都沒有、只有特價中的作品符合時，改寫成「可能適用」並註明不確定。`treatUnknownDiscountedAsUsable` 開著時算確定適用。這只影響提醒，試算仍照設定（預設排除，§12.2）。先以「可能適用」提醒過的券，之後變成確定適用也不再提醒一次。有次數上限的券（`usage` 有值）照樣提醒，不判斷有沒有用完（v0.25，使用者決定）：`limited_usage_count` 是已用次數還是剩餘次數還沒確認（§10.2 i），猜錯會讓一次都沒用過的券不提醒。確認之後再改成用完的券不提醒。`E` 會因作品開始或結束打折而變化，條件可能在 7 天內「成立 → 不成立 → 成立」；去重 key 含 `expiresAt`，不會重發，這是預期行為。
- `target`：`setTarget` 時用目前的快照重算 `target` 的 `RuleState`，已經成立就記成成立、不通知（你剛設定就知道已經低於目標價）。快照是查不到時，用快照沿用的最後一次知道的價格判斷（v0.16，M4 審查：查不到時規則狀態維持不變，這裡清成不成立的話恢復時會發出 `target`）。暫停後恢復時若已低於目標價，同樣不通知，追蹤清單標示「已低於目標價」。
- `lowest` 是「現價 ≤ 史低基準」：新的一段優惠和之前的史低同價時也成立（內文寫「和史低同價」）。同一段優惠裡再降價不重發（`lowest` 已經成立；「折扣又加深」在第二階段）。
- `setPaused {id, paused}`：暫停時不查價、不通知；恢復時清掉 `baselineAt` 並馬上排一次查價（建立基準，§6.1 第 6 步）。

### 6.1 處理步驟
每次查價，每件作品依序處理（`lib/rules.ts`，單元測試照這個順序寫）：
1. 驗證、轉換 API 資料，得到本次快照 `s`。查不到時 `s.available = false`，價格欄位沿用上一次（沒有任何先前資料時見 §5.3 `priceLog` 的說明）。
2. 計算 `onSale = isOnSale(s, 現在)`（查不到時一定是 false）。
3. **決定 `episode`**：
   - `s.available` 為 false → **保留**上次的 `episode`（不清掉）。下一次查得到而且仍在打折時，照下面的規則和保留的 `episode` 比較，判斷是不是新的一段優惠。連續查不到超過 7 天才清掉 `episode`。（否則沒有活動編號也沒有截止日的作品，一次查不到就會在隔天重發「特價＋史低」。）「最後一次查得到」取 `priceLog` 裡 `status` 為空的最後一筆 `lastSeenAt` 與 `episode.startedAt` 的較晚者（v0.16，M4 審查：`priceLog` 遺失或寫入失敗時，不能第一次查不到就清掉）。
   - `s.available` 為 true 而且 `onSale` 為 false → 清掉 `episode`。
   - `onSale` 為 true，而且符合下列任一情況 → **新的一段優惠**，`episode = { key: campaignId ?? discountEnd ?? 'start:' + 這次的 JST 日期, startedAt: 現在 }`：
     - 上次沒有 `episode`（打折從無到有）。
     - `campaignId` 兩邊都有值而且不同。DLsite 常有一檔活動結束、下一檔馬上開始，6 小時查一次可能看不到中間沒打折的時刻。
     - `campaignId` 為空，而且 `discountEnd` 往後延超過 7 天。
   - 其他情況沿用上次的 `episode`。
   （`campaignId`、`discountEnd` 的空字串在解析時已轉成 `undefined`，§3.2.3。）
4. **計算每條規則的條件**。**查不到時（`s.available` 為 false）、而且已經有基準，4 條規則都維持上次的狀態**，不當成「不成立」（v0.15）：查不到代表不知道現在的狀態。否則「加入時已在打折（建立基準，沒有通知，`notified` 也沒有紀錄）→ 查不到一次 → 恢復」會在恢復時發出 `sale`，去重擋不住（M4 實作時發現，規則表的條件照字面算會漏掉這個情境）。連續查不到超過 7 天時第 3 步清掉 `episode`，恢復時是新的一段優惠，照第 5 步重新上膛。`lowest` 的史低基準 = min(DLWatcher 史低, 自己紀錄中 `at` 早於 `episode.startedAt` 的最低價)，只計算 `status` 為空的紀錄（§3.6）。不能把這次的價格算進基準，否則條件永遠成立。沒有任何先前紀錄、DLWatcher 也沒有資料時，`lowest` 不成立。原價永久調降不算 `lowest`，v1 不通知（儀表板照常顯示）。
5. **新的一段優惠時**，`sale`、`lowest`、`ending` 的上次結果一律視為不成立。`target` 不重設，因為它看的是價格，不是活動。
6. **`baselineAt` 為空**（剛加入追蹤，不論從哪裡加入；或暫停後恢復）：這次查不到時**不建立基準**——規則狀態不動、不設定 `baselineAt`、不通知，快照與 `priceLog` 照常寫，等下一次查得到才建立（v0.16，M4 審查重現：「恢復時已在打折，恢復後那一次剛好查不到」會把 4 條規則記成不成立，下一次查到就發出 `sale`；M3 留下的資料第一次查價查不到也一樣）。查得到時，把第 3 步的 `episode` 與第 4 步的條件結果寫進 `PriceSnapshot.episode` 與 `RuleState`，設定 `baselineAt`，**不發任何通知**，跳到第 9 步。之後的查價才依狀態轉換通知。
7. **列出候選**：規則開啟、條件成立、上次不成立 → 候選。
8. **去重**：候選的去重 key（`JSON.stringify([...])`，不直接串接字串，`'1' + '00abc'` 和 `'100' + 'abc'` 會撞在一起）不在 `notified` 裡才保留。同一件作品的多條規則合併成一則，內文列出全部。
9. **整批寫回再通知**：依 §4.2，等這一批（最多 100 件）每件都處理完，一次寫入 storage 與 IndexedDB，然後才把這批的候選合併成一則通知（「3 個追蹤作品正在特價」）送出。跨批次不合併。

- `couponExpiring` 在每次同步券後與每一輪定時查價（`check` alarm，間隔最長 24 小時，所以至少每天一次）各判斷一次，同樣只在不成立→成立時通知。它沒有「建立基準」的步驟：第一次同步就快到期的券也會提醒（v0.21）。
- `notified` 超過 180 天的紀錄在每次排程時刪除。
- 單元測試至少包含：
  - 加入時已在打折 → 之後兩次查價都沒有通知；打折結束再開始才通知。
  - 原價 ¥2,000；第一檔活動 c1 ¥1,000 → 通知「特價＋史低」；6 小時後接著第二檔 c2 ¥800（新史低）→ 通知「特價＋史低」。
  - 已結束的快取資料（§5.5 第 3 步）→ `onSale` 為 false，不發 `sale`。
  - 沒有 `campaignId` 與 `discountEnd` 的打折作品，查不到一次後恢復（隔天）→ 不重發通知。
  - （v0.15）加入時已在打折、查不到一次後恢復 → 不通知。
  - 查不到時，儀表板、popup、試算都不顯示「打折中」。
  - 同一批 3 件作品開始打折 → 只送一則合併通知。
  - 在打折中把目標價調高到現價以上 → 不發 `target`。
  - 暫停後恢復、恢復時已經在打折 → 恢復後連續兩次查價都沒有通知。

### 6.2 通知內容與點擊
- 標題固定為「DL_Assistant」加規則名稱（例如「DL_Assistant：特價」），避免作品名稱冒充系統通知。
- 作品名稱與券名（`couponExpiring` 會顯示合作網站填寫的券名）放進通知前，用 `s.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()` 清理：控制字元（含換行、tab）與 U+2028／U+2029 先換成空白（`作品名\n第2巻` 不會黏成 `作品名第2巻`），再刪掉 U+202E 從右到左覆寫、零寬字元等格式字元，最後把連續空白合併。U+2028／U+2029 在 regex 字面裡一定要用 `\u` 跳脫寫法，直接放字元會是語法錯誤。再用 `Array.from(s).slice(0, 60).join('')` 截斷到 60 個字元（`s.slice()` 會切斷 emoji 等補充平面字元）。移除 `Cf` 也會拆開用 ZWJ 組成的 emoji，只影響顯示，可以接受。
- 設定頁提供「通知不顯示作品名稱」（只顯示「1 個追蹤作品正在特價」），並提醒 Windows 鎖定畫面與通知中心可能顯示通知內容。
- 內文：作品名稱、現價／原價、折扣、和史低差多少、截止時間。
- 通知一律用擴充功能內建圖示（`public/icon/128.png`，也是擴充功能的圖示），不顯示作品縮圖（`iconUrl` 用遠端網址不可靠，service worker 也不能產生 blob URL）。
- 內文的實際格式（M4）：單一作品是「作品名稱／¥990（原價 ¥1,980，50% OFF）／比史低再低 ¥xxx（或「和史低同價」「比史低高 ¥xxx」）／截止 M/D HH:mm（使用者的時區）」，一行一項；沒有史低基準時省略那一行。「和史低差多少」比的是**這段優惠之前**的最低價：DLWatcher 的史低與最近特價會包含進行中的這段優惠（§5.2：進行中特價的 `end` 是最後看到的時間），所以 `end ≥ episode.startedAt` 的期間不算，自己的紀錄同 §6.1 第 4 步（v0.16，M4 審查：否則真的創新低也常寫成「和史低同價」）。這只影響內文；`lowest` 的條件照 §6.1 第 4 步（用 ≤ 比較，含不含這段優惠結果相同）。多件是「N 個追蹤作品正在特價」（每件都有的規則依 特價 → 史低 → 低於目標價 → 即將截止 選第一個，都沒有共同的就是「有新的優惠」），加前 3 件的「・名稱 ¥價格」與「…還有 N 件」。標題依序列出這則通知涵蓋的規則（「DL_Assistant：特價、史低」）。
- 金額以台幣為主（F11，v0.34）：「NT$205（¥990，原價 ¥1,980，50% OFF）」「比史低再低 NT$41（¥198）」，多件時是「・名稱 NT$205（¥990）」，用同一次查價的匯率。還沒有匯率時是上面的日圓格式。`couponExpiring` 的面額不換算。「最近的通知」存的是送出當時的文字，不會跟著匯率變。
- `notificationId` 對應到 `RecentNotification.ids`。點擊時 background 用 `notificationId` 查 `recentNotifications`，網址自己組，不用通知裡的任何文字；查不到就只關掉通知。單一作品時用 `buildWorkUrl()` 開啟作品頁（§3.4，分站取追蹤清單的 `site`）；多件合併時開啟 `dashboard.html?n=<notificationId>`，儀表板要求 `searchParams.getAll('n').length === 1`、長度 ≤ 64，而且是 `recentNotifications` 裡存在的 ID 才篩選；`couponExpiring` 的通知開啟試算頁 `planner.html`（`ExtPageUrl`；v0.26，M8 之前是開儀表板）。
- `couponExpiring` 的內文（v0.21）：同一次判斷的券合併成一則。一張時是「券名／30% OFF，到期 M/D HH:mm／N 件追蹤作品適用／（你設定為留著不用）」，只有特價中的作品符合、券又沒寫清楚時第三行是「N 件追蹤作品可能適用（特價中能不能用不明，請看使用條件）」（v0.24），`usage` 有值時加一行「次數 count／limit」（v0.25；count 是 0 或不小於 limit 時，兩種解讀剛好相反，後面註明「用完與否不明」），多張時是「N 張優惠券 7 天內到期」加前 3 張與「…還有 N 張」。開了「通知不顯示作品名稱」時券名也不顯示，只寫張數。
- popup 與儀表板顯示「最近的通知」，系統通知被 Windows 擋掉時也看得到。設定頁加一句：「如果收不到通知，請確認 Windows 設定 → 系統 → 通知裡的 Google Chrome 已開啟。」
- 儀表板提供「等待建議」：如果現價比史低高、而且這個作品一年有超過 150 天在打折，就標示「通常還會更便宜」。

---

## 7. 技術棧

| 類別 | 選擇 | 理由 |
|---|---|---|
| 平台 | Chrome Extension **Manifest V3** | Chrome 現行唯一支援的格式；Edge 也可以直接安裝 |
| 擴充功能框架 | **WXT** | 自動產生 manifest、處理 MV3 service worker、開發時熱重載，比手寫設定省事很多 |
| 語言 | **TypeScript** | 兩個 API 都是非官方的，型別加上 schema 驗證能及早抓出格式變動 |
| UI | **React** | 儀表板有表格、篩選、圖表，用元件寫比較好維護；預設跳脫可以防 XSS |
| 樣式 | **Tailwind CSS** | 快速做出儀表板版面，不用另外寫 CSS 檔 |
| 圖表 | **Chart.js**（＋`chartjs-adapter-date-fns`、`date-fns` 3） | 階梯折線圖很適合畫價格走勢，輕量、文件完整 |
| 資料驗證 | **zod** | 驗證 API 回應，欄位變動時明確報錯 |
| 本機儲存 | `chrome.storage.local`（設定、清單、快照）＋ **IndexedDB**（`lib/db.ts` 自己包一層 Promise，存歷史與查價紀錄） | 小資料用 storage 比較簡單；歷史資料量較大，放 IndexedDB。只用到幾個操作，不另外加 `idb` 套件（少一個執行期相依套件，§11）；測試用 `fake-indexeddb`（devDependency） |
| 排程 | `chrome.alarms` | MV3 service worker 會休眠，只能用 alarms 喚醒 |
| 通知 | `chrome.notifications` | 直接顯示 Windows 原生通知 |
| 測試 | **Vitest**（單元測試：API 解析、白名單、通知規則、日期換算、試算） | 和 WXT／Vite 整合，不用額外設定 |
| 套件管理 | **pnpm** | 安裝快、省空間 |
| 程式碼品質 | ESLint ＋ Prettier | 加上 §3.2.1、§3.4、§5.5 要求的規則 |

### 7.1 Manifest、7.2 建置與供應鏈
manifest（權限、CSP、`minimum_chrome_version`、`externally_connectable`）與建置、供應鏈規則見 [docs/security.md](docs/security.md)（§7.1、§7.2）。

---

## 8. 專案結構（預定）

```
DL_Assistant/
├─ SPEC.md                    # 功能、資料模型、通知、里程碑（本檔）
├─ CHANGELOG.md               # 規格變更紀錄
├─ docs/
│  ├─ security.md            # §3.2、§3.4、§7.1、§7.2
│  ├─ planner.md             # §10.1、§10.2、§12
│  └─ verification.md        # §10 待驗證表格、§10.3
├─ wxt.config.ts
├─ package.json
├─ eslint.config.js             # §3.2.1、§3.2.5、§3.4、§5.5 要求的規則
├─ scripts/check-manifest.ts    # 發佈前檢查 manifest 與打包結果（§7.2）
├─ scripts/manifest-policy.ts   # manifest 的固定值（權限、CSP、content script），wxt.config.ts 與 check-manifest 共用
├─ scripts/content-modules-plugin.ts  # 建置時列出 content script 的模組（§3.2.5）
├─ scripts/content-modules.baseline.json  # content script 可以打包的套件與專案檔案（§3.2.5）
├─ public/icon/                 # 擴充功能與通知的圖示（16／32／48／128 px；WXT 的 public 目錄在專案根目錄）
├─ src/
│  ├─ entrypoints/
│  │  ├─ background.ts          # 排程、查價佇列、通知、唯一的 storage 寫入者
│  │  ├─ dlsite-content.ts      # 偵測加入購物車、購物車 DOM、作品頁徽章、優惠券同步（不用 React，import 白名單見 §3.2.5；用 defineUnlistedScript，理由見 §3.2.5）
│  │  ├─ popup/                 # 優惠摘要、查詢這個作品、立即同步、最近的通知、開啟儀表板
│  │  ├─ dashboard/             # 儀表板（表格＋走勢圖＋最近的通知）
│  │  ├─ planner/               # 購買試算頁面
│  │  ├─ options/               # 設定頁 options.html（F17；目錄名稱是 WXT 產生 options_ui 的約定）
│  │  └─ lookup/                # 右鍵查史低的小視窗（F13）
│  ├─ lib/
│  │  ├─ zod-setup.ts           # 只做 z.config({ jitless: true })；每個進入點的第一個 import（§7.2）
│  │  ├─ api/endpoints.ts       # apiGet、assertAllowed、端點表、呼叫環境檢查；唯一可以呼叫 fetch 的檔案
│  │  ├─ api/dlsite.ts          # 商品 API 的 zod schema 與轉換
│  │  ├─ api/dlwatcher.ts       # DLWatcher 的 zod schema 與轉換
│  │  ├─ api/product-detail.ts  # 作品資料 API 的 zod schema 與轉換（合購活動，§5.1）
│  │  ├─ bulkbuy.ts             # 合購活動：要不要顯示、文字、分組、下一個要讀的代號（F7，純函式）
│  │  ├─ bulkbuy-sync.ts        # 合購活動的讀取、寫入與刪除（§3.1、§4.1，background 專用）
│  │  ├─ coupons/parse.ts       # 優惠券 API 回應解析（zod、price_sum 正規化、逐筆驗證）
│  │  ├─ coupons/sync.ts        # 同步排程、同步鎖、結果判斷與寫入、立即同步（§5.4，background 專用）
│  │  ├─ coupons/eligibility.ts # 券適不適用某件作品（§12.2 的 E、B；到期提醒與 M8 試算共用，純函式）
│  │  ├─ coupons/expiring.ts    # couponExpiring 的判斷（§6，純函式）
│  │  ├─ coupons/status.ts      # 同步狀態與條件摘要的說明文字（純函式）
│  │  ├─ ids.ts                 # isWorkId、分站列舉、從網址取作品編號、buildWorkUrl、圖片網址正規化
│  │  ├─ schema.ts              # intIn、optionalText 等共用的 zod 工具（§3.2.3）
│  │  ├─ models.ts              # §5.3 資料模型的 zod schema 與 Settings 預設值
│  │  ├─ tracking.ts            # 追蹤清單的加入／移除與查價（background 專用）
│  │  ├─ auto-track.ts          # content script 送來的自動加入：每日上限、seenDocuments（background 專用）
│  │  ├─ content-handlers.ts    # content script → background 訊息的處理（background 專用）
│  │  ├─ nav.ts                 # DlsiteNavUrl 品牌型別、openTab、goToPage、openPopupWindow、固定的網址常數；唯一可以開分頁／視窗的檔案（§3.4）
│  │  ├─ text.ts                # htmlToText（DOMParser，只在 content script 使用）
│  │  ├─ messages.ts            # 訊息的 zod schema 與來源檢查（§3.2.4）
│  │  ├─ lookup.ts              # 臨時查史低（session 快取）、加入追蹤時轉存（background 專用）
│  │  ├─ badge-info.ts          # badgeInfo 的回覆，只讀本機資料（background 專用）
│  │  ├─ rate-limit.ts          # 每分鐘的頻率上限（§3.2.4，background 專用）
│  │  ├─ context-menu.ts        # 右鍵選單（F13，background 專用）
│  │  ├─ ext-client.ts          # 擴充功能頁面送訊息與錯誤說明文字（popup、儀表板、lookup.html 共用）
│  │  ├─ recheck-cooldown.ts    # 重新查價的 10 分鐘冷卻（recheck 與 lookup 共用，background 專用）
│  │  ├─ queue.ts               # 查價佇列、請求間隔、退避、drain／check alarm（§4.1）
│  │  ├─ price-check.ts         # 一次查價請求與寫入：商品 API（4xx 拆批）、DLWatcher（合理性檢查後才覆蓋）
│  │  ├─ price-log.ts           # priceLog 的新增規則（§5.3，純函式）
│  │  ├─ history.ts             # 史低（DLWatcher／自己的紀錄並列）與走勢的計算（§3.6，純函式）
│  │  ├─ db.ts                  # IndexedDB 的 history、priceLog（§5.3）
│  │  ├─ planner/optimize.ts    # 分單＋用券最佳化（§12，純函式）
│  │  ├─ planner/candidates.ts  # 哪些券列入試算、剩餘次數、下一次要重算的時間（§12.1，純函式）
│  │  ├─ planner/run.ts         # 小的直接算，大的放進 Web Worker
│  │  ├─ planner/worker.ts      # 件數多時在 Web Worker 裡計算
│  │  ├─ storage.ts             # storage / IndexedDB 存取層（寫入只在 background）
│  │  ├─ deals.ts               # popup 的優惠摘要（F9）、現價是不是史低（F7）；純函式
│  │  ├─ work-list.ts           # 清單的篩選與排序（F7、F15，純函式）
│  │  ├─ search.ts              # 作品名稱的模糊搜尋（F7、F15，純函式）
│  │  ├─ money.ts               # 日圓換算台幣與金額文字（F11，純函式；頁面與通知共用）
│  │  ├─ export.ts              # 匯出檔的內容與檔名（F10，純函式）
│  │  ├─ rules.ts               # isOnSale、通知規則引擎（§6.1 的處理步驟，純函式）
│  │  ├─ notify.ts              # 通知內容（清理作品名稱、合併）、chrome.notifications.create、點擊（§6.2）
│  │  ├─ dates.ts               # parseJst、isCanonicalIso、補年份、parseDlwatcherDate、走勢點換算日期（§5.5）
│  │  ├─ badge-style.ts         # 注入徽章的樣式字串（單一常數，不含 url()／@import，§3.2.5）
│  │  └─ selectors.ts           # DLsite DOM 選擇器與頁面文字的 regex（集中管理）
│  ├─ content/                  # content script 的 UI 與邏輯（原生 DOM，§3.2.5）
│  │  ├─ cart.ts                # F1 加入購物車偵測、F2 購物車頁的作品編號
│  │  ├─ badge.ts               # F8 徽章、F12「查史低」（closed shadow root）
│  │  ├─ badge-text.ts、spark.ts # 徽章文字、走勢小圖的 SVG path（純函式，LookupPanel 也用）
│  │  ├─ dom.ts                 # 等待頁面狀態（load、顯示、元素出現）
│  │  └─ messaging.ts           # 送訊息給 background（最多重試一次）
│  └─ components/               # 共用 React 元件（只用於擴充功能頁面）
│     ├─ WorkLink.tsx           # 作品頁連結；可以寫 <a href> 的三個元件之一（§3.4）
│     ├─ NavLink.tsx            # nav.ts 常數的連結
│     ├─ WorkImage.tsx          # 作品圖片；唯一可以寫 <img> 的元件（§3.2.2）
│     ├─ LookupPanel.tsx        # 臨時查史低的結果（popup、lookup.html 共用）
│     ├─ Money.tsx              # 金額：台幣為主、附日圓；匯率的讀取與說明（F11）
│     ├─ Theme.tsx              # 外觀的讀取、套用與切換（F7，儀表板與試算頁用）
│     ├─ theme.css              # 淺色與深色的顏色表，所有擴充功能頁面都 import
│     ├─ ui.ts                  # 儀表板與試算頁的按鈕、卡片等樣式
│     ├─ Logo.tsx               # 頁面標題旁的圖示
│     ├─ WorkFilterBar.tsx      # 清單的搜尋、篩選、排序（F7、F15）
│     ├─ useClock.ts            # 顯示用的「現在」（儀表板與試算頁）
│     ├─ SettingToggle.tsx      # 設定的開關與說明（popup、設定頁共用）
│     └─ ExportButton.tsx       # 匯出下載（blob: 網址的 <a download>，§3.7）
└─ tests/                       # Vitest 測試；fixtures/ 放去識別化的 API 回應範例
   ├─ e2e/                      # Chrome 實機驗證（CDP pipe，不用 puppeteer）：verify-m1.ts、verify-m2.ts（假的 DLsite 頁面）、verify-m3.ts（假的商品 API 與 DLWatcher）、verify-m4.ts（通知與 storage 寫入的不可分割性）、verify-m5.ts（儀表板）、verify-m6.ts（徽章與臨時查詢）、verify-m7.ts（優惠券同步）、verify-m8.ts（購買試算）、verify-m9.ts（匯出、台幣顯示、popup 摘要）、verify-m10.ts（設定頁）、verify-m11.ts（儀表板與試算頁的外觀）、verify-m12.ts（清單的篩選排序與封面圖）、verify-m13.ts（合購活動）、check-context-menu.ts（原生右鍵選單，要有桌面的 Windows）、check-dev-csp.ts
   └─ lint-fixtures/            # 每一種違規寫法的範例檔與應該擋下它的規則，CI 確認 ESLint 都會報錯（§3.4）
      └─ content/               # content script 專用的 DOM 寫法範例（§3.2.5）
```

---

## 9. 開發里程碑

**通則**：每個里程碑完成時，它涉及的章節裡列出的單元測試全部通過並放進 CI；§10.3 標為這個里程碑的項目都已確認並把結果寫回規格。

| 階段 | 內容 | 完成標準 |
|---|---|---|
| M1 骨架（✅ 2026-11-23，v0.9 依審查修正；Chrome 120 實測待補，見 §10.3） | WXT 專案、`zod-setup.ts`、ESLint 規則與 `tests/lint-fixtures/`、`apiGet` 與白名單、`nav.ts` 與連結元件、`Settings` 與 storage 存取層、background 呼叫商品 API 查價、手動加入追蹤（`track` 訊息） | 在 popup 手動加一個作品，看得到現價；`assertAllowed` 行為測試、lint 自我測試、`isWorkId`／`buildWorkUrl`／`intIn`／商品 API 的 `"__proto__"` key 測試通過；manifest 檢查腳本通過；CSP 與 `minimum_chrome_version` 被 Chrome 接受；`setAccessLevel` 生效（content script 呼叫 `chrome.storage.local.get` 會失敗）；§3.4 自我測試表的每個範例都以指定的規則報錯 |
| M2 自動追蹤（✅ 2026-11-23，v0.11 依審查修正；以照實測結構寫的假頁面驗證，真實 DLsite 與登入狀態的端到端未測） | content script（原生 DOM、import 白名單）偵測加入購物車、購物車 DOM 同步、訊息白名單與來源檢查 | 在 DLsite 加入購物車後，追蹤清單自動多一筆；非 `isTrusted` 的點擊不會加入；content script 打包檔不含 `react`、`storage.local`；content script 的 DOM lint 範例都報錯；content script 的 `track` 計入每日上限；訊息來源的拒絕案例與 `setSettings` 多餘欄位被拒絕的測試通過 |
| M3 史低（✅ 2026-11-23，v0.14 依審查修正；走勢圖本身在 M5 畫，M3 完成的是走勢資料 `buildTrend()` 與它的測試；popup 顯示史低與 DLWatcher 開關） | DLWatcher 串接、歷史資料存 IndexedDB、自己的 `priceLog`、合理性檢查、查價佇列與退避、定時查價（`check` alarm） | 每個追蹤作品都有史低和期間；在設定關閉 DLWatcher 後，史低與走勢改用自己的紀錄；查價途中 service worker 被終止，重啟後能接著做；「可買 → 查不到 ×3 → 可買（同價）」得到 3 筆紀錄；「關瀏覽器 3 天、前後同價」得到 2 筆紀錄，中間畫虛線；DLWatcher 合理性檢查的 4 個不通過案例（`lowest` 過高、過低、`start > end`、走勢點超出 0～1）都保留舊資料 |
| M4 通知（✅ 2026-11-24，v0.16 依審查修正；商品 API 是 CDP 回應的假資料。系統通知用 `chrome.notifications.getAll()` 確認有建立，headless 沒有實際看到 Windows 通知的畫面；點擊通知 CDP 做不到，開啟的網址只有單元測試；合併通知開啟的 `dashboard.html` 在 M5 才有） | §6.1 的處理步驟（接在 M3 的查價流程上）、去重、一批一次寫入、DLWatcher 自動暫停的系統通知（§3.6） | 作品打折時收到一次通知；回到原價後再次打折會再通知；§6.1 列出的所有測試情境通過（含查不到一次不重發、一批多件合併成一則、暫停恢復） |
| M5 儀表板（✅ 2026-12-22，v0.18 依審查修正；商品 API 與 DLWatcher 全由 CDP 回應假資料，`verify:m5` 在 Chrome 159 上通過（v0.23 起 13 項）；v0.22 依使用者回報修正走勢圖的位置；走勢圖確認有畫出線條、沒有拋錯，虛線只有資料轉換的單元測試，沒有在畫面上驗證；列內的設定目標價／暫停／重新查價／移除沒有在儀表板上實機點過；「儀表板大量載入作品圖片是否被 DLsite 限流」仍未確認，見 verification.md） | 表格、走勢圖、等待建議、最近的通知；在列內設定目標價／暫停／重新查價／移除（§2 F3） | 一頁看完所有追蹤作品的價格狀況；`dashboard.html?n=` 帶不存在的 ID 時不篩選、不報錯 |
| M6 作品頁徽章與臨時查詢（✅ 2026-12-22，v0.20 依審查修正；DLsite 頁面、商品 API 與 DLWatcher 是 CDP 回應的假資料，`verify:m6` 在 Chrome 159 上 30/30 通過；右鍵選單的原生選單用 `check-context-menu.ts` 確認。另外在一件作品的真實作品頁（未登入）確認過徽章的位置、不被頁面移除、查詢能用。v0.39 修正徽章讓購買按鈕消失的問題，`verify:m6` 增加到 32 項，並在真實的電腦版與手機版頁面（未登入）確認。沒有驗證到：登入狀態、真正的 popup 視窗，見 verification.md） | 作品頁史低徽章、「查史低」按鈕、popup 查詢、右鍵選單與 `lookup.html` | 未追蹤的作品也查得到史低，而且追蹤清單沒有多出東西；開啟 10 個作品頁（含未追蹤），開發者工具的網路面板裡擴充功能沒有發出任何請求（M7 之後：優惠券同步除外，最多一次） |
| M7 優惠券同步（✅ 2026-12-25，v0.23 依審查修正；**「和クーポン管理一致」還沒有用真的帳號核對**：DLsite 頁面與優惠券 API 都是 CDP 回應的假資料，回應內容照 §5.4 的欄位表寫，`verify:m7` 在 Chrome 159 上 23/23 通過。真實環境只確認過未登入時的回應。登入後的實際回應、登入但沒有券時的回應、`distribute_targets` 的形狀都沒有驗證，見 verification.md） | content script 呼叫優惠券 API、`requestCouponSync` 與同步鎖、立即同步、到期提醒 | 在任一 DLsite 頁面觸發同步後，擴充功能裡的券和「マイページ → クーポン管理」顯示的一致；`[]`、全部解析失敗、未登入三種情況本機的券都保留；重複送同一個 `syncToken` 被拒絕；連按「立即同步」只發一次請求；未登入時 1 小時內不重試；`pendingManual` 過期後不能略過 6 小時 |
| M8 購買試算（✅ 2026-12-25，v0.27 依審查修正；`verify:m8` 在 Chrome 159 上 29/29 通過（v0.40），作品、券、購物車都是假資料；v0.40 修正中文券文，1 件特價作品配 2 張券的折抵和 DLsite 購物車顯示的一致（使用者提供），**其他情況還沒有和 DLsite 的金額比對過**，§10.2 的用券規則大多仍是預設值） | 先確認 WXT 能打包 Web Worker；§12 最佳化演算法、試算頁面、比較表 | 用 10 件作品＋3～5 張券（含一次性券）測試，結果和暴力窮舉一致；1 張可重複使用券配 4 件作品得到 1 單；`k′ > 8` 的反例選到效益最大的券；實測 n = 15、`k′` = 0／4／8 的計算時間並記錄 |
| M9 匯出、台幣參考價與 popup（✅ 2026-12-25；v0.29 依審查修正；v0.34 起金額改成以台幣為主；`verify:m9` 在 Chrome 159 上 23/23 通過，追蹤清單、查價紀錄與 API 回應都是假資料，匯出檔真的下載後讀回檢查。真正的 popup 視窗沒有測過，只測過開在分頁裡的 `popup.html`） | F10 匯出（`ExportButton`）、F11 台幣參考價、F9 popup 的優惠摘要與最近的通知 | 匯出檔不含優惠券與設定；`ExportButton` 以外的元件寫 `<a>` 會被 lint 擋下 |
| M10 設定頁（✅ 2026-12-25；v0.33 依審查修正；`verify:m10` 在 Chrome 159 上 22/22 通過（v0.40），DLsite 頁面、商品 API 與 DLWatcher 都是 CDP 回應的假資料，不連網。沒有驗證到：Windows 鎖定畫面實際顯示的通知、在 `chrome://extensions` 按「擴充功能選項」、螢幕閱讀器、真正的 popup 視窗） | F17 設定頁、manifest 的 `options_ui` | 每一項設定都改得動而且存得下來；連續改好幾項不會互相蓋掉；改查價週期後 alarm 跟著重建；§3.3 的說明都有寫，而且和實際行為一致 |
| M11 儀表板的外觀（✅ 2026-12-26；v0.36 依審查修正；`verify:m11` 在 Chrome 159 上 20/20 通過（v0.37 加上試算頁、v0.40 加上設定頁），追蹤清單與 API 回應都是假資料，不連網。沒有驗證到：螢幕閱讀器、Windows 的高對比模式） | F7 的版面、摘要數字、深淺色模式 | 三種模式都換得掉、存得下來；兩種模式的文字對比都至少 4.5:1；其他頁面不受影響；視窗寬 375～1280 都不會整頁左右捲 |
| M12 清單的篩選排序與試算頁的封面圖（✅ 2026-12-27；v0.38 依審查修正；`verify:m12` 在 Chrome 159 上 25/25 通過（v0.41 加上表格標題的排序按鈕），追蹤清單、封面圖與 API 回應都是假資料，不連網。追蹤 1,000 件時試算頁的搜尋與排序約 0.1～0.2 秒（門檻 0.6 秒），清除約 0.3～0.4 秒（1.2 秒）；儀表板的搜尋與排序約 0.2～1.3 秒（1.5 秒），清除約 1.3～2.2 秒（3 秒），和電腦當時的負載有關。沒有驗證到：真的封面圖、螢幕閱讀器、實體的觸控裝置） | F7、F15 的搜尋、史低篩選、排序；F15 的封面圖與資訊卡；試算頁的深淺色 | 兩頁用同一套規則，排序結果正確；滑鼠與鍵盤都看得到作品資訊、選得到作品；試算頁跟著儀表板換色 |
| M13 合購活動（✅ 2026-12-31；v0.43 依審查修正；`verify:m13` 在 Chrome 159 上 23/23 通過，追蹤清單與 API 回應都是假資料，不連網；`verify:chrome` 20/20 通過，其中一項由 background 真的送一次作品資料 API，用的是沒有活動的作品。沒有驗證到：真的有活動的作品從擴充功能讀到儀表板的整段流程（真的回應只用 fixture 測過解析）、登入狀態、和 DLsite 購物車的金額核對、實際的螢幕閱讀器（只看過 Chrome 的無障礙樹）） | F7、F15 的合購活動：作品資料 API、儀表板的標示與篩選、試算頁的提示、設定頁的隱私說明 | 一個活動只讀一次；讀不到或不符時只寫「有合購活動」；失敗不影響查價；活動結束時開著的頁面自己更新；折扣不算進試算、不通知；CSP 只多一個完整路徑，權限不變 |
| 第二階段（選做） | Python ＋ GitHub Actions 每日查價，推播到 Discord / Telegram；試算超過 15 件時的近似解；F10 匯入（§3.7 的草案）；「折扣又加深」通知；用 `declarativeNetRequest` 擋下擴充功能發起的領券導覽（§11） | 瀏覽器沒開也收得到通知 |

---

## 10. 待驗證事項

- 實作前與各里程碑要確認的事（原 §10 表格與 §10.3）：[docs/verification.md](docs/verification.md)
- 已確認與還沒確認的用券規則（§10.1、§10.2）：[docs/planner.md](docs/planner.md)

---

## 11. 風險

| 風險 | 影響 | 對策 |
|---|---|---|
| DLsite 改版或改 API | 查價或偵測購物車失效 | zod 逐筆驗證及早發現；選擇器集中管理；儀表板顯示「最後成功查價時間」 |
| 作品資料 API 改版、關閉，或同一個代號裡每件作品的折扣不同（v0.42） | 讀不到合購內容，或寫出來的折扣和某幾件不符 | 逐項驗證，任何一項不符就只寫「有合購活動」；失敗不影響查價；不算進試算金額，提示寫明以購物車為準。折扣是不是整個活動都相同還沒有把握（planner.md §10.2 t） |
| DLWatcher 停止服務或改格式 | 沒有史低與歷史 | 自己保留查價紀錄；DLWatcher 失敗時改用自己的最低價；連續 7 天全部失敗就自動暫停 |
| DLWatcher 回傳格式正確但內容是假的（例如網域換了持有者） | 史低被壓低，`lowest` 不再通知、一直建議「等特價」 | §3.6 合理性檢查；DLWatcher 與自己的史低並列顯示 |
| DLWatcher 或優惠券說明含惡意內容 | XSS 打到已登入的 DLsite 頁面，或用網址追蹤使用者 | §3.2.1 只當純文字（`DOMParser`）；§3.2.2 URL 由程式自己組；zod 驗證；收緊的 CSP |
| 頁面腳本操控 content script | 假點擊、假作品編號、耗光請求額度、用 `pushState` 測出追蹤清單 | §3.2.4：`isTrusted`、訊息白名單、數量上限；§3.2.5：編號只在載入時決定、徽章固定大小、可關閉徽章 |
| 違反網站使用規範 | 被封鎖 | 低頻請求、批次查詢、尊重快取時間 |
| 瀏覽器關閉時沒查價 | 錯過短期特價 | 第二階段改用 GitHub Actions 每日查價 |
| 用券規則理解錯誤 | 試算建議實際上用不了或不是最省 | 規則參數化；試算結果標示「依目前規則設定」；結帳前請以 DLsite 購物車顯示的金額為準 |
| 優惠券 API 改版 | 同步失敗或讀錯券 | 逐筆驗證；同步後顯示券數量與無法解析的張數讓你核對；只有至少一張券解析成功才取代本機資料 |
| 誤觸帳號操作 | 改到帳號狀態 | §3.4：唯一的 `apiGet`、路徑完全比對、只有 `couponList` 帶 cookie；導覽只能用 `buildWorkUrl` 與 `nav.ts` 常數；注入 UI 不放網址；行為測試 |
| 供應鏈攻擊 | 被入侵的 npm 套件在擴充功能裡執行 | §7.2：lockfile、`strictDepBuilds`、`minimumReleaseAge`、`trustPolicy`、`pnpm audit`、打包結果掃描 |
| 擴充功能頁面或 background 的相依套件被入侵 | 導覽不受 CSP 約束，惡意程式能以登入狀態開啟領券等帳號網址；§3.4 的四層防線只檢查我們自己的原始碼 | §7.2 供應鏈規則（lockfile、`minimumReleaseAge`、`trustPolicy`）；擴充功能頁面的執行期相依套件維持最少（React、Chart.js 與它的日期轉接套件 `chartjs-adapter-date-fns`／`date-fns`、zod；IndexedDB 自己包，不用 `idb`），新增要改規格；打包掃描。第二階段評估用 `declarativeNetRequest` 擋下擴充功能發起的 `/home/mypage/coupon` 導覽（§10.3） |
| content script 的相依套件被入侵 | content script 的請求不受擴充功能 CSP 約束，惡意程式能以登入狀態對帳號端點發請求 | §3.2.5：content script 最小化（不用 React 等）、import 白名單、打包套件差異檢查；§7.2 打包路徑掃描 |

---

## 12. 購買試算演算法

問題定義、計算方式、輸出範例與測試見 [docs/planner.md](docs/planner.md)（§12.1～§12.5）。

---

## 附錄：參考資料
- Greasy Fork「dlsite 历史价格查询」（MIT）：參考它依頁面文字找價格區塊的插入方式。作品編號比對不沿用它的 `/[VBR]J\d{6,8}/`（沒有錨定，會截斷 9 碼、放行 7 碼），改用 §3.2.2 的 `isWorkId()`。
- `imba-tjd/DLWatcher`（AGPL-3.0）：和 dlwatcher.com 無關的同名專案，資料已停止更新，不使用它的資料或程式碼。只參考它的 ajax API 批次查詢（100 個一組）與 GitHub Actions 排程架構。
- `SPEC_REVIEW.md`：v0.3 的安全、正確性與可行性審查報告，v0.4 依此修改。
- `SPEC_REVIEW_v0.4.md`：v0.4 的第二輪審查報告（含 DP 與日期規則的實測反例），v0.5 依此修改。
- `SPEC_REVIEW_v0.5.md`：v0.5 的第三輪審查報告（含 DP 與暴力窮舉 600 組比對、通知狀態機模擬、M1 準備度評估），v0.6 依此修改。
- `SPEC_REVIEW_v0.6.md`：v0.6 的第四輪審查報告（含 800 組 DP 比對、ESLint 規則能力確認、M1 準備度與是否再審的評估），v0.7 依此修改並拆分檔案。
