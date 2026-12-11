'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cloud.js');

test('parseAuthRedirect: token、錯誤、一般網址', () => {
  const now = 1_000_000;
  const ok = C.parseAuthRedirect('#access_token=AT&refresh_token=RT&expires_in=3600&token_type=bearer', '', now);
  assert.equal(ok.session.accessToken, 'AT');
  assert.equal(ok.session.refreshToken, 'RT');
  assert.equal(ok.session.expiresAt, now + 3600_000);
  assert.deepEqual(C.parseAuthRedirect('', '?error=access_denied&error_description=Unable+to+exchange'), { error: 'Unable to exchange' });
  assert.equal(C.parseAuthRedirect('#top', ''), null);
  assert.equal(C.parseAuthRedirect('', ''), null);
});

test('needsRefresh: 一分鐘內到期就換', () => {
  assert.equal(C.needsRefresh({ expiresAt: 10_000_000 }, 10_000_000 - 120_000), false);
  assert.equal(C.needsRefresh({ expiresAt: 10_000_000 }, 10_000_000 - 30_000), true);
  assert.equal(C.needsRefresh(null), false);
});

test('buildCloudPayload: 只帶四個 key 與訊息，訊息依 id 排序、去掉縮圖', () => {
  const p = C.buildCloudPayload({ tak_fire_v2: '{"folders":[]}', tak_fire_site_v1: null, extra: 'x' },
    [{ id: 'b', lines: ['2'], thumb: 'big' }, { id: 'a', lines: ['1'] }, null]);
  assert.deepEqual(Object.keys(p.localStorage), ['tak_fire_v2']);
  assert.deepEqual(p.idb.messages.map(m => m.id), ['a', 'b']);
  assert.equal('thumb' in p.idb.messages[1], false);
  assert.equal(p.app, 'take_fire');
  assert.equal(C.hashPayload(p), C.hashPayload(C.buildCloudPayload({ tak_fire_v2: '{"folders":[]}' }, [{ id: 'a', lines: ['1'] }, { id: 'b', lines: ['2'] }])));
});

test('isEmptyPayload / summarizePayload', () => {
  assert.equal(C.isEmptyPayload(C.buildCloudPayload({}, [])), true);
  assert.equal(C.isEmptyPayload(C.buildCloudPayload({ tak_fire_v2: '{"folders":[{"id":"f"}]}' }, [])), false);
  assert.equal(C.isEmptyPayload(C.buildCloudPayload({}, [{ id: 'm' }])), false);
  assert.deepEqual(C.summarizePayload(C.buildCloudPayload({ tak_fire_v2: '{"folders":[{},{}]}' }, [{ id: 'm' }])), { messages: 1, folders: 2 });
});

test('decideSync: 只有一邊變才自動，兩邊都變交給玩家', () => {
  const meta = { userId: 'u', cloudUpdatedAt: 'T1', lastHash: 'H1' };
  const d = (local, cloud, m = meta) => C.decideSync({ local, cloud, meta: m, userId: 'u' });
  assert.equal(d({ hash: 'H1', empty: false }, { exists: false }), 'upload');
  assert.equal(d({ hash: 'H0', empty: true }, { exists: false }), 'none');
  assert.equal(d({ hash: 'H1' }, { exists: true, updatedAt: 'T1' }), 'none');
  assert.equal(d({ hash: 'H2' }, { exists: true, updatedAt: 'T1' }), 'upload');
  assert.equal(d({ hash: 'H1' }, { exists: true, updatedAt: 'T2' }), 'download');
  assert.equal(d({ hash: 'H2' }, { exists: true, updatedAt: 'T2' }), 'conflict');
  assert.equal(d({ hash: 'H2' }, { exists: true, updatedAt: 'T2', hash: 'H2' }), 'adopt');
  // 這台沒跟這個帳號同步過
  assert.equal(d({ hash: 'X', empty: true }, { exists: true, updatedAt: 'T9' }, {}), 'download');
  assert.equal(d({ hash: 'X', empty: false }, { exists: true, updatedAt: 'T9' }, {}), 'conflict');
  assert.equal(d({ hash: 'H1', empty: false }, { exists: true, updatedAt: 'T1' }, { ...meta, userId: 'other' }), 'conflict');
});

test('validateCloudPayload 與請求組裝', () => {
  assert.throws(() => C.validateCloudPayload({ app: 'newworld' }), /BAD_CLOUD_SAVE/);
  const v = C.validateCloudPayload({ app: 'take_fire', localStorage: { tak_fire_v2: '{}' }, idb: { messages: [{ id: 'a' }, { x: 1 }] } });
  assert.equal(v.messages.length, 1);
  const r = C.upsertRequest({ accessToken: 'AT', user: { id: 'U' } }, '存檔一', { app: 'take_fire' }, new Date('2026-01-01T00:00:00Z'));
  assert.match(r.url, /on_conflict=user_id,slot_name/);
  assert.equal(r.init.headers.Authorization, 'Bearer AT');
  assert.match(r.init.headers.Prefer, /merge-duplicates/);
  const body = JSON.parse(r.init.body);
  assert.equal(body.user_id, 'U');
  assert.equal(body.updated_at, '2026-01-01T00:00:00.000Z');
  assert.match(C.slotQuery('U', '存檔一', 'updated_at'), /slot_name=eq\.%E5%AD%98/);
  assert.match(C.authorizeUrl('http://x/a/'), /provider=google&redirect_to=http%3A%2F%2Fx%2Fa%2F$/);
});

test('describeCloudError 講得出下一步', () => {
  assert.match(C.describeCloudError({ status: 401 }), /重新登入/);
  assert.match(C.describeCloudError({ status: 413 }), /太大/);
  assert.match(C.describeCloudError(new TypeError('Failed to fetch')), /網路/);
});
