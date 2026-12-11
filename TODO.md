# TODO

## 已完成
- [x] 以官網程式為骨架，Story Mode 下方加對話框，AI 依團員設定、章節摘要、最近對話回覆
- [x] AI 供應商設定（雲端：Gemini／OpenAI 相容／Anthropic），從 NewWorld 移植
- [x] 章節摘要（folder.summary）
- [x] 重新生成最後一則回覆（失敗時保留舊回覆）；AI 設定加溫度與玩家名字
- [x] 記憶系統：樂團／團員／章節三種範圍，AI 每幾回合自動整理，記憶庫可手寫、編輯、釘選、刪除

## 下一步
- [x] 滾動摘要：超出最近對話視窗的舊訊息，每累積 12 則由 AI 併進本章的前情提要（`S.rolling`）
- [x] 章節摘要的「AI 草擬」：填進欄位讓玩家確認後才儲存
- [ ] 記憶太多時的融合（參考 NewWorld 的 replaceMemoriesWithMerged）
- [ ] Google 登入＋雲端同步：Supabase `takefire_saves` 表（已建好）
  - 參考 `reference/newworld/src/hooks/useAuth.ts`、`src/lib/supabase.ts`
  - 沒有打包工具，supabase-js 要用 CDN ESM 載入；URL 與 anon key 寫在設定檔
  - 存檔內容要包含 IndexedDB 的訊息，不只是 localStorage
- [ ] 本機模型（Ollama／LM Studio）端點
- [ ] 全部移植完後刪除 `reference/newworld/`
