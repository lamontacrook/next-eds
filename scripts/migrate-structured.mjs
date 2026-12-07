#!/usr/bin/env node
/**
 * Convert legacy DA content into DA structured-content docs (schema-based forms) and sync the
 * DA side of the content model. See docs/content-schema.md.
 *
 * Usage (from the repo root, DA_TOKEN = IMS bearer with write on the DA org):
 *   node --env-file=.env scripts/migrate-structured.mjs --dry-run      # print, write nothing
 *   node --env-file=.env scripts/migrate-structured.mjs                # write to DA
 *   node --env-file=.env scripts/migrate-structured.mjs --only=ingredients,site
 *   node --env-file=.env scripts/migrate-structured.mjs --samples      # also refresh content-samples/
 *
 * Steps (all idempotent; each skips when DA already holds the same content):
 *   schemas      content-schemas/<name>.json → DA /.da/forms/schemas/<name>.html
 *   ingredients  DA source /config/ingredients (Ingredients table block) → `ingredients` doc at
 *                /config/ingredients (overwrites the table doc in place)
 *   site         DA source /footer (fragment) → `site-config` doc at /config/site (/footer stays,
 *                it still drives the raw-EDS footer block)
 *   config       ensure the DA site config has editor.path <org>/<site>/config → da.live/form
 *
 * Reads DA *source* (admin.da.live), never the published copy (aem.live may be stale). Before
 * overwriting any existing DA doc/config, the original is saved under .superpowers/backup/.
 * Generated HTML mirrors what DA's form editor writes (same structure as its da-sc SDK
 * convertJsonToHtml); before writing, each doc is round-tripped through that SDK (loaded from
 * da.live): it must validate against content-schemas/<schema>.json and convert back to exactly
 * the intended JSON — pass --no-verify to skip.
 */

import {
  existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'node-html-parser';
import { parseFooter } from '../lib/eds/footer.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKUP_DIR = join(ROOT, '.superpowers', 'backup');
const DA_ADMIN = 'https://admin.da.live';
const SDK_URL = 'https://da.live/deps/da-sc-sdk/dist/index.js';
const FORM_EDITOR = 'https://da.live/form#';

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v) => v === undefined || v === null || v === ''
  || (Array.isArray(v) && v.length === 0);

/**
 * Serialize a structured doc the way DA's form editor does: a `da-form` block (x-schema-name,
 * title), a root block named after the schema with one `<h3>key</h3>` | value row per field,
 * and one extra block per nested object (`<key> <key>-<n>`, numbered in post-order) referenced
 * as `self://#<key>-<n>`. Arrays render as `<ul>`; empty strings/arrays are omitted.
 * @param {{ metadata: { schemaName: string, title: string }, data: object }} doc
 * @returns {string}
 */
export function toDaFormHtml({ metadata: { schemaName, title }, data }) {
  let counter = 0;
  const blocks = [];
  const row = (key, valueHtml) => `<div><div><h3>${escapeHtml(key)}</h3></div><div>${valueHtml}</div></div>`;
  let rows;
  const emitBlock = (key, obj) => {
    const inner = rows(obj);
    counter += 1;
    const id = `${key}-${counter}`;
    blocks.push(`<div class="${key} ${id}">${inner}</div>`);
    return id;
  };
  const cell = (key, value) => {
    if (Array.isArray(value)) {
      return `<ul>${value.map((v) => `<li>${isObject(v) ? `self://#${emitBlock(key, v)}` : escapeHtml(v)}</li>`).join('')}</ul>`;
    }
    if (isObject(value)) return `<p>self://#${emitBlock(key, value)}</p>`;
    return `<p>${escapeHtml(value)}</p>`;
  };
  rows = (obj) => Object.entries(obj)
    .filter(([, v]) => !isEmpty(v))
    .map(([k, v]) => row(k, cell(k, v)))
    .join('');

  const root = rows(data);
  const form = row('x-schema-name', `<p>${escapeHtml(schemaName)}</p>`) + row('title', `<p>${escapeHtml(title)}</p>`);
  return `<body><header></header><main><div><div class="da-form">${form}</div><div class="${schemaName}">${root}</div>${blocks.join('')}</div></main><footer></footer></body>`;
}

/** DA stores a form schema as a doc whose only content is the JSON in a <pre><code>. */
export function toDaSchemaHtml(schema) {
  return `<body><header></header><main><div><pre><code>${escapeHtml(JSON.stringify(schema, null, 2))}</code></pre></div></main><footer></footer></body>`;
}

// DA's schema editor writes the JSON unescaped (e.g. a literal "<slug>" in a description), so
// read the raw <code> contents rather than parsing them as HTML.
function readDaSchemaJson(html) {
  const raw = /<code>([\s\S]*)<\/code>/.exec(html)?.[1];
  if (!raw) return null;
  const text = raw.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  try { return JSON.parse(text); } catch { return null; }
}

const isStructuredHtml = (html) => /class="da-form"/.test(html);

/**
 * Ingredients table block (rows: type | name | price | default | color) → `ingredients` data.
 * Values are kept 1:1; only types change (price → number, default → boolean).
 * @param {string} html DA source of /config/ingredients
 */
export function ingredientsFromTable(html) {
  const block = parse(html).querySelector('div.ingredients');
  if (!block) throw new Error('no Ingredients table block in /config/ingredients source');
  const items = block.childNodes.filter((n) => n.tagName === 'DIV').map((rowEl, i) => {
    const cells = rowEl.childNodes.filter((n) => n.tagName === 'DIV').map((c) => c.text.trim());
    const [type, name, price, dflt, color] = cells;
    const n = Number(price);
    if (!type || !name || price === '' || !Number.isFinite(n)) {
      throw new Error(`ingredients row ${i + 1} is incomplete: ${JSON.stringify(cells)}`);
    }
    const item = {
      type, name, price: n, default: (dflt || '').toLowerCase() === 'true',
    };
    if (color) item.color = color;
    return item;
  });
  return { items };
}

/**
 * /footer fragment → `site-config` data, via the same parser the app used for /footer, so the
 * values are exactly what the footer rendered before.
 * @param {string} html DA source of /footer
 */
export function siteConfigFromFooter(html) {
  const main = parse(html).querySelector('main');
  const model = parseFooter(main ? main.innerHTML : html);
  if (!model) throw new Error('could not parse /footer source');
  const data = {};
  if (model.signup) data.signup = model.signup;
  if (model.groups.length) data.groups = model.groups;
  if (model.callout) data.hours = model.callout;
  if (model.legal) data.legal = model.legal;
  return data;
}

// --- DA admin API -------------------------------------------------------------------------

function daClient(token, org, site) {
  const auth = { Authorization: `Bearer ${token}` };
  const sourceUrl = (path) => `${DA_ADMIN}/source/${org}/${site}/${path}.html`;
  return {
    async getSource(path) {
      const res = await fetch(sourceUrl(path), { headers: auth });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GET source ${path}: ${res.status}`);
      return res.text();
    },
    async putSource(path, html) {
      const body = new FormData();
      body.append('data', new Blob([html], { type: 'text/html' }));
      const res = await fetch(sourceUrl(path), { method: 'PUT', headers: auth, body });
      if (!res.ok) throw new Error(`PUT source ${path}: ${res.status} ${await res.text()}`);
    },
    async getConfig() {
      const res = await fetch(`${DA_ADMIN}/config/${org}/${site}`, { headers: auth });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GET config: ${res.status}`);
      return res.json();
    },
    async postConfig(config) {
      const body = new FormData();
      body.append('config', JSON.stringify(config));
      const res = await fetch(`${DA_ADMIN}/config/${org}/${site}`, { method: 'POST', headers: auth, body });
      if (!res.ok) throw new Error(`POST config: ${res.status} ${await res.text()}`);
    },
  };
}

/** Save the original before it's overwritten; never clobber an earlier backup. */
function backup(relPath, content) {
  let file = join(BACKUP_DIR, relPath);
  if (existsSync(file)) file = file.replace(/(\.[a-z]+)$/, `.${Date.now()}$1`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

async function loadSdk() {
  const res = await fetch(SDK_URL);
  if (!res.ok) throw new Error(`load ${SDK_URL}: ${res.status}`);
  const src = await res.text();
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

function verifyDoc(sdk, doc, html) {
  const schema = JSON.parse(readFileSync(join(ROOT, 'content-schemas', `${doc.metadata.schemaName}.json`), 'utf8'));
  const { errors } = sdk.createEngine({ schema, document: doc }).getState().validation;
  if (Object.keys(errors).length) throw new Error(`schema validation failed: ${JSON.stringify(errors)}`);
  const back = sdk.convertHtmlToJson({ html });
  if (back.error) throw new Error(`SDK could not parse generated HTML: ${back.error}`);
  if (!isDeepStrictEqual(back.json, doc)) {
    throw new Error(`round-trip mismatch:\n${JSON.stringify(back.json)}\n!=\n${JSON.stringify(doc)}`);
  }
  const sdkHtml = sdk.convertJsonToHtml({ json: doc }).html;
  return `schema-valid; ${sdkHtml === html ? 'identical to DA SDK output' : 'round-trips (markup differs from SDK)'}`;
}

// --- steps --------------------------------------------------------------------------------

async function writeDoc(ctx, path, doc) {
  const html = toDaFormHtml(doc);
  if (ctx.sdk) ctx.log(`  verify: ${verifyDoc(ctx.sdk, doc, html)}`);
  const existing = await ctx.da.getSource(path);
  if (existing !== null && existing.trim() === html) {
    ctx.log(`  /${path}: unchanged, skipping`);
    return;
  }
  if (ctx.dryRun) {
    ctx.log(`  [dry-run] would ${existing === null ? 'create' : 'overwrite'} /${path} (${html.length} bytes)`);
    return;
  }
  if (existing !== null) ctx.log(`  backup: ${backup(`${path}.html`, existing)}`);
  await ctx.da.putSource(path, html);
  const readBack = await ctx.da.getSource(path);
  if (!readBack?.includes(`<div class="${doc.metadata.schemaName}">`)) {
    throw new Error(`/${path}: read-back does not contain the ${doc.metadata.schemaName} doc`);
  }
  ctx.log(`  wrote /${path}`);
}

const STEPS = {
  async schemas(ctx) {
    const dir = join(ROOT, 'content-schemas');
    const names = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
    for (const name of names) {
      const schema = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8'));
      const path = `.da/forms/schemas/${name}`;
      // eslint-disable-next-line no-await-in-loop
      const existing = await ctx.da.getSource(path);
      if (existing !== null && isDeepStrictEqual(readDaSchemaJson(existing), schema)) {
        ctx.log(`  schema ${name}: unchanged`);
      } else if (ctx.dryRun) {
        ctx.log(`  [dry-run] would ${existing === null ? 'create' : 'update'} schema ${name}`);
      } else {
        if (existing !== null) ctx.log(`  backup: ${backup(`${path}.html`, existing)}`);
        // eslint-disable-next-line no-await-in-loop
        await ctx.da.putSource(path, toDaSchemaHtml(schema));
        ctx.log(`  wrote schema ${name}`);
      }
    }
  },

  async ingredients(ctx) {
    let source = await ctx.da.getSource('config/ingredients');
    if (source === null) throw new Error('/config/ingredients not found in DA');
    if (isStructuredHtml(source)) {
      // Already converted: re-derive from the backed-up original table, if we have it.
      const original = join(BACKUP_DIR, 'config/ingredients.html');
      if (!existsSync(original)) {
        ctx.log('  /config/ingredients is already structured and no backup exists; skipping');
        return null;
      }
      ctx.log(`  source already structured; using ${original}`);
      source = readFileSync(original, 'utf8');
    }
    const doc = { metadata: { schemaName: 'ingredients', title: 'Ingredients' }, data: ingredientsFromTable(source) };
    ctx.log(`  ${doc.data.items.length} ingredient rows`);
    await writeDoc(ctx, 'config/ingredients', doc);
    return doc;
  },

  async site(ctx) {
    const source = await ctx.da.getSource('footer');
    if (source === null) throw new Error('/footer not found in DA');
    const doc = { metadata: { schemaName: 'site-config', title: 'Site config' }, data: siteConfigFromFooter(source) };
    ctx.log(`  ${doc.data.groups?.length ?? 0} link groups, ${doc.data.legal?.links?.length ?? 0} legal links`);
    await writeDoc(ctx, 'config/site', doc);
    return doc;
  },

  async config(ctx) {
    const config = await ctx.da.getConfig();
    if (!config?.data?.data) throw new Error('DA site config missing or not a multi-sheet');
    const value = `/${ctx.org}/${ctx.site}/config=${FORM_EDITOR}`;
    const rows = config.data.data;
    if (rows.some((r) => r.key === 'editor.path' && r.value === value)) {
      ctx.log(`  editor.path ${value}: present`);
      return;
    }
    if (ctx.dryRun) {
      ctx.log(`  [dry-run] would add editor.path ${value}`);
      return;
    }
    ctx.log(`  backup: ${backup(`config.${ctx.org}.${ctx.site}.json`, JSON.stringify(config, null, 2))}`);
    rows.push({ key: 'editor.path', value });
    config.data.total = rows.length;
    config.data.limit = rows.length;
    await ctx.da.postConfig(config);
    const after = await ctx.da.getConfig();
    if (!after?.data?.data?.some((r) => r.key === 'editor.path' && r.value === value)) {
      throw new Error('editor.path not present after POST');
    }
    ctx.log(`  added editor.path ${value} (${after.data.data.length} rows)`);
  },
};

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(`--${name}`);
  const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',');
  const token = process.env.DA_TOKEN;
  if (!token) throw new Error('DA_TOKEN is not set (use node --env-file=.env …)');

  const org = process.env.EDS_ORG || 'lamontacrook';
  const site = process.env.EDS_SITE || 'next-eds';
  const ctx = {
    org, site, dryRun: flag('dry-run'), da: daClient(token, org, site), log: (m) => console.log(m),
  };
  if (!flag('no-verify')) ctx.sdk = await loadSdk();
  ctx.log(`DA ${org}/${site}${ctx.dryRun ? ' (dry run)' : ''}`);

  const docs = {};
  for (const step of Object.keys(STEPS).filter((s) => !only || only.includes(s))) {
    ctx.log(`${step}:`);
    // eslint-disable-next-line no-await-in-loop
    docs[step] = await STEPS[step](ctx);
  }

  if (flag('samples')) {
    const out = { ingredients: 'content-samples/config/ingredients.json', site: 'content-samples/config/site.json' };
    Object.entries(out).filter(([k]) => docs[k]).forEach(([k, file]) => {
      writeFileSync(join(ROOT, file), `${JSON.stringify(docs[k], null, 2)}\n`);
      ctx.log(`sample: ${file}`);
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
