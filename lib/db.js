import { getPlatform } from './platform/index.js';

// App data access (users, saved sandwiches, orders, loyalty). Runtime-agnostic: the active
// platform (lib/platform) supplies the store — Fastly KV documents (lib/platform/kv-db.js).
// See docs/architecture/fastly-platform.md. Called from the Compute API handlers
// (compute-js/src/api.js), never from the static Next build.

/** @returns {Promise<import('./platform/index.js').PlatformDb>} */
export async function getDb() {
  return (await getPlatform()).db;
}

/**
 * @param {string} id
 * @returns {Promise<{id:string,name:string,email:string|null,avatar_initials:string,
 *   is_demo:number,loyalty_stamps:number,created_at:string}|null>}
 */
export async function getUserById(id) {
  return (await getDb()).getUserById(id);
}

/**
 * The demo sign-in list: every seeded persona, ordered for a stable UI.
 * @returns {Promise<{id:string,name:string,avatar_initials:string,loyalty_stamps:number}[]>}
 */
export async function getPersonas() {
  return (await getDb()).getPersonas();
}
