import { OrderProvider } from '../../lib/order/OrderProvider.jsx';
import { getSiteConfig } from '../../lib/eds/siteConfig.js';
import { DockSlotProvider } from './DockSlot.jsx';
import { SessionProvider } from './SessionProvider.jsx';
import AppShell from './AppShell.jsx';

// Redesigned app shell for all content routes. Fetches the footer model at build time (DA
// `site-config` doc at /config/site, falling back to the authored /footer fragment —
// lib/eds/siteConfig.js) so a global footer renders on every non-chromeless page. The
// signed-in user and feature flags are per-request, so SessionProvider loads them client-side
// from /api/me (the site is a static export served by Fastly Compute).
export default async function SiteLayout({ children }) {
  const footerModel = await getSiteConfig();
  return (
    <SessionProvider>
      <OrderProvider>
        <DockSlotProvider>
          <AppShell footerModel={footerModel}>{children}</AppShell>
        </DockSlotProvider>
      </OrderProvider>
    </SessionProvider>
  );
}
