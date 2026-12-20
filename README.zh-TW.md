# 軌跡 · Trajectory

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md)

在 [Orca](https://github.com/stablyai/orca) 右側欄回顧目前工作區的原生對話。點選時間軸上的紅色標記，就能找出失敗的工具呼叫，查看當時的指令、參數、結果和耗時。

這款外掛的實作參考了 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的「軌跡」功能。

![軌跡在 Orca 側欄顯示失敗的測試、檔案變更與通過的複測](assets/cover.webp)

## 介面語言

面板跟隨 Orca 的介面語言，支援繁體中文、簡體中文和英文。其他語言預設使用英文。在 Orca 切換語言後，如果面板仍顯示原本的語言，請關閉面板再重新開啟。

日期和耗時依介面語言顯示。時間軸採用本機時區的 24 小時制。對話、工具名稱、參數和結果保留原文。外掛清單、側欄標籤 **Trajectory**、配圖及示範動畫使用英文。

## 從 GitHub 安裝

需要 **Orca 桌面版 1.4.313 或更新版本**。請先在設定中啟用外掛，再於 Orca 內建終端機執行以下指令，從這個儲存庫的 `main` 分支安裝。

```sh
orca plugin install BruceCheung666/orca-plugin-trajectory@main --json
```

首次安裝通常會傳回 `approval_required`。請確認來源是這個儲存庫，閱讀[權限與資料](#權限與資料)，再執行本機傳回的 `error.data.command`。該指令包含本次安裝的授權指紋。

開啟本機工作區，點選右側欄的 **Trajectory**，也可以用以下指令開啟。

```sh
orca plugin open brucecheung666.agent-trajectory --panel agent-trajectory --json
```

<details>
<summary>更新、停用與解除安裝</summary>

從 GitHub 安裝的外掛使用 `brucecheung666.agent-trajectory`，從本機資料夾載入時使用 `local.agent-trajectory`。如果側欄出現兩個同名面板，可以先執行 `orca plugin list --json` 確認來源，再停用不需要的版本。

```sh
# 更新到 main 分支的最新版本
orca plugin update brucecheung666.agent-trajectory --json

# 停用外掛
orca plugin disable brucecheung666.agent-trajectory --json

# 解除安裝
orca plugin uninstall brucecheung666.agent-trajectory --json
```

</details>

## 試用範例

下載[範例 session.v4.jsonl](https://raw.githubusercontent.com/BruceCheung666/orca-plugin-trajectory/main/examples/session.v4.jsonl)，點選面板右上角的 **匯入軌跡**，再選取儲存的檔案。這個範例記錄了如何找出空購物車多收 6 美元運費的原因，並在修正後重新測試。

1. 點選 **異常**，開啟第一回合失敗的 `bash` 呼叫。結果會顯示 `Expected: 0` 與 `Received: 6`。
2. 切換到 **參數**，確認執行的指令是 `pnpm test cart.test.ts`。
3. 關閉詳情，回到 **全部**，開啟第二回合的 `bash` 呼叫，在 **結果** 查看 `8 passed`。

![篩選失敗的呼叫、檢查參數並確認複測結果](assets/demo.gif)

預覽期間會暫停讀取本機對話。點選 **返回本機** 即可切回。範例、螢幕截圖和示範動畫均使用合成資料，範例對話為英文。

## 對話統計

點選側欄頂端的 **統計**。範例對話總耗時 16.7 秒，3 次工具呼叫中有 1 次失敗，失敗率為 33.3%。兩次 `bash` 呼叫合計耗時 5.8 秒，排名第一，接著是耗時 630 毫秒的 `edit`。

統計涵蓋所選對話自上次清除上下文以來的所有可見紀錄，包括尚未載入的歷史頁面。搜尋和篩選不會改變統計結果。對話仍在進行時，點選 **重新整理統計** 取得最新資料。離線匯入時，統計範圍為檔案中支援的事件。

- **總耗時** 從最早一次活動算到最晚一次，包含中間的等待時間。平行呼叫重疊的時間只計算一次。
- **工具呼叫** 包含子呼叫，獨立的結果訊息不重複計數。**失敗率** 為失敗次數除以成功與失敗的總次數。執行中、中斷和未確認的呼叫不計入分母。沒有明確結果或耗時紀錄時顯示 `—`。
- **工具累計耗時排行** 依累計耗時由高到低列出前 10 種工具。平均耗時只計算有耗時紀錄的呼叫。平行和巢狀呼叫的累計耗時可能超過對話總耗時。

![範例對話的工具耗時排行和已遮蔽的授權標頭](assets/statistics.webp)

## 閱讀時間軸

| 想查看的內容 | 操作 |
| --- | --- |
| 其他對話 | 頂端選單列出目前工作區最近的對話。預設選取最近有活動的對話，可能與目前的聊天分頁不同。 |
| 某一步的耗時 | 三列依序顯示輸入與狀態、助理、工具與檔案變更。將指標移到標記上可查看時間，點選即可跳到該筆紀錄。 |
| 較長的呼叫序列 | 點選回合標題可收合整個回合。點選呼叫旁的箭頭可收合關聯的子呼叫。點選標題右側的耗時可查看回合詳情。 |
| 失敗、中斷或未確認的操作 | 點選 **異常**。篩選後時間軸仍保留完整刻度。 |
| 指令或呼叫 ID | 按 `/` 搜尋已載入的名稱、摘要、狀態與呼叫 ID。開啟詳情後用 `↑`、`↓` 切換紀錄，按 `Esc` 關閉。 |
| 較早的紀錄 | 向上捲動，在頂端點選 **載入更早的紀錄**。載入歷史紀錄會暫停自動重新整理，點選 **前往最新紀錄** 即可恢復。 |

<details>
<summary>查看淺色與深色螢幕截圖</summary>

![淺色時間軸和失敗的測試結果](assets/timeline.webp)

![深色面板中的呼叫參數和離線複測結果](assets/inspect.webp)

</details>

## 權限與資料

| Orca 要求的權限 | 軌跡如何使用 |
| --- | --- |
| `trusted-worker` | 以目前系統使用者的身分執行本機程式碼，具備檔案存取權。外掛以唯讀方式開啟主程式資料目錄中的 `agent-session-domain.db`，並啟用 SQLite 的 `query_only`。 |
| `workspace:read` | 允許讀取工作區、專案和終端機等中繼資料。外掛呼叫 `workspace.readContext` 和 `workspace.list` 識別目前的本機工作區，並監聽工作區切換。 |

外掛依工作區、執行主機、對話、日誌世代和上次清除上下文的位置篩選紀錄，略過隱藏項目、已遺忘的對話和獨立推理紀錄。開啟對應詳情時才會解壓縮工具輸出。外掛不連線至網路、不寫入對話、不執行紀錄中的指令，也不讀取附件內容。

預覽和詳情會以 `••••` 遮蔽辨識出的 API 金鑰、權杖、密碼和私鑰。原生紀錄在背景程序中處理，匯入檔案只會在面板的記憶體中解析，不變更原始資料庫或檔案。點選 **複製目前內容** 會保留遮罩。若主程式限制剪貼簿存取，面板會選取相同文字供手動複製。規則可能遺漏敏感內容或誤判一般文字，分享螢幕截圖或複製內容前請再次檢查。

## 相容性與限制

- 原生對話依賴 Orca 內部的 SQLite 格式，升級後資料表結構可能改變。如果無法讀取日誌，請確認目前使用本機工作區且已有原生對話，再重新整理。外掛不讀取 SSH 工作區或外部終端機的紀錄。
- 面板開啟後約每 2 秒重新整理一次。清單列出最近 100 個有可見訊息的對話，每頁最多 120 筆。時間軸計數、搜尋和篩選只涵蓋已載入的紀錄，**統計** 涵蓋整段可見對話。
- 時間資料不完整時，依事件順序繪製時間軸。未知耗時顯示為 `—`。上下文用量來自該回合最近的紀錄，`≈` 表示估計值。外掛無法補回主程式未儲存的首個 token 延遲、計費資料或完整輸出。
- 原生詳情中的參數、結果和程式碼分別最多顯示 48,000、78,000 和 28,000 個 UTF-16 單元。內容過大、遭截斷或無法解碼時，詳情區會顯示提示。
- 離線預覽支援 DeepSeek Harness 的 `session.v4.jsonl`，上限為 12 MiB、40,000 行。面板依呼叫 ID 配對工具與結果，略過不支援的事件。匯入只供預覽，不會還原或執行對話。

## 本機開發

外掛使用 HTML、CSS 和 ES 模組，不需建置或安裝 npm 執行階段相依套件。若已安裝 TypeScript，可在產生 Orca 型別後執行 `tsc -p .`，檢查主程式測試、語言包、時間軸模型和格式化程式碼。請使用支援 `node:sqlite` 和 Zstandard 的 Node.js 版本（例如 Node.js 24），在外掛根目錄執行以下檢查。

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

執行 `node --test tests/*.test.mjs` 可檢查日誌讀取、語言比對、離線匯入、統計與遮罩。若要檢查 HTML 面板，可用 `orca plugin dev load . --json` 載入，依照上方範例操作，再執行 `orca plugin dev unload . --json`。

- [工作區識別與請求處理](src/worker.mjs) · [唯讀查詢](src/journal.mjs) · [原生事件轉換](src/project.mjs)
- [分組與時間軸](panel/model.mjs) · [離線解析](panel/import.mjs) · [面板互動](panel/app.mjs)
- [語言比對與翻譯](locales/index.mjs) · [面板文字與時間格式](panel/i18n.mjs)
- [對話統計](shared/stats.mjs) · [憑證遮罩](shared/redact.mjs)

## 授權條款

[MIT](LICENSE) © 2026 BruceCheung666
