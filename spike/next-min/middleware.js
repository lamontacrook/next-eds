import { NextResponse } from 'next/server';

export function middleware(request) {
  const res = NextResponse.next();
  res.headers.set('x-middleware', 'ran');
  res.headers.set('Surrogate-Key', `page-${request.nextUrl.pathname.replace(/^\//, '') || 'index'}`);
  return res;
}

export const config = { matcher: ['/((?!_next/).*)'] };
