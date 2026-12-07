// Structured-content normalization: da-sc JSON → app models, legacy HTML fallbacks, and the
// DA form HTML the migration script writes. Run: node --test test/catalog/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  toBoolean, toNumber, toStringList, normalizeStructuredPath,
} from '../../lib/eds/structured.js';
import {
  normalizeMenuItem, buildPalette, parseLegacyIngredients, toCents,
} from '../../lib/catalog.js';
import { normalizeSiteConfig } from '../../lib/eds/siteConfig.js';
import { EDS_ORIGIN } from '../../lib/eds/config.js';
import { toDaFormHtml, ingredientsFromTable } from '../../scripts/migrate-structured.mjs';

const sample = (path) => JSON.parse(readFileSync(new URL(`../../content-samples/${path}`, import.meta.url), 'utf8'));

test('scalar helpers accept da-sc typed values and their string forms', () => {
  assert.deepEqual(toStringList('spicy, pork ,, '), ['spicy', 'pork']);
  assert.deepEqual(toStringList([' spicy', '', 'pork']), ['spicy', 'pork']);
  assert.deepEqual(toStringList(undefined), []);
  assert.equal(toBoolean(true), true);
  assert.equal(toBoolean('TRUE'), true);
  assert.equal(toBoolean(''), false);
  assert.equal(toBoolean('yes'), false);
  assert.equal(toNumber('9.25'), 9.25);
  assert.equal(toNumber(''), null);
  assert.equal(toNumber(Number.NaN), null);
  assert.equal(toCents(9.5), 950);
  assert.equal(toCents('6.50'), 650);
  assert.equal(toCents(-1), null);
  assert.equal(normalizeStructuredPath('/menu/x.json'), 'menu/x');
});

test('normalizeMenuItem maps a da-sc menu-item doc', () => {
  const { data } = sample('menu/italian-stack.json');
  const item = normalizeMenuItem({ slug: 'italian-stack', path: '/menu/italian-stack' }, data);
  assert.deepEqual(item, {
    slug: 'italian-stack',
    path: '/menu/italian-stack',
    name: 'The Italian Stack',
    description: data.description,
    image: `${EDS_ORIGIN}/menu/assets/italian-stack.svg`,
    priceCents: 1100,
    category: 'signature',
    tags: ['spicy', 'pork'],
    special: false,
  });
});

test('normalizeMenuItem handles array tags, decoded index rows, and invalid items', () => {
  const where = { slug: 'x', path: '/menu/x' };
  const base = {
    name: 'Turkey &amp; Swiss', image: '/x.svg', price: '9.50', tags: ['a', 'b'], special: 'true', category: 'nope',
  };
  const item = normalizeMenuItem(where, base, { decode: true });
  assert.equal(item.name, 'Turkey & Swiss');
  assert.equal(item.priceCents, 950);
  assert.deepEqual(item.tags, ['a', 'b']);
  assert.equal(item.special, true);
  assert.equal(item.category, 'signature');
  assert.equal(normalizeMenuItem(where, { ...base, price: 'free' }), null);
  assert.equal(normalizeMenuItem(where, { ...base, image: '' }), null);
  assert.equal(normalizeMenuItem({ slug: '', path: '/menu' }, base), null);
  assert.equal(normalizeMenuItem(where, null), null);
});

test('buildPalette groups the structured ingredients doc', () => {
  const { data } = sample('config/ingredients.json');
  const palette = buildPalette(data.items);
  assert.equal(Object.values(palette).flat().length, data.items.length);
  assert.deepEqual(palette.bread[0], {
    id: 'sourdough', name: 'Sourdough', priceCents: 650, default: true, color: '#E0B678',
  });
  assert.equal(palette.protein.find((i) => i.name === 'Salami & Capicola').id, 'salami-capicola');
  const invalid = buildPalette([{ type: 'dessert', name: 'Cake', price: 1 }, { type: 'veg', name: '', price: 1 }]);
  assert.equal(Object.values(invalid).flat().length, 0);
});

test('parseLegacyIngredients reads the table block and published items blocks alike', () => {
  // .plain.html shape: top-level section divs, no <main>.
  const table = '<div><div class="ingredients">'
    + '<div><div>bread</div><div>Salami &amp; Capicola</div><div>4.50</div><div></div><div>#B04A3A</div></div>'
    + '<div><div>veg</div><div>Pickles</div><div>0</div><div>true</div><div>#94A94B</div></div>'
    + '</div></div>';
  const row = (k, v) => `<div><div><h3>${k}</h3></div><div><p>${v}</p></div></div>`;
  const items = '<div>'
    + `<div class="items">${row('type', 'bread')}${row('name', 'Salami &amp; Capicola')}${row('price', '4.5')}${row('color', '#B04A3A')}</div>`
    + `<div class="items">${row('type', 'veg')}${row('name', 'Pickles')}${row('price', '0')}${row('default', 'true')}${row('color', '#94A94B')}</div>`
    + '</div>';
  const bread = [{
    id: 'salami-capicola', name: 'Salami & Capicola', priceCents: 450, default: false, color: '#B04A3A',
  }];
  const veg = [{
    id: 'pickles', name: 'Pickles', priceCents: 0, default: true, color: '#94A94B',
  }];
  [table, items].forEach((html) => {
    const palette = parseLegacyIngredients(html);
    assert.deepEqual(palette.bread, bread);
    assert.deepEqual(palette.veg, veg);
  });
  assert.deepEqual(ingredientsFromTable(table).items, [
    {
      type: 'bread', name: 'Salami & Capicola', price: 4.5, default: false, color: '#B04A3A',
    },
    {
      type: 'veg', name: 'Pickles', price: 0, default: true, color: '#94A94B',
    },
  ]);
});

test('normalizeSiteConfig maps the site-config doc onto the footer model', () => {
  const { data } = sample('config/site.json');
  const model = normalizeSiteConfig(data);
  assert.equal(model.signup.heading, data.signup.heading);
  assert.match(model.signup.finePrintHtml, /<a href="\/privacy">/);
  assert.equal(model.groups.length, 4);
  assert.deepEqual(model.groups[0].links[0], { label: 'Menu', href: '/menu' });
  assert.deepEqual(model.callout, { label: 'today', value: '11:00 – 15:00' });
  assert.equal(model.legal.links.length, 5);
  assert.equal(normalizeSiteConfig({}), null);
  assert.equal(normalizeSiteConfig(null), null);
});

test('toDaFormHtml matches the DA form SDK serialization', () => {
  const doc = {
    metadata: { schemaName: 'site-config', title: 'T' },
    data: {
      groups: [{ heading: 'A & B', links: [{ label: 'x<y', href: '/x' }] }],
      hours: { label: 'today', value: '9' },
    },
  };
  // Captured from convertJsonToHtml() of https://da.live/deps/da-sc-sdk/dist/index.js.
  const row = (k, v) => `<div><div><h3>${k}</h3></div><div>${v}</div></div>`;
  const expected = '<body><header></header><main><div>'
    + `<div class="da-form">${row('x-schema-name', '<p>site-config</p>')}${row('title', '<p>T</p>')}</div>`
    + `<div class="site-config">${row('groups', '<ul><li>self://#groups-2</li></ul>')}${row('hours', '<p>self://#hours-3</p>')}</div>`
    + `<div class="links links-1">${row('label', '<p>x&lt;y</p>')}${row('href', '<p>/x</p>')}</div>`
    + `<div class="groups groups-2">${row('heading', '<p>A &amp; B</p>')}${row('links', '<ul><li>self://#links-1</li></ul>')}</div>`
    + `<div class="hours hours-3">${row('label', '<p>today</p>')}${row('value', '<p>9</p>')}</div>`
    + '</div></main><footer></footer></body>';
  assert.equal(toDaFormHtml(doc), expected);
});
