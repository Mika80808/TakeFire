'use strict';
/* ══════════════════════════════════════════════════════════
   Story Mode 對話框
   ----------------------------------------------------------
   玩家在中間欄下方輸入，AI 以團員身分回覆，兩邊都存成一般訊息
   （與匯入的 .txt 訊息同一種格式、同一個 IndexedDB store），
   所以搜尋、編輯、刪除、拖進資料夾、匯出備份全部照舊能用。

   AI 讀到的內容由 ai.js 的 buildRoleplayPrompt 組裝：
   團員設定（Official Site → About 的 SS.members）＋ 章節摘要（folder.summary）
   ＋ 本章事件（folder.notes）＋ 目前畫面上最近的對話。

   依賴 core.js / story.js / site.js 的全域（S、SS、$、t、showModal…），
   必須排在它們之後載入。
══════════════════════════════════════════════════════════ */

/* ── 文案 ── */
Object.assign(I18N['zh-TW'], {
  'chat.placeholder': '輸入你的行動或對白…',
  'chat.send': '送出',
  'chat.stop': '停止',
  'chat.settings': 'AI 設定',
  'chat.retry': '重試',
  'chat.thinking': '團員思考中…',
  'chat.failed': '回覆失敗：%s',
  'chat.stopped': '已停止，保留目前寫到的部分',
  'chat.summaryTip': '章節摘要',
  'chat.summaryMenu': '章節摘要…',
  'chat.summaryTitle': '「%s」的章節摘要',
  'chat.summaryDesc': 'AI 回覆時會參考這段摘要。寫下這一章發生了什麼、目前的關係與狀態；其他章節的摘要也會當成前情提要一起送出。',
  'chat.summarySaved': '章節摘要已儲存',
  'chat.summaryDraft': 'AI 草擬',
  'chat.summaryDrafting': '草擬中…',
  'chat.summaryDraftHint': 'AI 會參考你目前寫的內容、本章較早的經過、記憶和最近的對話，結果只填進下方欄位，按儲存才算數。',
  'chat.summaryDraftFailed': '草擬失敗：%s',
  'chat.busy': '上一則還在回覆中',
  'chat.regen': '重新生成最後一則回覆',
  'chat.regenNone': '最後一則要是 AI 對你的回覆才能重新生成',
  'ai.temperature': '溫度（0～2，越高越天馬行空；留空用預設）',
  'ai.playerName': '我的名字（AI 會這樣稱呼你）',
  'msg.uploadEmpty': '在下方輸入第一句話開始故事，或點左側「匯入 .txt 檔案」帶入既有劇情',
  'ai.provider': '供應商',
  'ai.baseUrl': '端點',
  'ai.apiKey': 'API Key',
  'ai.getKey': '取得 API Key',
  'ai.keyLocal': '只存在這台裝置，不會進備份檔',
  'ai.model': '型號',
  'ai.modelHint': '可從清單挑，也可以直接輸入任何型號名稱',
  'ai.maxTokens': '單次回覆上限（tokens）',
  'ai.extraPrompt': '額外指示（文風、禁忌、世界觀等，可留空）',
  'ai.memoryEvery': '每幾回合自動整理記憶（0 = 只手動）',
  'ai.memoryEveryHint': '整理時會多呼叫一次 AI，會多用一點額度',
  'ai.saveFailed': '設定沒有存進瀏覽器（可能是無痕模式或空間已滿），重新整理後會消失',
});
Object.assign(I18N['en'], {
  'chat.placeholder': 'Type your action or line…',
  'chat.send': 'Send',
  'chat.stop': 'Stop',
  'chat.settings': 'AI settings',
  'chat.retry': 'Retry',
  'chat.thinking': 'The band is thinking…',
  'chat.failed': 'Reply failed: %s',
  'chat.stopped': 'Stopped. Kept what was written so far.',
  'chat.summaryTip': 'Chapter summary',
  'chat.summaryMenu': 'Chapter summary…',
  'chat.summaryTitle': 'Summary of “%s”',
  'chat.summaryDesc': 'The AI reads this when replying. Note what happened in this chapter and where things stand; other chapters’ summaries are sent as backstory too.',
  'chat.summarySaved': 'Chapter summary saved',
  'chat.summaryDraft': 'AI draft',
  'chat.summaryDrafting': 'Drafting…',
  'chat.summaryDraftHint': 'The AI reads what you wrote, the chapter’s earlier recap, memories and recent messages. The draft only fills the box below; nothing is saved until you press Save.',
  'chat.summaryDraftFailed': 'Draft failed: %s',
  'chat.busy': 'Still replying to the last message',
  'chat.regen': 'Regenerate the last reply',
  'chat.regenNone': 'The last message must be the AI’s reply to you',
  'ai.temperature': 'Temperature (0–2, higher is wilder; blank = default)',
  'ai.playerName': 'My name (what the AI calls you)',
  'msg.uploadEmpty': 'Type below to start the story, or import a .txt file from the left',
  'ai.provider': 'Provider',
  'ai.baseUrl': 'Endpoint',
  'ai.apiKey': 'API key',
  'ai.getKey': 'Get an API key',
  'ai.keyLocal': 'Stored on this device only, never in backups',
  'ai.model': 'Model',
  'ai.modelHint': 'Pick from the list or type any model id',
  'ai.maxTokens': 'Max reply length (tokens)',
  'ai.extraPrompt': 'Extra instructions (style, limits, setting — optional)',
  'ai.memoryEvery': 'Auto-update memories every N turns (0 = manual only)',
  'ai.memoryEveryHint': 'Each update makes one extra AI call',
  'ai.saveFailed': 'Settings could not be saved in this browser (private mode or storage full); they will be lost on reload',
});

/* ══════════════════════════════════════════════════════════
   AI 設定（只存 localStorage，刻意不在備份的 lsKeys 裡：API Key 不該跟著備份檔流出去）
══════════════════════════════════════════════════════════ */
const AI_CONFIG_KEY = 'tfrp_ai_config';
const AI_TIMEOUT_MS = 90000;
const AI_MAX_RETRIES = 2;

function loadAIConfig() {
  try { return TFAI.normalizeConfig(JSON.parse(lsGet(AI_CONFIG_KEY) || 'null')); }
  catch (_) { return TFAI.defaultConfig(); }
}
function saveAIConfig(cfg) {
  const keys = { ...(cfg.keys || {}) };
  if (cfg.apiKey && cfg.apiKey.trim()) keys[cfg.provider] = cfg.apiKey.trim();
  else delete keys[cfg.provider];
  try { return lsSet(AI_CONFIG_KEY, JSON.stringify(TFAI.normalizeConfig({ ...cfg, keys }))); }
  catch (e) { console.warn('saveAIConfig:', e); return false; }
}

/**
 * 呼叫 AI（串流）。全專案唯一的 AI 呼叫入口，之後的記憶整理、摘要生成都走這裡。
 * - timeout：等太久就中止並當成可重試的錯誤
 * - retry：429／5xx／timeout 指數退避；已經吐出文字後不重試（不然畫面上會重複）
 * - signal：玩家按停止
 */
async function callAI(system, prompt, { onChunk, signal } = {}) {
  const cfg = loadAIConfig();
  if (!cfg.apiKey.trim()) throw new Error('NO_API_KEY');

  let attempt = 0;
  for (;;) {
    let emitted = false;
    try {
      return await callAIOnce(cfg, system, prompt, signal, chunk => { emitted = true; onChunk?.(chunk); });
    } catch (err) {
      if (emitted || attempt >= AI_MAX_RETRIES || !TFAI.isRetryable(err) || signal?.aborted) throw err;
      attempt++;
      await new Promise(r => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      if (signal?.aborted) throw err;
    }
  }
}

async function callAIOnce(cfg, system, prompt, outerSignal, onChunk) {
  const req = TFAI.buildChatRequest({ ...cfg, system, prompt, stream: true });
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, AI_TIMEOUT_MS);
  const relay = () => ctrl.abort();
  outerSignal?.addEventListener('abort', relay);

  try {
    const res = await fetch(req.url, {
      method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: ctrl.signal,
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${raw}`.trim());
    }

    // 有些相容端點不管 stream: true 都回整包 JSON，兩種都要吃
    const type = res.headers.get('content-type') || '';
    if (!res.body || !/event-stream/i.test(type)) {
      const text = TFAI.extractText(cfg.provider, await res.json());
      if (text) onChunk(text);
      return text;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    const take = events => {
      for (const ev of events) {
        for (const data of TFAI.dataLinesOf(ev)) {
          const delta = TFAI.extractStreamDelta(cfg.provider, data);
          if (delta) { full += delta; onChunk(delta); }
        }
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = TFAI.splitSSEEvents(buffer);
      buffer = rest;
      take(events);
    }
    buffer += decoder.decode();
    if (buffer.trim()) take([buffer]);
    return full;
  } catch (err) {
    if (timedOut) throw new Error('REQUEST_TIMEOUT');
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', relay);
  }
}

/* ══════════════════════════════════════════════════════════
   對話送出
══════════════════════════════════════════════════════════ */
const CHAT_BAND_NAME = 'Take Fire';
let _chatBusy = null;   // { ctrl } 回覆進行中

/**
 * roleOf 以 nameOrder[0] 判定誰是樂團、其餘都是玩家。
 * 全新存檔 nameOrder 是空的，那時所有訊息都會被當成樂團——送出前先把兩個位置補上。
 */
function ensureChatNames() {
  if (!S.nameOrder[0]) S.nameOrder.unshift(CHAT_BAND_NAME);
  if (!S.nameOrder[1]) S.nameOrder.push(t('left.avatarPlayer'));
  return { band: S.nameOrder[0], player: S.nameOrder[1] };
}

function nowTsStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

let _chatSeq = 0;
function makeChatMsg(name, text) {
  const d = new Date();
  return {
    id: uid(), type: 'msg', ts: d.getTime(), seq: _chatSeq++, tsStr: nowTsStr(d),
    name, lines: String(text).split(/\r?\n/), folderId: null,
  };
}

/** 寫進 IDB 並掛到目標資料夾；viewKey 是送出當下的 S.view（回覆期間玩家可能切走） */
async function persistChatMsg(msg, viewKey) {
  msg.fp = msgFingerprint(msg);
  await idbPutMessages([msg]);
  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  if (folder) {
    if (!folder.msgIds.includes(msg.id)) folder.msgIds.push(msg.id);
    save();
  } else {
    adjustUnclassifiedCount(1);
  }
  renderFolders();
}

function chatListNearBottom() {
  const list = $('message-list');
  return list.scrollHeight - list.scrollTop - list.clientHeight < 120;
}
function chatScrollToBottom() {
  const list = $('message-list');
  list.scrollTop = list.scrollHeight;
}

/** 直接把一則訊息接到畫面尾端，不整個 renderMsgs（長章節重畫一次很貴，捲動位置也會跳） */
function appendChatMsgToView(msg) {
  const list = $('message-list');
  list.querySelector(':scope > .empty-state')?.remove();
  S.allMessages.push(msg);
  const el = buildMsgElement(msg, S.allMessages.length - 1, S.allMessages);
  list.appendChild(el);
  return el;
}

function setChatBusy(busy) {
  const btn = $('chat-send-btn');
  btn.classList.toggle('busy', !!busy);
  $('chat-regen-btn').disabled = !!busy;
  const label = busy ? t('chat.stop') : t('chat.send');
  btn.title = label;
  btn.setAttribute('aria-label', label);
}

function setChatStatus(text, { retry = false, error = false } = {}) {
  const box = $('chat-status');
  if (!text) { box.hidden = true; return; }
  $('chat-status-text').textContent = text;
  $('chat-retry-btn').hidden = !retry;
  box.classList.toggle('error', !!error);
  box.hidden = false;
}

function msgPlainText(m) {
  return (m.lines || []).filter(l => !/^\s*(\*{3}|---|\[\*{3}\])\s*$/.test(l)).join('\n').trim();
}

function speakerOf(m) {
  return isSystemDividerMsg(m.name) ? '旁白' : displayNameOf(m.name);
}

/** 收集 AI 需要的上下文；history 是「新輸入之前」的訊息 */
function buildChatContext(userInput, history, viewKey) {
  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  const parent = folder?.parentId ? S.folders.find(f => f.id === folder.parentId) : null;
  const excluded = new Set([folder?.id, parent?.id].filter(Boolean));

  let chapter = null;
  if (folder) {
    const noteFolders = [folder, ...S.folders.filter(f => f.parentId === folder.id)];
    const notes = noteFolders.flatMap(f => f.notes || [])
      .slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    chapter = {
      name: folder.name,
      summary: folder.summary || '',
      parentName: parent?.name || '',
      parentSummary: parent?.summary || '',
      notes,
    };
  }

  const otherChapters = S.folders
    .filter(f => !excluded.has(f.id) && String(f.summary || '').trim())
    .slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map(f => ({ name: f.name, summary: f.summary }));

  const recent = history
    .filter(m => m && m.type === 'msg')
    .map(m => ({ speaker: speakerOf(m), text: msgPlainText(m) }))
    .filter(r => r.text);

  // 記憶：掃最近 5 則＋本回合輸入，決定哪些團員被提到、哪些關鍵字命中
  const scanText = [...recent.slice(-5).map(r => `${r.speaker} ${r.text}`), userInput].join('\n');
  const memories = TFMEM.selectMemoriesForPrompt(S.memories, {
    folderId: folder?.id || null,
    parentFolderId: parent?.id || null,
    members: memberRefs(),
    scanText,
  });

  return {
    bandName: CHAT_BAND_NAME,
    playerName: getRoleLabel('player'),
    members: (typeof SS !== 'undefined' ? SS.members : []).map(m => ({
      name: m.name, role: m.role, height: m.height, mbti: m.mbti, zodiac: m.zodiac, bio: m.bio,
    })),
    chapter,
    otherChapters,
    memories,
    rollingSummary: S.rolling?.[rollingKey(viewKey)]?.text || '',
    recent,
    userInput,
    extraPrompt: loadAIConfig().extraPrompt,
  };
}

/** 團員的 id 與名字（記憶以 id 掛在團員身上，改名也不會斷） */
function memberRefs() {
  return (typeof SS !== 'undefined' ? SS.members : []).map(m => ({ id: m.id, name: m.name }));
}

/** 讓 AI 回覆最後一則玩家訊息。送出與重試共用 */
/**
 * replacing：重新生成時被換掉的舊回覆。呼叫前已從畫面與 S.allMessages 拿掉，
 * 但 IDB 與資料夾裡還留著——新回覆真的存好才刪舊的，失敗就放回去，不會兩頭落空。
 */
async function generateReply(viewKey, { replacing = null } = {}) {
  if (_chatBusy) return;
  const msgs = S.allMessages.slice();
  const last = msgs[msgs.length - 1];
  if (!last || roleOf(last.name) !== 'player') return;

  const names = ensureChatNames();
  const ctx = buildChatContext(msgPlainText(last), msgs.slice(0, -1), viewKey);
  const { system, prompt } = TFAI.buildRoleplayPrompt(ctx);

  const ctrl = new AbortController();
  _chatBusy = { ctrl };
  setChatBusy(true);
  setChatStatus(t('chat.thinking'));

  const reply = makeChatMsg(names.band, '');
  let el = null;
  let text = '';
  const paint = () => {
    if (!el?.isConnected) return;
    const stick = chatListNearBottom();
    const bubble = el.querySelector('.msg-bubble');
    if (bubble) bubble.innerHTML = renderLines(text.split(/\r?\n/));
    if (stick) chatScrollToBottom();
  };
  let paintQueued = false;
  const queuePaint = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => { paintQueued = false; paint(); });
  };

  try {
    await callAI(system, prompt, {
      signal: ctrl.signal,
      onChunk: chunk => {
        if (!el && S.view === viewKey) {
          el = appendChatMsgToView(reply);
          el.classList.add('chat-streaming');
        }
        text += chunk;
        queuePaint();
      },
    });
    text = text.trim();
    if (!text) throw new Error('EMPTY_REPLY');
    reply.lines = text.split(/\r?\n/);
    paint();
    el?.classList.remove('chat-streaming');
    await persistChatMsg(reply, viewKey);
    if (replacing) await dropReplacedReply(replacing, viewKey);
    setChatStatus('');
    // 重新生成不算新的一回合，不推進自動整理記憶的計數
    afterReplyMemory(viewKey, ctx.memories.map(m => m.id), { countTurn: !replacing });
    // 回覆期間切走又切回來：畫面是從 IDB 重讀的，那時這則還沒存進去，要再畫一次
    if (!el?.isConnected && S.view === viewKey) renderMsgs().then(chatScrollToBottom);
  } catch (err) {
    const stoppedWithText = err?.name === 'AbortError' && text.trim();
    if (stoppedWithText) {
      reply.lines = text.trim().split(/\r?\n/);
      paint();
      el?.classList.remove('chat-streaming');
      await persistChatMsg(reply, viewKey).catch(e => console.warn('persist partial reply:', e));
      if (replacing) await dropReplacedReply(replacing, viewKey);
      setChatStatus(t('chat.stopped'));
    } else {
      // 回覆失敗：把半成品從畫面拿掉，最後一則仍是玩家的，按重試就能再要一次
      if (el) {
        el.remove();
        const i = S.allMessages.indexOf(reply);
        if (i >= 0) S.allMessages.splice(i, 1);
      }
      console.warn('AI reply failed:', err);
      // 重新生成失敗：舊回覆原封不動放回畫面（IDB 與資料夾本來就沒動）
      if (replacing && S.view === viewKey) {
        appendChatMsgToView(replacing);
        chatScrollToBottom();
      }
      const aborted = err?.name === 'AbortError';
      setChatStatus(aborted ? TFAI.describeAIError(err) : tf('chat.failed', TFAI.describeAIError(err)),
        { retry: true, error: !aborted });
    }
  } finally {
    _chatBusy = null;
    setChatBusy(false);
  }
}

/** 新回覆存好之後才真的刪掉舊的 */
async function dropReplacedReply(old, viewKey) {
  try {
    await idbDeleteMessages([old.id]);
  } catch (e) { console.warn('drop replaced reply:', e); }
  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  if (folder) folder.msgIds = folder.msgIds.filter(id => id !== old.id);
  else adjustUnclassifiedCount(-1);
  save();
  renderFolders();
}

/** 重新生成最後一則 AI 回覆 */
function regenerateLast() {
  if (_chatBusy) { setChatStatus(t('chat.busy')); return; }
  const msgs = S.allMessages;
  const last = msgs[msgs.length - 1];
  const prev = msgs[msgs.length - 2];
  if (!last || last.type !== 'msg' || roleOf(last.name) !== 'character' || isSystemDividerMsg(last.name)
      || !prev || roleOf(prev.name) !== 'player') {
    setChatStatus(t('chat.regenNone'));
    return;
  }
  const viewKey = S.view;
  clearSel();
  S.allMessages = msgs.slice(0, -1);
  $('message-list').querySelector(`[data-id="${CSS.escape(last.id)}"]`)?.remove();
  setChatStatus('');
  generateReply(viewKey, { replacing: last });
}

async function sendChat() {
  const input = $('chat-input');
  const text = input.value.trim();
  if (!text) return;
  if (_chatBusy) { setChatStatus(t('chat.busy')); return; }

  const viewKey = S.view;
  const { player } = ensureChatNames();
  const msg = makeChatMsg(player, text);
  input.value = '';
  autoSizeChatInput();
  clearSel();
  appendChatMsgToView(msg);
  chatScrollToBottom();
  try {
    await persistChatMsg(msg, viewKey);
    save();   // nameOrder 可能剛補上
  } catch (err) {
    // 存不進去就不要讓 AI 回：畫面上會有一則重整後就消失的訊息
    notifyStorageError(err, 'media');
    setChatStatus(tf('chat.failed', String(err?.message || err)), { error: true });
    return;
  }
  generateReply(viewKey);
}

/* ── 輸入框 ── */
const CHAT_INPUT_MAX_PX = 160;
function autoSizeChatInput() {
  const el = $('chat-input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, CHAT_INPUT_MAX_PX) + 'px';
}

// 有實體鍵盤的裝置 Enter 送出、Shift+Enter 換行；觸控裝置 Enter 一律換行（送出用按鈕）
const _chatEnterSends = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? true;

$('chat-input').addEventListener('input', autoSizeChatInput);
$('chat-input').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || !_chatEnterSends) return;
  // 注音／倉頡選字中的 Enter 是確認選字，不是送出
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  sendChat();
});
$('chat-send-btn').addEventListener('click', () => {
  if (_chatBusy) { _chatBusy.ctrl.abort(); return; }
  sendChat();
});
$('chat-regen-btn').addEventListener('click', regenerateLast);
$('chat-retry-btn').addEventListener('click', () => {
  setChatStatus('');
  generateReply(S.view);
});
$('chat-status-close').addEventListener('click', () => setChatStatus(''));

/* ══════════════════════════════════════════════════════════
   章節摘要（存在 folder.summary，跟著 tfrp_v2 與備份走）
══════════════════════════════════════════════════════════ */
function editChapterSummary(folderId) {
  const folder = S.folders.find(f => f.id === folderId);
  if (!folder) return;
  showModal({
    title: tf('chat.summaryTitle', folder.name),
    desc: t('chat.summaryDesc'),
    showTextarea: true,
    inputValue: folder.summary || '',
    wide: true,
    confirmText: t('modal.save'),
    onConfirm: val => {
      if (val === null) return;
      folder.summary = String(val).trim();
      save();
      updateChatHeader();
      showUndoToast(t('chat.summarySaved'));
    },
  });
  // showModal 開 textarea 時會把自訂區塊藏起來；這裡另外放「AI 草擬」列在欄位上方
  const body = $('modal-custom-body');
  body.style.display = 'block';
  body.innerHTML = `<div class="summary-draft-row">
      <button type="button" class="modal-btn btn-cancel" id="summary-draft-btn">✨ ${escapeHtmlChat(t('chat.summaryDraft'))}</button>
      <span class="summary-draft-hint" id="summary-draft-hint">${escapeHtmlChat(t('chat.summaryDraftHint'))}</span>
    </div>`;
  $('summary-draft-btn').addEventListener('click', () => draftChapterSummary(folder));
}

function escapeHtmlChat(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let _summaryDraftCtl = null;
async function draftChapterSummary(folder) {
  const btn = $('summary-draft-btn');
  const hint = $('summary-draft-hint');
  const area = $('modal-textarea-field');
  if (!btn || _summaryDraftCtl) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('chat.summaryDrafting');

  // 本章訊息：正在看這一章就用畫面上的，不然去 IDB 撈
  let msgs = S.view === folder.id ? S.allMessages : [];
  if (S.view !== folder.id && typeof idbGetMessagesByIds === 'function') {
    try { msgs = (await idbGetMessagesByIds(folder.msgIds || [])).filter(Boolean).sort((x, y) => (x.ts || 0) - (y.ts || 0) || (x.seq || 0) - (y.seq || 0)); } catch { msgs = []; }
  }
  const lines = msgs.filter(m => m && m.type === 'msg').slice(-40)
    .map(m => ({ speaker: speakerOf(m), text: msgPlainText(m) })).filter(r => r.text);
  const chapterIds = new Set([folder.id, folder.parentId].filter(Boolean));
  const memories = (S.memories || [])
    .filter(m => m.scope === 'chapter' ? chapterIds.has(m.folderId) : m.pinned)
    .slice(0, 20).map(m => m.text);

  const { system, prompt } = TFMEM.buildChapterSummaryPrompt({
    bandName: CHAT_BAND_NAME,
    playerName: getRoleLabel('player'),
    chapterName: folder.name,
    current: area.value.trim(),
    rolling: S.rolling?.[folder.id]?.text || '',
    lines,
    memories,
  });
  const ctl = new AbortController();
  _summaryDraftCtl = ctl;
  try {
    const raw = await callAI(system, prompt, { signal: ctl.signal });
    const text = TFMEM.cleanSummaryText(raw, 2000);
    if (!text) throw Object.assign(new Error('empty'), { code: 'EMPTY_REPLY' });
    // 視窗在等待期間被關掉或換成別的視窗：不要寫進別人的欄位
    if ($('summary-draft-btn') === btn && $('modal-overlay').style.display !== 'none') {
      area.value = text;
      area.focus();
      hint.textContent = t('chat.summaryDraftHint');
    }
  } catch (err) {
    if (ctl.signal.aborted) return;
    console.warn('chapter summary draft failed:', err);
    if ($('summary-draft-hint') === hint) hint.textContent = tf('chat.summaryDraftFailed', TFAI.describeAIError(err));
  } finally {
    _summaryDraftCtl = null;
    btn.disabled = false;
    btn.textContent = label;
  }
}

function updateChatHeader() {
  const btn = $('chapter-summary-btn');
  if (!btn) return;
  const folder = S.view === null ? null : S.folders.find(f => f.id === S.view);
  btn.hidden = !folder;
  btn.classList.toggle('has-summary', !!String(folder?.summary || '').trim());
}

$('chapter-summary-btn').addEventListener('click', () => {
  if (S.view !== null) editChapterSummary(S.view);
});
$('menu-item-summary').addEventListener('click', () => {
  if (activeFolderIdForMenu && activeFolderIdForMenu !== '__unc__') editChapterSummary(activeFolderIdForMenu);
});

/* ══════════════════════════════════════════════════════════
   AI 設定視窗
══════════════════════════════════════════════════════════ */
let _aiDraft = null;

function fillOptions(datalist, items) {
  datalist.innerHTML = '';
  items.forEach(it => {
    const o = document.createElement('option');
    o.value = it.value;
    o.label = it.label;
    datalist.appendChild(o);
  });
}

function renderAISettings() {
  const cfg = _aiDraft;
  const meta = TFAI.providerMeta(cfg.provider);
  $('ai-provider').value = meta.id;
  $('ai-provider-hint').textContent = meta.hint;
  $('ai-baseurl-field').hidden = !meta.editableBaseUrl;
  $('ai-baseurl').value = cfg.baseUrl;
  fillOptions($('ai-baseurl-list'), meta.presets.map(p => ({ value: p.baseUrl, label: p.label })));
  $('ai-apikey').value = cfg.apiKey;
  $('ai-apikey').placeholder = meta.keyPlaceholder;
  const preset = meta.presets.find(p => TFAI.normalizeBaseUrl(p.baseUrl) === TFAI.normalizeBaseUrl(cfg.baseUrl));
  $('ai-key-link').href = preset?.keyUrl || meta.keyUrl;
  $('ai-model').value = cfg.model;
  $('ai-model').placeholder = meta.defaultModel;
  fillOptions($('ai-model-list'), TFAI.modelsForEndpoint(meta.id, cfg.baseUrl));
  $('ai-maxtokens').value = cfg.maxTokens;
  $('ai-extra').value = cfg.extraPrompt;
  $('ai-memory-every').value = cfg.memoryEvery;
  $('ai-temperature').value = cfg.temperature ?? '';
}

function readAISettingsForm() {
  _aiDraft = {
    ..._aiDraft,
    baseUrl: $('ai-baseurl').value,
    apiKey: $('ai-apikey').value.trim(),
    model: $('ai-model').value,
    maxTokens: $('ai-maxtokens').value,
    extraPrompt: $('ai-extra').value,
    memoryEvery: $('ai-memory-every').value,
    temperature: $('ai-temperature').value,
  };
}

function openAISettings() {
  _aiDraft = loadAIConfig();
  // 玩家名字與左欄頭像下的「玩家」標籤是同一個值（S.roleLabels.player），不另存一份
  $('ai-player-name').value = getRoleLabel('player');
  const sel = $('ai-provider');
  if (!sel.options.length) {
    TFAI.PROVIDERS.forEach(p => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.label;
      sel.appendChild(o);
    });
  }
  renderAISettings();
  $('ai-settings-overlay').classList.add('open');
  setTimeout(() => (_aiDraft.apiKey ? $('ai-model') : $('ai-apikey')).focus(), 50);
}

function closeAISettings() {
  readAISettingsForm();
  const name = $('ai-player-name').value.trim().slice(0, 40);
  if (name && name !== getRoleLabel('player')) {
    S.roleLabels.player = name;
    save();
    updateAvatarSlotUI();
    renderMsgs();
  }
  const ok = saveAIConfig(_aiDraft);
  $('ai-settings-overlay').classList.remove('open');
  if (!ok) showModal({ title: t('chat.settings'), desc: t('ai.saveFailed'), confirmText: t('msg.gotIt') });
  else if ($('chat-status').classList.contains('error')) setChatStatus('');
}

$('ai-provider').addEventListener('change', e => {
  readAISettingsForm();
  // 換供應商一律連型號與端點一起換，只改 provider 會帶著上一家的型號送出、回一個看不懂的 400
  _aiDraft = TFAI.switchProvider(_aiDraft, e.target.value);
  renderAISettings();
});
$('ai-baseurl').addEventListener('change', () => {
  readAISettingsForm();
  renderAISettings();
});
$('chat-settings-btn').addEventListener('click', openAISettings);
$('ai-settings-done').addEventListener('click', closeAISettings);
$('ai-settings-overlay').addEventListener('click', e => {
  if (e.target === $('ai-settings-overlay')) closeAISettings();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('ai-settings-overlay').classList.contains('open')) {
    e.preventDefault();
    closeAISettings();
  }
});

/* ── 對話框高度同步給捲動鍵（輸入多行時對話框會長高） ── */
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(([entry]) => {
    const h = Math.round(entry.target.getBoundingClientRect().height);
    $('col-mid').style.setProperty('--chat-bar-h', h + 'px');
  }).observe($('chat-bar'));
}

/* ── 啟動 ── */
applyI18n($('chat-bar'));
applyI18n($('ai-settings-overlay'));
applyI18n($('folder-menu'));
// 不對整個 #mid-header 套 applyI18n：#mid-header-title 也帶 data-i18n，會把章節名稱洗回「未歸類故事」
setBtnLabel($('chapter-summary-btn'), t('chat.summaryTip'));
updateChatHeader();
autoSizeChatInput();
