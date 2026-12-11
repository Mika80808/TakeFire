/* ══════════════════════════════════════════════════════════
   cloud.js — Google 登入＋Supabase 雲端存檔的純函數層
   不碰 DOM／IDB，Node 測得到。瀏覽器端的流程在 cloud-ui.js。

   為什麼不用 supabase-js：這個專案沒有打包工具，載 CDN 又多一個外部依賴；
   我們只用到 OAuth 轉址、換 token、一張表的讀寫，直接打 REST 比較好測（E2E 可以整個 mock）。
══════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  // 專案網址與 publishable key 本來就是公開給瀏覽器用的；資料靠 RLS（只能讀寫自己的列）保護
  const SUPABASE_URL = 'https://jrnazziojohlehtuqiqe.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_uPnqLopgiysy7ThqUJJUpg_oukU2zDu';
  const TABLE = 'takefire_saves';
  const DEFAULT_SLOT = '存檔一';
  const SCHEMA_VERSION = 3;          // 與備份檔 version 相同
  const REFRESH_MARGIN_MS = 60 * 1000;

  // 會上雲端的 localStorage（與 importAllData 的 lsKeys 一致；AI 設定含金鑰，不上傳）
  const LS_KEYS = [
    ['tak_fire_v2', 'tfrp_v2'],
    ['tak_fire_v2_sys', 'tfrp_v2_sys'],
    ['tak_fire_site_v1', 'tfrp_site_v1'],
    ['tak_fire_filters_v1', 'tfrp_filters_v1'],
  ];

  /* ── 登入 ── */

  function authorizeUrl(redirectTo, base = SUPABASE_URL) {
    return `${base}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}`;
  }

  /**
   * Google 登入完轉回來時，token 或錯誤帶在網址的 hash（有時錯誤在 query）。
   * 回傳 { session } / { error } / null（不是登入轉址）
   */
  function parseAuthRedirect(hash, search, now = Date.now()) {
    const h = new URLSearchParams(String(hash || '').replace(/^#/, ''));
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    const error = h.get('error_description') || q.get('error_description') || h.get('error') || q.get('error');
    if (error) return { error };
    const access = h.get('access_token');
    if (!access) return null;
    return {
      session: sessionFromToken({
        access_token: access,
        refresh_token: h.get('refresh_token'),
        expires_in: h.get('expires_in'),
        expires_at: h.get('expires_at'),
      }, now),
    };
  }

  /** /auth/v1/token 的回應或轉址參數 → 我們存的 session */
  function sessionFromToken(t, now = Date.now()) {
    if (!t || !t.access_token) return null;
    const at = Number(t.expires_at);
    const inSec = Number(t.expires_in);
    const expiresAt = at > 0 ? at * 1000 : now + (inSec > 0 ? inSec : 3600) * 1000;
    const user = t.user ? pickUser(t.user) : null;
    return { accessToken: t.access_token, refreshToken: t.refresh_token || '', expiresAt, user };
  }

  function pickUser(u) {
    if (!u || !u.id) return null;
    const meta = u.user_metadata || {};
    return { id: u.id, email: u.email || '', name: meta.full_name || meta.name || '' };
  }

  function needsRefresh(session, now = Date.now()) {
    return !!session && (!session.expiresAt || session.expiresAt - now < REFRESH_MARGIN_MS);
  }

  /* ── 存檔內容 ── */

  /**
   * 雲端存檔＝備份檔 manifest 的子集：localStorage 四個 key＋IDB 的 messages。
   * 圖片、音樂、背景不上傳（太大），要搬那些請用匯出備份。
   * 訊息依 id 排序，雜湊才穩定
   */
  function buildCloudPayload(ls, messages) {
    const localStorage = {};
    for (const [fileKey] of LS_KEYS) {
      const v = ls[fileKey];
      if (v != null) localStorage[fileKey] = String(v);
    }
    const msgs = (messages || []).filter(m => m && m.id)
      .map(m => { const { thumb, ...rest } = m; return rest; })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { app: 'take_fire', version: SCHEMA_VERSION, kind: 'cloud', localStorage, idb: { messages: msgs } };
  }

  /** 雲端拿回來的東西先驗證再動本機資料 */
  function validateCloudPayload(p) {
    if (!p || typeof p !== 'object' || p.app !== 'take_fire') throw new Error('BAD_CLOUD_SAVE');
    const ls = p.localStorage && typeof p.localStorage === 'object' ? p.localStorage : {};
    const messages = Array.isArray(p.idb?.messages) ? p.idb.messages.filter(m => m && typeof m.id === 'string') : [];
    return { localStorage: ls, messages };
  }

  /** 本機有沒有東西：沒有就可以直接用雲端的，不必問 */
  function isEmptyPayload(p) {
    if ((p.idb?.messages || []).length) return false;
    try {
      const d = JSON.parse(p.localStorage?.tak_fire_v2 || '{}');
      return !(d.folders || []).length && !(d.memories || []).length;
    } catch { return false; }
  }

  function summarizePayload(p) {
    let folders = 0;
    try { folders = (JSON.parse(p.localStorage?.tak_fire_v2 || '{}').folders || []).length; } catch { /* 壞掉當 0 */ }
    return { messages: (p.idb?.messages || []).length, folders };
  }

  /** djb2，比對「上次同步之後有沒有變」用，不是安全用途 */
  function hashString(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return `${s.length}:${(h >>> 0).toString(36)}`;
  }
  const hashPayload = p => hashString(JSON.stringify(p));

  /**
   * 決定要做什麼。
   *   local: { hash, empty }
   *   cloud: { exists, updatedAt, hash? }   hash 只有下載過內容才知道
   *   meta : 這台裝置上次同步的紀錄 { userId, cloudUpdatedAt, lastHash }
   * 回傳 'upload' | 'download' | 'conflict' | 'adopt'（兩邊內容一樣，只記下來）| 'none'
   * 原則：只有一邊變過才自動處理；兩邊都變、或這台裝置沒跟這個帳號同步過又兩邊都有資料，交給玩家選。
   */
  function decideSync({ local, cloud, meta, userId }) {
    if (!cloud || !cloud.exists) return local.empty ? 'none' : 'upload';
    if (cloud.hash && cloud.hash === local.hash) return 'adopt';
    const known = meta && meta.userId === userId && meta.lastHash;
    if (!known) return local.empty ? 'download' : 'conflict';
    const cloudChanged = cloud.updatedAt !== meta.cloudUpdatedAt;
    const localChanged = local.hash !== meta.lastHash;
    if (cloudChanged && localChanged) return 'conflict';
    if (cloudChanged) return 'download';
    if (localChanged) return 'upload';
    return 'none';
  }

  /* ── REST 請求組裝 ── */

  function authHeaders(accessToken, key = SUPABASE_KEY) {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    if (accessToken) h.Authorization = `Bearer ${accessToken}`;
    return h;
  }

  function slotQuery(userId, slot, select) {
    return `${SUPABASE_URL}/rest/v1/${TABLE}?select=${select}`
      + `&user_id=eq.${encodeURIComponent(userId)}&slot_name=eq.${encodeURIComponent(slot)}`;
  }

  function upsertRequest(session, slot, payload, now = new Date()) {
    return {
      url: `${SUPABASE_URL}/rest/v1/${TABLE}?on_conflict=user_id,slot_name&select=updated_at`,
      init: {
        method: 'POST',
        headers: { ...authHeaders(session.accessToken), Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          user_id: session.user.id,
          slot_name: slot,
          save_data: payload,
          schema_version: SCHEMA_VERSION,
          updated_at: now.toISOString(),
        }),
      },
    };
  }

  /** Supabase／PostgREST 的錯誤 → 玩家看得懂、知道下一步的話 */
  function describeCloudError(err) {
    const status = err && err.status;
    const msg = String((err && (err.message || err.msg || err.error_description)) || '');
    if (err && err.code === 'NOT_SIGNED_IN') return '登入已失效，請重新用 Google 登入';
    if (err && err.code === 'BAD_CLOUD_SAVE') return '雲端存檔的格式不對，沒有套用（本機資料沒動）';
    if (status === 401 || status === 403) return '登入已失效或沒有權限，請登出後重新登入';
    if (status === 413) return '存檔太大，雲端不收。可以刪掉一些舊訊息，或改用匯出備份';
    if (status === 429) return '短時間內同步太多次，稍等一下再試';
    if (status >= 500) return `Supabase 那端出錯（${status}），稍後再試`;
    if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return '連不上雲端，請確認網路後再試';
    return msg ? `同步失敗：${msg}` : '同步失敗，稍後再試';
  }

  const api = {
    SUPABASE_URL, SUPABASE_KEY, TABLE, DEFAULT_SLOT, SCHEMA_VERSION, LS_KEYS,
    authorizeUrl, parseAuthRedirect, sessionFromToken, pickUser, needsRefresh,
    buildCloudPayload, validateCloudPayload, isEmptyPayload, summarizePayload, hashString, hashPayload,
    decideSync, authHeaders, slotQuery, upsertRequest, describeCloudError,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TFCLOUD = api;
})(typeof window !== 'undefined' ? window : globalThis);
