// Minimal request-scoped cookie jar for plain Request → Response handlers (the Fastly Compute
// API in compute-js/). Same surface as the slice of Next's cookies() the app used:
// get(name) → { value } | undefined, set(name, value, opts), delete(name). Writes are collected
// and emitted as Set-Cookie headers by applyTo(response).

export function parseCookieHeader(header = '') {
  const out = new Map();
  String(header || '').split(/;\s*/).forEach((part) => {
    const eq = part.indexOf('=');
    if (eq <= 0) return;
    const name = part.slice(0, eq).trim();
    if (!name || out.has(name)) return;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    out.set(name, value);
  });
  return out;
}

/**
 * @param {string} name
 * @param {string} value
 * @param {{ httpOnly?: boolean, secure?: boolean, sameSite?: string, maxAge?: number,
 *   path?: string, expires?: Date }} [opts]
 */
export function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
  parts.push(`Path=${opts.path || '/'}`);
  if (opts.httpOnly) parts.push('HttpOnly');
  if (opts.secure) parts.push('Secure');
  if (opts.sameSite) parts.push(`SameSite=${opts.sameSite[0].toUpperCase()}${opts.sameSite.slice(1).toLowerCase()}`);
  return parts.join('; ');
}

/**
 * @param {Request} request
 * @returns {{ get(name: string): { value: string }|undefined, set(name: string, value: string,
 *   opts?: object): void, delete(name: string): void, secure: boolean,
 *   applyTo(response: Response): Response }}
 */
export function createCookieJar(request) {
  const values = parseCookieHeader(request.headers.get('cookie'));
  const writes = new Map();
  const secure = new URL(request.url).protocol === 'https:';
  return {
    secure,
    get(name) {
      return values.has(name) ? { name, value: values.get(name) } : undefined;
    },
    set(name, value, opts = {}) {
      values.set(name, value);
      writes.set(name, serializeCookie(name, value, { path: '/', ...opts }));
    },
    delete(name) {
      values.delete(name);
      writes.set(name, serializeCookie(name, '', { path: '/', maxAge: 0, expires: new Date(0) }));
    },
    applyTo(response) {
      writes.forEach((cookie) => response.headers.append('set-cookie', cookie));
      return response;
    },
  };
}
