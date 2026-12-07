export const runtime = 'edge';

export async function GET(request) {
  return Response.json({ hello: 'route handler', ua: request.headers.get('user-agent') });
}
