import { getFooter } from './fragments.js';
import { parseFooter } from './footer.js';
import {
  fetchStructured, toObjectList, toText,
} from './structured.js';

// Site chrome config (footer signup copy, link groups, hours callout, legal bar) from the DA
// `site-config` structured doc at /config/site, falling back to heuristically parsing the
// authored /footer fragment (lib/eds/footer.js). Both produce the same model SiteFooter renders.

const SITE_CONFIG_TAGS = ['site-config'];

function toLinks(value) {
  return toObjectList(value)
    .map((link) => ({ label: toText(link.label), href: toText(link.href) || '#' }))
    .filter((link) => link.label);
}

/**
 * Map a `site-config` doc's data onto the footer model (see parseFooter's return type).
 * Returns null when the doc has nothing renderable, so the caller can fall back.
 * @param {object|null} data
 * @returns {ReturnType<typeof parseFooter>}
 */
export function normalizeSiteConfig(data) {
  if (!data || typeof data !== 'object') return null;
  const { signup, hours, legal } = data;

  const model = {
    signup: signup && toText(signup.heading) ? {
      heading: toText(signup.heading),
      body: toText(signup.body),
      finePrintHtml: toText(signup.finePrintHtml),
    } : null,
    groups: toObjectList(data.groups)
      .map((group) => ({ heading: toText(group.heading), links: toLinks(group.links) }))
      .filter((group) => group.heading),
    callout: hours && toText(hours.label) && toText(hours.value)
      ? { label: toText(hours.label), value: toText(hours.value) }
      : null,
    legal: legal && toText(legal.copyright)
      ? { copyright: toText(legal.copyright), links: toLinks(legal.links) }
      : null,
  };

  const empty = !model.signup && !model.groups.length && !model.callout && !model.legal;
  return empty ? null : model;
}

/** The footer model: /config/site structured doc first, else the parsed /footer fragment. */
export async function getSiteConfig() {
  try {
    const data = await fetchStructured('config/site', { tags: SITE_CONFIG_TAGS, schema: 'site-config' });
    const model = normalizeSiteConfig(data);
    if (model) return model;
  } catch {
    // da-sc unavailable or not a structured doc — fall back to the /footer fragment.
  }
  return parseFooter(await getFooter());
}
