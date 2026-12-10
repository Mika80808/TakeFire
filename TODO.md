# TODO

## 已完成
- [x] 以官網程式為骨架，Story Mode 下方加對話框，AI 依團員設定、章節摘要、最近對話回覆
- [x] AI 供應商設定（雲端：Gemini／OpenAI 相容／Anthropic），從 NewWorld 移植
- [x] 章節摘要（folder.summary）

## 下一步
- [ ] 記憶：從 NewWorld 移植（`reference/newworld/src/utils/memoryStore.ts`、promptBuilder 的注入邏輯）
  - 先決定要搬哪幾層：團員的個人記憶（類似 NPC 記憶庫）、章節／事件記憶
  - 可考慮讓助理 GM 自動產生章節摘要（目前是玩家手寫）
- [ ] Google 登入＋雲端同步：Supabase `takefire_saves` 表（已建好）
  - 參考 `reference/newworld/src/hooks/useAuth.ts`、`src/lib/supabase.ts`
  - 沒有打包工具，supabase-js 要用 CDN ESM 載入；URL 與 anon key 寫在設定檔
  - 存檔內容要包含 IndexedDB 的訊息，不只是 localStorage
- [ ] 從 claude/story-chat 搬過來：AI 設定的溫度、玩家名字欄位
- [ ] 重新生成（regenerate）最後一則 AI 回覆
- [ ] 本機模型（Ollama／LM Studio）端點
- [ ] 全部移植完後刪除 `reference/newworld/`
