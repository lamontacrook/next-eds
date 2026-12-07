// Fastly purge-by-surrogate-key (batch): POST /service/<id>/purge with a space-separated
// `Surrogate-Key` header. https://www.fastly.com/documentation/reference/api/purging/
// Soft purge by default: objects are marked stale rather than evicted, so with the HTML
// `stale-while-revalidate` (lib/platform/cache.js) a purge never stampedes the origin.

export const FASTLY_API = 'https://api.fastly.com';
export const MAX_KEYS_PER_PURGE = 256;

/**
 * @param {{
 *   getServiceId: () => Promise<string|undefined>,
 *   getToken: () => Promise<string|undefined>,
 *   fetchImpl?: typeof fetch,
 *   backend?: string,   // Fastly Compute named backend for api.fastly.com
 *   soft?: boolean,
 *   apiBase?: string,
 * }} opts
 * @returns {(keys: string[]) => Promise<{ ok: boolean, purged?: string[], skipped?: string,
 *   status?: number, soft?: boolean }>}
 */
export function createFastlyPurger({
  getServiceId, getToken, fetchImpl, backend, soft = true, apiBase = FASTLY_API,
}) {
  const doFetch = fetchImpl || ((url, init) => fetch(url, init));
  return async function purge(keys) {
    const unique = [...new Set((keys || []).filter(Boolean))];
    if (!unique.length) return { ok: true, purged: [], soft };

    const [serviceId, token] = await Promise.all([getServiceId(), getToken()]);
    if (!serviceId || !token) {
      return { ok: false, purged: [], skipped: 'FASTLY_SERVICE_ID or FASTLY_PURGE_TOKEN not configured' };
    }

    const purged = [];
    for (let i = 0; i < unique.length; i += MAX_KEYS_PER_PURGE) {
      const batch = unique.slice(i, i + MAX_KEYS_PER_PURGE);
      const headers = {
        'Fastly-Key': token,
        'Surrogate-Key': batch.join(' '),
        Accept: 'application/json',
      };
      if (soft) headers['Fastly-Soft-Purge'] = '1';
      const init = { method: 'POST', headers };
      if (backend) init.backend = backend;
      // eslint-disable-next-line no-await-in-loop -- batches are sequential by design
      const res = await doFetch(`${apiBase}/service/${encodeURIComponent(serviceId)}/purge`, init);
      if (!res.ok) return { ok: false, status: res.status, purged, soft };
      purged.push(...batch);
    }
    return { ok: true, purged, soft };
  };
}
