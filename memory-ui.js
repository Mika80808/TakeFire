'use strict';
/* ══════════════════════════════════════════════════════════
   記憶庫：自動整理＋玩家檢視編輯
   ----------------------------------------------------------
   純函數在 memory.js（TFMEM）；這裡只管：
   - 回覆完成後累計回合數，到了就在背景請 AI 整理記憶
   - 記憶庫視窗（篩選、新增、編輯、釘選、刪除）
   S.memories 跟著 tfrp_v2 存（core.js 的 saveNow / load），所以也會進備份。
══════════════════════════════════════════════════════════ */

Object.assign(I18N['zh-TW'], {
  'mem.title': '記憶庫',
  'mem.extractNow': '從最近對話整理',
  'mem.hint': 'AI 回覆時會參考這些記憶。你寫的或改過的記憶，AI 不會改動或刪除；📌 釘選的每回合都會帶上。',
  'mem.addPh': '寫下要讓 AI 記住的事…',
  'mem.keywordsPh': '關鍵字（逗號分隔，可留空）',
  'mem.add': '新增',
  'mem.all': '全部',
  'mem.scope.band': '樂團',
  'mem.scope.member': '團員',
  'mem.scope.chapter': '本章',
  'mem.chapterGone': '已刪除的章節',
  'mem.memberGone': '已不在團員名單',
  'mem.manual': '手寫',
  'mem.ai': 'AI',
  'mem.pin': '釘選（每回合都帶上）',
  'mem.unpin': '取消釘選',
  'mem.edit': '編輯',
  'mem.delete': '刪除',
  'mem.save': '儲存',
  'mem.cancel': '取消',
  'mem.empty': '還沒有記憶。聊幾回合後 AI 會自動整理，也可以在上面自己寫。',
  'mem.deleted': '已刪除一條記憶',
  'mem.working': '正在整理記憶…',
  'mem.result': '記憶已更新：新增 %s 條、改寫 %s 條',
  'mem.nothing': '這幾回合沒有需要記的新事',
  'mem.noMessages': '目前畫面上沒有對話可以整理',
  'mem.failed': '整理記憶失敗：%s',
  'mem.noChapter': '要先在左欄打開一個章節，才能寫本章記憶',
});
Object.assign(I18N['en'], {
  'mem.title': 'Memories',
  'mem.extractNow': 'Update from recent chat',
  'mem.hint': 'The AI reads these when replying. Memories you wrote or edited are never changed or removed by the AI; 📌 pinned ones are sent every turn.',
  'mem.addPh': 'Write something for the AI to remember…',
  'mem.keywordsPh': 'Keywords (comma separated, optional)',
  'mem.add': 'Add',
  'mem.all': 'All',
  'mem.scope.band': 'Band',
  'mem.scope.member': 'Member',
  'mem.scope.chapter': 'This chapter',
  'mem.chapterGone': 'Deleted chapter',
  'mem.memberGone': 'No longer a member',
  'mem.manual': 'Mine',
  'mem.ai': 'AI',
  'mem.pin': 'Pin (send every turn)',
  'mem.unpin': 'Unpin',
  'mem.edit': 'Edit',
  'mem.delete': 'Delete',
  'mem.save': 'Save',
  'mem.cancel': 'Cancel',
  'mem.empty': 'No memories yet. The AI updates them every few turns, or write your own above.',
  'mem.deleted': 'Memory deleted',
  'mem.working': 'Updating memories…',
  'mem.result': 'Memories updated: %s added, %s rewritten',
  'mem.nothing': 'Nothing new worth remembering from these turns',
  'mem.noMessages': 'No conversation on screen to learn from',
  'mem.failed': 'Memory update failed: %s',
  'mem.noChapter': 'Open a chapter on the left first to add a chapter memory',
});

S.memories = TFMEM.normalizeMemories(S.memories);

/* ══════════════════════════════════════════════════════════
   自動整理
══════════════════════════════════════════════════════════ */
const MEM_EXTRACT_MESSAGES = 20;   // 一次讀最近幾則
let _memBusy = false;
let _memStatusTimer = null;

/** 不蓋掉對話框上的錯誤訊息（那個玩家還要讀、還要按重試） */
function memStatus(text, { sticky = false } = {}) {
  clearTimeout(_memStatusTimer);
  const box = $('chat-status');
  if (!box.hidden && box.classList.contains('error')) return;
  setChatStatus(text);
  if (!sticky && text) {
    _memStatusTimer = setTimeout(() => {
      if ($('chat-status-text').textContent === text) setChatStatus('');
    }, 4000);
  }
}

/** chat.js 在每則 AI 回覆存好後呼叫 */
function afterReplyMemory(viewKey, usedIds, { countTurn = true } = {}) {
  S.memories = TFMEM.touchMemories(S.memories, usedIds);
  if (countTurn) S.memoryMeta.turnsSinceExtract = (S.memoryMeta.turnsSinceExtract || 0) + 1;
  save();
  if (!countTurn) return;
  const every = loadAIConfig().memoryEvery;
  // 背景工作排隊跑，不要同一時間打兩支 API（免費額度很容易 429）
  if (every > 0 && S.memoryMeta.turnsSinceExtract >= every) queueBackground(() => runMemoryExtraction(viewKey, { auto: true }));
  queueBackground(() => runRollingSummary(viewKey));
}

let _bgChain = Promise.resolve();
function queueBackground(fn) {
  _bgChain = _bgChain.then(fn).catch(err => console.warn('background task failed:', err));
  return _bgChain;
}

/* ══════════════════════════════════════════════════════════
   滾動摘要：超出「最近對話」視窗的舊訊息濃縮成前情提要
══════════════════════════════════════════════════════════ */
function rollingKey(viewKey) { return viewKey === null ? '__unc__' : viewKey; }

async function runRollingSummary(viewKey) {
  if (S.view !== viewKey) return;    // 畫面上的訊息已經不是那一章的
  if (!S.rolling || typeof S.rolling !== 'object') S.rolling = {};
  // 章節刪掉了，摘要也清掉
  const alive = new Set(['__unc__', ...S.folders.map(f => f.id)]);
  for (const k of Object.keys(S.rolling)) if (!alive.has(k)) delete S.rolling[k];

  const key = rollingKey(viewKey);
  const msgs = S.allMessages.filter(m => m && m.type === 'msg' && !isSystemDividerMsg(m));
  const state = S.rolling[key] || null;
  const plan = TFMEM.planRollingChunk(msgs.map(m => m.id), state);
  if (!plan) return;
  const chunk = msgs.slice(plan.start, plan.end);
  const lines = chunk.map(m => ({ speaker: speakerOf(m), text: msgPlainText(m) })).filter(r => r.text);
  if (!lines.length) return;
  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  const { system, prompt } = TFMEM.buildRollingSummaryPrompt({
    bandName: CHAT_BAND_NAME,
    playerName: getRoleLabel('player'),
    chapterName: folder?.name || '',
    previous: plan.reset ? '' : (state?.text || ''),
    lines,
  });
  try {
    const text = TFMEM.cleanSummaryText(await callAI(system, prompt));
    if (!text) return;
    S.rolling[key] = { text, lastId: chunk[chunk.length - 1].id, updatedAt: Date.now() };
    save();
  } catch (err) {
    // 失敗不打擾玩家，下一回合再試
    console.warn('rolling summary failed:', err);
  }
}

/** 和目前章節相關的記憶：樂團、團員、這一章（含母章節）的 */
function relevantMemories(viewKey) {
  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  const chapterIds = new Set([folder?.id, folder?.parentId].filter(Boolean));
  return S.memories.filter(m => m.scope !== 'chapter' || chapterIds.has(m.folderId));
}

async function runMemoryExtraction(viewKey, { auto = false } = {}) {
  if (_memBusy) return;
  // 回覆期間切到別章：畫面上的訊息已經不是那一章的，這次就跳過（下一回合會再觸發）
  if (S.view !== viewKey) return;
  const msgs = S.allMessages.filter(m => m && m.type === 'msg').slice(-MEM_EXTRACT_MESSAGES);
  const recent = msgs.map(m => ({ speaker: speakerOf(m), text: msgPlainText(m) })).filter(r => r.text);
  if (!recent.length) { if (!auto) memStatus(t('mem.noMessages')); return; }

  const folder = viewKey === null ? null : S.folders.find(f => f.id === viewKey);
  const pool = relevantMemories(viewKey).slice().sort((a, b) => b.updatedAt - a.updatedAt);
  const { system, prompt } = TFMEM.buildExtractionPrompt({
    bandName: CHAT_BAND_NAME,
    playerName: getRoleLabel('player'),
    members: memberRefs(),
    chapterName: folder?.name || '',
    recent,
    existing: pool.filter(m => !TFMEM.isProtected(m)).slice(0, 40),
    manual: pool.filter(m => TFMEM.isProtected(m)).slice(0, 20),
  });

  _memBusy = true;
  $('memory-extract-btn').disabled = true;
  memStatus(t('mem.working'), { sticky: true });
  try {
    const raw = await callAI(system, prompt);
    const result = TFMEM.applyExtraction(S.memories, TFMEM.parseExtraction(raw), {
      memberIds: memberRefs().map(m => m.id),
      folderId: folder?.id || null,
    });
    S.memories = result.list;
    S.memoryMeta.turnsSinceExtract = 0;
    save();
    renderMemoryPanel();
    memStatus(result.added || result.updated ? tf('mem.result', result.added, result.updated) : t('mem.nothing'));
  } catch (err) {
    console.warn('memory extraction failed:', err);
    // 自動整理失敗不要擋玩家：計數不歸零，下一回合會再試
    memStatus(tf('mem.failed', TFAI.describeAIError(err)), { sticky: !auto });
  } finally {
    _memBusy = false;
    $('memory-extract-btn').disabled = false;
  }
}

/* ══════════════════════════════════════════════════════════
   記憶庫視窗
══════════════════════════════════════════════════════════ */
let _memFilter = 'all';     // all | band | chapter | member:<id>
let _memEditingId = null;

function memScopeLabel(m) {
  if (m.scope === 'member') {
    const mem = SS.members.find(x => x.id === m.memberId);
    return mem ? mem.name : t('mem.memberGone');
  }
  if (m.scope === 'chapter') {
    const f = S.folders.find(x => x.id === m.folderId);
    return f ? f.name : t('mem.chapterGone');
  }
  return t('mem.scope.band');
}

function memMatchesFilter(m, filter = _memFilter) {
  if (filter === 'all') return true;
  if (filter === 'band') return m.scope === 'band';
  if (filter === 'chapter') {
    const folder = S.view === null ? null : S.folders.find(f => f.id === S.view);
    const ids = new Set([folder?.id, folder?.parentId].filter(Boolean));
    return m.scope === 'chapter' && ids.has(m.folderId);
  }
  if (filter.startsWith('member:')) return m.scope === 'member' && m.memberId === filter.slice(7);
  return true;
}

function renderMemoryFilters() {
  const box = $('memory-filters');
  const chips = [
    { key: 'all', label: t('mem.all') },
    { key: 'band', label: t('mem.scope.band') },
    ...SS.members.map(m => ({ key: `member:${m.id}`, label: m.name || t('mem.scope.member') })),
  ];
  if (S.view !== null) chips.push({ key: 'chapter', label: t('mem.scope.chapter') });
  if (!chips.some(c => c.key === _memFilter)) _memFilter = 'all';
  box.innerHTML = '';
  chips.forEach(c => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'memory-chip' + (c.key === _memFilter ? ' active' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(c.key === _memFilter));
    const n = S.memories.filter(m => memMatchesFilter(m, c.key)).length;
    b.textContent = n ? `${c.label} ${n}` : c.label;
    b.addEventListener('click', () => { _memFilter = c.key; _memEditingId = null; renderMemoryPanel(); });
    box.appendChild(b);
  });
}

function renderMemoryAddForm() {
  const scopeSel = $('memory-add-scope');
  const prevScope = scopeSel.value || 'band';
  scopeSel.innerHTML = '';
  [['band', t('mem.scope.band')], ['member', t('mem.scope.member')], ['chapter', t('mem.scope.chapter')]].forEach(([v, label]) => {
    const o = document.createElement('option');
    o.value = v; o.textContent = label;
    if (v === 'chapter' && S.view === null) o.disabled = true;
    scopeSel.appendChild(o);
  });
  // 依目前篩選帶入預設範圍，篩到某位團員時直接寫那位的
  let scope = prevScope;
  if (_memFilter.startsWith('member:')) scope = 'member';
  else if (_memFilter === 'chapter') scope = 'chapter';
  else if (_memFilter === 'band') scope = 'band';
  if (scope === 'chapter' && S.view === null) scope = 'band';
  scopeSel.value = scope;

  const memberSel = $('memory-add-member');
  const prevMember = memberSel.value;
  memberSel.innerHTML = '';
  SS.members.forEach(m => {
    const o = document.createElement('option');
    o.value = m.id; o.textContent = m.name || m.id;
    memberSel.appendChild(o);
  });
  memberSel.value = _memFilter.startsWith('member:') ? _memFilter.slice(7)
    : (SS.members.some(m => m.id === prevMember) ? prevMember : (SS.members[0]?.id || ''));
  memberSel.hidden = scope !== 'member';
}

function memIconBtn(label, text, onClick, extraClass = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'memory-act ' + extraClass;
  b.textContent = text;
  setBtnLabel(b, label);
  b.addEventListener('click', onClick);
  return b;
}

function renderMemoryItem(m) {
  const li = document.createElement('div');
  li.className = 'memory-item' + (m.pinned ? ' pinned' : '');
  li.dataset.id = m.id;

  const meta = document.createElement('div');
  meta.className = 'memory-meta';
  const scope = document.createElement('span');
  scope.className = `memory-tag scope-${m.scope}`;
  scope.textContent = memScopeLabel(m);
  const src = document.createElement('span');
  src.className = 'memory-tag src';
  src.textContent = m.source === 'manual' ? t('mem.manual') : t('mem.ai');
  meta.append(scope, src);
  if (m.keywords.length) {
    const kw = document.createElement('span');
    kw.className = 'memory-keywords';
    kw.textContent = '# ' + m.keywords.join('、');
    meta.appendChild(kw);
  }

  if (_memEditingId === m.id) {
    const ta = document.createElement('textarea');
    ta.className = 'modal-input-field memory-edit-text';
    ta.maxLength = 300;
    ta.rows = 3;
    ta.value = m.text;
    const kw = document.createElement('input');
    kw.className = 'modal-input-field';
    kw.placeholder = t('mem.keywordsPh');
    kw.value = m.keywords.join(', ');
    const row = document.createElement('div');
    row.className = 'memory-edit-actions';
    const cancel = memIconBtn(t('mem.cancel'), t('mem.cancel'), () => { _memEditingId = null; renderMemoryPanel(); });
    const ok = memIconBtn(t('mem.save'), t('mem.save'), () => {
      S.memories = TFMEM.editMemory(S.memories, m.id, { text: ta.value, keywords: kw.value });
      _memEditingId = null;
      save();
      renderMemoryPanel();
    }, 'primary');
    row.append(cancel, ok);
    li.append(meta, ta, kw, row);
    setTimeout(() => ta.focus(), 0);
    return li;
  }

  const text = document.createElement('div');
  text.className = 'memory-text';
  text.textContent = m.text;

  const acts = document.createElement('div');
  acts.className = 'memory-acts';
  acts.append(
    memIconBtn(m.pinned ? t('mem.unpin') : t('mem.pin'), '📌', () => {
      S.memories = TFMEM.editMemory(S.memories, m.id, { pinned: !m.pinned });
      save(); renderMemoryPanel();
    }, m.pinned ? 'pin on' : 'pin'),
    memIconBtn(t('mem.edit'), '✎', () => { _memEditingId = m.id; renderMemoryPanel(); }),
    memIconBtn(t('mem.delete'), '✕', () => {
      const idx = S.memories.findIndex(x => x.id === m.id);
      if (idx < 0) return;
      const removed = S.memories[idx];
      S.memories = S.memories.filter(x => x.id !== m.id);
      save(); renderMemoryPanel();
      showUndoToast(t('mem.deleted'), () => {
        const next = S.memories.slice();
        next.splice(Math.min(idx, next.length), 0, removed);
        S.memories = next;
        save(); renderMemoryPanel();
      });
    }, 'danger'),
  );
  li.append(meta, text, acts);
  return li;
}

function renderMemoryPanel() {
  if (!$('memory-overlay').classList.contains('open')) return;
  renderMemoryFilters();
  renderMemoryAddForm();
  const list = $('memory-list');
  list.innerHTML = '';
  const items = S.memories.filter(m => memMatchesFilter(m))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = t('mem.empty');
    list.appendChild(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  items.forEach(m => frag.appendChild(renderMemoryItem(m)));
  list.appendChild(frag);
}

function openMemoryPanel() {
  _memEditingId = null;
  if (_memFilter === 'chapter' && S.view === null) _memFilter = 'all';
  $('memory-overlay').classList.add('open');
  renderMemoryPanel();
}
function closeMemoryPanel() {
  $('memory-overlay').classList.remove('open');
  _memEditingId = null;
}

$('memory-btn').addEventListener('click', openMemoryPanel);
$('memory-close').addEventListener('click', closeMemoryPanel);
$('memory-overlay').addEventListener('click', e => { if (e.target === $('memory-overlay')) closeMemoryPanel(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !$('memory-overlay').classList.contains('open')) return;
  e.preventDefault();
  if (_memEditingId) { _memEditingId = null; renderMemoryPanel(); } else closeMemoryPanel();
});
$('memory-extract-btn').addEventListener('click', () => runMemoryExtraction(S.view));
$('memory-add-scope').addEventListener('change', e => { $('memory-add-member').hidden = e.target.value !== 'member'; });
$('memory-add-form').addEventListener('submit', e => {
  e.preventDefault();
  const scope = $('memory-add-scope').value;
  if (scope === 'chapter' && S.view === null) { showUndoToast(t('mem.noChapter')); return; }
  const mem = TFMEM.normalizeMemory({
    scope,
    memberId: scope === 'member' ? $('memory-add-member').value : null,
    folderId: scope === 'chapter' ? S.view : null,
    text: $('memory-add-text').value,
    keywords: $('memory-add-keywords').value,
    source: 'manual',
  });
  if (!mem) { $('memory-add-text').focus(); return; }
  S.memories = [...S.memories, mem];
  $('memory-add-text').value = '';
  $('memory-add-keywords').value = '';
  save();
  renderMemoryPanel();
});

applyI18n($('memory-overlay'));
setBtnLabel($('memory-btn'), t('mem.title'));
