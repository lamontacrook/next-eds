import { OrderProvider } from '../../lib/order/OrderProvider.jsx';
import { getSiteConfig } from '../../lib/eds/siteConfig.js';
import { getCurrentUser } from '../../lib/session.js';
import { getFlags } from '../../lib/flags.js';
import { DockSlotProvider } from './DockSlot.jsx';
import AppShell from './AppShell.jsx';

// Redesigned app shell for all content routes. Fetches the footer model (DA `site-config` doc at
// /config/site, falling back to the authored /footer fragment — lib/eds/siteConfig.js) plus the
// signed-in user and feature flags, and passes the resulting models to the shell so a global
// footer and the header's signed-in/loyalty state render on every non-chromeless page.
export default async function SiteLayout({ children }) {
  const [footerModel, user, flags] = await Promise.all([
    getSiteConfig(),
    getCurrentUser(),
    getFlags(),
  ]);
  return (
    <OrderProvider>
      <DockSlotProvider>
        <AppShell footerModel={footerModel} user={user} flags={flags}>{children}</AppShell>
      </DockSlotProvider>
    </OrderProvider>
  );
}
