import {
  DASC_ORIGIN, EDS_ENV, EDS_ORG, EDS_SITE, EDS_SITE_TOKEN,
} from './config.js';

// DA structured content (schema-based docs authored in da.live/form) delivered as JSON by da-sc:
//   GET ${DASC_ORIGIN}/${EDS_ENV}/${EDS_ORG}/${EDS_SITE}/<path>
//   → { metadata: { schemaName, title }, data: { …fields } }
// da-sc types leaf values from the HTML (numbers, booleans) but not consistently from the schema —
// e.g. a `tags` array field authored as one comma string comes back as a string — so consumers
// should normalize with the helpers below rather than trust the JSON types blindly.

/** Strip slashes and a trailing .json/.html so 'menu/x', '/menu/x.json' etc. map to one key. */
export function normalizeStructuredPath(path = '') {
  return String(path).replace(/^\/+|\/+$/g, '').replace(/\.(json|html)$/, '');
}

/** @param {string} path */
export function structuredUrl(path) {
  return `${DASC_ORIGIN}/${EDS_ENV}/${EDS_ORG}/${EDS_SITE}/${normalizeStructuredPath(path)}`;
}

/**
 * Fetch a structured-content doc's `data`.
 * Cached like fetchPlainHtml (ISR + `page:<path>` tag, so /api/revalidate busts it on publish).
 * @param {string} path doc path, e.g. 'menu/italian-stack' or 'config/ingredients'
 * @param {{ tags?: string[], schema?: string }} [options] extra cache tags; `schema` rejects a doc
 *   whose metadata.schemaName differs (returns null), so a stale/foreign doc is never misread
 * @returns {Promise<object|null>} the doc's `data`, or null when it doesn't exist (404) or is
 *   another schema. Throws on other origin errors (da-sc 500s for a non-structured doc) — callers
 *   decide how to fall back.
 */
export async function fetchStructured(path, { tags = [], schema } = {}) {
  const key = normalizeStructuredPath(path);
  const headers = { accept: 'application/json' };
  if (EDS_SITE_TOKEN) headers.authorization = `token ${EDS_SITE_TOKEN}`;
  const res = await fetch(structuredUrl(key), {
    headers,
    next: { revalidate: 60, tags: [`page:${key}`, ...tags] },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`da-sc fetch failed: ${res.status} for /${key}`);
  const json = await res.json();
  if (schema && json?.metadata?.schemaName !== schema) return null;
  const data = json?.data;
  return data && typeof data === 'object' ? data : null;
}

/** Trimmed string, or '' for null/undefined/non-scalar values. */
export function toText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** A finite number from a number or numeric string, else null. */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = toText(value);
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** true for `true` / "true" (any case); everything else is false. */
export function toBoolean(value) {
  return value === true || toText(value).toLowerCase() === 'true';
}

/** An array of non-empty trimmed strings from an array or a comma-separated string. */
export function toStringList(value) {
  const parts = Array.isArray(value) ? value : toText(value).split(',');
  return parts.map(toText).filter(Boolean);
}

/** An array of plain objects (drops anything else); [] when the value isn't an array. */
export function toObjectList(value) {
  return Array.isArray(value) ? value.filter((v) => v && typeof v === 'object' && !Array.isArray(v)) : [];
}
