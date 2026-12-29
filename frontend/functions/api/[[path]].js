// Cloudflare Pages Function: serves the API from the app's own origin, so the session cookie stays
// same-site and no CORS is needed. Needs API_ORIGIN and PROXY_SECRET in the Pages project.
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const upstream = new Request(new URL(url.pathname + url.search, env.API_ORIGIN), request);
  // Set, never append: a visitor must not be able to supply these.
  upstream.headers.set('x-erp-client-ip', request.headers.get('cf-connecting-ip') ?? '');
  upstream.headers.set('x-erp-proxy-secret', env.PROXY_SECRET ?? '');
  return fetch(upstream, { redirect: 'manual' });
}
