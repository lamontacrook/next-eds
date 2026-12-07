import { cookies } from 'next/headers';

export const runtime = 'edge';

export default async function CookiesOnly() {
  const jar = await cookies();
  return <main><p id="session">session={jar.get('stacked_session')?.value ?? 'none'}</p></main>;
}
