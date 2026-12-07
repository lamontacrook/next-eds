import { EDS_ORIGIN } from './config.js';

/**
 * Normalize a link href or feed path to a comparable page path:
 * strip origin, query, and hash; ensure a leading slash; drop a trailing slash (except root).
 * @param {string} href
 * @returns {string}
 */
export function normalizePath(href = '') {
  if (!href) return '';
  let p = href.split('#')[0].split('?')[0];
  if (/^https?:\/\//i.test(p)) {
    try { p = new URL(p).pathname; } catch { return ''; }
  }
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p;
}

/**
 * Fetch an entire EDS query-index feed and index it by normalized path.
 *
 * query-index feeds are paginated (offset/limit/total), so we page through to get every row —
 * a single request would only return one window once a feed outgrows the page size. Cached
 * with a plain time-based revalidate (ISR); pass `tags` to also attach cache tags for
 * on-demand revalidation. Returns an empty Map if the feed is missing or malformed, so callers
 * degrade gracefully.
 * @param {string} [feedPath] path to the feed, relative to EDS_ORIGIN (default: the site-wide
 *   `query-index.json`; pass e.g. `'menu/query-index.json'` for a scoped index)
 * @param {{ tags?: string[] }} [options]
 * @returns {Promise<Map<string, object>>}
 */
export async function fetchQueryIndex(feedPath = 'query-index.json', { tags = [] } = {}) {
  const map = new Map();
  try {
    const pageSize = 1000;
    let offset = 0;
    let total = Infinity;
    while (offset < total) {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(
        `${EDS_ORIGIN}/${feedPath}?offset=${offset}&limit=${pageSize}`,
        { next: { revalidate: 60, tags } },
      );
      if (!res.ok) break;
      // eslint-disable-next-line no-await-in-loop
      const json = await res.json();
      const rows = json.data ?? [];
      total = Number.isFinite(json.total) ? json.total : rows.length;
      rows.forEach((row) => {
        if (row?.path) map.set(normalizePath(row.path), row);
      });
      if (rows.length === 0) break; // guard against a bad total
      offset += rows.length;
    }
  } catch {
    // return whatever we collected (possibly empty)
  }
  return map;
}
