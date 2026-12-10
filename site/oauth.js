/**
 * Browser side of the GitHub OAuth Device Flow, behind a proxy.
 *
 * GitHub's OAuth endpoints send no CORS headers, so the browser cannot call
 * them directly — every request goes through the proxy in `oauth-proxy/worker.js`.
 * The flow never needs a client secret, which is why this is safe to run in a
 * static page.
 *
 *   const flow = await requestDeviceCode({ clientId, proxy });
 *   show(flow.userCode, flow.verificationUri);
 *   const token = await pollForToken({ clientId, proxy, ...flow, signal });
 */

export class OAuthError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'OAuthError';
    this.code = code;
  }
}

async function post(fetchImpl, proxy, path, payload) {
  const res = await fetchImpl(proxy.replace(/\/$/, '') + path, {
    method: 'POST',
    headers: {
      // GitHub's OAuth endpoints expect form encoding (see the device flow docs)
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json'
    },
    body: new URLSearchParams(payload).toString()
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new OAuthError('bad_response', '代理返回的不是 JSON：' + text.slice(0, 120));
  }

  if (!res.ok && !data.error) {
    throw new OAuthError('proxy_error', `代理返回 ${res.status}`);
  }
  return data;
}

/**
 * @returns {Promise<{deviceCode:string,userCode:string,verificationUri:string,interval:number,expiresIn:number}>}
 */
export async function requestDeviceCode({ clientId, proxy, scope = 'public_repo', fetchImpl = globalThis.fetch }) {
  if (!clientId) throw new OAuthError('config', '缺少 clientId');
  if (!proxy) throw new OAuthError('config', '缺少代理地址');

  const data = await post(fetchImpl, proxy, '/device/code', { client_id: clientId, scope });

  if (data.error) {
    throw new OAuthError(data.error, data.error_description || data.error);
  }
  if (!data.device_code || !data.user_code) {
    throw new OAuthError('bad_response', '设备授权响应缺少字段');
  }

  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://github.com/login/device',
    interval: Number(data.interval) || 5,
    expiresIn: Number(data.expires_in) || 900
  };
}

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  const id = setTimeout(resolve, ms);
  if (signal) {
    const onAbort = () => {
      clearTimeout(id);
      reject(new OAuthError('aborted', '已取消'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
});

/**
 * Poll until the user approves, denies, or the code expires.
 *
 * @returns {Promise<{accessToken:string,scope:string,tokenType:string}>}
 */
export async function pollForToken({
  clientId,
  proxy,
  deviceCode,
  interval = 5,
  expiresIn = 900,
  signal,
  onTick,
  sleepImpl = defaultSleep,
  fetchImpl = globalThis.fetch
}) {
  const deadline = Date.now() + expiresIn * 1000;
  let wait = Math.max(1, Number(interval) || 5);

  while (Date.now() < deadline) {
    if (signal && signal.aborted) throw new OAuthError('aborted', '已取消');

    await sleepImpl(wait * 1000, signal);

    if (signal && signal.aborted) throw new OAuthError('aborted', '已取消');
    if (onTick) onTick(wait);

    const data = await post(fetchImpl, proxy, '/access_token', {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    });

    if (data.access_token) {
      return {
        accessToken: data.access_token,
        scope: data.scope || '',
        tokenType: data.token_type || 'bearer'
      };
    }

    switch (data.error) {
      case 'authorization_pending':
        break;
      case 'slow_down':
        wait = Math.max(1, Number(data.interval) || wait + 5);
        break;
      case 'expired_token':
        throw new OAuthError('expired_token', '授权码已过期，请重新发起');
      case 'access_denied':
        throw new OAuthError('access_denied', '你在 GitHub 上拒绝了授权');
      case undefined:
        throw new OAuthError('bad_response', '授权响应缺少 access_token');
      default:
        throw new OAuthError(data.error, data.error_description || data.error);
    }
  }

  throw new OAuthError('expired_token', '等待授权超时，请重新发起');
}
