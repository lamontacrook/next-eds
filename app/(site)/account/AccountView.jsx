'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useSession } from '../SessionProvider.jsx';

function money(cents) {
  return `$${((Number(cents) || 0) / 100).toFixed(2)}`;
}

export default function AccountView() {
  const { flags } = useSession();
  const [state, setState] = useState({ status: 'loading' });

  useEffect(() => {
    let live = true;
    fetch('/api/account', { cache: 'no-store' })
      .then(async (r) => {
        if (r.status === 401) {
          window.location.replace('/signin?from=/account');
          return;
        }
        if (!r.ok) throw new Error(String(r.status));
        const data = await r.json();
        if (live) setState({ status: 'ready', ...data });
      })
      .catch(() => { if (live) setState({ status: 'error' }); });
    return () => { live = false; };
  }, []);

  if (state.status === 'loading') {
    return <main className="account"><div className="account-inner" aria-busy="true" /></main>;
  }
  if (state.status === 'error') {
    return (
      <main className="account">
        <div className="account-inner">
          <h1 className="account-title">Your account</h1>
          <p className="account-empty">We couldn&apos;t load your account. Please try again.</p>
        </div>
      </main>
    );
  }

  const { user, orders = [], saved = [] } = state;
  return (
    <main className="account">
      <div className="account-inner">
        <h1 className="account-title">{`Hi, ${user.name.split(' ')[0]}`}</h1>
        {flags.loyalty && (
          <p className="account-stamps">{`★ ${user.loyalty_stamps} loyalty stamp${user.loyalty_stamps === 1 ? '' : 's'}`}</p>
        )}

        <h2 className="account-heading">Recent orders</h2>
        {orders.length === 0 ? (
          <p className="account-empty">No orders yet. <Link href="/menu">Shop the menu</Link>.</p>
        ) : (
          <ul className="account-orders">
            {orders.map((order) => (
              <li className="account-order" key={order.id}>
                <div className="account-order-main">
                  <span className="account-order-date">{order.created_at?.slice(0, 10)}</span>
                  <span className="account-order-total">{money(order.subtotal_cents)}</span>
                </div>
                <div className="account-order-meta">
                  {[order.status, order.pickup_time && `pickup ${order.pickup_time}`].filter(Boolean).join(' · ')}
                </div>
                {order.items?.length > 0 && (
                  <ul className="account-order-items">
                    {order.items.map((item) => (
                      <li key={item.id}>{`${item.qty} × ${item.label}`}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}

        {saved.length > 0 && (
          <>
            <h2 className="account-heading">Saved sandwiches</h2>
            <ul className="account-saved">
              {saved.map((s) => <li key={s.id}>{s.name}</li>)}
            </ul>
          </>
        )}
      </div>
    </main>
  );
}
