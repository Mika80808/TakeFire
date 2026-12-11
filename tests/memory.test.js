'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../memory.js');
const ai = require('../ai.js');

const mem = (o) => M.normalizeMemory({ text: 't', ...o });
const members = [{ id: 'kazo', name: 'KAZO' }, { id: 'javy', name: 'Javy' }];

test('正規化：沒內容丟掉、範圍不對退回 band、團員記憶保留 memberId', () => {
  assert.equal(M.normalizeMemory({ text: '  ' }), null);
  assert.equal(M.normalizeMemory({ text: 'a', scope: 'xx' }).scope, 'band');
  const m = M.normalizeMemory({ text: 'a', scope: 'member', memberId: 'kazo', folderId: 'f1', keywords: '海, 約定,海' });
  assert.equal(m.memberId, 'kazo');
  assert.equal(m.folderId, null);
  assert.deepEqual(m.keywords, ['海', '約定']);
  assert.equal(m.source, 'ai');
});

test('注入：團員記憶只在被提到時帶，本章記憶只帶本章，釘選一律帶', () => {
  const list = [
    mem({ id: 'b', scope: 'band', text: '樂團共同' }),
    mem({ id: 'k', scope: 'member', memberId: 'kazo', text: 'KAZO 的記憶' }),
    mem({ id: 'j', scope: 'member', memberId: 'javy', text: 'Javy 的記憶' }),
    mem({ id: 'c1', scope: 'chapter', folderId: 'f1', text: '第一章的事' }),
    mem({ id: 'c2', scope: 'chapter', folderId: 'f2', text: '第二章的事' }),
    mem({ id: 'p', scope: 'member', memberId: 'javy', text: '釘選', pinned: true }),
    mem({ id: 'kw', scope: 'chapter', folderId: 'f2', text: '關鍵字', keywords: ['海邊'] }),
  ];
  const got = M.selectMemoriesForPrompt(list, { folderId: 'f1', members, scanText: 'KAZO 說要去海邊' }).map(m => m.id);
  assert.equal(got[0], 'p', '釘選排最前');
  assert.ok(got.includes('k') && got.includes('c1') && got.includes('b') && got.includes('kw'));
  assert.ok(!got.includes('j'), '沒被提到的團員不帶');
  assert.ok(!got.includes('c2'), '別章的不帶');
  const labels = M.selectMemoriesForPrompt(list, { folderId: 'f1', members, scanText: 'KAZO' });
  assert.equal(labels.find(m => m.id === 'k').label, 'KAZO');
});

test('注入：字數與條數上限', () => {
  const list = Array.from({ length: 50 }, (_, i) => mem({ id: 'm' + i, text: 'x'.repeat(200) }));
  const got = M.selectMemoriesForPrompt(list, { members }, { count: 24, chars: 1000 });
  assert.equal(got.length, 5);
});

test('整理結果解析：吃得下 markdown 圍欄與前後廢話，壞掉回空', () => {
  const r = M.parseExtraction('好的：\n```json\n{"add":[{"text":"a"}],"update":[]}\n```');
  assert.equal(r.add.length, 1);
  assert.deepEqual(M.parseExtraction('沒有 JSON'), { add: [], update: [] });
  assert.deepEqual(M.parseExtraction('{壞'), { add: [], update: [] });
});

test('套用整理：手寫的不被改、重複的不新增、未知團員降為 band、無變更回傳原陣列', () => {
  const list = [
    mem({ id: 'man', text: '手寫', source: 'manual' }),
    mem({ id: 'old', text: '舊的 AI 記憶' }),
  ];
  const r = M.applyExtraction(list, {
    add: [
      { scope: 'member', memberId: 'kazo', text: '新記憶' },
      { scope: 'member', memberId: 'ghost', text: '鬼' },
      { text: '手寫' },
      { scope: 'chapter', text: '章節' },
    ],
    update: [{ id: 'man', text: '改掉手寫' }, { id: 'old', text: '更新後' }],
  }, { memberIds: ['kazo'], folderId: 'f1' });
  assert.equal(r.added, 3);
  assert.equal(r.updated, 1);
  assert.equal(r.list.find(m => m.id === 'man').text, '手寫');
  assert.equal(r.list.find(m => m.id === 'old').text, '更新後');
  assert.equal(r.list.find(m => m.text === '鬼').scope, 'band');
  assert.equal(r.list.find(m => m.text === '章節').folderId, 'f1');
  const same = M.applyExtraction(list, { add: [], update: [] });
  assert.equal(same.list, list);
});

test('玩家編輯：改內容轉手寫，只改釘選不轉', () => {
  const list = [mem({ id: 'a', text: 'AI 寫的' })];
  assert.equal(M.editMemory(list, 'a', { pinned: true })[0].source, 'ai');
  const edited = M.editMemory(list, 'a', { text: '我改的' })[0];
  assert.equal(edited.source, 'manual');
  assert.equal(edited.text, '我改的');
  assert.equal(M.editMemory(list, 'zz', { text: 'x' }), list);
});

test('淘汰：超量時先丟最久沒用的 AI 記憶，手寫與釘選不動', () => {
  const list = [
    mem({ id: 'man', text: 'm', source: 'manual', createdAt: 1 }),
    mem({ id: 'pin', text: 'p', pinned: true, createdAt: 2 }),
    mem({ id: 'old', text: 'o', createdAt: 3 }),
    mem({ id: 'new', text: 'n', createdAt: 4 }),
  ];
  assert.deepEqual(M.pruneMemories(list, 3).map(m => m.id), ['man', 'pin', 'new']);
  assert.equal(M.pruneMemories(list, 10), list);
  assert.equal(M.pruneMemories(list.slice(0, 2), 1).length, 2, '受保護的寧可超量');
});

test('touch：沒命中回傳原陣列', () => {
  const list = [mem({ id: 'a' })];
  assert.equal(M.touchMemories(list, ['zz']), list);
  assert.equal(M.touchMemories(list, ['a'], 123)[0].lastUsedAt, 123);
});

test('角色扮演 prompt 帶入記憶區塊，空的時候省略', () => {
  const withMem = ai.buildRoleplayPrompt({ memories: [{ label: 'KAZO', text: '答應去看海' }], userInput: 'x' });
  assert.match(withMem.prompt, /\[記憶[^\]]*\]\n- KAZO：答應去看海/);
  assert.doesNotMatch(ai.buildRoleplayPrompt({ userInput: 'x' }).prompt, /\[記憶/);
});

test('記憶整理頻率設定：預設、0 代表關閉、壞值退回預設', () => {
  assert.equal(ai.normalizeConfig({}).memoryEvery, ai.DEFAULT_MEMORY_EVERY);
  assert.equal(ai.normalizeConfig({ memoryEvery: 0 }).memoryEvery, 0);
  assert.equal(ai.normalizeConfig({ memoryEvery: 'abc' }).memoryEvery, ai.DEFAULT_MEMORY_EVERY);
});

test('planRollingChunk: 舊訊息累積夠了才摘，接著上次的進度', () => {
  const ids = Array.from({ length: 50 }, (_, i) => 'm' + i);
  const o = { keep: 24, minChunk: 12, maxChunk: 60, maxChars: 1500 };
  assert.deepEqual(M.planRollingChunk(ids, null, o), { start: 0, end: 26, reset: false });
  assert.equal(M.planRollingChunk(ids.slice(0, 30), null, o), null);         // 只有 6 則舊的
  assert.equal(M.planRollingChunk(ids, { lastId: 'm20' }, o), null);        // 21..25 只有 5 則
  assert.deepEqual(M.planRollingChunk(ids, { lastId: 'm5' }, o), { start: 6, end: 26, reset: false });
  assert.deepEqual(M.planRollingChunk(ids, { lastId: 'gone' }, o), { start: 0, end: 26, reset: true });
  const many = Array.from({ length: 200 }, (_, i) => 'm' + i);
  assert.deepEqual(M.planRollingChunk(many, null, o), { start: 0, end: 60, reset: false });
});

test('滾動摘要與章節摘要 prompt', () => {
  const r = M.buildRollingSummaryPrompt({ chapterName: '巡演', previous: '舊的經過', lines: [{ speaker: 'Rin', text: '出發了' }] });
  assert.match(r.prompt, /\[目前的前情提要\]\n舊的經過/);
  assert.match(r.prompt, /Rin：出發了/);
  assert.match(r.prompt, /併進/);
  const first = M.buildRollingSummaryPrompt({ lines: [{ speaker: 'A', text: 'x' }] });
  assert.doesNotMatch(first.prompt, /目前的前情提要/);
  const c = M.buildChapterSummaryPrompt({ chapterName: '巡演', current: '', rolling: '較早', lines: [], memories: ['Rin 怕高'] });
  assert.match(c.prompt, /本章較早的經過\]\n較早/);
  assert.match(c.prompt, /- Rin 怕高/);
  assert.doesNotMatch(c.prompt, /玩家目前寫的摘要/);
  assert.equal(M.cleanSummaryText('```\n前情提要：他們出發了\n```'), '他們出發了');
});
