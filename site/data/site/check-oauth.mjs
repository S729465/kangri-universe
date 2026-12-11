/**
 * Check a GitHub OAuth App before wiring anything up.
 *
 *   node check-oauth.mjs <clientId>
 *
 * Runs the first request of the device flow straight from Node — no proxy, no
 * CORS — so it tells you whether the App exists and whether "Enable Device Flow"
 * is ticked. Nothing is stored, and the device code is thrown away.
 */
const clientId = (process.argv[2] || '').trim();

if (!clientId) {
  console.error('用法: node check-oauth.mjs <Client ID>');
  console.error('Client ID 在 https://github.com/settings/developers → OAuth Apps → 你的应用 页面上。');
  process.exit(2);
}

if (clientId.length < 10) {
  console.error('看起来不像 Client ID（长度太短）。它通常是一串 20 位左右的十六进制字符。');
  process.exit(2);
}

let res;
try {
  res = await fetch('https://github.com/login/device/code', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ client_id: clientId, scope: 'public_repo' }).toString(),
    signal: AbortSignal.timeout(20000)
  });
} catch (err) {
  console.error('✗ 连不上 github.com：' + err.message);
  process.exit(1);
}

const text = await res.text();
let data = null;
try {
  data = JSON.parse(text);
} catch {
  /* keep raw */
}

console.log('HTTP ' + res.status);

if (data && data.device_code) {
  console.log('✅ 这个 OAuth App 可用，Device Flow 已启用。');
  console.log('   user_code = ' + data.user_code + '（本次检查用，已作废）');
  console.log('   下一步：部署代理 Worker（见 site/README.md「一键授权」）。');
  process.exit(0);
}

const err = (data && (data.error_description || data.error)) || text.slice(0, 200);

if (/device.?flow/i.test(String(err))) {
  console.log('✗ Device Flow 没启用。');
  console.log('  打开 https://github.com/settings/developers → OAuth Apps → 你的应用，');
  console.log('  勾选 “Enable Device Flow”，点 Update application，再跑一次。');
  console.log('  原始返回：' + err);
  process.exit(1);
}

if (res.status === 404) {
  console.log('✗ 没找到这个 Client ID 对应的应用。');
  console.log('  请确认复制的是 OAuth App 的 Client ID（不是 Client secret，也不是 GitHub App 的 ID）。');
  console.log('  原始返回：' + err);
  process.exit(1);
}

console.log('✗ 没能通过检查。');
console.log('  原始返回：' + err);
process.exit(1);
