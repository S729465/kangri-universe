/**
 * Minimal CORS proxy for GitHub's OAuth Device Flow.
 *
 * Deploy as a Cloudflare Worker (or port `handle()` anywhere). It forwards
 * exactly two endpoints and nothing else:
 *
 *   POST /device/code    → https://github.com/login/device/code
 *   POST /access_token   → https://github.com/login/oauth/access_token
 *
 * The Device Flow carries no client secret, so a proxy cannot leak one; the
 * worst abuse is someone else using it to start their own device flows, which
 * GitHub rate-limits. Set ALLOWED_ORIGINS anyway to keep it to your site.
 *
 * Env:
 *   ALLOWED_ORIGINS   comma separated list, or "*" (default)
 */

const UPSTREAM = 'https://github.com/login';

function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, accept',
    'access-control-max-age': '86400',
    vary: 'origin'
  };
}

function pickOrigin(request, env) {
  const allowed = String(env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = request.headers.get('origin') || '';

  if (allowed.includes('*')) return '*';
  if (origin && allowed.includes(origin)) return origin;
  return null; // not allowed
}

const ROUTES = {
  '/device/code': '/device/code',
  '/access_token': '/oauth/access_token'
};

/**
 * @param {Request} request
 * @param {{ALLOWED_ORIGINS?: string}} env
 * @param {typeof fetch} fetchImpl
 */
export async function handle(request, env = {}, fetchImpl = fetch) {
  const origin = pickOrigin(request, env);
  if (!origin) {
    return new Response(JSON.stringify({ error: 'origin_not_allowed' }), {
      status: 403,
      headers: { 'content-type': 'application/json' }
    });
  }

  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  const target = ROUTES[url.pathname];
  if (!target || request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { ...corsHeaders(origin), 'content-type': 'application/json' }
    });
  }

  const body = await request.text();

  const upstream = await fetchImpl(UPSTREAM + target, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      // pass the caller's encoding through: GitHub expects form encoding
      'content-type': request.headers.get('content-type') || 'application/x-www-form-urlencoded',
      'user-agent': 'kangri-universe-oauth-proxy'
    },
    body
  });

  const text = await upstream.text();

  return new Response(text, {
    status: upstream.status,
    headers: {
      ...corsHeaders(origin),
      'content-type': upstream.headers.get('content-type') || 'application/json'
    }
  });
}

export default {
  fetch(request, env) {
    return handle(request, env, fetch);
  }
};
