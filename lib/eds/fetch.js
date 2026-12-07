import { EDS_ORIGIN } from './config.js';

// Content origin for EDS-delivered markup (*.aem.page = preview, *.aem.live = published), derived
// from EDS_ORG / EDS_SITE / EDS_REF / EDS_ENV (or an explicit EDS_ORIGIN) — see lib/eds/config.js.

/**
 * Fetch the delivered semantic HTML body for a page (the same artifact aem.js decorates).
 * @param {string} slug e.g. '' for index, or 'path/to/page'
 * @param {{ tags?: string[] }} [options] extra cache tags to attach alongside `page:<slug>`
 *   (e.g. `{ tags: ['catalog'] }` for the shared structured-content catalog pages)
 * @returns {Promise<string|null>} the raw .plain.html body, or null if the page doesn't exist (404)
 */
export async function fetchPlainHtml(slug = '', { tags = [] } = {}) {
  const path = slug ? `${slug}.plain.html` : 'index.plain.html';
  const res = await fetch(`${EDS_ORIGIN}/${path}`, {
    // ISR: cache and revalidate. Production would purge via a publish webhook + revalidateTag.
    next: { revalidate: 60, tags: [`page:${slug || 'index'}`, ...tags] },
  });
  // A missing page (or a non-page request like /favicon.ico) → let the caller 404, not 500.
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`EDS fetch failed: ${res.status} for /${path}`);
  const html = await res.text();
  // Delivered markup uses relative asset URLs (./media_…) that must resolve against
  // the EDS origin, not the Next.js page URL.
  return html.replace(/(src|srcset)="\.\//g, `$1="${EDS_ORIGIN}/`);
}

export { EDS_ORIGIN };
