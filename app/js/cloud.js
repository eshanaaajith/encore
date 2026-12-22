// Encore's backend: Supabase Auth (email sign-in links) and its REST API, with plain fetch.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const URL0 = SUPABASE_URL.replace(/\/(rest|auth)\/v1\/?$/, '').replace(/\/+$/, ''); // accept the URL with or without /rest/v1
export const cloudReady = !!(URL0 && SUPABASE_KEY);
const LS = 'encore.auth';
let sess = null;
try { sess = JSON.parse(localStorage.getItem(LS)); } catch {}
const keep = s => { sess = s; s ? localStorage.setItem(LS, JSON.stringify(s)) : localStorage.removeItem(LS); };
const listeners = new Set();
export const onAuth = fn => listeners.add(fn);
const announce = () => listeners.forEach(f => f(user()));
export const user = () => sess?.user || null;

async function call(path, { method = 'GET', body, auth = true, prefer, timeout = 10000 } = {}) {
  const headers = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' };
  if (auth && sess) headers.Authorization = 'Bearer ' + await token();
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(URL0 + path, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const txt = await r.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!r.ok) throw new Error(data?.msg || data?.message || data?.error_description || 'Server returned ' + r.status);
  return data;
}
const fromToken = t => ({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at || Math.floor(Date.now() / 1000) + (+t.expires_in || 3600), user: t.user ? { id: t.user.id, email: t.user.email } : sess?.user });

let refreshing = null;
async function token() {
  if (sess.expires_at - 60 > Date.now() / 1000) return sess.access_token;
  refreshing ??= (async () => {
    try {
      const r = await fetch(`${URL0}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: sess.refresh_token }) });
      if (r.status === 400 || r.status === 401) { keep(null); announce(); throw new Error('Signed out: please sign in again'); }
      if (!r.ok) throw new Error('Could not refresh sign-in');
      keep(fromToken(await r.json()));
    } finally { refreshing = null; }
  })();
  await refreshing;
  return sess.access_token;
}

// The sign-in link lands back here with the tokens in the address (#access_token=...). Read and
// remove them before the router sees the hash. Returns an error message, 'signed-in' or null.
export async function finishSignIn() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (h.get('error_description')) { history.replaceState(null, '', location.pathname + '#/home'); return h.get('error_description').replace(/\+/g, ' '); }
  if (!h.get('access_token') || !cloudReady) return null;
  history.replaceState(null, '', location.pathname + '#/home');
  keep(fromToken({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: h.get('expires_in'), expires_at: +h.get('expires_at') || 0 }));
  try { const u = await call('/auth/v1/user'); keep({ ...sess, user: { id: u.id, email: u.email } }); }
  catch (e) { keep(null); return e.message; }
  announce();
  return 'signed-in';
}

export async function sendSignInLink(email) {
  const back = location.origin + location.pathname;
  await call(`/auth/v1/otp?redirect_to=${encodeURIComponent(back)}`, { method: 'POST', auth: false, body: { email, create_user: true } });
}
export async function signOut() {
  if (sess) await call('/auth/v1/logout', { method: 'POST' }).catch(() => {});
  keep(null); announce();
}

// ---- library sync: one JSON document per user
export async function pullLibrary() {
  const rows = await call(`/rest/v1/libraries?user_id=eq.${user().id}&select=data,updated_at`);
  return rows[0] || null;
}
export async function pushLibrary(data) {
  const updated_at = new Date().toISOString();
  await call('/rest/v1/libraries?on_conflict=user_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { user_id: user().id, data, updated_at } });
  return updated_at;
}

// ---- share links
export async function shareMix(name, data) {
  const rows = await call('/rest/v1/shared_mixes?select=id', { method: 'POST', prefer: 'return=representation', body: { owner: user().id, name, data } });
  return rows[0].id;
}
export async function getShared(id) {
  const rows = await call(`/rest/v1/shared_mixes?id=eq.${encodeURIComponent(id)}&select=name,data,created_at`, { auth: !!sess });
  return rows[0] || null;
}
export const shareUrl = id => `${location.origin}${location.pathname}#/shared/${id}`;
