import { getPlatform } from './platform/index.js';

// Cart in KV, keyed by whichever identity is active: a signed-in user's id, or a guest cart
// cookie for an anonymous visitor. On sign-in, mergeGuestCartIntoUser folds the guest cart
// into the user's cart and clears the guest cookie. User and guest carts live in separate KV
// key namespaces (`cart:user:<id>` / `cart:guest:<id>`) so a forged guest-cart cookie value
// can never collide with — and read or delete — a real user's cart. See
// docs/superpowers/specs/2026-08-13-stacked-demo-design.md §4.3. The KV store comes from the
// active platform (lib/platform); cookies come from a request-scoped jar
// (lib/http/cookies.js#createCookieJar) passed in by the caller.

export const CART_COOKIE = 'stacked_cart';
const CART_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

async function getKv() {
  return (await getPlatform()).kv;
}

/** Read the guest cart cookie without creating one (used by the merge step, which must not
 * mint a fresh empty guest cart just to look for one). @returns {Promise<string|null>} */
function readGuestCartId(jar) {
  return jar.get(CART_COOKIE)?.value ?? null;
}

/** Read the guest cart cookie, creating and setting one if the visitor doesn't have one yet.
 * @returns {string} */
function getOrCreateGuestCartId(jar) {
  let id = jar.get(CART_COOKIE)?.value;
  if (!id) {
    id = crypto.randomUUID();
    jar.set(CART_COOKIE, id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(jar.secure),
      maxAge: CART_COOKIE_MAX_AGE_SECONDS,
      path: '/',
    });
  }
  return id;
}

/**
 * @param {object} jar request cookie jar
 * @param {{id:string}|null} user
 * @returns {string} the KV key for this identity's cart
 */
export function getCartKey(jar, user) {
  return user ? `cart:user:${user.id}` : `cart:guest:${getOrCreateGuestCartId(jar)}`;
}

/**
 * @param {object} jar request cookie jar
 * @param {{id:string}|null} user
 * @returns {Promise<Array>} the cart's line items, or [] if empty/never created
 */
export async function getCart(jar, user) {
  const raw = await (await getKv()).get(getCartKey(jar, user));
  return raw ? JSON.parse(raw) : [];
}

/**
 * @param {object} jar request cookie jar
 * @param {{id:string}|null} user
 * @param {Array} items
 */
export async function saveCart(jar, user, items) {
  await (await getKv()).put(getCartKey(jar, user), JSON.stringify(items));
}

/** Fold a guest's cart (if any) into the just-signed-in user's cart, then clear the guest
 * cookie. Appends guest items after the user's existing items; a no-op if there is no guest
 * cart cookie or it points at an empty/missing cart.
 * @param {object} jar request cookie jar
 * @param {string} userId
 */
export async function mergeGuestCartIntoUser(jar, userId) {
  const guestId = readGuestCartId(jar);
  if (!guestId) return;

  const kv = await getKv();
  const guestRaw = await kv.get(`cart:guest:${guestId}`);
  if (guestRaw) {
    const guestItems = JSON.parse(guestRaw);
    const userRaw = await kv.get(`cart:user:${userId}`);
    const userItems = userRaw ? JSON.parse(userRaw) : [];
    await kv.put(`cart:user:${userId}`, JSON.stringify([...userItems, ...guestItems]));
    await kv.delete(`cart:guest:${guestId}`);
  }

  jar.delete(CART_COOKIE);
}
