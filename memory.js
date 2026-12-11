'use strict';
/* ══════════════════════════════════════════════════════════
   記憶系統（純函數）
   ----------------------------------------------------------
   概念取自 NewWorld 的 memories[] 與 NPC 記憶庫，改成適合樂團故事的三種範圍：

     band    整個樂團／共同的事（「我們第一次一起上台是在月光 Livehouse」）
     member  某位團員個人的記憶與對玩家的感受（掛 memberId）
     chapter 只在某一章有意義的事（掛 folderId）

   記憶怎麼來：
     - 玩家手寫（source: 'manual'）
     - AI 整理（source: 'ai'）：每隔幾回合，另外呼叫一次 AI 讀最近的對話，回傳 JSON

   ⚠️ 從 NewWorld 帶過來的教訓：
     - 手寫記憶永不被 AI 改寫或淘汰。玩家特地寫下的東西被 AI 洗掉是不可接受的
     - 玩家編輯過的 AI 記憶轉成 manual，之後一樣受保護
     - 儲存量要有上限（LOD 淘汰），不然存檔無限膨脹
     - 無變更時回傳原 reference，避免存檔每回合都被當成「有改動」

   不碰 DOM、不讀 localStorage；瀏覽器端用全域 TFMEM，Node 測試走 module.exports。
══════════════════════════════════════════════════════════ */
(function (root) {

  const SCOPES = ['band', 'member', 'chapter'];
  const MAX_MEMORIES = 300;
  const MAX_TEXT = 300;
  const MAX_KEYWORDS = 6;

  // 注入預算：每回合最多帶幾條、多少字
  const INJECT_LIMITS = { count: 24, chars: 3500 };

  function nowMs() { return Date.now(); }
  function makeId() { return `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`; }

  function cleanText(s, max = MAX_TEXT) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) : t;
  }

  function cleanKeywords(list) {
    const arr = Array.isArray(list) ? list : String(list || '').split(/[,，、\s]+/);
    const out = [];
    for (const k of arr) {
      const v = cleanText(k, 20);
      if (v && !out.includes(v)) out.push(v);
      if (out.length >= MAX_KEYWORDS) break;
    }
    return out;
  }

  /** 讀回來的記憶可能缺欄位或被改壞；修不回來的（沒內容）回 null 由呼叫端丟掉 */
  function normalizeMemory(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const text = cleanText(raw.text);
    if (!text) return null;
    const scope = SCOPES.includes(raw.scope) ? raw.scope : 'band';
    const created = Number(raw.createdAt) || nowMs();
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : makeId(),
      scope,
      memberId: scope === 'member' && typeof raw.memberId === 'string' ? raw.memberId : null,
      folderId: scope === 'chapter' && typeof raw.folderId === 'string' ? raw.folderId : null,
      text,
      keywords: cleanKeywords(raw.keywords),
      pinned: !!raw.pinned,
      source: raw.source === 'manual' ? 'manual' : 'ai',
      createdAt: created,
      updatedAt: Number(raw.updatedAt) || created,
      lastUsedAt: Number(raw.lastUsedAt) || 0,
    };
  }

  function normalizeMemories(list) {
    return (Array.isArray(list) ? list : []).map(normalizeMemory).filter(Boolean);
  }

  function isProtected(m) {
    return m.source === 'manual' || m.pinned;
  }

  /**
   * LOD 淘汰：超過上限時，先淘汰「AI 產生、未釘選、最久沒用到」的。
   * 受保護的不夠淘汰時寧可暫時超量，不動手寫與釘選的。
   */
  function pruneMemories(list, max = MAX_MEMORIES) {
    if (list.length <= max) return list;
    const removable = list.filter(m => !isProtected(m))
      .sort((a, b) => (a.lastUsedAt || a.createdAt) - (b.lastUsedAt || b.createdAt));
    const drop = new Set(removable.slice(0, list.length - max).map(m => m.id));
    return drop.size ? list.filter(m => !drop.has(m.id)) : list;
  }

  /** 本回合有注入的記憶更新 lastUsedAt（淘汰排序用）。沒有任何一條命中時回傳原陣列 */
  function touchMemories(list, ids, at = nowMs()) {
    const set = new Set(ids);
    if (!set.size || !list.some(m => set.has(m.id))) return list;
    return list.map(m => (set.has(m.id) ? { ...m, lastUsedAt: at } : m));
  }

  /** 玩家編輯：內容改了就轉 manual（之後 AI 不能再改它） */
  function editMemory(list, id, patch) {
    let changed = false;
    const next = list.map(m => {
      if (m.id !== id) return m;
      const merged = normalizeMemory({ ...m, ...patch, id: m.id, createdAt: m.createdAt });
      if (!merged) return m;
      const textChanged = merged.text !== m.text;
      const out = { ...merged, source: textChanged ? 'manual' : m.source, updatedAt: nowMs() };
      changed = true;
      return out;
    });
    return changed ? next : list;
  }

  /* ── 注入：挑出這一回合要給 AI 看的記憶 ── */

  function normalizeForMatch(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, '');
  }

  /**
   * ctx = {
   *   folderId, parentFolderId,     // 目前章節（與母章節）
   *   members: [{ id, name }],
   *   scanText,                     // 最近幾則對話＋本回合輸入
   * }
   * 回傳 [{ id, label, text }]，依優先序排好、已套用數量與字數上限。
   *
   * 優先序：釘選 → 本章的 → 團員在對話裡被提到的 → 關鍵字命中的 → 其餘樂團共同記憶（新的先）
   * 團員記憶只在那位團員被提到、或釘選時才帶；不然每回合四個人的記憶全塞進去，
   * 模型會讓沒出場的人突然插話。
   */
  function selectMemoriesForPrompt(list, ctx, limits = INJECT_LIMITS) {
    const c = ctx || {};
    const scan = normalizeForMatch(c.scanText);
    const memberById = new Map((c.members || []).map(m => [m.id, m]));
    const mentioned = new Set((c.members || [])
      .filter(m => m.name && scan.includes(normalizeForMatch(m.name)))
      .map(m => m.id));
    const chapterIds = new Set([c.folderId, c.parentFolderId].filter(Boolean));
    const hitsKeyword = m => m.keywords.some(k => scan.includes(normalizeForMatch(k)));

    const scored = [];
    for (const m of list) {
      let rank = null;
      if (m.scope === 'chapter' && !chapterIds.has(m.folderId)) {
        if (m.pinned || hitsKeyword(m)) rank = m.pinned ? 0 : 3; else continue;
      } else if (m.pinned) rank = 0;
      else if (m.scope === 'chapter') rank = 1;
      else if (m.scope === 'member') {
        if (mentioned.has(m.memberId)) rank = 2;
        else if (hitsKeyword(m)) rank = 3;
        else continue;
      } else if (hitsKeyword(m)) rank = 3;
      else rank = 4;
      scored.push({ m, rank });
    }
    scored.sort((a, b) => a.rank - b.rank || b.m.updatedAt - a.m.updatedAt);

    const out = [];
    let chars = 0;
    for (const { m } of scored) {
      if (out.length >= limits.count) break;
      if (chars + m.text.length > limits.chars) continue;
      chars += m.text.length;
      out.push({ id: m.id, label: memoryLabel(m, memberById), text: m.text });
    }
    return out;
  }

  function memoryLabel(m, memberById) {
    if (m.scope === 'member') {
      const mem = memberById && memberById.get(m.memberId);
      return mem && mem.name ? mem.name : '團員';
    }
    if (m.scope === 'chapter') return '本章';
    return '樂團';
  }

  /* ── AI 整理記憶 ── */

  /**
   * 組出「請 AI 從最近對話整理記憶」的 prompt。
   * existing 是目前相關的 AI 記憶（可被更新的），手寫記憶只給看、不給改。
   */
  function buildExtractionPrompt({ bandName, playerName, members, chapterName, recent, existing, manual }) {
    const band = cleanText(bandName, 40) || 'Take Fire';
    const player = cleanText(playerName, 40) || '玩家';
    const memberList = (members || []).filter(m => m && m.name).map(m => `- ${m.id}：${cleanText(m.name, 40)}`);
    const lines = (recent || []).map(r => `${cleanText(r.speaker, 40)}：${cleanText(r.text, 600)}`);
    const exist = (existing || []).map(m => `- [${m.id}] (${m.scope}${m.memberId ? ':' + m.memberId : ''}) ${m.text}`);
    const fixed = (manual || []).map(m => `- ${m.text}`);

    const system = [
      `你是文字角色扮演「${band}」的記錄員，負責把劇情裡值得長期記住的事整理成簡短的記憶。`,
      '只輸出 JSON，不要任何說明或 markdown。',
    ].join('\n');

    const prompt = [
      `玩家名稱：${player}`,
      chapterName ? `目前章節：${cleanText(chapterName, 60)}` : '',
      memberList.length ? `[團員 id 對照]\n${memberList.join('\n')}` : '',
      fixed.length ? `[玩家手寫的記憶（不可修改，也不要重複）]\n${fixed.join('\n')}` : '',
      exist.length ? `[既有的 AI 記憶（可更新）]\n${exist.join('\n')}` : '',
      `[最近對話]\n${lines.join('\n')}`,
      [
        '請找出最近對話中「之後的劇情還需要記得」的事：關係變化、約定、重要事件、團員對玩家的新感受、新得知的設定。',
        '日常寒暄、已經記過的事不要記。沒有值得記的就回傳空陣列。',
        '每條記憶 60 字以內，用第三人稱陳述事實，例如「KAZO 答應下次 Live 後陪玩家去看海」。',
        '如果某條既有 AI 記憶已經過時或需要補充，用 update 改寫它（給 id），不要另外新增一條重複的。',
        'scope 規則：只跟某位團員有關用 member 並填 memberId；只在這一章有意義用 chapter；其餘用 band。',
        '輸出格式：',
        '{"add":[{"scope":"band|member|chapter","memberId":"團員id或省略","text":"…","keywords":["…"]}],',
        ' "update":[{"id":"既有記憶id","text":"改寫後的內容"}]}',
      ].join('\n'),
    ].filter(Boolean).join('\n\n');

    return { system, prompt };
  }

  /** 模型常包 ```json 圍欄或前後多講一句，抓第一個 { 到最後一個 } */
  function parseExtraction(raw) {
    const s = String(raw || '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return { add: [], update: [] };
    let json;
    try { json = JSON.parse(s.slice(start, end + 1)); } catch (_) { return { add: [], update: [] }; }
    return {
      add: Array.isArray(json && json.add) ? json.add : [],
      update: Array.isArray(json && json.update) ? json.update : [],
    };
  }

  /**
   * 把 AI 整理的結果併進記憶庫。
   * - add：memberId 不在團員清單上就降為 band（不然那條記憶永遠不會被注入）；
   *   與既有任何一條完全相同的內容丟掉
   * - update：只能改 AI 產生、未釘選的記憶；手寫的一律不動
   * 回傳 { list, added, updated }；沒有任何變更時 list 是原 reference。
   */
  function applyExtraction(list, result, { memberIds = [], folderId = null, at = nowMs() } = {}) {
    const validMembers = new Set(memberIds);
    const existingTexts = new Set(list.map(m => normalizeForMatch(m.text)));
    let next = list;
    let added = 0;
    let updated = 0;

    for (const u of result.update || []) {
      const text = cleanText(u && u.text);
      if (!text) continue;
      const idx = next.findIndex(m => m.id === (u && u.id));
      if (idx < 0) continue;
      const target = next[idx];
      if (isProtected(target) || target.text === text) continue;
      if (next === list) next = list.slice();
      next[idx] = { ...target, text, updatedAt: at, keywords: u.keywords ? cleanKeywords(u.keywords) : target.keywords };
      existingTexts.add(normalizeForMatch(text));
      updated++;
    }

    for (const a of result.add || []) {
      if (!a || typeof a !== 'object') continue;
      let scope = SCOPES.includes(a.scope) ? a.scope : 'band';
      let memberId = scope === 'member' ? String(a.memberId || '') : null;
      if (scope === 'member' && !validMembers.has(memberId)) { scope = 'band'; memberId = null; }
      if (scope === 'chapter' && !folderId) scope = 'band';
      const mem = normalizeMemory({
        scope, memberId, folderId: scope === 'chapter' ? folderId : null,
        text: a.text, keywords: a.keywords, source: 'ai', createdAt: at, updatedAt: at,
      });
      if (!mem) continue;
      const key = normalizeForMatch(mem.text);
      if (existingTexts.has(key)) continue;
      existingTexts.add(key);
      if (next === list) next = list.slice();
      next.push(mem);
      added++;
    }

    return { list: added || updated ? pruneMemories(next) : list, added, updated };
  }

  /* ── 滾動摘要：最近對話視窗之外、較早的訊息濃縮成一段前情提要 ── */

  const ROLLING = { keep: 24, minChunk: 12, maxChunk: 60, maxChars: 1500 };

  /**
   * 決定這次要摘要哪一段。ids 是本章訊息 id（由舊到新），state = { text, lastId }。
   * - 最後 keep 則不摘（它們會原文進 prompt；keep 比 prompt 的 30 則小，留一點重疊）
   * - 還沒摘過的較舊訊息累積到 minChunk 則才做一次，一次最多 maxChunk 則
   * - lastId 找不到（被刪了或搬走了）就從頭重摘，reset: true 表示舊摘要作廢
   * 回傳 { start, end, reset } 或 null（不用做）
   */
  function planRollingChunk(ids, state, opts = ROLLING) {
    const olderEnd = ids.length - opts.keep;
    if (olderEnd <= 0) return null;
    let start = 0;
    let reset = false;
    if (state && state.lastId) {
      const i = ids.indexOf(state.lastId);
      if (i >= 0) start = i + 1; else reset = true;
    }
    if (olderEnd - start < opts.minChunk) return null;
    return { start, end: Math.min(olderEnd, start + opts.maxChunk), reset };
  }

  function buildRollingSummaryPrompt({ bandName, playerName, chapterName, previous, lines }) {
    const band = cleanText(bandName, 40) || 'Take Fire';
    const player = cleanText(playerName, 40) || '玩家';
    const system = `你是文字角色扮演「${band}」的記錄員，負責把較早的對話濃縮成前情提要。只輸出摘要本身，不要標題、不要說明。`;
    const prompt = [
      chapterName ? `章節：${cleanText(chapterName, 60)}` : '',
      previous ? `[目前的前情提要]\n${cleanText(previous, ROLLING.maxChars)}` : '',
      `[接下來的對話]\n${(lines || []).map(l => `${cleanText(l.speaker, 40)}：${cleanText(l.text, 600)}`).join('\n')}`,
      [
        previous ? '請把「接下來的對話」併進目前的前情提要，輸出更新後的完整版本。' : '請把這段對話寫成前情提要。',
        `用第三人稱、依時間順序，保留：發生了什麼、在哪裡、${player}與各團員的關係變化、約定與未解決的事。`,
        '寒暄與重複的描寫省略。全文 600 字以內。',
      ].join('\n'),
    ].filter(Boolean).join('\n\n');
    return { system, prompt };
  }

  /** 模型偶爾會包 ``` 或加「前情提要：」標題，剝掉 */
  function cleanSummaryText(raw, max = ROLLING.maxChars) {
    let s = String(raw || '').trim()
      .replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '')
      .replace(/^(前情提要|摘要|章節摘要)\s*[:：]\s*/, '')
      .trim();
    if (s.length > max) s = s.slice(0, max);
    return s;
  }

  /** AI 草擬章節摘要：玩家按了才做，結果填進輸入框讓玩家確認，不直接覆寫 */
  function buildChapterSummaryPrompt({ bandName, playerName, chapterName, current, rolling, lines, memories }) {
    const band = cleanText(bandName, 40) || 'Take Fire';
    const player = cleanText(playerName, 40) || '玩家';
    const system = `你是文字角色扮演「${band}」的編輯，負責寫章節摘要。只輸出摘要本身，不要標題、不要說明。`;
    const prompt = [
      `章節：${cleanText(chapterName, 60)}`,
      current ? `[玩家目前寫的摘要（保留其中的重點與用字）]\n${cleanText(current, 1500)}` : '',
      rolling ? `[本章較早的經過]\n${cleanText(rolling, ROLLING.maxChars)}` : '',
      (memories || []).length ? `[本章相關記憶]\n${memories.map(m => `- ${cleanText(m, 300)}`).join('\n')}` : '',
      (lines || []).length ? `[本章最近的對話]\n${lines.map(l => `${cleanText(l.speaker, 40)}：${cleanText(l.text, 400)}`).join('\n')}` : '',
      `請寫出這一章的摘要：發生了什麼、${player}與團員的關係與狀態走到哪裡、還沒解決的事。`
        + '之後其他章節的 AI 會把它當前情提要讀，所以要具體、不要文學修飾。400 字以內。',
    ].filter(Boolean).join('\n\n');
    return { system, prompt };
  }

  const api = {
    ROLLING, planRollingChunk, buildRollingSummaryPrompt, cleanSummaryText, buildChapterSummaryPrompt,
    SCOPES, MAX_MEMORIES, INJECT_LIMITS,
    normalizeMemory, normalizeMemories, isProtected, pruneMemories, touchMemories, editMemory,
    selectMemoriesForPrompt, buildExtractionPrompt, parseExtraction, applyExtraction,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TFMEM = api;
})(typeof window !== 'undefined' ? window : globalThis);
