// Single source of truth for where content comes from. Everything is derived from a few env vars
// (see .env.example) so pointing the app at another DA org/site, branch, or preview vs live content
// is configuration, not code:
//
//   EDS_ORG / EDS_SITE / EDS_REF  → https://<ref>--<site>--<org>.aem.<page|live>
//   EDS_ENV  live (default) | preview  — selects .aem.live vs .aem.page, and the da-sc
//            structured-content partition (/live/… vs /preview/…)
//   EDS_ORIGIN       explicit override of the derived EDS origin (e.g. a CDN in front of it)
//   DASC_ORIGIN      DA structured-content JSON delivery (default https://da-sc.adobeaem.workers.dev)
//   EDS_SITE_TOKEN   optional site token, sent as `Authorization: token …` to da-sc for protected sites
//
// Read once at module load from process.env (server-only: none of these are NEXT_PUBLIC_).

const env = (name) => (process.env[name] || '').trim();
const trimSlash = (url) => url.replace(/\/+$/, '');

export const EDS_ORG = env('EDS_ORG') || 'lamontacrook';
export const EDS_SITE = env('EDS_SITE') || 'next-eds';
export const EDS_REF = env('EDS_REF') || 'main';
export const EDS_ENV = env('EDS_ENV').toLowerCase() === 'preview' ? 'preview' : 'live';

export const EDS_ORIGIN = trimSlash(env('EDS_ORIGIN')
  || `https://${EDS_REF}--${EDS_SITE}--${EDS_ORG}.aem.${EDS_ENV === 'preview' ? 'page' : 'live'}`);

export const DASC_ORIGIN = trimSlash(env('DASC_ORIGIN') || 'https://da-sc.adobeaem.workers.dev');

export const EDS_SITE_TOKEN = env('EDS_SITE_TOKEN');
