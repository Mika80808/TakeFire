# CLAUDE.md — Take Fire RP 專案上下文

## 專案簡介

以 Take Fire 樂團為主角的文字角色扮演遊戲。骨架是 Take Fire 官網專案（`Mika80808/Take_Fire`）的程式：
Story Mode（左欄章節資料夾、中欄對話、右欄事件與歌單）＋ Official Site（海報、音樂、行程、團員介紹）。
在這之上把 Story Mode 改成可以跟 AI 對話的聊天頁。

⚠️ 不要改動官網專案與 NewWorld 專案本身。這裡是複製出來的分支開發。

## 技術棧

- 純前端、無打包工具：`index.html` 依序載入 `core.js → story.js → site.js → guide.js → filter.js → ai.js → chat.js`
  （classic script，彼此以全域函式與 `S`／`SS` 狀態物件溝通，順序不可亂）
- 本機執行：`npm run dev`（python http.server，port 3000）
- 檢查：`npm run check`（node --check 全部 js）、`npm test`（node:test，測 `ai.js` 純函數）
- 儲存：localStorage（設定、資料夾結構）＋ IndexedDB（訊息、圖片、音樂）

## 與官網共存（踩到會毀資料）

- 所有 localStorage key 與 IndexedDB 名稱都改成 `tfrp_` 前綴（官網是 `tak_fire_`）。
  兩個專案若部署在同一個網域（例如都在 `mika80808.github.io` 底下），同前綴會**共用並互相覆寫**資料
- 備份檔格式刻意維持與官網相同（`app: 'take_fire'`、manifest 裡的 key 名仍是 `tak_fire_*`），
  所以官網匯出的 zip 可以直接匯入遊戲，反之亦然。`core.js` 的 `exportAllData`／`importAllData`
  是「檔案內的 key 名 ↔ 本地的 key 名」對應，不要把檔案內的 key 名一起改掉

## 新增的檔案

| 檔案 | 內容 |
|---|---|
| `ai.js` | AI 供應商純函數層（從 NewWorld `aiProviders.ts` 移植）：請求組裝、串流解析、錯誤翻譯、`buildRoleplayPrompt`。不碰 DOM，Node 測得到 |
| `chat.js` | 對話框、`callAI`（timeout／retry／停止）、AI 設定視窗、章節摘要編輯 |
| `chat.css` | 上述 UI 的樣式，顏色只用 `style.css` 的 `--c-*` 主題變數 |
| `tests/ai.test.js` | `ai.js` 的單元測試 |
| `reference/newworld/` | NewWorld 原始碼（原本的 CLAUDE.md 改名為 `NEWWORLD_CLAUDE.md`，避免被當成本專案規則自動載入），**唯讀參考**，之後移植記憶與 Google 登入時用。不會被載入、不會部署，移植完就刪 |

## 對話資料流

- 玩家訊息與 AI 回覆都存成一般訊息（`{ id, type:'msg', ts, tsStr, name, lines, fp }`，和匯入的 .txt 同格式），
  所以搜尋、編輯、刪除、拖曳歸類、備份全部沿用原本的功能
- 說話者靠 `S.nameOrder` 判定：`[0]` 是樂團、其餘是玩家（`roleOf`）。全新存檔是空的，
  `ensureChatNames()` 送出前補上，否則所有訊息都會被當成樂團
- 訊息掛在「送出當下」的資料夾（`folder.msgIds`）；未歸類視圖則不掛任何資料夾
- AI 的上下文（`buildChatContext` → `TFAI.buildRoleplayPrompt`）：
  - system：角色扮演規則＋團員設定（`SS.members`，Official Site → About 可編輯）＋玩家的額外指示
  - prompt：其他章節摘要 → 目前章節（含母資料夾）摘要 → 本章事件（`folder.notes`）→ 最近 30 則對話（總長 12000 字內，從舊的丟）→ 新輸入
  - 空區塊整段省略，不放「（無）」佔位
- 章節摘要存在 `folder.summary`，跟著 `tfrp_v2` 與備份走。入口：中欄標題旁的文件圖示、資料夾右鍵選單

## AI 設定

- 存 `localStorage['tfrp_ai_config']`，**不在備份的 lsKeys 裡**（API Key 不該跟著備份檔流出去）
- 目前只收雲端：Gemini（預設）、OpenAI 相容（OpenAI／OpenRouter／DeepSeek）、Anthropic。三家都走 fetch
- Gemini 金鑰放 `x-goog-api-key` header，不放網址（網址會進瀏覽器紀錄與 log）
- Gemma 不支援 systemInstruction，`buildChatRequest` 會把 system 併進使用者訊息
- 換供應商只能走 `switchProvider`（型號、端點、金鑰一起換；金鑰各家分開記在 `keys`）
- 不要在讀取設定時把某個型號改寫成另一個（NewWorld 踩過：玩家選的型號重整後被偷換）
- 錯誤一律顯示在對話框上方的狀態列＋重試鍵，用 `describeAIError` 講出下一步，不要只說「請檢查網路」

## 規則

- 改完跑 `npm run check` 與 `npm test`
- 動到 UI 要四個主題（jazz／LoveSong／WhiteNoise／cyberpunk）與手機寬度都看過
- 觸控裝置：Enter 換行、按鈕送出；有實體鍵盤：Enter 送出、Shift+Enter 換行；注音選字中的 Enter 不送出
- 新文案加到 `chat.js` 開頭的 `I18N` 補丁（zh-TW 與 en 都要）

## 下一步（見 TODO.md）

記憶系統、Google 登入＋Supabase 雲端存檔（`takefire_saves` 表已建好）。
