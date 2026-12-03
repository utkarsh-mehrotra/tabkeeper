// Optional Google sign-in -> Firebase Auth via REST. Works in the page and the service worker. Never log tokens.
import { FIREBASE, GOOGLE_CLIENT_ID } from './config.js';

export const configured = () => !!(FIREBASE.apiKey && FIREBASE.projectId && GOOGLE_CLIENT_ID);
const get = async () => (await chrome.storage.local.get('auth')).auth || null;
export const user = async () => { const a = await get(); return a && { uid: a.uid, email: a.email }; };

async function post(url, body, form) {
  const r = await fetch(url, form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Sign-in error: ${j.error?.message || r.status}`), { status: r.status });
  return j;
}

export async function signIn() {
  if (!configured()) throw new Error("Cloud sync isn't configured in this build");
  const state = crypto.randomUUID(), redirect = chrome.identity.getRedirectURL();
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, response_type: 'token', scope: 'openid email profile', redirect_uri: redirect, state, prompt: 'select_account' });
  const u = new URL(await chrome.identity.launchWebAuthFlow({ url, interactive: true }));
  const p = new URLSearchParams(u.hash.slice(1) || u.search.slice(1));
  if (p.get('state') !== state) throw new Error('Sign-in failed (state mismatch)');
  const at = p.get('access_token');
  if (!at) throw new Error('Sign-in failed: ' + (p.get('error') || 'no token'));
  const r = await post(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${FIREBASE.apiKey}`,
    { postBody: `access_token=${encodeURIComponent(at)}&providerId=google.com`, requestUri: redirect, returnSecureToken: true });
  // Different account than last time on this device: drop the old account's tombstones and sync state, and let the
  // user decide (switched: true) whether to copy local sessions into the new account. Nothing syncs until then.
  const prev = (await chrome.storage.local.get('syncState')).syncState?.uid, switched = !!prev && prev !== r.localId;
  // syncState keeps only the previous uid: "Copy" then syncs fresh, "Cancel" (sign out) still detects the switch next time.
  if (switched) { await chrome.storage.local.remove('tombstones'); await chrome.storage.local.set({ syncState: { uid: prev } }); }
  await chrome.storage.local.set({ auth: { uid: r.localId, email: r.email, idToken: r.idToken, refreshToken: r.refreshToken, exp: Date.now() + r.expiresIn * 1000 } });
  return { email: r.email, switched };
}

// Valid idToken, refreshed within 2 min of expiry. null if signed out or the refresh token was rejected (revoked).
// Network errors throw (caller records them) instead of signing the user out.
let refreshing = null;
export async function token() {
  const a = await get();
  if (!a) return null;
  if (a.exp - Date.now() > 120e3) return a.idToken;
  return refreshing ??= (async () => {
    try {
      const r = await post(`https://securetoken.googleapis.com/v1/token?key=${FIREBASE.apiKey}`, { grant_type: 'refresh_token', refresh_token: a.refreshToken }, true);
      await chrome.storage.local.set({ auth: { ...a, idToken: r.id_token, refreshToken: r.refresh_token, exp: Date.now() + r.expires_in * 1000 } });
      return r.id_token;
    } catch (e) {
      if (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) { await chrome.storage.local.remove('auth'); return null; } // revoked; 408/429 are transient
      throw e;
    }
  })().finally(() => { refreshing = null; });
}

// Local sessions and tombstones stay. Only the uid of syncState is kept, to detect an account switch at next sign-in.
export const signOut = async () => {
  const uid = (await chrome.storage.local.get('syncState')).syncState?.uid;
  await chrome.storage.local.remove(['auth', 'syncState']);
  if (uid) await chrome.storage.local.set({ syncState: { uid } });
};
