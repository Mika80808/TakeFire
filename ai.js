'use strict';
/* ══════════════════════════════════════════════════════════
   AI 供應商層（純函數）
   ----------------------------------------------------------
   從 NewWorld 的 src/utils/aiProviders.ts 移植成不需打包的 JS。
   差異：
   - 三家都走 fetch（Gemini 不再用官方 SDK，這個專案沒有打包工具）
   - 目前只收雲端服務，本機端點（Ollama / LM Studio）之後再加
   - 多了 buildRoleplayPrompt：把團員設定、章節摘要、最近對話組成 prompt

   這個檔案不碰 DOM、不讀 localStorage，所以 tests/ 可以直接在 Node 底下測。
   瀏覽器端以全域 TFAI 取用；Node 端走 module.exports。
══════════════════════════════════════════════════════════ */
(function (root) {

  const GEMINI_DEFAULT_MODEL = 'gemini-3-flash-preview';

  // 型號清單只是捷徑，設定畫面一律允許自由輸入（各家改版比部署快）
  const PROVIDERS = [
    {
      id: 'gemini',
      label: 'Google Gemini',
      hint: '免費額度最寬鬆，建議先用這家',
      editableBaseUrl: false,
      defaultBaseUrl: 'https://generativelanguage.googleapis.com',
      defaultModel: GEMINI_DEFAULT_MODEL,
      keyUrl: 'https://aistudio.google.com/app/apikey',
      keyPlaceholder: '貼上 Gemini API Key',
      presets: [{
        label: 'Google', baseUrl: 'https://generativelanguage.googleapis.com',
        models: [
          { value: 'gemini-3.1-pro-preview',        label: 'Gemini 3.1 Pro Preview（最強推理）' },
          { value: 'gemini-3-flash-preview',        label: 'Gemini 3 Flash Preview（快速／均衡・預設）' },
          { value: 'gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash Lite Preview（最省費）' },
          { value: 'gemma-4-31b-it',                label: 'Gemma 4 31B（開源模型）' },
        ],
      }],
    },
    {
      id: 'openai',
      label: 'OpenAI 相容',
      hint: 'OpenAI／OpenRouter／DeepSeek 都走這條，只差端點',
      editableBaseUrl: true,
      defaultBaseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-5',
      keyUrl: 'https://platform.openai.com/api-keys',
      keyPlaceholder: '貼上 API Key',
      presets: [
        {
          label: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
          models: [
            { value: 'gpt-5.1',    label: 'GPT-5.1（最強）' },
            { value: 'gpt-5',      label: 'GPT-5' },
            { value: 'gpt-5-mini', label: 'GPT-5 mini（省費）' },
            { value: 'gpt-4.1',    label: 'GPT-4.1' },
          ],
        },
        {
          label: 'OpenRouter（一把 Key 通吃各家）', baseUrl: 'https://openrouter.ai/api/v1',
          models: [
            { value: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5（敘事細膩）' },
            { value: 'deepseek/deepseek-chat',      label: 'DeepSeek Chat（便宜中文好）' },
            { value: 'x-ai/grok-4',                 label: 'Grok 4' },
          ],
        },
        {
          label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1',
          models: [
            { value: 'deepseek-chat',     label: 'DeepSeek Chat' },
            { value: 'deepseek-reasoner', label: 'DeepSeek Reasoner（推理）' },
          ],
        },
      ],
    },
    {
      id: 'anthropic',
      label: 'Anthropic Claude',
      hint: '原生 API，敘事風格與 Gemini 差異最大',
      editableBaseUrl: true,
      defaultBaseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-5',
      keyUrl: 'https://console.anthropic.com/settings/keys',
      keyPlaceholder: '貼上 Anthropic API Key（sk-ant-...）',
      presets: [{
        label: 'Anthropic', baseUrl: 'https://api.anthropic.com',
        models: [
          { value: 'claude-opus-5',    label: 'Claude Opus 5（最強）' },
          { value: 'claude-sonnet-5',  label: 'Claude Sonnet 5（均衡）' },
          { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5（快速省費）' },
        ],
      }],
    },
  ];

  const DEFAULT_MAX_TOKENS = 2048;
  const DEFAULT_MEMORY_EVERY = 6;

  function providerMeta(id) {
    return PROVIDERS.find(p => p.id === id) || PROVIDERS[0];
  }

  function normalizeBaseUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function modelsForEndpoint(provider, baseUrl) {
    const meta = providerMeta(provider);
    const n = normalizeBaseUrl(baseUrl);
    const hit = meta.presets.find(p => normalizeBaseUrl(p.baseUrl) === n);
    return (hit || meta.presets[0]).models;
  }

  /** 預設設定。⚠️ 換供應商一律走 switchProvider，只改 provider 會留著上一家的型號 */
  function defaultConfig() {
    const meta = providerMeta('gemini');
    return {
      provider: meta.id,
      apiKey: '',
      model: meta.defaultModel,
      baseUrl: meta.defaultBaseUrl,
      maxTokens: DEFAULT_MAX_TOKENS,
      extraPrompt: '',
      memoryEvery: DEFAULT_MEMORY_EVERY,   // 每幾回合自動整理一次記憶，0 = 只手動
      temperature: null,                   // null = 用供應商預設
      keys: {},   // 各供應商各記一把 Key，切回來不必重貼
    };
  }

  /** 讀回來的設定可能缺欄位或被改壞，一律補齊；不在這裡改寫型號（NewWorld 踩過的坑） */
  function normalizeConfig(raw) {
    const base = defaultConfig();
    if (!raw || typeof raw !== 'object') return base;
    const meta = PROVIDERS.find(p => p.id === raw.provider) ? providerMeta(raw.provider) : providerMeta(base.provider);
    const maxTokens = Number(raw.maxTokens);
    return {
      provider: meta.id,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : meta.defaultModel,
      baseUrl: meta.editableBaseUrl && typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? normalizeBaseUrl(raw.baseUrl) : meta.defaultBaseUrl,
      maxTokens: Number.isFinite(maxTokens) && maxTokens >= 256 ? Math.min(Math.round(maxTokens), 32000) : DEFAULT_MAX_TOKENS,
      extraPrompt: typeof raw.extraPrompt === 'string' ? raw.extraPrompt : '',
      memoryEvery: normalizeMemoryEvery(raw.memoryEvery),
      temperature: normalizeTemperature(raw.temperature),
      keys: normalizeKeys(raw.keys),
    };
  }

  /** 空白或壞值 = 不送（用供應商預設）。0～2 是各家共同的範圍 */
  function normalizeTemperature(v) {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), 2) : null;
  }

  /**
   * 實際要送出的溫度；null 表示這次不帶 temperature 欄位。
   * - GPT-5／o 系列只接受預設值，帶了任何 temperature 都回 400
   * - Anthropic 上限是 1
   */
  function temperatureFor(provider, model, t) {
    if (t === null || t === undefined) return null;
    if (provider === 'openai' && /^(gpt-5|o[134])/.test(String(model).trim())) return null;
    if (provider === 'anthropic') return Math.min(t, 1);
    return t;
  }

  function normalizeMemoryEvery(v) {
    if (v === undefined || v === null || v === '') return DEFAULT_MEMORY_EVERY;
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 50) : DEFAULT_MEMORY_EVERY;
  }

  function normalizeKeys(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    PROVIDERS.forEach(p => { if (typeof raw[p.id] === 'string' && raw[p.id].trim()) out[p.id] = raw[p.id].trim(); });
    return out;
  }

  /**
   * 換供應商的唯一入口：型號與端點一起換（只改 provider 會帶著上一家的型號送出，回一個看不懂的 400）。
   * Key 也跟著換成那一家記住的——拿 Gemini 的 Key 打 OpenAI 只會 401，而畫面上看起來一切正常。
   */
  function switchProvider(cfg, id) {
    const meta = providerMeta(id);
    const keys = { ...(cfg.keys || {}) };
    if (cfg.apiKey && cfg.apiKey.trim()) keys[cfg.provider] = cfg.apiKey.trim();
    return {
      ...cfg, keys,
      provider: meta.id, model: meta.defaultModel, baseUrl: meta.defaultBaseUrl,
      apiKey: keys[meta.id] || '',
    };
  }

  /** GPT-5／o 系列改用 max_completion_tokens，舊欄位直接回 400；其他相容服務仍只認 max_tokens */
  function openAITokenField(model) {
    return /^(gpt-5|o[134])/.test(String(model).trim()) ? 'max_completion_tokens' : 'max_tokens';
  }

  /**
   * 組出一次請求。system 與 prompt 分開傳：各家都有獨立的 system 欄位，
   * 團員設定放那裡比混在使用者訊息裡更不容易被模型當成對話內容。
   */
  function buildChatRequest(o) {
    const meta = providerMeta(o.provider);
    const base = normalizeBaseUrl(o.baseUrl) || meta.defaultBaseUrl;
    const key = String(o.apiKey || '').trim();
    const model = String(o.model || '').trim() || meta.defaultModel;
    const maxTokens = o.maxTokens || DEFAULT_MAX_TOKENS;
    const system = String(o.system || '');
    const temp = temperatureFor(meta.id, model, normalizeTemperature(o.temperature));

    if (meta.id === 'gemini') {
      const action = o.stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
      // Gemma 不支援 systemInstruction（回 400「Developer instruction is not enabled」），併進使用者訊息
      const noSystem = /^gemma/i.test(model);
      const userText = noSystem && system ? `${system}\n\n---\n\n${o.prompt}` : o.prompt;
      return {
        url: `${meta.defaultBaseUrl}/v1beta/models/${encodeURIComponent(model)}:${action}`,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: {
          ...(system && !noSystem ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { maxOutputTokens: maxTokens, ...(temp !== null ? { temperature: temp } : {}) },
        },
      };
    }

    if (meta.id === 'anthropic') {
      return {
        url: `${base}/v1/messages`,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          // 瀏覽器直連必帶，這個網站沒有後端
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: {
          model,
          max_tokens: maxTokens,
          ...(temp !== null ? { temperature: temp } : {}),
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content: o.prompt }],
          ...(o.stream ? { stream: true } : {}),
        },
      };
    }

    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: o.prompt });
    return {
      url: `${base}/chat/completions`,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: {
        model,
        messages,
        [openAITokenField(model)]: maxTokens,
        ...(temp !== null ? { temperature: temp } : {}),
        ...(o.stream ? { stream: true } : {}),
      },
    };
  }

  /** Gemini 的 thinking 型號會回傳 thought: true 的段落，那是內部推理，不顯示 */
  function geminiText(json) {
    const parts = json && json.candidates && json.candidates[0] && json.candidates[0].content
      && json.candidates[0].content.parts;
    if (!Array.isArray(parts)) return '';
    return parts.filter(p => p && !p.thought && typeof p.text === 'string').map(p => p.text).join('');
  }

  function extractText(provider, json) {
    if (!json || typeof json !== 'object') return '';
    if (provider === 'gemini') return geminiText(json);
    if (provider === 'anthropic') {
      const blocks = Array.isArray(json.content) ? json.content : [];
      return blocks.filter(b => b && b.type === 'text').map(b => b.text || '').join('');
    }
    const c = json.choices && json.choices[0] && json.choices[0].message;
    return (c && c.content) || '';
  }

  function extractStreamDelta(provider, data) {
    const trimmed = String(data || '').trim();
    if (!trimmed || trimmed === '[DONE]') return '';
    let json;
    try { json = JSON.parse(trimmed); } catch (_) { return ''; }
    if (provider === 'gemini') return geminiText(json);
    if (provider === 'anthropic') {
      return json && json.type === 'content_block_delta' && json.delta && json.delta.type === 'text_delta'
        ? (json.delta.text || '') : '';
    }
    const d = json && json.choices && json.choices[0] && json.choices[0].delta;
    return (d && d.content) || '';
  }

  /**
   * 從 SSE 緩衝區切出完整事件。
   * ⚠️ 必須留下未完成的尾段：分塊邊界會切在半行 JSON 上，直接 split 會把那段文字靜默丟掉。
   */
  function splitSSEEvents(buffer) {
    const parts = String(buffer).split(/\r?\n\r?\n/);
    const rest = parts.pop() || '';
    return { events: parts.filter(p => p.trim()), rest };
  }

  function dataLinesOf(event) {
    return String(event).split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5));
  }

  /** 供應商的錯誤常包好幾層 JSON，最多剝三層（外部字串，不設上限的話畸形輸入可以一直繞） */
  function unwrapProviderError(raw) {
    let text = String(raw || '').trim();
    let code;
    for (let depth = 0; depth < 3; depth++) {
      let parsed;
      try { parsed = JSON.parse(text); } catch (_) { break; }
      const node = parsed && typeof parsed === 'object' && 'error' in parsed ? parsed.error : parsed;
      if (!node || typeof node !== 'object') break;
      if (typeof node.code === 'number') code = node.code;
      if (typeof node.message !== 'string' || !node.message.trim()) break;
      text = node.message.trim();
    }
    return { code, text };
  }

  /** 失敗時講得出「下一步該檢查什麼」，不要只丟一句請檢查網路 */
  function describeAIError(error) {
    if (error && error.name === 'AbortError') return '已停止';
    if (!error || typeof error.message !== 'string') return '未知錯誤';
    const message = error.message;
    if (message === 'NO_API_KEY') return '還沒有設定 API Key，請點對話框左邊的齒輪填入';
    if (message === 'REQUEST_TIMEOUT') return '請求超時，稍後再試或換一個比較快的型號';
    if (message === 'EMPTY_REPLY') return 'AI 沒有回傳任何文字，可能被內容過濾擋下，或輸出上限設太低';

    const httpPrefix = (message.match(/^HTTP (\d{3})/) || [])[1];
    const body = httpPrefix ? message.replace(/^HTTP \d{3}\s*/, '') : message;
    const unwrapped = unwrapProviderError(body);
    const status = httpPrefix || (unwrapped.code != null ? String(unwrapped.code) : undefined);
    const detail = unwrapped.text.trim();
    const withDetail = text => (detail ? `${text}（${detail}）` : text);

    switch (status) {
      case '400': return withDetail('請求被拒絕，多半是型號名稱打錯或 API Key 格式不對');
      case '401': return withDetail('API Key 無效');
      case '402': return withDetail('帳戶額度用完了，要去供應商後台儲值，或改用其他供應商');
      case '403': return withDetail('這把 Key 沒有權限，或該地區／來源被擋');
      case '404': return withDetail('型號或端點不存在，型號可能已下架，換一個再試');
      case '413': return withDetail('送出的內容太長');
      case '429': return withDetail('請求太頻繁，或免費額度的速率上限到了');
      case '500': case '502': case '503': case '504':
        return withDetail('供應商那端出錯，稍後再試');
    }
    if (status) return withDetail(`HTTP ${status}`);
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      return '連不上端點。可能是網路斷了、端點網址錯了，或該服務不允許從瀏覽器直接呼叫（CORS）';
    }
    return detail || message;
  }

  /** `HTTP 429 ...` 的形式是刻意的：\b 才比對得到（寫成 HTTP_429 的話 _ 兩側沒有詞邊界） */
  function isRetryable(error) {
    if (!error || error.name === 'AbortError') return false;
    const m = String(error.message || '');
    return m === 'REQUEST_TIMEOUT' || /^HTTP (429|500|502|503|504)\b/.test(m);
  }

  /* ── Prompt 組裝 ─────────────────────────────────────── */

  const PROMPT_LIMITS = {
    recentCount: 30,        // 最近幾則對話
    recentChars: 12000,     // 最近對話的總字數上限（超過從最舊的開始丟）
    messageChars: 800,      // 單則對話上限
    summaryChars: 1200,     // 目前章節摘要上限
    otherSummaryChars: 300, // 其他章節摘要各自上限
    otherChapters: 12,      // 其他章節最多幾章
    notes: 12,              // 本章事件最多幾則
  };

  function clip(text, max) {
    const s = String(text == null ? '' : text).trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function memberLine(m) {
    const name = clip(m && m.name, 40);
    if (!name) return '';
    const facts = [m.role, m.height, m.mbti, m.zodiac].map(v => clip(v, 40)).filter(Boolean);
    const bio = clip(m.bio, 400);
    return `- ${name}${facts.length ? `（${facts.join('／')}）` : ''}${bio ? `：${bio}` : ''}`;
  }

  /** 空區塊整段省略，不放「（無）」佔位：白燒 token，模型還得讀完標題才知道沒東西 */
  function section(title, lines) {
    const body = lines.filter(Boolean);
    return body.length ? `[${title}]\n${body.join('\n')}` : '';
  }

  /**
   * 組出角色扮演用的 system 與 prompt。
   *
   * ctx = {
   *   bandName, playerName,
   *   members: [{ name, role, height, mbti, zodiac, bio }],
   *   chapter: { name, summary, parentName?, parentSummary?, notes: [{ date, title, body }] } | null,
   *   otherChapters: [{ name, summary }],
   *   memories: [{ label, text }],   // 已由 memory.js 挑好、排好
   *   rollingSummary,                // 本章較早對話的滾動摘要
   *   recent: [{ speaker, text }],   // 由舊到新
   *   userInput, extraPrompt,
   * }
   */
  function buildRoleplayPrompt(ctx) {
    const c = ctx || {};
    const band = clip(c.bandName, 40) || 'Take Fire';
    const player = clip(c.playerName, 40) || '玩家';

    const system = [
      `你正在與${player}進行一場以樂團「${band}」為主角的文字角色扮演。`,
      `你負責演出${band}的團員們與旁白，${player}由使用者本人扮演。`,
      '規則：',
      `- 絕對不要替${player}說話、決定${player}的行動或想法，只寫團員的反應與周遭描寫。`,
      '- 團員的說話方式、性格、關係都要符合下方設定；沒寫到的細節可以合理補充，但不要和既有劇情矛盾。',
      '- 延續最近對話的情境、地點與時間，不要突然換場或重新開始。',
      '- 使用繁體中文。對白用「」，動作與場景描寫寫成一般敘述。',
      '- 一次回覆寫一段自然長度的劇情，最後停在等待使用者回應的地方。',
      section('團員設定', (c.members || []).map(memberLine)),
      c.extraPrompt && c.extraPrompt.trim() ? `[額外指示]\n${clip(c.extraPrompt, 3000)}` : '',
    ].filter(Boolean).join('\n\n');

    const ch = c.chapter;
    const chapterLines = [];
    if (ch) {
      if (ch.parentName) {
        chapterLines.push(`所屬大章：${clip(ch.parentName, 60)}`);
        if (ch.parentSummary) chapterLines.push(`大章摘要：${clip(ch.parentSummary, PROMPT_LIMITS.otherSummaryChars * 2)}`);
      }
      chapterLines.push(`章節名稱：${clip(ch.name, 60)}`);
      if (ch.summary) chapterLines.push(`章節摘要：${clip(ch.summary, PROMPT_LIMITS.summaryChars)}`);
    }
    const notes = ch && Array.isArray(ch.notes) ? ch.notes.slice(0, PROMPT_LIMITS.notes) : [];
    const others = (c.otherChapters || [])
      .filter(o => o && clip(o.summary, 1))
      .slice(-PROMPT_LIMITS.otherChapters)
      .map(o => `- ${clip(o.name, 60)}：${clip(o.summary, PROMPT_LIMITS.otherSummaryChars)}`);

    // 最近對話：先取最後 N 則，再從最舊的開始丟到總字數以內
    let recent = (c.recent || []).slice(-PROMPT_LIMITS.recentCount)
      .map(r => `${clip(r.speaker, 40) || '？'}：${clip(r.text, PROMPT_LIMITS.messageChars)}`)
      .filter(line => line.length > 2);
    let total = recent.reduce((n, l) => n + l.length + 1, 0);
    while (recent.length > 1 && total > PROMPT_LIMITS.recentChars) {
      total -= recent[0].length + 1;
      recent = recent.slice(1);
    }

    const prompt = [
      section('其他章節摘要（過去發生的事）', others),
      section('目前章節', chapterLines),
      section('本章事件', notes.map(n => {
        const title = clip(n && n.title, 80);
        const body = clip(n && n.body, 200);
        const date = clip(n && n.date, 20);
        return title || body ? `- ${date ? date + ' ' : ''}${title}${body ? `：${body}` : ''}` : '';
      })),
      c.rollingSummary && clip(c.rollingSummary, 1)
        ? `[本章較早的經過（摘要，最近的對話在後面）]\n${clip(c.rollingSummary, 1500)}` : '',
      section('記憶（之前發生過、要延續的事；不代表這些人此刻在場）',
        (c.memories || []).map(m => m && clip(m.text, 400) ? `- ${clip(m.label, 20) || '樂團'}：${clip(m.text, 400)}` : '')),
      section('最近對話（由舊到新）', recent),
      `[${player}的新輸入]\n${clip(c.userInput, 4000)}`,
      `請接著以${band}團員的身分回覆。只輸出劇情本身，不要加任何前言、說明或標題。`,
    ].filter(Boolean).join('\n\n');

    return { system, prompt };
  }

  const api = {
    GEMINI_DEFAULT_MODEL, PROVIDERS, DEFAULT_MAX_TOKENS, DEFAULT_MEMORY_EVERY, PROMPT_LIMITS,
    providerMeta, normalizeBaseUrl, modelsForEndpoint,
    defaultConfig, normalizeConfig, switchProvider, openAITokenField, temperatureFor,
    buildChatRequest, extractText, extractStreamDelta, splitSSEEvents, dataLinesOf,
    unwrapProviderError, describeAIError, isRetryable, buildRoleplayPrompt,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TFAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
