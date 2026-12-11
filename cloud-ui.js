/* ══════════════════════════════════════════════════════════
   cloud-ui.js — Google 登入、雲端存檔同步、雲端面板
   依賴 cloud.js（TFCLOUD）與 core.js 的 IDB／存檔函式
══════════════════════════════════════════════════════════ */

Object.assign(I18N['zh-TW'], {
  'cloud.btn': '雲端',
  'cloud.title': '雲端存檔',
  'cloud.intro': '用 Google 登入後，故事、章節、記憶與設定會存到雲端，換裝置登入同一個帳號就能接著玩。',
  'cloud.mediaNote': '圖片、音樂、背景不會上傳；要搬這些請用「匯出」備份。AI 金鑰也不會上傳。',
  'cloud.login': '用 Google 登入',
  'cloud.logout': '登出',
  'cloud.syncNow': '立即同步',
  'cloud.signedInAs': '已登入：%s',
  'cloud.auto': '自動同步（每幾分鐘、離開頁面時）',
  'cloud.never': '這台裝置還沒同步過',
  'cloud.lastSync': '上次同步：%s',
  'cloud.syncing': '同步中…',
  'cloud.uploaded': '已上傳到雲端',
  'cloud.downloaded': '已載入雲端存檔',
  'cloud.upToDate': '已是最新',
  'cloud.loginFailed': 'Google 登入失敗：%s',
  'cloud.conflictTitle': '雲端和這台裝置的進度不一樣',
  'cloud.conflictDesc': '兩邊都有還沒同步的變更，請選一邊保留。另一邊會被覆蓋；不確定的話，先按「匯出」備份這台的資料。',
  'cloud.side.cloud': '雲端（%s）',
  'cloud.side.local': '這台裝置',
  'cloud.counts': '%s 個章節、%s 則訊息',
  'cloud.useCloud': '用雲端的',
  'cloud.useLocal': '用這台的',
  'cloud.confirmCloud': '這台裝置的故事、章節、記憶會被雲端的版本取代（圖片與音樂不受影響）。確定嗎？',
  'cloud.confirmLocal': '雲端的存檔會被這台裝置的版本取代。確定嗎？',
  'cloud.reloading': '已載入雲端存檔，重新整理中…',
  'cloud.newerElsewhere': '其他裝置有新的進度',
});
Object.assign(I18N['en'], {
  'cloud.btn': 'Cloud',
  'cloud.title': 'Cloud save',
  'cloud.intro': 'Sign in with Google to keep your story, chapters, memories and settings in the cloud, and pick up on any device with the same account.',
  'cloud.mediaNote': 'Images, music and backgrounds are not uploaded; use Export to move those. Your AI key is never uploaded.',
  'cloud.login': 'Sign in with Google',
  'cloud.logout': 'Sign out',
  'cloud.syncNow': 'Sync now',
  'cloud.signedInAs': 'Signed in: %s',
  'cloud.auto': 'Auto sync (every few minutes and when leaving)',
  'cloud.never': 'This device has not synced yet',
  'cloud.lastSync': 'Last sync: %s',
  'cloud.syncing': 'Syncing…',
  'cloud.uploaded': 'Uploaded to the cloud',
  'cloud.downloaded': 'Cloud save loaded',
  'cloud.upToDate': 'Up to date',
  'cloud.loginFailed': 'Google sign-in failed: %s',
  'cloud.conflictTitle': 'The cloud and this device differ',
  'cloud.conflictDesc': 'Both have changes that were not synced. Choose one to keep; the other will be overwritten. If unsure, Export a backup of this device first.',
  'cloud.side.cloud': 'Cloud (%s)',
  'cloud.side.local': 'This device',
  'cloud.counts': '%s chapters, %s messages',
  'cloud.useCloud': 'Use cloud',
  'cloud.useLocal': 'Use this device',
  'cloud.confirmCloud': 'This device’s story, chapters and memories will be replaced by the cloud version (images and music are kept). Continue?',
  'cloud.confirmLocal': 'The cloud save will be replaced by this device’s version. Continue?',
  'cloud.reloading': 'Cloud save loaded, reloading…',
  'cloud.newerElsewhere': 'Another device has newer progress',
});

const CLOUD_SESSION_KEY = 'tfrp_cloud_session';   // 不在備份的 lsKeys 裡
const CLOUD_META_KEY = 'tfrp_cloud_meta';
const CLOUD_AUTO_MS = 3 * 60 * 1000;

const cloud = {
  session: null,
  meta: {},
  busy: false,
  status: '',
  error: '',
  conflict: null,     // { cloudPayload, cloudUpdatedAt, localPayload }
  timer: null,
};

function cloudReadJSON(key) {
  try { return JSON.parse(lsGet(key) || 'null'); } catch { return null; }
}
function cloudSaveSession() {
  if (cloud.session) lsSet(CLOUD_SESSION_KEY, JSON.stringify(cloud.session));
  else lsRemove(CLOUD_SESSION_KEY);
}
function cloudSaveMeta() { lsSet(CLOUD_META_KEY, JSON.stringify(cloud.meta)); }

/* ── HTTP ── */

async function cloudFetch(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) {
    const err = new Error((body && (body.message || body.msg || body.error_description || body.error)) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

/** 拿一個還有效的 session；快過期就先換新 token，換不到就視為登出 */
async function cloudAuth() {
  const s = cloud.session;
  if (!s) throw Object.assign(new Error('not signed in'), { code: 'NOT_SIGNED_IN' });
  if (TFCLOUD.needsRefresh(s)) {
    if (!s.refreshToken) { cloudSignOutLocal(); throw Object.assign(new Error('expired'), { code: 'NOT_SIGNED_IN' }); }
    try {
      const tok = await cloudFetch(`${TFCLOUD.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST', headers: TFCLOUD.authHeaders(null), body: JSON.stringify({ refresh_token: s.refreshToken }),
      });
      const next = TFCLOUD.sessionFromToken(tok);
      cloud.session = { ...next, user: next.user || s.user };
      cloudSaveSession();
    } catch (err) {
      // 400/401：refresh token 失效，只能重新登入；網路錯誤則保留 session 下次再試
      if (err.status === 400 || err.status === 401) cloudSignOutLocal();
      throw err.status ? Object.assign(err, { code: 'NOT_SIGNED_IN' }) : err;
    }
  }
  if (!cloud.session.user) {
    const u = await cloudFetch(`${TFCLOUD.SUPABASE_URL}/auth/v1/user`, { headers: TFCLOUD.authHeaders(cloud.session.accessToken) });
    cloud.session.user = TFCLOUD.pickUser(u);
    cloudSaveSession();
  }
  return cloud.session;
}

function cloudSignOutLocal() {
  cloud.session = null;
  cloudSaveSession();
  clearInterval(cloud.timer);
  cloud.timer = null;
  renderCloudPanel();
}

/* ── 本機存檔 ↔ 雲端存檔 ── */

async function localCloudPayload() {
  // 先把 debounce 中的存檔寫下去，雲端才拿得到最新的
  if (_savePending) saveNow();
  const ls = {};
  for (const [fileKey, localKey] of TFCLOUD.LS_KEYS) ls[fileKey] = lsGet(localKey);
  const messages = await idbGetAll('messages');
  return TFCLOUD.buildCloudPayload(ls, messages);
}

async function fetchCloudRow(session, withData) {
  const rows = await cloudFetch(
    TFCLOUD.slotQuery(session.user.id, TFCLOUD.DEFAULT_SLOT, withData ? 'updated_at,save_data' : 'updated_at'),
    { headers: TFCLOUD.authHeaders(session.accessToken) });
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function cloudUpload(session, payload, hash) {
  const { url, init } = TFCLOUD.upsertRequest(session, TFCLOUD.DEFAULT_SLOT, payload);
  const rows = await cloudFetch(url, init);
  const updatedAt = (Array.isArray(rows) && rows[0]?.updated_at) || JSON.parse(init.body).updated_at;
  cloud.meta = { ...cloud.meta, userId: session.user.id, cloudUpdatedAt: updatedAt, lastHash: hash, lastSyncAt: Date.now() };
  cloudSaveMeta();
}

/** 用雲端的覆蓋本機：先驗證、寫 localStorage 與 IDB 訊息，再重新整理讓畫面讀新資料 */
async function cloudApply(session, rawPayload, updatedAt) {
  const { localStorage: ls, messages } = TFCLOUD.validateCloudPayload(rawPayload);
  const lsBackup = TFCLOUD.LS_KEYS.map(([, k]) => [k, lsGet(k)]);
  const msgBackup = await idbGetAll('messages');
  // 取消還沒觸發的存檔，免得 reload 前把舊的記憶體狀態寫回去
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = null;
  _savePending = false;
  try {
    for (const [fileKey, localKey] of TFCLOUD.LS_KEYS) {
      if (ls[fileKey] != null) lsSet(localKey, String(ls[fileKey])); else lsRemove(localKey);
    }
    await writeStoresFromRecords({ messages }, ['messages']);
  } catch (err) {
    lsBackup.forEach(([k, v]) => (v == null ? lsRemove(k) : lsSet(k, v)));
    await writeStoresFromRecords({ messages: msgBackup }, ['messages']).catch(() => {});
    throw err;
  }
  // 雜湊用寫進本機之後的內容算（jsonb 會改 key 順序，直接算下載的會對不上）
  const hash = TFCLOUD.hashPayload(await localCloudPayload());
  cloud.meta = { ...cloud.meta, userId: session.user.id, cloudUpdatedAt: updatedAt, lastHash: hash, lastSyncAt: Date.now(), justDownloaded: true };
  cloudSaveMeta();
  window._cloudReloading = true;
  setCloudStatus(t('cloud.reloading'));
  setTimeout(() => location.reload(), 300);
}

/**
 * 同步一次。startup：剛開頁／剛登入，雲端較新就直接載入；
 * 遊戲途中雲端被別台改過，不自動蓋掉畫面，改成在面板上讓玩家選
 */
async function cloudSync({ startup = false, quiet = false } = {}) {
  if (cloud.busy || !cloud.session || window._cloudReloading) return;
  cloud.busy = true;
  cloud.error = '';
  if (!quiet) setCloudStatus(t('cloud.syncing'));
  try {
    const session = await cloudAuth();
    const localPayload = await localCloudPayload();
    const local = { hash: TFCLOUD.hashPayload(localPayload), empty: TFCLOUD.isEmptyPayload(localPayload) };
    let row = await fetchCloudRow(session, false);
    const cloudState = { exists: !!row, updatedAt: row?.updated_at };
    let action = TFCLOUD.decideSync({ local, cloud: cloudState, meta: cloud.meta, userId: session.user.id });

    let full = null;
    if (action === 'conflict' || action === 'download') {
      full = await fetchCloudRow(session, true);
      if (!full) { action = local.empty ? 'none' : 'upload'; }
      else {
        cloudState.hash = TFCLOUD.hashPayload(full.save_data);
        cloudState.updatedAt = full.updated_at;
        // 兩邊內容其實一樣（例如同一份資料在兩台都匯入過）就不必問
        const sameAsLocal = TFCLOUD.hashPayload(TFCLOUD.buildCloudPayload(full.save_data?.localStorage || {}, full.save_data?.idb?.messages)) === local.hash;
        if (sameAsLocal) action = 'adopt';
      }
    }

    if (action === 'download' && !startup) action = 'conflict-remote';
    switch (action) {
      case 'upload':
        await cloudUpload(session, localPayload, local.hash);
        setCloudStatus(quiet ? '' : t('cloud.uploaded'));
        break;
      case 'download':
        await cloudApply(session, full.save_data, full.updated_at);
        return;
      case 'adopt':
        cloud.meta = { ...cloud.meta, userId: session.user.id, cloudUpdatedAt: cloudState.updatedAt, lastHash: local.hash, lastSyncAt: Date.now() };
        cloudSaveMeta();
        setCloudStatus(quiet ? '' : t('cloud.upToDate'));
        break;
      case 'conflict':
      case 'conflict-remote':
        cloud.conflict = { cloudPayload: full.save_data, cloudUpdatedAt: full.updated_at, localPayload, remoteOnly: action === 'conflict-remote' };
        setCloudStatus(action === 'conflict-remote' ? t('cloud.newerElsewhere') : '');
        openCloudPanel();
        break;
      default:
        cloud.meta = { ...cloud.meta, lastSyncAt: Date.now() };
        cloudSaveMeta();
        setCloudStatus(quiet ? '' : t('cloud.upToDate'));
    }
  } catch (err) {
    console.warn('cloud sync failed:', err);
    cloud.error = TFCLOUD.describeCloudError(err);
    setCloudStatus('');
  } finally {
    cloud.busy = false;
    renderCloudPanel();
  }
}

function resolveConflict(useCloud) {
  if (!cloud.conflict || cloud.busy) return;
  showModal({
    title: t(useCloud ? 'cloud.useCloud' : 'cloud.useLocal'),
    desc: t(useCloud ? 'cloud.confirmCloud' : 'cloud.confirmLocal'),
    confirmText: t('modal.confirm'),
    confirmClass: 'btn-danger',
    onConfirm: () => doResolveConflict(useCloud),
  });
}

async function doResolveConflict(useCloud) {
  const c = cloud.conflict;
  if (!c || cloud.busy) return;
  cloud.busy = true;
  renderCloudPanel();
  try {
    const session = await cloudAuth();
    if (useCloud) {
      await cloudApply(session, c.cloudPayload, c.cloudUpdatedAt);
      return;
    }
    const payload = await localCloudPayload();    // 重新拿，期間可能又存了東西
    await cloudUpload(session, payload, TFCLOUD.hashPayload(payload));
    cloud.conflict = null;
    setCloudStatus(t('cloud.uploaded'));
  } catch (err) {
    console.warn('resolve conflict failed:', err);
    cloud.error = TFCLOUD.describeCloudError(err);
  } finally {
    cloud.busy = false;
    renderCloudPanel();
  }
}

function startCloudAuto() {
  clearInterval(cloud.timer);
  cloud.timer = null;
  if (!cloud.session || cloud.meta.auto === false) return;
  cloud.timer = setInterval(() => { if (!cloud.conflict) cloudSync({ quiet: true }); }, CLOUD_AUTO_MS);
}

// 離開頁面（切 App、關分頁）時順手上傳；只在「只有本機變了」時會真的送
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && cloud.session && cloud.meta.auto !== false && !cloud.conflict) {
    cloudSync({ quiet: true });
  }
});

/* ── 登入／登出 ── */

function cloudLogin() {
  const redirect = location.origin + location.pathname;
  location.href = TFCLOUD.authorizeUrl(redirect);
}

async function cloudLogout() {
  const s = cloud.session;
  cloudSignOutLocal();
  cloud.conflict = null;
  cloud.status = '';
  if (s?.accessToken) {
    fetch(`${TFCLOUD.SUPABASE_URL}/auth/v1/logout`, { method: 'POST', headers: TFCLOUD.authHeaders(s.accessToken) }).catch(() => {});
  }
  renderCloudPanel();
}

/* ── 面板 ── */

function setCloudStatus(text) {
  cloud.status = text || '';
  renderCloudPanel();
}

function openCloudPanel() {
  $('cloud-overlay').classList.add('open');
  renderCloudPanel();
}
function closeCloudPanel() { $('cloud-overlay').classList.remove('open'); }

function cloudTimeStr(v) {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d)) return '';
  return `${toDateStr(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function cloudEsc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderCloudPanel() {
  const btn = $('cloud-btn');
  if (btn) {
    btn.classList.toggle('signed-in', !!cloud.session);
    btn.classList.toggle('attention', !!cloud.conflict || !!cloud.error);
  }
  const body = $('cloud-body');
  if (!body || !$('cloud-overlay').classList.contains('open')) return;
  const s = cloud.session;
  const parts = [`<p class="cloud-intro">${cloudEsc(t('cloud.intro'))}</p>`];

  if (!s) {
    parts.push(`<button type="button" class="modal-btn btn-primary cloud-login" id="cloud-login-btn">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M21.35 11.1H12v2.98h5.35c-.23 1.4-1.64 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.96S8.78 6.26 12 6.26c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.73 3.74 14.6 2.8 12 2.8 6.92 2.8 2.8 6.92 2.8 12s4.12 9.2 9.2 9.2c5.31 0 8.83-3.73 8.83-8.99 0-.6-.06-1.06-.14-1.51z"/></svg>
      ${cloudEsc(t('cloud.login'))}</button>`);
  } else {
    const who = s.user?.email || s.user?.name || '…';
    const last = cloud.meta.userId === s.user?.id && cloud.meta.lastSyncAt
      ? tf('cloud.lastSync', cloudTimeStr(cloud.meta.lastSyncAt)) : t('cloud.never');
    parts.push(`<div class="cloud-account">
        <div><div class="cloud-who">${cloudEsc(tf('cloud.signedInAs', who))}</div><div class="cloud-sub">${cloudEsc(last)}</div></div>
        <button type="button" class="modal-btn btn-cancel" id="cloud-logout-btn">${cloudEsc(t('cloud.logout'))}</button>
      </div>`);
    if (cloud.conflict) {
      const c = cloud.conflict;
      const cs = TFCLOUD.summarizePayload(c.cloudPayload || {});
      const ls = TFCLOUD.summarizePayload(c.localPayload || {});
      parts.push(`<div class="cloud-conflict">
          <div class="cloud-conflict-title">${cloudEsc(c.remoteOnly ? t('cloud.newerElsewhere') : t('cloud.conflictTitle'))}</div>
          <div class="cloud-sub">${cloudEsc(t('cloud.conflictDesc'))}</div>
          <div class="cloud-sides">
            <div class="cloud-side"><b>${cloudEsc(tf('cloud.side.cloud', cloudTimeStr(c.cloudUpdatedAt)))}</b><span>${cloudEsc(tf('cloud.counts', cs.folders, cs.messages))}</span>
              <button type="button" class="modal-btn btn-primary" id="cloud-use-cloud">${cloudEsc(t('cloud.useCloud'))}</button></div>
            <div class="cloud-side"><b>${cloudEsc(t('cloud.side.local'))}</b><span>${cloudEsc(tf('cloud.counts', ls.folders, ls.messages))}</span>
              <button type="button" class="modal-btn btn-cancel" id="cloud-use-local">${cloudEsc(t('cloud.useLocal'))}</button></div>
          </div>
        </div>`);
    } else {
      parts.push(`<button type="button" class="modal-btn btn-primary" id="cloud-sync-btn">${cloudEsc(cloud.busy ? t('cloud.syncing') : t('cloud.syncNow'))}</button>`);
    }
    parts.push(`<label class="cloud-auto"><input type="checkbox" id="cloud-auto"${cloud.meta.auto === false ? '' : ' checked'}> ${cloudEsc(t('cloud.auto'))}</label>`);
  }
  if (cloud.error) parts.push(`<div class="cloud-error" role="alert">${cloudEsc(cloud.error)}</div>`);
  else if (cloud.status) parts.push(`<div class="cloud-status" role="status">${cloudEsc(cloud.status)}</div>`);
  parts.push(`<p class="cloud-note">${cloudEsc(t('cloud.mediaNote'))}</p>`);
  body.innerHTML = parts.join('');

  body.querySelectorAll('button').forEach(b => { if (cloud.busy && b.id !== 'cloud-logout-btn') b.disabled = true; });
  $('cloud-login-btn')?.addEventListener('click', cloudLogin);
  $('cloud-logout-btn')?.addEventListener('click', cloudLogout);
  $('cloud-sync-btn')?.addEventListener('click', () => cloudSync());
  $('cloud-use-cloud')?.addEventListener('click', () => resolveConflict(true));
  $('cloud-use-local')?.addEventListener('click', () => resolveConflict(false));
  $('cloud-auto')?.addEventListener('change', e => {
    cloud.meta = { ...cloud.meta, auto: e.target.checked };
    cloudSaveMeta();
    startCloudAuto();
  });
}

applyI18n($('cloud-btn'));
applyI18n($('cloud-overlay'));
$('cloud-btn').addEventListener('click', openCloudPanel);
$('cloud-close').addEventListener('click', closeCloudPanel);
$('cloud-overlay').addEventListener('click', e => { if (e.target === $('cloud-overlay')) closeCloudPanel(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('cloud-overlay').classList.contains('open') && $('modal-overlay').style.display !== 'flex') closeCloudPanel();
});

/* ── 開頁 ── */

(function initCloud() {
  cloud.meta = cloudReadJSON(CLOUD_META_KEY) || {};
  cloud.session = cloudReadJSON(CLOUD_SESSION_KEY);

  const redirect = TFCLOUD.parseAuthRedirect(location.hash, location.search);
  if (redirect) {
    // 不論成功失敗都把 token／錯誤從網址拿掉（會進瀏覽器紀錄）
    history.replaceState(null, '', location.pathname);
    if (redirect.session) { cloud.session = redirect.session; cloudSaveSession(); }
    if (redirect.error) { cloud.error = tf('cloud.loginFailed', redirect.error); openCloudPanel(); }
  }

  if (cloud.meta.justDownloaded) {
    delete cloud.meta.justDownloaded;
    cloudSaveMeta();
    showUndoToast(t('cloud.downloaded'));
  }

  renderCloudPanel();
  if (cloud.session) {
    // 等主程式把 IDB 與畫面都準備好再同步
    setTimeout(() => cloudSync({ startup: true, quiet: !redirect }), 1500);
    startCloudAuto();
  }
})();
