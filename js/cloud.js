/* RoarMe's Supabase (RoarWriter signs in with RoarMe accounts, like Roardino), spoken to with plain fetch so the
   app needs no library: Auth for the account, the roarwriter_scripts table for the scripts (row-level security:
   the owner and the people it is shared with, roarwriter_shares), and the Edge Function roarwriter-ai. The publishable key is public by design. */
export const SB_URL = 'https://bzmjhbnwhdwmncxkqkdl.supabase.co';
export const SB_KEY = 'sb_publishable_7mQ3e0NH5lCmdoIKx2-FUA_EgCoXx9X';
const KEY = 'roarwriter-auth';

/* Inside RoarSet (Alex, 11 Dec 2026: RoarWriter and RoarList under one roof): opened in RoarSet's frame with ?suite,
   RoarWriter keeps no account of its own. RoarSet (themadlions.com) hands it the session it is signed in with, and a
   fresh one whenever that is renewed; nothing is stored here and RoarWriter never renews it itself, so the two
   never spend the same refresh token. Only RoarSet's own pages may talk to it. */
const SUITE_ORIGIN = /^(https:\/\/(hub\.)?themadlions\.com|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
export const EMBED = (() => { try { return window.parent !== window && new URLSearchParams(location.search).has('suite'); } catch { return false; } })();
let suiteOrigin = null;
const suiteFns = new Set();
export const onSuite = (fn) => { suiteFns.add(fn); return () => suiteFns.delete(fn); };
export const toSuite = (msg) => { if (EMBED && suiteOrigin) window.parent.postMessage({ rs: 1, ...msg }, suiteOrigin); };

let session = EMBED ? null : (() => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } })();
const listeners = new Set();
export const onAuth = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
function setSession(s){
  const was = session?.user?.id || null;
  session = s && s.access_token ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), user: s.user || session?.user || null } : null;
  if (!EMBED) try { session ? localStorage.setItem(KEY, JSON.stringify(session)) : localStorage.removeItem(KEY); } catch {}
  // in RoarSet a renewed token for the same person changes nothing on the screen
  if (EMBED && was && was === (session?.user?.id || null)) return;
  listeners.forEach((fn) => fn(session));
}
if (EMBED){
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window.parent || !SUITE_ORIGIN.test(e.origin) || !d || d.rs !== 1) return;
    suiteOrigin = e.origin;
    if (d.type === 'session') return setSession(d.session || null);
    suiteFns.forEach((fn) => fn(d));
  });
  // the first word carries nothing: RoarSet answers with the session, and from then on only its origin is spoken to
  window.parent.postMessage({ rs: 1, type: 'hello' }, '*');
}
export const currentUser = () => session?.user || null;

async function call(path, { method = 'GET', body, token, headers = {} } = {}){
  const res = await fetch(SB_URL + path, {
    method,
    headers: { apikey: SB_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok){
    const msg = (data && (data.msg || data.message || data.error_description || data.error)) || `Error ${res.status}`;
    const e = new Error(msg); e.status = res.status; throw e;
  }
  return data;
}

const AUTH_ERRORS = [
  [/invalid login credentials/i, 'Wrong email or password.'],
  [/email not confirmed/i, 'Confirm your email first: open the link we sent you.'],
  [/already registered|already exists/i, 'There is already an account with this email. Sign in instead.'],
  [/password should be at least/i, 'The password needs at least 6 characters.'],
  [/rate limit|too many/i, 'Too many tries. Wait a minute and try again.'],
  [/invalid totp|invalid.*code|mfa_verification_failed/i, 'That code is not right. Type the newest one from your authenticator app.'],
  [/challenge.*expired|mfa_challenge_expired/i, 'The code took too long. Try again with a new one.'],
  [/otp_expired|token has expired|expired/i, 'The sign-in took too long. Try again.'],
];
export const authMessage = (e) => { const m = e?.message || ''; for (const [re, t] of AUTH_ERRORS) if (re.test(m)) return t; return /fetch|network/i.test(m) ? 'No connection. Check the internet and try again.' : m || 'Something went wrong.'; };

/* Two-step verification (Nov 2026): an account with a verified authenticator (TOTP) gets an aal1 session first, and
   RoarMe's data refuses it (roar_aal_ok()). Such a session is not kept: the sign-in returns { mfa } and the 6-digit
   code (verifyMfa) turns it into the aal2 session that is kept. */
const aalOf = (t) => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal || 'aal1'; } catch { return 'aal1'; } };
const totpOf = (s) => (s?.user?.factors || []).find((f) => f.factor_type === 'totp' && f.status === 'verified') || null;
function finish(s){
  if (s?.access_token && aalOf(s.access_token) !== 'aal2' && totpOf(s)) return { mfa: s };
  setSession(s);
  return { session };
}
export async function verifyMfa(pending, code){
  const f = totpOf(pending);
  const t = pending.access_token;
  const ch = await call(`/auth/v1/factors/${f.id}/challenge`, { method: 'POST', body: {}, token: t });
  const s = await call(`/auth/v1/factors/${f.id}/verify`, { method: 'POST', body: { challenge_id: ch.id, code: String(code).replace(/\D/g, '') }, token: t });
  setSession({ ...s, user: s.user || pending.user });
  return session;
}

export const signIn = async (email, password) => finish(await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }));

/* Sign in with Roar Account (Nov 2026: one sign-in for every Roar app). The Edge Function roar-connect gives a code
   and a secret, the person allows RoarWriter on themadlions.com/account/ in the browser, and polling with the
   secret then gives a one-time magic-link token, turned into a session by Auth's verify. */
const connect = (body) => call('/functions/v1/roar-connect', { method: 'POST', body });
export const connectStart = () => connect({ do: 'start', app: 'roarwriter' });
export const connectPoll = (code, secret) => connect({ do: 'poll', code, secret });
export const connectFinish = async (token_hash) => finish(await call('/auth/v1/verify', { method: 'POST', body: { type: 'magiclink', token_hash } }));
export async function signUp(email, password, name){
  const d = await call('/auth/v1/signup', { method: 'POST', body: { email, password, data: { name } } });
  if (d?.access_token) setSession(d);
  return d;
}
export const recover = (email) => call('/auth/v1/recover', { method: 'POST', body: { email } });
export async function signOut(){ if (EMBED) return toSuite({ type: 'signout' }); try { if (session) await call('/auth/v1/logout', { method: 'POST', token: session.access_token }); } catch {} setSession(null); }

let refreshing = null;
export async function token(){
  if (!session) return null;
  if (session.expires_at - 60 > Date.now() / 1000) return session.access_token;
  // in RoarSet: ask it for the renewed session and wait for it (a few seconds at most)
  if (EMBED) return new Promise((done) => {
    const fresh = () => session && session.expires_at - 60 > Date.now() / 1000;
    const started = Date.now();
    const check = setInterval(() => { if (fresh() || Date.now() - started > 8000){ clearInterval(check); done(session?.access_token || null); } }, 150);
    toSuite({ type: 'need-session' });
  });
  refreshing ||= call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh_token } })
    .then((s) => { setSession(s); return session.access_token; })
    .catch((e) => { if (e.status === 400 || e.status === 401) setSession(null); throw e; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

const rest = async (path, opts = {}) => call('/rest/v1/' + path, { ...opts, token: await token() });

const q = (v) => encodeURIComponent(v);
/* The person's name and photo are the Roar Account's own profile (roar_people, the one RoarMe and the account page change),
   not the name typed at sign-up. The last answer is kept on this device for when there is no connection. */
const WHO = 'roarwriter-who';
let who = (() => { try { return JSON.parse(localStorage.getItem(WHO) || 'null'); } catch { return null; } })();
const mine = () => (who && who.id === session?.user?.id ? who : null);
export const myName = () => mine()?.name || session?.user?.user_metadata?.name || '';
export const myPhoto = () => { const u = mine()?.photo || ''; return /^https:\/\//.test(u) ? u : ''; };
export async function readWho(){
  const id = session?.user?.id; if (!id) return;
  try {
    const p = (await rest(`roar_people?id=eq.${q(id)}&select=display_name,username,avatar_url`))[0];
    if (!p || session?.user?.id !== id) return;
    who = { id, name: p.display_name || p.username || '', photo: p.avatar_url || '' };
    if (!EMBED) try { localStorage.setItem(WHO, JSON.stringify(who)); } catch {}
  } catch { /* offline: the last known one stays */ }
}
onAuth((s) => { if (s) readWho(); else { who = null; try { localStorage.removeItem(WHO); } catch {} } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) readWho(); });

// the scripts: the list without their text (with who owns each and what the person may do), one in full, how
// new it is, a save (insert or update; the server gives the time), a delete
export async function listScripts(){
  try { return await rest('rpc/roarwriter_list', { method: 'POST', body: {} }); }
  catch (e) { if (e.status !== 404) throw e; } // before supabase/roarwriter.sql's Collaborate part is run
  return (await rest('roarwriter_scripts?select=id,title,meta,updated_at&order=updated_at.desc')).map((r) => ({ ...r, role: 'owner', owner_name: '' }));
}
export const getScript = async (id) => (await rest(`roarwriter_scripts?id=eq.${q(id)}&select=id,title,meta,data,updated_at`))[0] || null;
export const getStamp = async (id) => (await rest(`roarwriter_scripts?id=eq.${q(id)}&select=updated_at`))[0]?.updated_at || null;
export const saveScript = async (row) => (await rest('roarwriter_scripts?on_conflict=id&select=updated_at', { method: 'POST', body: row, headers: { Prefer: 'resolution=merge-duplicates,return=representation' } }))?.[0]?.updated_at || null;
export const deleteScript = (id) => rest(`roarwriter_scripts?id=eq.${q(id)}`, { method: 'DELETE' });

// Collaborate: who a script is shared with (the owner sees everyone, the others only themselves)
export async function myRole(id){ try { const r = await rest('rpc/roarwriter_role', { method: 'POST', body: { p_script: id } }); return ['owner', 'edit', 'view'].includes(r) ? r : 'owner'; } catch { return 'owner'; } }
export const listShares = (id) => rest(`roarwriter_shares?script_id=eq.${q(id)}&select=email,role,created_at&order=created_at`);
export const addShare = (id, email, role) => rest('roarwriter_shares?on_conflict=script_id,email', { method: 'POST', body: { script_id: id, email: email.trim().toLowerCase(), role }, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
export const setShareRole = (id, email, role) => rest(`roarwriter_shares?script_id=eq.${q(id)}&email=eq.${q(email)}`, { method: 'PATCH', body: { role }, headers: { Prefer: 'return=minimal' } });
export const removeShare = (id, email) => rest(`roarwriter_shares?script_id=eq.${q(id)}&email=eq.${q(email)}`, { method: 'DELETE' });

// the AI, through the Edge Function (the API key lives there, never in the app)
export async function askAI(payload){
  const t = await token();
  if (!t) throw new Error('Sign in to use the AI.');
  return call('/functions/v1/roarwriter-ai', { method: 'POST', body: payload, token: t });
}

/* Versions (Oct 2026): named copies of a script kept in the account (roarwriter_versions), for everyone it is
   shared with; before supabase/roarwriter.sql's Versions part is run the app keeps them on this device instead */
export const listVersions = (id) => rest(`roarwriter_versions?script_id=eq.${q(id)}&select=id,name,meta,by_name,created_at&order=created_at.desc&limit=200`);
export const getVersion = async (vid) => (await rest(`roarwriter_versions?id=eq.${q(vid)}&select=id,name,data,meta,by_name,created_at`))[0] || null;
export const addVersion = async (row) => (await rest('roarwriter_versions?select=id,created_at', { method: 'POST', body: row, headers: { Prefer: 'return=representation' } }))?.[0] || null;
export const deleteVersion = (vid) => rest(`roarwriter_versions?id=eq.${q(vid)}`, { method: 'DELETE' });

/* Storyboard pictures (bucket roarwriter-boards, a folder per script): sent with the account's token and read
   back the same way, so only the people the script is shared with see them */
export async function putBoardImage(path, blob){
  const res = await fetch(`${SB_URL}/storage/v1/object/roarwriter-boards/${path}`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${await token()}`, 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'true' }, body: blob });
  if (!res.ok){ const e = new Error(`Error ${res.status}`); e.status = res.status; throw e; }
}
export async function getBoardImage(path){
  const res = await fetch(`${SB_URL}/storage/v1/object/authenticated/roarwriter-boards/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${await token()}` } });
  if (!res.ok) throw new Error(`Error ${res.status}`);
  return res.blob();
}
export async function removeBoardImage(path){
  try { await fetch(`${SB_URL}/storage/v1/object/roarwriter-boards`, { method: 'DELETE', headers: { apikey: SB_KEY, Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [path] }) }); } catch {}
}

// Collaborate: where each person is (their line), every few seconds; the others seen in the last half minute
export const putPresence = async (row) => rest('roarwriter_presence?on_conflict=script_id,user_id', { method: 'POST', body: row, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
export const listPresence = (id) => rest(`roarwriter_presence?script_id=eq.${q(id)}&at=gt.${q(new Date(Date.now() - 30000).toISOString())}&select=user_id,name,email,el_id,at`);
export const leavePresence = (id) => rest(`roarwriter_presence?script_id=eq.${q(id)}&user_id=eq.${q(currentUser()?.id || '')}`, { method: 'DELETE' }).catch(() => {});
readWho();
