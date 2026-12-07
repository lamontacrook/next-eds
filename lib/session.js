import { cookies } from 'next/headers';
import { getPlatform } from './platform/index.js';
import { SESSION_COOKIE } from './platform/cache.js';
import { getUserById } from './db.js';

// Session cookie <-> KV lookup. session:<id> -> { userId, expiresAt } (see
// docs/superpowers/specs/2026-08-13-stacked-demo-design.md §4.3 / §5). The store's own TTL does
// the real garbage collection; expiresAt is carried in the value too and checked on read, so an
// entry the store hasn't evicted yet is still treated as expired.

export { SESSION_COOKIE };
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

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

/** @returns {Promise<string|null>} */
export async function getSessionIdFromCookies() {
  const jar = await cookies();
  return jar.get(SESSION_COOKIE)?.value ?? null;
}

/** Resolve the signed-in user from the session cookie, or null for a guest. Safe to call from
 * a Server Component (read-only cookie access) or a Route Handler.
 * @returns {Promise<object|null>}
 */
export async function getCurrentUser() {
  const sessionId = await getSessionIdFromCookies();
  if (!sessionId) return null;
  const raw = await (await getKv()).get(`session:${sessionId}`);
  if (!raw) return null;
  const { userId, expiresAt } = JSON.parse(raw);
  if (expiresAt && expiresAt < Date.now()) return null;
  return getUserById(userId);
}
