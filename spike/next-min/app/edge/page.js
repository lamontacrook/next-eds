import { cookies } from 'next/headers';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default async function EdgePage() {
  const jar = await cookies();
  const res = await fetch('https://main--next-eds--lamontacrook.aem.live/query-index.json', { cache: 'no-store' });
  const index = await res.json();
  return (
    <main>
      <h1>RSC on edge runtime</h1>
      <p id="session">session={jar.get('stacked_session')?.value ?? 'none'}</p>
      <p id="pages">pages={index.data?.length ?? 0}</p>
    </main>
  );
}
