'use client';

import {
  createContext, useContext, useEffect, useMemo, useState,
} from 'react';

// Signed-in user + feature flags for the client. Pages are a static export (served from Fastly
// Compute), so per-request state is fetched once from GET /api/me (compute-js/src/api.js) after
// hydration instead of being rendered on the server. Until it resolves the shell renders the
// signed-out state (`loaded: false`).

const SessionContext = createContext({ user: null, flags: {}, loaded: false });

export function SessionProvider({ children }) {
  const [state, setState] = useState({ user: null, flags: {}, loaded: false });

  useEffect(() => {
    let live = true;
    fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live) return;
        setState({
          user: d?.user ?? null,
          flags: d?.flags && typeof d.flags === 'object' ? d.flags : {},
          loaded: true,
        });
      })
      .catch(() => { if (live) setState((s) => ({ ...s, loaded: true })); });
    return () => { live = false; };
  }, []);

  const value = useMemo(() => state, [state]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  return useContext(SessionContext);
}
