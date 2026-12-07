# Stacked — catalog content schema (DA structured content)

How the catalog and site chrome are authored as **DA structured content** — schema-based forms in
[da.live/form](https://da.live/form), delivered as typed JSON — and how the app consumes them. There
are three content types, each with a JSON Schema checked into [`content-schemas/`](../content-schemas)
and sample documents in [`content-samples/`](../content-samples):

| Type | Schema | DA doc(s) | App reader |
|---|---|---|---|
| Menu item | `menu-item` | `/menu/<slug>` (one per sandwich) | `getMenu()`, `getMenuItem()` — `lib/catalog.js` |
| Ingredients | `ingredients` | `/config/ingredients` | `getIngredients()`, `getBuilderPalette()` — `lib/catalog.js` |
| Site config | `site-config` | `/config/site` | `getSiteConfig()` — `lib/eds/siteConfig.js` |

Companion to the [demo spec](superpowers/specs/2026-08-13-stacked-demo-design.md).

## 1. How structured content works here

- **Schemas** live in DA as source docs at `/<org>/<site>/.da/forms/schemas/<name>.html` (a JSON
  Schema inside `<pre><code>`). The repo copies in `content-schemas/<name>.json` are the source of
  truth; `scripts/migrate-structured.mjs` writes them to DA.
- **Editor:** the DA site config (`admin.da.live/config/<org>/<site>`, `data` sheet) maps folders to
  the form editor with one `editor.path` row per folder (longest prefix wins):
  `/lamontacrook/next-eds/menu=https://da.live/form#` and
  `/lamontacrook/next-eds/config=https://da.live/form#`. Opening a doc there edits it as a form.
- **Storage:** a form doc is ordinary DA HTML — a `da-form` block carrying `x-schema-name` and
  `title`, a block named after the schema with one `<h3>key</h3>` | value row per field, arrays as
  `<ul>` of values or `self://#key-N` references, and one `<div class="key key-N">` block per nested
  object. On publish, EDS renders the same blocks into `.plain.html`.
- **Delivery:** [da-sc](https://da-sc.adobeaem.workers.dev) converts a published doc back to JSON:
  `GET ${DASC_ORIGIN}/${EDS_ENV}/${EDS_ORG}/${EDS_SITE}/<path>` →
  `{ "metadata": { "schemaName", "title" }, "data": { … } }`. Numbers and booleans come back typed
  (`price: 11`, `special: false`); string arrays authored as one value can come back as a comma string
  (`tags: "spicy, pork"`), so the app normalizes rather than trusting JSON types
  (`lib/eds/structured.js`: `toText`/`toNumber`/`toBoolean`/`toStringList`). da-sc answers 404 for a
  missing doc and **500** for a page that isn't a structured doc.
- **Configuration:** origins come from env (`lib/eds/config.js`, `.env.example`): `EDS_ORG`
  (`lamontacrook`), `EDS_SITE` (`next-eds`), `EDS_REF` (`main`), `EDS_ENV` (`live` | `preview`),
  optional `EDS_ORIGIN` override, `DASC_ORIGIN`, and `EDS_SITE_TOKEN` (sent as
  `Authorization: token …` to da-sc for protected sites).
- **Fallbacks:** every structured read has a legacy fallback (query-index row, delivered
  `.plain.html` table, `/footer` fragment), used when the structured doc is not published yet, has
  another schema, or da-sc errors. Pages never 500 over content.

## 2. Menu item — schema `menu-item`

- **Location:** one doc per sandwich under `/menu/<slug>` (e.g. `/menu/italian-stack`). Sample:
  [`content-samples/menu/italian-stack.json`](../content-samples/menu/italian-stack.json).
- **Listing:** the scoped `menu` index (`helix-query.yaml`, target `/menu/query-index.json`) selects
  every field out of the published `.menu-item` block, so `getMenu()` lists the whole catalog with
  **one** fetch. The `/menu` landing page and `/config/**` are excluded from it.
- **Detail:** `getMenuItem(slug)` reads the doc's JSON from da-sc, falling back to its index row.

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | display name |
| `description` | string | yes | short menu blurb |
| `image` | URL | yes | author-uploaded photo; `content.da.live/<org>/<site>/<path>` URLs (auth-gated) are rewritten to the public `EDS_ORIGIN/<path>` |
| `price` | number (USD) | yes | e.g. `11` or `9.5` |
| `category` | enum: `signature` \| `classic` \| `veg` \| `seasonal` | yes | grouping + filter |
| `tags` | string[] (da-sc: comma string) | no | e.g. `spicy, pork` |
| `special` | boolean | no | featured / sandwich of the week |

### App validation (`normalizeMenuItem` in `lib/catalog.js`)
- Require `name`, `price`, `image`; an item missing one (or with a negative/non-numeric price) is
  dropped — never a thrown error. `price` is coerced to integer cents.
- Unknown/missing `category` defaults to `signature`. `tags` accepts an array or a comma string.
- HTML entities are decoded only for values scraped from delivered HTML (index rows); da-sc JSON is
  already plain text.

## 3. Ingredients — schema `ingredients`

- **Location:** a single doc `/config/ingredients` whose `items` array holds one object per
  ingredient. Sample: [`content-samples/config/ingredients.json`](../content-samples/config/ingredients.json).
- **Read:** `getIngredients()` → `fetchStructured('config/ingredients').items`; fallback: the
  delivered `/config/ingredients.plain.html`, parsing either the legacy `Ingredients` table block
  (`type | name | price | default | color` per row) or the published structured `items` blocks.
  The raw-EDS `sandwich-builder` block reads both HTML shapes the same way.

### `items[]` fields
| Field | Type | Required | Notes |
|---|---|---|---|
| `type` | enum: `bread` \| `protein` \| `cheese` \| `veg` \| `sauce` | yes | groups the palette; drives select mode |
| `name` | string | yes | display label; also the source for the app-derived `id` |
| `price` | number (USD), ≥ 0 | yes | see pricing rule |
| `default` | boolean | no | pre-selected in the builder |
| `color` | hex color `#RRGGBB` | no | swatch color — presentational only; a row missing it still renders |

### Rules
- **Pricing:** `bread` prices are the **base price** of the build (choosing a bread sets the base);
  every other type is an **additive upcharge** (`0` = included). No separate base-price field.
- **Selection:** `bread` is single-select; every other type is multi-select (app config, keyed by type).
- **Id:** not authored — derived from `name` (lowercase, `&` → space, runs of other non-alphanumerics
  → `-`, trimmed), e.g. "Salami & Capicola" → `salami-capicola`.
- Rows with an unknown type, no name, or an invalid price are dropped.

### Parsed shape (app)
```json
{
  "bread":   [{ "id": "sourdough", "name": "Sourdough", "priceCents": 650, "default": true, "color": "#E0B678" }, ...],
  "protein": [...], "cheese": [...], "veg": [...], "sauce": [...], "extra": []
}
```

`getBuilderPalette()` groups this under a fixed, code-defined display config (label/note/select mode,
order `bread, protein, cheese, veg, sauce`), dropping empty categories. `extra` is a legacy type the
parser still accepts but `/build` never renders; the schema does not offer it.

## 4. Site config — schema `site-config`

- **Location:** `/config/site`. Sample: [`content-samples/config/site.json`](../content-samples/config/site.json).
- **Read:** `getSiteConfig()` (used by `app/(site)/layout.js` for `SiteFooter`) →
  `fetchStructured('config/site')` mapped onto the footer model; fallback: the authored `/footer`
  fragment parsed by `lib/eds/footer.js` (same model).

| Field | Type | Notes |
|---|---|---|
| `signup.heading` / `signup.body` | string | newsletter signup copy |
| `signup.finePrintHtml` | string (inline HTML) | fine print under the form; may contain links |
| `groups[]` | `{ heading, links[]: { label, href } }` | footer link columns |
| `hours` | `{ label, value }` | the hours callout (e.g. `today` / `11:00 – 15:00`) |
| `legal` | `{ copyright, links[]: { label, href } }` | legal bar |

## 5. Caching & revalidation
- Structured fetches use Next's fetch cache (ISR, `revalidate: 60`) tagged `page:<path>` plus
  `catalog` (menu, ingredients) or `site-config` (`/config/site`); HTML/index fetches keep their
  existing `catalog`/`page:<slug>` tags. `/api/revalidate` busts `page:<slug>` and `catalog` on
  publish.
- Orders capture a **price/build snapshot** at order time, so later catalog edits never rewrite history.

## 6. Authoring & migration workflow
- **Add / edit a sandwich:** create or edit `/menu/<slug>` in da.live/form with the `menu-item`
  schema, preview, publish → it appears in `/menu/query-index.json` and on `/menu`.
- **Edit ingredients / footer:** edit `/config/ingredients` or `/config/site` in da.live/form, publish.
- **Migration:** `node --env-file=.env scripts/migrate-structured.mjs [--dry-run] [--only=schemas,ingredients,site,config] [--samples]`
  writes the schemas, converts the legacy `/config/ingredients` table and `/footer` fragment into the
  structured docs (backing up originals to `.superpowers/backup/`), adds the `editor.path` row, and
  validates each doc against its schema and the DA form-SDK round trip before writing. Requires
  `DA_TOKEN` with write access; idempotent.
- All menu and ingredient content is **synthetic demonstration data**; label it as such wherever a
  visitor could mistake it for real.

## 7. Home page — authored block content

The home (`/`) is an EDS-authored page like any other, rendered by the same catch-all (see [`docs/architecture/blocks-and-rsc.md`](architecture/blocks-and-rsc.md) for the Tier-1/Tier-2 render split). Its content model, for reference alongside the catalog above:

### Sections (top to bottom)
| Section | Section Style | Content |
|---|---|---|
| Hero | *(none)* | `hero-stack` block |
| Lede | `lede` | one authored paragraph — default content, no block |
| Two ways to lunch | `home-section` | `<h2>` (default content) + `two-ways` block |
| Today's picks | `home-section` | `<h2>` (default content) + `todays-pick` block |
| How it works | `home-section` | `<h2>` (default content) + `how-it-works` block |
| Dock CTAs | *(none)* | `dock-ctas` block |

`home-section` and `lede` are Section Styles defined in `styles/styles.css`.

### Block cell contracts
| Block | Rows | Cells (in order) | Baked, not authored |
|---|---|---|---|
| `two-ways` | 2 | title, description, CTA label, CTA href | per-row index letter/color + specimen bars |
| `how-it-works` | 4 | title, description | step number `01`–`04`, from row position |
| `todays-pick` | 1 | badge, name, price, description, add-button label | stack brick colors |
| `dock-ctas` | 1–2 | label, href | — (row 1 = primary button, row 2 = optional ghost button) |

`todays-pick` and `dock-ctas` are Tier-2 registered islands (`lib/registry.js` → `components/blocks/TodaysPick.jsx` / `DockCtas.jsx`): authored the same as any block, but they only render in the Next app. On raw EDS, their `blocks/<name>/<name>.js` removes the whole section instead of decorating it — see `docs/architecture/blocks-and-rsc.md`.
