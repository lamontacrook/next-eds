import { fetchQueryIndex } from './eds/queryIndex.js';
import { fetchPlainHtml } from './eds/fetch.js';
import { EDS_ORIGIN } from './eds/config.js';
import { parseEds } from './eds/parse.js';
import {
  fetchStructured, toBoolean, toObjectList, toStringList, toText,
} from './eds/structured.js';

// Structured-content catalog: menu items (DA `menu-item` docs under /menu/*, listed by the
// /menu/query-index.json feed) and the build-your-own ingredient palette (the DA `ingredients`
// doc at /config/ingredients). Typed JSON comes from da-sc (lib/eds/structured.js); the legacy
// delivered-HTML paths remain as fallbacks for when a structured doc isn't published (yet).
// See docs/content-schema.md. All fetches share a 'catalog' cache tag so /api/revalidate can
// bust them together. Invalid/incomplete authored rows are dropped rather than surfaced broken
// — the catalog degrades gracefully, it never throws or 500s a page.

const CATALOG_TAGS = ['catalog'];
const CATEGORIES = ['signature', 'classic', 'veg', 'seasonal'];
const INGREDIENT_TYPES = ['bread', 'protein', 'cheese', 'veg', 'sauce', 'extra'];
// Known DA schema-scaffold artifact (placeholder field values) left over from setting up the
// menu-item schema — not a real item. The real fix is deleting menu/test.html in DA; this is a
// narrow, disclosed safety net so a demo never shows it in the meantime.
const IGNORED_MENU_SLUGS = new Set(['test']);

/**
 * @typedef {{ slug: string, path: string, name: string, description: string, image: string,
 *   priceCents: number, category: string, tags: string[], special: boolean }} MenuItem
 * @typedef {{ id: string, name: string, priceCents: number, default: boolean,
 *   color: string }} Ingredient
 */

/** Parse a USD price (number, or decimal string like "11" / "8.50") to integer cents, or null
 * if invalid/negative. */
export function toCents(raw) {
  const n = typeof raw === 'number' ? raw : parseFloat(toText(raw));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** Decode the small set of named entities real authored copy is likely to contain (e.g.
 * "Turkey &amp; Swiss"), plus numeric character references (hex and decimal, e.g. "&#x26;" /
 * "&amp;#38;") — DA's editor emits numeric refs for some characters, not just named entities.
 * A full HTML-entity table isn't worth a dependency for this. Only needed for text scraped from
 * delivered HTML (query-index rows, the legacy Ingredients table) — da-sc JSON is already plain
 * text. */
function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

/** Strip tags, decode entities, and collapse whitespace to get a table cell's plain text. */
function cellText(cell) {
  if (!cell) return '';
  return decodeEntities(cell.html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Derive a stable slug id from an ingredient's authored name — e.g. "Salami & Capicola" ->
 * "salami-capicola", "Maple-pepper Glaze" -> "maple-pepper-glaze". Not authored: the Ingredients
 * block has no id column, so the app derives one to key builder selection/React lists. Matches
 * the ids the previous hand-authored content/builder-palette.json used. */
function deriveIngredientId(name) {
  return name.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Matches an asset URL authors paste straight from DA's editor, e.g.
// https://content.da.live/lamontacrook/next-eds/menu/assets/italian-stack.svg — DA's own admin
// API, which requires an authenticated session and 401s for an anonymous site visitor. Any
// asset uploaded to the content source is *also* servable straight from the EDS origin at the
// same path with no auth (e.g. https://main--next-eds--lamontacrook.aem.live/menu/assets/
// italian-stack.svg -> 200), so this rewrites to that public equivalent. Anything else
// (already-relative, or some other host entirely) passes through untouched.
const DA_ASSET_URL = /^https?:\/\/content\.da\.live\/[^/]+\/[^/]+\/(.+)$/i;

/** Rewrite a content.da.live asset URL (private, auth-gated) to its public EDS-origin
 * equivalent. Non-matching URLs (already relative, or a different host) pass through as-is.
 * @param {string} url
 * @returns {string}
 */
function toPublicAssetUrl(url) {
  const match = DA_ASSET_URL.exec(url);
  return match ? `${EDS_ORIGIN}/${match[1]}` : url;
}

/**
 * Validate + coerce one menu item's fields (from a query-index row or a da-sc `menu-item` doc)
 * into a MenuItem, or null when a required field (name, image, valid price) is missing.
 * @param {{ slug: string, path: string }} where
 * @param {Record<string, unknown>} fields raw field values (strings, or typed JSON values)
 * @param {{ decode?: boolean }} [options] decode HTML entities (for HTML-scraped values)
 * @returns {MenuItem|null}
 */
export function normalizeMenuItem({ slug, path }, fields, { decode = false } = {}) {
  if (!slug || IGNORED_MENU_SLUGS.has(slug) || !fields) return null;
  const text = (v) => (decode ? decodeEntities(toText(v)).trim() : toText(v));

  const name = text(fields.name);
  const image = text(fields.image);
  const priceCents = toCents(fields.price);
  // name, image, and a valid price are the only hard requirements (see
  // content-schema.md "App validation") — everything else has a safe default.
  if (!name || !image || priceCents === null) return null;

  const rawCategory = text(fields.category);
  return {
    slug,
    path,
    name,
    description: text(fields.description),
    image: toPublicAssetUrl(image),
    priceCents,
    category: CATEGORIES.includes(rawCategory) ? rawCategory : 'signature',
    tags: toStringList(fields.tags).map(text).filter(Boolean),
    special: toBoolean(text(fields.special)),
  };
}

/**
 * Every authored menu item, straight from the scoped /menu/query-index.json feed (it carries
 * every field — see helix-query.yaml's menu index), so listing needs one fetch, not one per item.
 * @returns {Promise<MenuItem[]>}
 */
export async function getMenu() {
  const feed = await fetchQueryIndex('menu/query-index.json', { tags: CATALOG_TAGS });

  return [...feed.entries()]
    .map(([path, row]) => normalizeMenuItem(
      { slug: path.replace(/^\/menu\/?/, ''), path },
      row,
      { decode: true },
    ))
    .filter(Boolean);
}

const SLUG_RE = /^[a-z0-9-]+$/;

/**
 * One menu item by slug: the item's own `menu-item` structured doc (da-sc JSON), falling back to
 * its /menu/query-index.json row when the doc isn't available (unpublished, da-sc error, invalid).
 * @param {string} slug
 * @returns {Promise<MenuItem|null>}
 */
export async function getMenuItem(slug) {
  if (!slug || !SLUG_RE.test(slug) || IGNORED_MENU_SLUGS.has(slug)) return null;
  const where = { slug, path: `/menu/${slug}` };
  try {
    const data = await fetchStructured(`menu/${slug}`, { tags: CATALOG_TAGS, schema: 'menu-item' });
    const item = normalizeMenuItem(where, data);
    if (item) return item;
  } catch {
    // da-sc unavailable or not a structured doc — use the index row below.
  }
  const items = await getMenu();
  return items.find((i) => i.slug === slug) ?? null;
}

function emptyPalette() {
  return {
    bread: [], protein: [], cheese: [], veg: [], sauce: [], extra: [],
  };
}

/**
 * Group validated ingredient rows into a palette. Rows with an unknown type, no name, or an
 * invalid price are dropped.
 * @param {Array<{ type?: unknown, name?: unknown, price?: unknown, default?: unknown,
 *   color?: unknown }>} rows
 */
export function buildPalette(rows) {
  const palette = emptyPalette();
  rows.forEach((row) => {
    const type = toText(row.type).toLowerCase();
    const name = toText(row.name);
    const priceCents = toCents(row.price);
    if (!INGREDIENT_TYPES.includes(type) || !name || priceCents === null) return;
    const id = deriveIngredientId(name);
    if (!id) return;
    palette[type].push({
      id,
      name,
      priceCents,
      default: toBoolean(row.default),
      // Color is presentational only, unlike the required fields above — a row missing it is
      // still kept (renderable with an empty swatch) rather than dropped.
      color: toText(row.color),
    });
  });
  return palette;
}

const paletteSize = (palette) => Object.values(palette).reduce((n, list) => n + list.length, 0);

/**
 * Legacy: read ingredient rows from delivered /config/ingredients HTML. Handles both the original
 * `Ingredients` table block (type | name | price | default | color per row) and the published
 * form of the structured doc (one `items` block per row, `<h3>key</h3>` | value pairs).
 * @param {string} html delivered .plain.html
 */
export function parseLegacyIngredients(html) {
  const blocks = parseEds(html).flatMap((section) => section.children)
    .filter((node) => node.kind === 'block');

  const itemBlocks = blocks.filter((node) => node.name === 'items');
  if (itemBlocks.length) {
    return buildPalette(itemBlocks.map((block) => Object.fromEntries(
      block.rows.filter((row) => row.length >= 2)
        .map((row) => [cellText(row[0]), cellText(row[1])]),
    )));
  }

  const table = blocks.find((node) => node.name === 'ingredients');
  if (!table) return emptyPalette();
  return buildPalette(table.rows.map((row) => ({
    type: cellText(row[0]),
    name: cellText(row[1]),
    price: cellText(row[2]),
    default: cellText(row[3]),
    color: cellText(row[4]),
  })));
}

/**
 * The ingredient palette grouped by type: the `ingredients` structured doc at
 * /config/ingredients (da-sc JSON), falling back to the delivered page's HTML. Returns an empty
 * palette (never throws) when neither is available.
 * @returns {Promise<Record<'bread'|'protein'|'cheese'|'veg'|'sauce'|'extra', Ingredient[]>>}
 */
export async function getIngredients() {
  try {
    const data = await fetchStructured('config/ingredients', { tags: CATALOG_TAGS, schema: 'ingredients' });
    const palette = buildPalette(toObjectList(data?.items));
    if (paletteSize(palette)) return palette;
  } catch {
    // Not a structured doc on this origin (da-sc 500s) or da-sc unavailable — legacy path below.
  }

  let html;
  try {
    html = await fetchPlainHtml('config/ingredients', { tags: CATALOG_TAGS });
  } catch {
    // A non-404 origin error (5xx, network) — degrade to an empty palette, same as "not
    // authored yet"; the builder must never 500 a page over a transient origin problem.
    return emptyPalette();
  }
  return html ? parseLegacyIngredients(html) : emptyPalette();
}

// Category display metadata for the /build palette: label/note/select-mode and rendered order.
// This is UI structure, not authored content, so it lives in code rather than the Ingredients
// block — composed with authored items in getBuilderPalette() below. A category absent here
// (e.g. 'extra') is simply never included in the composed palette, authored or not.
const BUILDER_CATEGORIES = [
  { key: 'bread', label: 'Bread', note: 'pick one', select: 'one' },
  { key: 'protein', label: 'Protein', note: 'stack as many as you like', select: 'many' },
  { key: 'cheese', label: 'Cheese', note: 'stack as many as you like', select: 'many' },
  { key: 'veg', label: 'Veg & pickles', note: 'free-ish', select: 'many' },
  { key: 'sauce', label: 'Sauce', note: 'one or two', select: 'many' },
];

/**
 * Compose the /build page's palette: authored ingredients (getIngredients()) grouped under the
 * fixed category display config above, in that order. A category with zero authored items is
 * dropped from the output entirely. Never throws — getIngredients() already degrades to an
 * empty palette on error/404, which composes here to an empty array.
 * @returns {Promise<Array<{ key: string, label: string, note: string, select: string,
 *   items: Ingredient[] }>>}
 */
export async function getBuilderPalette() {
  const ingredients = await getIngredients();
  return BUILDER_CATEGORIES
    .map((category) => ({ ...category, items: ingredients[category.key] || [] }))
    .filter((category) => category.items.length > 0);
}
