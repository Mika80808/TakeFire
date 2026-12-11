# CLAUDE.md — Take Fire RP 專案上下文

## 專案簡介

以 Take Fire 樂團為主角的文字角色扮演遊戲。骨架是 Take Fire 官網專案（`Mika80808/Take_Fire`）的程式：
Story Mode（左欄章節資料夾、中欄對話、右欄事件與歌單）＋ Official Site（海報、音樂、行程、團員介紹）。
在這之上把 Story Mode 改成可以跟 AI 對話的聊天頁。

⚠️ 不要改動官網專案與 NewWorld 專案本身。這裡是複製出來的分支開發。

## 技術棧

- 純前端、無打包工具：`index.html` 依序載入 `core.js → story.js → site.js → guide.js → filter.js → ai.js → memory.js → chat.js → memory-ui.js → cloud.js → cloud-ui.js`
  （classic script，彼此以全域函式與 `S`／`SS` 狀態物件溝通，順序不可亂）
- 本機執行：`npm run dev`（python http.server，port 3000）
- 檢查：`npm run check`（node --check 全部 js）、`npm test`（node:test，測 `ai.js`／`memory.js` 純函數）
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
| `memory.js` | 記憶系統純函數：正規化、注入挑選、AI 整理的 prompt／解析／合併、LOD 淘汰 |
| `memory-ui.js` | 回覆後自動整理記憶、記憶庫視窗（篩選、新增、編輯、釘選、刪除＋復原） |
| `cloud.js` | 雲端存檔純函數：OAuth 轉址解析、存檔內容組裝與雜湊、`decideSync`、REST 請求組裝 |
| `cloud-ui.js` | Google 登入、同步流程、雲端面板（頂列「雲端」鍵） |
| `tests/*.test.js` | `ai.js`、`memory.js`、`cloud.js` 的單元測試 |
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

## 記憶系統

- 存在 `S.memories`，跟著 `tfrp_v2` 與備份走。每條 `{ id, scope, memberId, folderId, text, keywords, pinned, source, createdAt, updatedAt, lastUsedAt }`
- 三種範圍：`band`（樂團共同）、`member`（掛團員 id，改名不會斷）、`chapter`（掛資料夾 id）
- 注入（`selectMemoriesForPrompt`）：釘選 → 本章 → 對話中被提到的團員 → 關鍵字命中 → 其餘樂團記憶；上限 24 條／3500 字。
  團員記憶只在那位團員被提到時才帶，不然模型會讓沒出場的人插話。prompt 標題寫明「不代表此刻在場」
- 來源：玩家手寫（`manual`），或每 N 回合（AI 設定的 `memoryEvery`，預設 6，0＝只手動）另外呼叫一次 AI 整理成 JSON（`ai`）
- ⚠️ 手寫與釘選的記憶 AI 不能改、淘汰也不動；玩家改過內容的 AI 記憶轉成 `manual`
- AI 回的 `memberId` 不在團員名單上就降為 `band`，不然那條永遠不會被注入
- 上限 300 條，超過先淘汰最久沒用到的 AI 記憶；無變更時回傳原 reference
- 自動整理失敗不顯示成錯誤、計數不歸零（下回合再試）；不蓋掉對話框上的錯誤訊息

## 滾動摘要與章節摘要草擬

- 滾動摘要存 `S.rolling[viewKey 或 '__unc__'] = { text, lastId, updatedAt }`，跟著 `tfrp_v2` 走
- `planRollingChunk`：最後 24 則不摘（prompt 會帶最近 30 則原文，留一點重疊）；更早、還沒摘過的累積到 12 則才做一次，一次最多 60 則。
  `lastId` 那則被刪或搬走就從頭重摘
- 每則回覆後排進背景佇列（`queueBackground`，和記憶整理排隊，不同時打兩支 API）；切到別章就跳過，失敗不顯示、下回合再試。章節刪了就清掉
- 注入在「記憶」之後、「最近對話」之前：`[本章較早的經過（摘要…）]`
- 章節摘要視窗的「AI 草擬」只把結果填進欄位，按儲存才寫進 `folder.summary`；玩家已寫的內容會一起送去要求保留。不在該章時從 IDB 撈訊息

## 雲端存檔（Google 登入＋Supabase）

- Supabase 專案與 NewWorld 共用（`jrnazziojohlehtuqiqe`），表是 `takefire_saves`：`(user_id, slot_name)` 唯一、RLS 只能讀寫自己的列。
  ⚠️ 改表結構、Auth 設定（Redirect URLs 等）要先問 Mika
- 不用 supabase-js：直接打 REST（`/auth/v1/authorize` implicit flow → 網址 hash 帶 token；`/auth/v1/token` 換新；`/rest/v1/takefire_saves` upsert）。E2E 整個 mock 得到
- session 存 `tfrp_cloud_session`、同步紀錄存 `tfrp_cloud_meta`，兩個都不在備份裡
- 存檔內容＝備份 manifest 的子集：四個 localStorage key＋IDB `messages`（依 id 排序才能穩定雜湊）。圖片、音樂、背景、AI 金鑰都不上傳
- `decideSync`：只有一邊變了才自動上傳／下載；兩邊都變、或這台沒跟該帳號同步過又兩邊都有資料 → 面板讓玩家選。
  遊戲途中發現雲端被別台改過，不自動蓋掉畫面（`conflict-remote`），只有開頁／剛登入才自動下載
- 下載＝寫 localStorage＋清空重寫 messages store，再 reload；寫之前先取消 debounce 存檔，不然 reload 前會被舊狀態蓋回去。
  雜湊用寫進本機後的內容算（jsonb 不保留 key 順序）
- 自動同步：每 3 分鐘、分頁隱藏時；面板可關

## AI 設定

- 存 `localStorage['tfrp_ai_config']`，**不在備份的 lsKeys 裡**（API Key 不該跟著備份檔流出去）
- 目前只收雲端：Gemini（預設）、OpenAI 相容（OpenAI／OpenRouter／DeepSeek）、Anthropic。三家都走 fetch
- Gemini 金鑰放 `x-goog-api-key` header，不放網址（網址會進瀏覽器紀錄與 log）
- Gemma 不支援 systemInstruction，`buildChatRequest` 會把 system 併進使用者訊息
- 換供應商只能走 `switchProvider`（型號、端點、金鑰一起換；金鑰各家分開記在 `keys`）
- 不要在讀取設定時把某個型號改寫成另一個（NewWorld 踩過：玩家選的型號重整後被偷換）
- 溫度留空＝不送（用各家預設）；`temperatureFor` 對 GPT-5／o 系列不送（帶了就 400）、Anthropic 夾到 1
- 「我的名字」寫的是 `S.roleLabels.player`（與左欄頭像標籤同一份），不在 AI 設定裡另存
- 重新生成：舊回覆先從畫面拿掉，新回覆存好才從 IDB／資料夾刪舊的；失敗就放回畫面。重新生成不推進記憶整理的回合數
- 錯誤一律顯示在對話框上方的狀態列＋重試鍵，用 `describeAIError` 講出下一步，不要只說「請檢查網路」

## 規則

- 改完跑 `npm run check` 與 `npm test`
- 動到 UI 要四個主題（jazz／LoveSong／WhiteNoise／cyberpunk）與手機寬度都看過
- 觸控裝置：Enter 換行、按鈕送出；有實體鍵盤：Enter 送出、Shift+Enter 換行；注音選字中的 Enter 不送出
- 新文案加到 `chat.js` 開頭的 `I18N` 補丁（zh-TW 與 en 都要）

## 下一步（見 TODO.md）

Supabase Auth 加遊戲網址的 Redirect URL（要 Mika）、部署、記憶融合、本機模型。
