'use client';

import { useEffect, useState } from 'react';

export default function PersonaList() {
  const [personas, setPersonas] = useState(null);

  useEffect(() => {
    let live = true;
    fetch('/api/auth/personas', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { personas: [] }))
      .then((d) => { if (live) setPersonas(Array.isArray(d.personas) ? d.personas : []); })
      .catch(() => { if (live) setPersonas([]); });
    return () => { live = false; };
  }, []);

  if (personas === null) return <div className="signin-personas" aria-busy="true" />;
  if (personas.length === 0) {
    return <p className="signin-persona-meta">Demo accounts are unavailable right now.</p>;
  }

  return (
    <div className="signin-personas">
      {personas.map((persona) => (
        <form key={persona.id} action="/api/auth/persona" method="POST" className="signin-persona">
          <input type="hidden" name="personaId" value={persona.id} />
          <span className="signin-avatar" aria-hidden="true">{persona.avatar_initials}</span>
          <span className="signin-persona-info">
            <span className="signin-persona-name">{persona.name}</span>
            <span className="signin-persona-meta">{persona.loyalty_stamps} loyalty stamp{persona.loyalty_stamps === 1 ? '' : 's'}</span>
          </span>
          <button type="submit" className="button primary signin-persona-btn">Sign in as {persona.name.split(' ')[0]}</button>
        </form>
      ))}
    </div>
  );
}
