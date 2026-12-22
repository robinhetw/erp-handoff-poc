# ERP 月結 AI 交接包（POC）

> ⚠ **本 repo 的所有資料皆為虛構**：公司名稱都帶「測試」、Email 使用 `.example`、電話與地址都是編造的。資料由 `scripts/generate-data.js` 以固定 seed 產生，可重跑重現。

**公開網址：https://robinhetw.github.io/erp-handoff-poc/**

## 這個工具解決什麼問題
中小企業的管理部經理想用 AI 寫月結摘要給老闆，但 ERP 匯出檔裡有客戶名稱、統編、聯絡人、單價成本，不能直接貼給 AI。
這個網站在**瀏覽器裡**完成清洗與月結計算，只產生一份「AI 交接包」（客戶代號＋比率＋彙總），貼給 AI 後再把回覆貼回來，**在本機把代號還原成真實客戶名稱**。

```
ERP 匯出 CSV ──▶ 瀏覽器內清洗、計算 ──▶ 本機報表（真實名稱，只在畫面上）
                                     └─▶ AI 交接包（代號、比率、彙總）──▶ Claude / ChatGPT
                         AI 回覆 ──▶ 貼回網站 ──▶ 代號還原成真實名稱（本機完成）
```

## 怎麼用
1. 打開公開網址，下載頁面上的「虛構範例資料」，再上傳（或上傳自己的 ERP 匯出檔）。
2. 查看本機月結報表：全公司逐月、毛利異常、逾期應收、低於成本出貨、待處理列、資料品質提示。結帳基準日可以修改。
3. 複製「AI 交接包」，貼到 Claude 或 ChatGPT。
4. 把 AI 的回覆貼回第 4 步，按「還原」。

## 資料不離開瀏覽器：怎麼做到的
- 純 HTML＋JavaScript，**沒有後端、沒有外部套件、沒有任何 API 金鑰**。
- 頁面設定 CSP `connect-src 'none'`：瀏覽器會擋掉網頁發出的任何連線（fetch、XHR、WebSocket）。
- 不寫 localStorage／sessionStorage／cookie，不下載任何檔案；關掉分頁，資料和代號對照表就消失。
- 還原時只用 `textContent` 顯示，AI 回覆裡的 HTML 或 script 不會被執行。

## 交接包的保護規則
詳見 [`docs/02-data-handling.md`](docs/02-data-handling.md)。重點：
- 客戶依統一編號合併後編為 C001…，業務員編為 S01…；交接包不含名稱、統編、聯絡資訊、單號、品名、數量、單價、成本、備註。
- 某客戶某月的有效筆數（出貨列減退貨列）少於 3 時，不提供金額；全公司金額取整到萬元，逾期金額取整到千元。
- **外洩自檢**：顯示交接包之前，把每一個金額拿去和原始單價、成本比對，包括相等、除以筆數、由毛利率推算三種方式，命中的格子會改成「不提供（自檢）」。交接包裡唯一可能放進文字的是代號格，只要代號格出現原始文字（代表程式有錯），整份交接包就會被擋下。

## 目錄
| 路徑 | 內容 |
|---|---|
| `index.html`、`app/` | 網站（`app/js` 每個模組都是純函式，瀏覽器與 Node 共用） |
| `app/tests/` | 自動化測試（`cd app && node --test tests/`） |
| `data/erp-sample.csv` | 虛構 ERP 匯出檔（392 列、35 家客戶、4 個月） |
| `scripts/generate-data.js` | 假資料產生腳本（`node scripts/generate-data.js --seed 7 --out x.csv --key x.md`） |
| `docs/answer-key.md` | 埋入的髒資料、業務異常與依口徑計算的預期結果 |
| `docs/` | 範圍、資料處理設計、決策紀錄、驗證紀錄、時間紀錄 |
| `verification/` | 雙重驗證：V1 自動化檢查（`node verification/run-v1.js <階段>`）與 V2 獨立審查紀錄 |

## 驗證
每個階段都做兩道驗證：**V1** 是自動化檢查，**V2** 是由另一個不知道結論的 AI 審查者對照題目找問題。每個 V2 反例都寫成測試，並用變異測試確認測試真的會失敗。紀錄見 [`docs/verification-log.md`](docs/verification-log.md)。

需要 Node.js 20 以上，不需安裝任何套件。

## 在本機執行網站
網站使用 ES 模組，**直接雙擊 index.html（file://）無法載入**，請用本機伺服器開啟：
```
node scripts/serve.js
```
然後用瀏覽器打開 http://127.0.0.1:8123/ 。這支伺服器只綁定本機位址，採白名單，只提供網站需要的檔案（`index.html`、`app/`、`data/`），不需安裝任何套件。
