'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../ai.js');

test('Gemini 請求：金鑰走 header、system 放 systemInstruction、串流用 SSE', () => {
  const r = ai.buildChatRequest({ provider: 'gemini', apiKey: ' k ', model: 'gemini-3-flash-preview', system: 'SYS', prompt: 'P', stream: true, maxTokens: 999 });
  assert.equal(r.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse');
  assert.equal(r.headers['x-goog-api-key'], 'k');
  assert.ok(!r.url.includes('key='), '金鑰不該出現在網址上');
  assert.deepEqual(r.body.systemInstruction, { parts: [{ text: 'SYS' }] });
  assert.equal(r.body.contents[0].parts[0].text, 'P');
  assert.equal(r.body.generationConfig.maxOutputTokens, 999);
});

test('Gemma 不支援 systemInstruction，併進使用者訊息', () => {
  const r = ai.buildChatRequest({ provider: 'gemini', apiKey: 'k', model: 'gemma-4-31b-it', system: 'SYS', prompt: 'P' });
  assert.equal(r.body.systemInstruction, undefined);
  assert.match(r.body.contents[0].parts[0].text, /^SYS[\s\S]*P$/);
});

test('OpenAI 相容：GPT-5 用 max_completion_tokens，其他用 max_tokens', () => {
  const a = ai.buildChatRequest({ provider: 'openai', baseUrl: 'https://api.openai.com/v1/', apiKey: 'k', model: 'gpt-5', system: 'S', prompt: 'P' });
  assert.equal(a.url, 'https://api.openai.com/v1/chat/completions');
  assert.ok('max_completion_tokens' in a.body);
  assert.deepEqual(a.body.messages.map(m => m.role), ['system', 'user']);
  const b = ai.buildChatRequest({ provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat', prompt: 'P' });
  assert.ok('max_tokens' in b.body);
});

test('Anthropic：瀏覽器直連 header 與 system 欄位', () => {
  const r = ai.buildChatRequest({ provider: 'anthropic', apiKey: 'k', model: 'claude-sonnet-5', system: 'S', prompt: 'P', stream: true });
  assert.equal(r.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(r.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(r.body.system, 'S');
  assert.equal(r.body.stream, true);
});

test('串流解析：三家各自的格式，Gemini 的 thought 段落不顯示', () => {
  assert.equal(ai.extractStreamDelta('gemini', JSON.stringify({ candidates: [{ content: { parts: [{ text: '想', thought: true }, { text: '你好' }] } }] })), '你好');
  assert.equal(ai.extractStreamDelta('openai', JSON.stringify({ choices: [{ delta: { content: 'a' } }] })), 'a');
  assert.equal(ai.extractStreamDelta('openai', '[DONE]'), '');
  assert.equal(ai.extractStreamDelta('anthropic', JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'b' } })), 'b');
  assert.equal(ai.extractStreamDelta('anthropic', '{壞掉'), '');
});

test('SSE 切段保留未完成的尾段', () => {
  const { events, rest } = ai.splitSSEEvents('data: {"a":1}\n\ndata: {"b"');
  assert.deepEqual(events, ['data: {"a":1}']);
  assert.equal(rest, 'data: {"b"');
  assert.deepEqual(ai.dataLinesOf('event: x\ndata: 1\ndata: 2'), [' 1', ' 2']);
});

test('錯誤訊息：剝掉巢狀 JSON、指出下一步', () => {
  const nested = JSON.stringify({ error: { code: 404, message: JSON.stringify({ error: { message: '型號下架了' } }) } });
  assert.match(ai.describeAIError(new Error(`HTTP 404 ${nested}`)), /型號或端點不存在.*型號下架了/);
  assert.match(ai.describeAIError(new Error('NO_API_KEY')), /API Key/);
  assert.match(ai.describeAIError(new TypeError('Failed to fetch')), /連不上端點/);
  assert.equal(ai.describeAIError(Object.assign(new Error('x'), { name: 'AbortError' })), '已停止');
});

test('重試判斷：429／5xx／timeout 才重試', () => {
  assert.ok(ai.isRetryable(new Error('HTTP 429 slow down')));
  assert.ok(ai.isRetryable(new Error('HTTP 503')));
  assert.ok(ai.isRetryable(new Error('REQUEST_TIMEOUT')));
  assert.ok(!ai.isRetryable(new Error('HTTP 401 bad key')));
  assert.ok(!ai.isRetryable(Object.assign(new Error('x'), { name: 'AbortError' })));
});

test('設定正規化：壞值補預設、不改寫玩家選的型號', () => {
  assert.deepEqual(ai.normalizeConfig(null), ai.defaultConfig());
  const c = ai.normalizeConfig({ provider: 'nope', model: 'gemini-2.0-flash', maxTokens: 'abc' });
  assert.equal(c.provider, 'gemini');
  assert.equal(c.model, 'gemini-2.0-flash');
  assert.equal(c.maxTokens, ai.DEFAULT_MAX_TOKENS);
  // Gemini 端點不可改
  assert.equal(ai.normalizeConfig({ provider: 'gemini', baseUrl: 'https://evil.example' }).baseUrl, 'https://generativelanguage.googleapis.com');
});

test('換供應商：型號端點一起換，金鑰各家分開記', () => {
  let c = { ...ai.defaultConfig(), apiKey: 'G-KEY' };
  c = ai.switchProvider(c, 'openai');
  assert.equal(c.model, 'gpt-5');
  assert.equal(c.apiKey, '', '不能把 Gemini 的金鑰帶去打 OpenAI');
  c = { ...c, apiKey: 'O-KEY' };
  c = ai.switchProvider(c, 'gemini');
  assert.equal(c.apiKey, 'G-KEY');
  assert.equal(ai.switchProvider(c, 'openai').apiKey, 'O-KEY');
});

test('Prompt：團員設定進 system，章節摘要與最近對話進 prompt，空區塊省略', () => {
  const { system, prompt } = ai.buildRoleplayPrompt({
    bandName: 'Take Fire', playerName: '小米',
    members: [{ name: 'KAZO', role: 'Leader / Bass', mbti: 'ESTJ', bio: '嚴肅但照顧人' }, { name: '' }],
    chapter: { name: '第一章', summary: '初次見面', notes: [] },
    otherChapters: [{ name: '序章', summary: '樂團成立' }, { name: '空的', summary: '  ' }],
    recent: [{ speaker: '小米', text: '你好' }, { speaker: 'Take Fire', text: '「嗨」' }],
    userInput: '一起去吃飯吧',
  });
  assert.match(system, /KAZO（Leader \/ Bass／ESTJ）：嚴肅但照顧人/);
  assert.match(system, /不要替小米說話/);
  assert.doesNotMatch(system, /額外指示/);
  assert.match(prompt, /章節摘要：初次見面/);
  assert.match(prompt, /序章：樂團成立/);
  assert.doesNotMatch(prompt, /空的/);
  assert.doesNotMatch(prompt, /本章事件/);
  assert.match(prompt, /小米：你好\nTake Fire：「嗨」/);
  assert.match(prompt, /\[小米的新輸入\]\n一起去吃飯吧/);
});

test('Prompt：最近對話超過字數上限時從最舊的丟', () => {
  const long = 'x'.repeat(ai.PROMPT_LIMITS.messageChars);
  const recent = Array.from({ length: 30 }, (_, i) => ({ speaker: `S${i}`, text: long }));
  const { prompt } = ai.buildRoleplayPrompt({ recent, userInput: 'hi' });
  assert.doesNotMatch(prompt, /S0：/);
  assert.match(prompt, /S29：/);
});

test('溫度：留空不送、GPT-5 不送、Anthropic 上限 1、超出範圍夾住', () => {
  assert.equal(ai.normalizeConfig({ temperature: '' }).temperature, null);
  assert.equal(ai.normalizeConfig({ temperature: 5 }).temperature, 2);
  const g = ai.buildChatRequest({ provider: 'gemini', apiKey: 'k', model: 'gemini-3-flash-preview', prompt: 'p', temperature: 0.8 });
  assert.equal(g.body.generationConfig.temperature, 0.8);
  const none = ai.buildChatRequest({ provider: 'gemini', apiKey: 'k', model: 'gemini-3-flash-preview', prompt: 'p', temperature: null });
  assert.equal(none.body.generationConfig.temperature, undefined);
  const gpt5 = ai.buildChatRequest({ provider: 'openai', apiKey: 'k', model: 'gpt-5', prompt: 'p', temperature: 0.8 });
  assert.equal(gpt5.body.temperature, undefined);
  const ds = ai.buildChatRequest({ provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat', prompt: 'p', temperature: 1.3 });
  assert.equal(ds.body.temperature, 1.3);
  const cl = ai.buildChatRequest({ provider: 'anthropic', apiKey: 'k', model: 'claude-sonnet-5', prompt: 'p', temperature: 1.5 });
  assert.equal(cl.body.temperature, 1);
});

test('buildRoleplayPrompt: 滾動摘要放在最近對話之前，空的就省略', () => {
  const base = { bandName: 'Take Fire', members: [], recent: [{ speaker: 'A', text: 'hi' }], userInput: 'yo' };
  const withR = ai.buildRoleplayPrompt({ ...base, rollingSummary: '他們在台北練團' }).prompt;
  assert.match(withR, /本章較早的經過/);
  assert.ok(withR.indexOf('本章較早的經過') < withR.indexOf('hi'));
  assert.doesNotMatch(ai.buildRoleplayPrompt({ ...base, rollingSummary: '  ' }).prompt, /本章較早的經過/);
});
