import { getPlatform } from './platform/index.js';
import { SESSION_COOKIE } from './platform/cache.js';
import { getUserById } from './db.js';

// Session cookie <-> KV lookup. session:<id> -> { userId, expiresAt } (see
// docs/superpowers/specs/2026-08-13-stacked-demo-design.md §4.3 / §5). The store's own TTL does
// the real garbage collection; expiresAt is carried in the value too and checked on read, so an
// entry the store hasn't evicted yet is still treated as expired.
//
// Cookie access goes through a request-scoped jar (lib/http/cookies.js#createCookieJar) passed
// in by the caller — the Fastly Compute API handlers (compute-js/src/api.js).

export { SESSION_COOKIE };
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

async function getKv() {
  return (await getPlatform()).kv;
}

/**
 * @param {string} userId
 * @returns {Promise<string>} the new session id
 */
export async function createSession(userId) {
  const sessionId = crypto.randomUUID();
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  await (await getKv()).put(`session:${sessionId}`, JSON.stringify({ userId, expiresAt }), {
    ttlSeconds: SESSION_TTL_SECONDS,
  });
  return sessionId;
}

/** @param {string} sessionId */
export async function destroySession(sessionId) {
  if (!sessionId) return;
  await (await getKv()).delete(`session:${sessionId}`);
}

/** @param {{ get(name: string): { value: string }|undefined }} jar @returns {string|null} */
export function getSessionIdFromCookies(jar) {
  return jar.get(SESSION_COOKIE)?.value ?? null;
}

/** Resolve the signed-in user from the session cookie, or null for a guest.
 * @param {{ get(name: string): { value: string }|undefined }} jar
 * @returns {Promise<object|null>}
 */
export async function getCurrentUser(jar) {
  const sessionId = getSessionIdFromCookies(jar);
  if (!sessionId) return null;
  const raw = await (await getKv()).get(`session:${sessionId}`);
  if (!raw) return null;
  let session;
  try {
    session = JSON.parse(raw);
  } catch {
    return null;
  }
  if (session.expiresAt && session.expiresAt < Date.now()) return null;
  return getUserById(session.userId);
}
