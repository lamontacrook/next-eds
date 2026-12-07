import PersonaList from './PersonaList.jsx';
import './signin.css';

export const metadata = { title: 'Sign in — Stacked' };

// Static shell; the demo personas are per-environment data (KV), so PersonaList loads them
// client-side from GET /api/auth/personas. Forms POST to /api/auth/persona (Fastly Compute).
export default function SignInPage() {
  return (
    <main className="signin-page">
      <div className="signin-card">
        <h1>Sign in</h1>
        <p className="signin-lede">Pick a demo account to explore Stacked as a returning customer.</p>
        <PersonaList />
      </div>
    </main>
  );
}
