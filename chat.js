'use strict';

/* ══════════════════════════════════════════════════════════
   Story Mode 對話框
   在中間欄底部輸入台詞或行動，AI 以 OpenAI 相容格式串流回覆。
   玩家與 AI 的訊息都存成一般的故事訊息（同一個 IDB store、同一個
   資料夾 msgIds），所以搜尋、編輯、刪除、匯出備份都照舊能用。
══════════════════════════════════════════════════════════ */

const CHAT_CFG_KEY = 'tf_game_ai_v1';

// 常見的 OpenAI 相容服務；網址只是預設值，設定裡都能改
const CHAT_PRESETS = [
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'openai',     label: 'OpenAI',     baseUrl: 'https://api.openai.com/v1' },
  { id: 'deepseek',   label: 'DeepSeek',   baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'gemini',     label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'ollama',     label: '本機 Ollama', baseUrl: 'http://localhost:11434/v1' },
  { id: 'custom',     label: '自訂',        baseUrl: '' },
];

const CHAT_DEFAULT_PROMPT = [
  '你是 Take Fire 樂團角色扮演遊戲的敘事者，同時扮演樂團成員與其他配角。',
  '- 用繁體中文寫作。對話直接寫出來，動作、神情與環境描寫用 *星號* 包起來。',
  '- 只描寫角色與環境，不替玩家決定言行或內心想法。',
  '- 依照下方的團員設定、章節記憶與最近的對話延續故事，保持人物個性與前後一致。',
  '- 每次回覆推進一小段場景，結尾留給玩家回應的空間。',
].join('\n');

const CHAT_DEFAULTS = {
  preset       : 'openrouter',
  baseUrl      : 'https://openrouter.ai/api/v1',
  apiKey       : '',
  model        : '',
  temperature  : 0.9,
  maxTokens    : 1200,
  historyChars : 12000,   // 送給 AI 的最近對話字數上限
  memoryChars  : 6000,    // 章節記憶字數上限
  systemPrompt : '',      // 空白代表用 CHAT_DEFAULT_PROMPT
  playerName   : '',      // 空白代表沿用故事裡的玩家名稱
};

function chatCfg() {
  try {
    const d = JSON.parse(lsGet(CHAT_CFG_KEY) || '{}');
    return { ...CHAT_DEFAULTS, ...(d && typeof d === 'object' ? d : {}) };
  } catch (_) {
    return { ...CHAT_DEFAULTS };
  }
}

function chatSaveCfg(cfg) {
  try { lsSet(CHAT_CFG_KEY, JSON.stringify(cfg)); }
  catch (e) { notifyStorageError(e); }
}

/* ── 名稱：故事裡第一個名字是角色（AI），其餘是玩家 ── */
function chatAiName() {
  return S.nameOrder[0] || 'Take Fire';
}

function chatPlayerName() {
  const custom = String(chatCfg().playerName || '').trim();
  if (custom && custom !== chatAiName()) return custom;
  return S.nameOrder[1] || '我';
}

function chatEnsureNames() {
  // 空的新遊戲：先登記 AI 的名字，讓它成為「角色」那一側
  if (S.nameOrder.length === 0) S.nameOrder.push(chatAiName());
  registerName(chatPlayerName());
}

function chatTsStr(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function chatNextSeq() {
  let max = -1;
  for (const m of S.allMessages) if (typeof m.seq === 'number' && m.seq > max) max = m.seq;
  return max + 1;
}

/* ── 寫入訊息 ── */
function chatNewMsg(name, lines) {
  const now = new Date();
  return {
    id      : uid(),
    type    : 'msg',
    ts      : now.getTime(),
    seq     : chatNextSeq(),
    tsStr   : chatTsStr(now),
    name,
    lines,
    folderId: null,
  };
}

// 掛進目前的檢視：有資料夾就加進 msgIds，否則算在未歸類
function chatAttach(msg) {
  const folder = S.view ? S.folders.find(f => f.id === S.view) : null;
  if (folder) folder.msgIds.push(msg.id);
  else adjustUnclassifiedCount(1);
  S.allMessages.push(msg);
  save();
  return folder ? folder.id : null;
}

function chatDetach(msg, folderId) {
  const folder = folderId ? S.folders.find(f => f.id === folderId) : null;
  if (folder) folder.msgIds = folder.msgIds.filter(id => id !== msg.id);
  else adjustUnclassifiedCount(-1);
  const i = S.allMessages.indexOf(msg);
  if (i >= 0) S.allMessages.splice(i, 1);
  const el = document.querySelector(`#message-list [data-id="${CSS.escape(msg.id)}"]`);
  if (el) el.remove();
  save();
}

async function chatPersist(msg) {
  msg.fp = msgFingerprint(msg);
  await idbPutMessages([msg]);
}

function chatNearBottom(list) {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 160;
}

async function chatAppendElement(msg) {
  // 等目前這次 renderMsgs 的分批渲染跑完，避免新訊息插在舊訊息中間
  try { await _renderDonePromise; } catch (_) {}
  const list = $('message-list');
  list.querySelectorAll(':scope > .empty-state').forEach(el => el.remove());
  const idx = S.allMessages.indexOf(msg);
  list.appendChild(buildMsgElement(msg, idx < 0 ? S.allMessages.length - 1 : idx, S.allMessages));
  list.scrollTop = list.scrollHeight;
}

function chatUpdateBubble(msg) {
  const row = document.querySelector(`#message-list [data-id="${CSS.escape(msg.id)}"]`);
  if (!row) return;
  const bubble = row.querySelector('.msg-bubble, .msg-system-text');
  if (bubble) bubble.innerHTML = renderLines(msg.lines.length ? msg.lines : ['…']);
  row.classList.toggle('chat-streaming', !!msg._streaming);
}

/* ── 組 prompt ── */
function chatMsgText(m) {
  return (m.lines || []).join('\n').trim();
}

function chatBandSection() {
  if (typeof SS === 'undefined' || !Array.isArray(SS.members) || !SS.members.length) return '';
  const rows = SS.members.map(m => {
    const facts = [m.height, m.mbti, m.zodiac].filter(Boolean).join('、');
    let line = `- ${m.name || '（未命名）'}${m.role ? `（${m.role}）` : ''}`;
    if (facts) line += `：${facts}`;
    if (m.bio) line += `。${String(m.bio).replace(/\s+/g, ' ').trim()}`;
    return line;
  });
  return '## 團員設定\n' + rows.join('\n');
}

function chatNoteLine(n) {
  const date = n.date ? `[${n.date}${n.endDate && n.endDate !== n.date ? `～${n.endDate}` : ''}] ` : '';
  const body = String(n.body || '').replace(/\s+/g, ' ').trim();
  return `- ${date}${n.title || '（無標題）'}${body ? `：${body}` : ''}`;
}

// 目前章節（含上層與子章節）的筆記全部帶入；其他章節的筆記只在
// 標題或章節名稱出現在最近對話裡時才帶入，類似關鍵字觸發的記憶。
function chatMemorySection(recentText, limit) {
  const out = [];
  let used = 0;
  const push = line => {
    if (used + line.length > limit) return false;
    out.push(line);
    used += line.length + 1;
    return true;
  };

  const current = S.view ? S.folders.find(f => f.id === S.view) : null;
  const chain = new Set();
  if (current) {
    chain.add(current.id);
    if (current.parentId) chain.add(current.parentId);
    S.folders.filter(f => f.parentId === current.id).forEach(f => chain.add(f.id));
  }

  const chainFolders = S.folders.filter(f => chain.has(f.id));
  const chainLines = chainFolders.flatMap(f => (f.notes || []).map(chatNoteLine));
  if (current || chainLines.length) {
    const head = current ? `## 目前章節：${current.name}` : '## 目前章節';
    push(head);
    chainLines.forEach(push);
  }

  const text = String(recentText || '');
  const related = [];
  for (const f of S.folders) {
    if (chain.has(f.id)) continue;
    const folderHit = f.name && f.name.length >= 2 && text.includes(f.name);
    for (const n of f.notes || []) {
      const title = String(n.title || '').trim();
      if (folderHit || (title.length >= 2 && text.includes(title))) related.push(chatNoteLine(n));
    }
  }
  if (related.length && push('## 相關回憶')) related.forEach(push);

  return out.join('\n');
}

function chatHistory(limit, excludeId) {
  const picked = [];
  let used = 0;
  for (let i = S.allMessages.length - 1; i >= 0; i--) {
    const m = S.allMessages[i];
    if (!m || m.type !== 'msg' || m.id === excludeId) continue;
    const text = chatMsgText(m);
    if (!text) continue;
    if (used + text.length > limit && picked.length) break;
    picked.push({ role: roleOf(m.name) === 'player' ? 'user' : 'assistant', content: text });
    used += text.length;
  }
  picked.reverse();
  // 合併連續同一方的訊息，有些服務要求 user / assistant 交替
  const merged = [];
  for (const p of picked) {
    const last = merged[merged.length - 1];
    if (last && last.role === p.role) last.content += '\n\n' + p.content;
    else merged.push({ ...p });
  }
  return merged;
}

function chatBuildMessages(cfg, excludeId) {
  const history = chatHistory(cfg.historyChars, excludeId);
  const recentText = history.slice(-6).map(h => h.content).join('\n');
  const sys = [String(cfg.systemPrompt || '').trim() || CHAT_DEFAULT_PROMPT];
  const band = chatBandSection();
  if (band) sys.push(band);
  const mem = chatMemorySection(recentText, cfg.memoryChars);
  if (mem) sys.push(mem);
  sys.push(`玩家的名字是「${chatPlayerName()}」。`);
  return [{ role: 'system', content: sys.join('\n\n') }, ...history];
}

/* ── 呼叫 AI（串流） ── */
async function chatStream(cfg, messages, signal, onDelta) {
  const base = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('還沒設定 AI 服務網址，請按對話框左邊的齒輪設定。');
  if (!String(cfg.model || '').trim()) throw new Error('還沒設定模型名稱，請按對話框左邊的齒輪設定。');

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  if (base.includes('openrouter.ai')) headers['X-Title'] = 'Take Fire';

  const body = {
    model      : cfg.model.trim(),
    messages,
    stream     : true,
    temperature: Number(cfg.temperature) || 0,
    max_tokens : Math.max(1, parseInt(cfg.maxTokens, 10) || CHAT_DEFAULTS.maxTokens),
  };

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers, body: JSON.stringify(body), signal,
  });
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = j?.error?.message || j?.message || JSON.stringify(j).slice(0, 300);
    } catch (_) {
      try { detail = (await res.text()).slice(0, 300); } catch (__) {}
    }
    throw new Error(`AI 服務回應 ${res.status}${detail ? `：${detail}` : ''}`);
  }

  // 有些服務忽略 stream 參數，直接回一整包 JSON
  const ctype = res.headers.get('content-type') || '';
  if (!res.body || ctype.includes('application/json')) {
    const j = await res.json();
    const text = j?.choices?.[0]?.message?.content || '';
    if (text) onDelta(text);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let j;
      try { j = JSON.parse(data); } catch (_) { continue; }
      if (j.error) throw new Error(j.error.message || 'AI 服務回傳錯誤');
      const delta = j?.choices?.[0]?.delta?.content;
      if (delta) onDelta(delta);
    }
  }
}

/* ── 送出流程 ── */
const CHAT = { busy: false, abort: null };

function chatSetStatus(text, isError) {
  const el = $('chat-status');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}

function chatSetBusy(busy) {
  CHAT.busy = busy;
  $('chat-send-btn').hidden = busy;
  $('chat-stop-btn').hidden = !busy;
  $('chat-composer').classList.toggle('busy', busy);
}

function chatLinesFromText(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

async function chatSend(text) {
  if (CHAT.busy) return;
  const cfg = chatCfg();
  const trimmed = String(text || '').trim();

  if (trimmed) {
    chatEnsureNames();
    const playerMsg = chatNewMsg(chatPlayerName(), chatLinesFromText(trimmed));
    try {
      await chatPersist(playerMsg);
    } catch (e) {
      notifyStorageError(e);
      chatSetStatus('訊息沒有存進來，請再試一次。', true);
      return;
    }
    chatAttach(playerMsg);
    await chatAppendElement(playerMsg);
  }
  await chatReply(cfg);
}

async function chatReply(cfg) {
  const messages = chatBuildMessages(cfg);
  if (messages.length < 2) {
    chatSetStatus('先寫點什麼，AI 才知道要接哪裡。', true);
    return;
  }

  chatEnsureNames();
  const aiMsg = chatNewMsg(chatAiName(), []);
  aiMsg._streaming = true;
  const folderId = chatAttach(aiMsg);
  await chatAppendElement(aiMsg);
  chatUpdateBubble(aiMsg);

  const ctrl = new AbortController();
  CHAT.abort = ctrl;
  chatSetBusy(true);
  chatSetStatus('AI 回覆中…');

  let full = '';
  let pending = false;
  const list = $('message-list');
  const flush = () => {
    pending = false;
    const stick = chatNearBottom(list);
    aiMsg.lines = chatLinesFromText(full);
    chatUpdateBubble(aiMsg);
    if (stick) list.scrollTop = list.scrollHeight;
  };

  let error = null;
  try {
    await chatStream(cfg, messages, ctrl.signal, delta => {
      full += delta;
      if (!pending) { pending = true; requestAnimationFrame(flush); }
    });
  } catch (e) {
    if (e?.name !== 'AbortError') error = e;
  }

  CHAT.abort = null;
  delete aiMsg._streaming;
  aiMsg.lines = chatLinesFromText(full);

  if (!aiMsg.lines.length) {
    chatDetach(aiMsg, folderId);
  } else {
    chatUpdateBubble(aiMsg);
    try { await chatPersist(aiMsg); }
    catch (e) { notifyStorageError(e); error = error || e; }
  }

  chatSetBusy(false);
  if (error) {
    const hint = error instanceof TypeError
      ? '連不上 AI 服務。請確認網址正確、網路正常；本機 Ollama 需要允許瀏覽器連線。'
      : String(error.message || error);
    chatSetStatus(hint, true);
  } else {
    chatSetStatus('');
  }
}

/* ── 設定視窗 ── */
function chatSettingsHtml(cfg) {
  const opts = CHAT_PRESETS.map(p =>
    `<option value="${escAttr(p.id)}"${p.id === cfg.preset ? ' selected' : ''}>${esc(p.label)}</option>`).join('');
  return `
    <div class="chat-cfg">
      <label class="chat-cfg-row"><span>AI 服務</span>
        <select data-k="preset">${opts}</select></label>
      <label class="chat-cfg-row"><span>服務網址</span>
        <input data-k="baseUrl" type="url" value="${escAttr(cfg.baseUrl)}" placeholder="https://…/v1"></label>
      <label class="chat-cfg-row"><span>API 金鑰</span>
        <input data-k="apiKey" type="password" value="${escAttr(cfg.apiKey)}" placeholder="本機 Ollama 可留空" autocomplete="off"></label>
      <label class="chat-cfg-row"><span>模型名稱</span>
        <input data-k="model" type="text" value="${escAttr(cfg.model)}" placeholder="服務商列出的模型 ID"></label>
      <div class="chat-cfg-grid">
        <label class="chat-cfg-row"><span>溫度</span>
          <input data-k="temperature" type="number" min="0" max="2" step="0.1" value="${escAttr(cfg.temperature)}"></label>
        <label class="chat-cfg-row"><span>回覆長度上限</span>
          <input data-k="maxTokens" type="number" min="64" step="64" value="${escAttr(cfg.maxTokens)}"></label>
        <label class="chat-cfg-row"><span>帶入對話字數</span>
          <input data-k="historyChars" type="number" min="1000" step="1000" value="${escAttr(cfg.historyChars)}"></label>
        <label class="chat-cfg-row"><span>帶入記憶字數</span>
          <input data-k="memoryChars" type="number" min="0" step="500" value="${escAttr(cfg.memoryChars)}"></label>
      </div>
      <label class="chat-cfg-row"><span>我的名字</span>
        <input data-k="playerName" type="text" value="${escAttr(cfg.playerName)}" placeholder="${escAttr(S.nameOrder[1] || '沿用故事裡的玩家名稱')}"></label>
      <label class="chat-cfg-row"><span>遊戲規則（給 AI 的指示）</span>
        <textarea data-k="systemPrompt" rows="6" placeholder="${escAttr(CHAT_DEFAULT_PROMPT)}">${esc(cfg.systemPrompt)}</textarea></label>
      <p class="chat-cfg-hint">金鑰只存在這個瀏覽器，不會放進備份檔。團員設定取自 About 頁，章節記憶取自左欄資料夾的事件筆記。</p>
    </div>`;
}

function chatOpenSettings() {
  const cfg = chatCfg();
  showModal({
    title: 'AI 設定',
    wide: true,
    customHtml: chatSettingsHtml(cfg),
    confirmText: t('modal.save'),
    onOpen: body => {
      const preset = body.querySelector('[data-k="preset"]');
      const url = body.querySelector('[data-k="baseUrl"]');
      // 彈窗在 Enter 時會直接確認；遊戲規則欄要能換行，所以把 Enter 留在欄位裡
      body.querySelector('[data-k="systemPrompt"]')
        .addEventListener('keydown', e => { if (e.key === 'Enter') e.stopPropagation(); });
      preset.addEventListener('change', () => {
        const p = CHAT_PRESETS.find(x => x.id === preset.value);
        if (p && p.baseUrl) url.value = p.baseUrl;
      });
    },
    valueResolver: body => {
      const out = { ...cfg };
      body.querySelectorAll('[data-k]').forEach(el => { out[el.dataset.k] = el.value; });
      ['temperature', 'maxTokens', 'historyChars', 'memoryChars'].forEach(k => {
        const n = Number(out[k]);
        out[k] = Number.isFinite(n) ? n : CHAT_DEFAULTS[k];
      });
      out.baseUrl = String(out.baseUrl || '').trim();
      out.apiKey = String(out.apiKey || '').trim();
      out.model = String(out.model || '').trim();
      out.playerName = String(out.playerName || '').trim();
      return out;
    },
    onConfirm: val => {
      chatSaveCfg(val);
      chatSetStatus(val.model ? '' : '記得填模型名稱，AI 才能回覆。', !val.model);
    },
  });
}

/* ── 初始化 ── */
function chatAutoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
}

function initChatComposer() {
  const form = $('chat-composer');
  const input = $('chat-input');
  if (!form || !input) return;

  const touch = window.matchMedia && window.matchMedia('(hover: none)').matches;
  if (touch) input.placeholder = '輸入你的行動或台詞…';

  const submit = () => {
    if (CHAT.busy) return;
    const text = input.value;
    if (!text.trim()) {
      // 空白送出 = 讓 AI 接著往下寫
      chatSend('');
      return;
    }
    input.value = '';
    chatAutoGrow(input);
    chatSend(text);
  };

  form.addEventListener('submit', e => { e.preventDefault(); submit(); });
  input.addEventListener('input', () => chatAutoGrow(input));
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (touch || e.shiftKey) return;   // 手機的 Enter 是換行，用按鈕送出
    e.preventDefault();
    submit();
  });
  $('chat-stop-btn').addEventListener('click', () => { if (CHAT.abort) CHAT.abort.abort(); });
  $('chat-settings-btn').addEventListener('click', chatOpenSettings);

  // 捲動鍵與選取操作列要讓到對話框上方
  const mid = $('col-mid');
  const wrap = $('chat-composer-wrap');
  if (mid && wrap && 'ResizeObserver' in window) {
    new ResizeObserver(() => mid.style.setProperty('--composer-h', wrap.offsetHeight + 'px')).observe(wrap);
  }

  if (!chatCfg().model) chatSetStatus('第一次使用：按左邊的齒輪設定 AI 服務與模型。');
}

initChatComposer();
