import AccountView from './AccountView.jsx';
import './account.css';

export const metadata = { title: 'Your account — Stacked' };

// Static shell. The Compute router redirects /account to /signin without a session cookie;
// AccountView loads the signed-in user's profile, orders and saved sandwiches from /api/account.
export default function AccountPage() {
  return <AccountView />;
}
