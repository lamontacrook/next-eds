import { getPlatform } from './platform/index.js';
import { KEY_FLAGS } from './platform/cache.js';

// Feature flags: one JSON doc in the platform KV store under key `flags` ({ loyalty: true, ... }).
// Written by POST /api/flags (admin-key gated), read here at runtime. Read directly from KV per
// request so the platform context always resolves inside request scope (an unstable_cache
// callback can run outside the request's AsyncLocalStorage on the Workers runtime, where the
// context read would throw and silently return {} — i.e. all flags OFF in prod). KV reads are
// low-latency and the app already does per-request KV reads (sessions, cart). Unknown/missing
// flags default to false; any error degrades to {} (all off) — never throws.

export const FLAGS_KEY = 'flags';
// Next data-cache tag and edge surrogate key for flag-dependent renders.
export const FLAGS_TAG = KEY_FLAGS;

/** Parse the stored flags doc; anything malformed → {}. @param {string|null} raw */
export function parseFlags(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function readFlags() {
  try {
    return parseFlags(await (await getPlatform()).kv.get(FLAGS_KEY));
  } catch {
    return {};
  }
}

/** @returns {Promise<Record<string, boolean>>} */
export async function getFlags() {
  return readFlags();
}

/** @param {string} name @returns {Promise<boolean>} */
export async function isEnabled(name) {
  return (await getFlags())[name] === true;
}
