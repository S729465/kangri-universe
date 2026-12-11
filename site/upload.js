/**
 * Import page: parse a JSON file, validate it with the same rules as the CLI,
 * and hand it to the map for a preview. Nothing leaves the browser.
 */
import { buildCodeIndex, mergeRecords, validateRecords } from './validate-core.js';
import { submitPullRequest, SubmitError } from './github-submit.js';
import { requestDeviceCode, pollForToken, OAuthError } from './oauth.js';
import { GITHUB, OAUTH } from './config.js';
import { parseRecordsText } from './json-loose.js';

const $ = (id) => document.getElementById(id);

const PREVIEW_KEY = 'ku.preview';
const TOKEN_KEY = 'ku.ghToken';

let index = null;
let currentRecords = [];
let uploaded = null;
let merged = null;

function syncButtons(busy) {
  const ready = Boolean(merged);
  $('preview').disabled = busy || !ready;
  $('download').disabled = busy || !ready;
  $('ghSubmit').disabled = busy || !ready || !$('ghToken').value.trim();
}

function setStatus(text, kind) {
  const el = $('ghStatus');
  el.textContent = text || '';
  el.className = 'gl-gh-status' + (kind ? ' is-' + kind : '');
}

function clearReport() {
  $('report').hidden = true;
  $('reportHead').textContent = '';
  $('reportErrors').innerHTML = '';
  $('reportWarnings').innerHTML = '';
}

function li(text) {
  const el = document.createElement('li');
  el.textContent = text;
  return el;
}

function analyze() {
  if (!uploaded) return;

  const merge = $('merge').checked;

  merged = merge ? mergeRecords(currentRecords, uploaded) : uploaded.slice();

  const { errors, warnings, stats } = validateRecords(merged, index);

  const head = [];
  head.push(`合并后 ${stats.count} 条 · 地市 ${stats.places} 个`);
  if (stats.years.length) head.push(`年份 ${stats.years[0]}–${stats.years[stats.years.length - 1]}`);
  head.push(errors.length ? `${errors.length} 个错误` : '校验通过');

  if (parseNotes.length) head.push('已自动修正：' + parseNotes.join('、'));

  $('reportHead').textContent = head.join(' · ');
  $('reportHead').className = 'gl-report-head' + (errors.length ? ' is-bad' : ' is-good');

  $('reportErrors').innerHTML = '';
  for (const e of errors) $('reportErrors').appendChild(li(e));

  $('reportWarnings').innerHTML = '';
  for (const w of warnings) $('reportWarnings').appendChild(li(w));

  $('report').hidden = false;
  syncButtons(false);
}

async function handleFile(file) {
  if (!file) return;

  $('fileName').textContent = file.name + ' · ' + (file.size / 1024).toFixed(1) + ' KB';
  clearReport();
  merged = null;
  syncButtons(true);

  acceptText(await file.text(), file.name);
}

/** Parse leniently, then hand the records to the shared tail. */
let parseNotes = [];

function acceptText(text, label) {
  const parsed = parseRecordsText(text);
  if (!parsed.ok) {
    fail('解析失败：' + parsed.message);
    return;
  }
  parseNotes = parsed.repaired || [];
  acceptParsed(parsed.records, label);
}

/** Shared tail for both the file drop and the paste box. */
function acceptParsed(parsed, label) {
  if (!Array.isArray(parsed)) {
    fail('顶层必须是一个数组，收到的是 ' + typeof parsed);
    return;
  }
  uploaded = parsed;
  $('fileName').textContent = label + ' · ' + parsed.length + ' 条';
  analyze();
}

function fail(text) {
  $('reportHead').textContent = text;
  $('reportHead').className = 'gl-report-head is-bad';
  $('report').hidden = false;
  merged = null;
  syncButtons(false);
}

/* ── boot ───────────────────────────────────────────────────── */

async function boot() {
  try {
    const [geo, records] = await Promise.all([
      fetch('data/china-cities.geojson').then((r) => r.json()),
      fetch('data/records.json').then((r) => r.json())
    ]);
    index = buildCodeIndex(geo);
    currentRecords = Array.isArray(records) ? records : [];
    $('currentInfo').textContent = currentRecords.length + ' 条';
  } catch (err) {
    $('reportHead').textContent = '站点数据读不到：' + err.message +
      '（用 file:// 直接打开时会出现这个）';
    $('reportHead').className = 'gl-report-head is-bad';
    $('report').hidden = false;
  }
}

const fileInput = $('file');
const drop = $('drop');

fileInput.addEventListener('change', () => handleFile(fileInput.files[0]));

for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.add('is-over');
  });
}

for (const type of ['dragleave', 'drop']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
  });
}

drop.addEventListener('drop', (e) => {
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleFile(file);
});

$('merge').addEventListener('change', () => {
  if (!uploaded) return;
  analyze();
});

$('preview').addEventListener('click', () => {
  if (!merged) return;
  try {
    sessionStorage.setItem(PREVIEW_KEY, JSON.stringify(merged));
  } catch (err) {
    $('reportHead').textContent = '数据太大，浏览器存不下（' + err.message + '），请改用下载';
    $('reportHead').className = 'gl-report-head is-bad';
    return;
  }
  location.href = 'index.html?preview=1';
});

$('download').addEventListener('click', () => {
  if (!merged) return;
  const blob = new Blob([JSON.stringify(merged, null, 2) + '\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'records.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

/* ── GitHub submission ─────────────────────────────────────── */

const tokenInput = $('ghToken');
tokenInput.value = sessionStorage.getItem(TOKEN_KEY) || '';

tokenInput.addEventListener('input', () => {
  sessionStorage.setItem(TOKEN_KEY, tokenInput.value);
  syncButtons(false);
});

function showPrLink(url) {
  const el = $('ghStatus');
  el.className = 'gl-gh-status is-ok';
  el.textContent = '已创建 PR：';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noreferrer';
  link.textContent = url;
  el.appendChild(link);
}

$('ghSubmit').addEventListener('click', async () => {
  if (!merged) return;

  syncButtons(true);
  setStatus('提交中…');

  try {
    const result = await submitPullRequest({
      token: tokenInput.value.trim(),
      owner: GITHUB.owner,
      repo: GITHUB.repo,
      base: GITHUB.base,
      path: GITHUB.path,
      records: uploaded,
      merge: mergeRecords,
      validate: (records) => validateRecords(records, index)
    });
    showPrLink(result.prUrl);
  } catch (err) {
    setStatus(err instanceof SubmitError ? err.message : '提交失败：' + err.message, 'bad');
  } finally {
    syncButtons(false);
  }
});

const repoEl = $('ghRepo');
if (GITHUB.owner === 'CHANGE-ME') {
  repoEl.textContent = '⚠ 未配置仓库：填写 config.js 里的 GITHUB.owner / repo';
  repoEl.className = 'gl-gh-target is-bad';
} else {
  repoEl.textContent = `${GITHUB.owner}/${GITHUB.repo} · ${GITHUB.base} → ${GITHUB.path}`;
}

/* ── one-click authorization (device flow via proxy) ───────── */

let authAbort = null;

const oneClickReady = Boolean(OAUTH.clientId && OAUTH.proxy);
if (oneClickReady) $('ghOneClick').hidden = false;

function useToken(token) {
  tokenInput.value = token;
  sessionStorage.setItem(TOKEN_KEY, token);
  syncButtons(false);
}

$('ghAuth').addEventListener('click', async () => {
  authAbort = new AbortController();
  $('ghAuth').disabled = true;
  $('ghCancel').disabled = false;
  setStatus('正在申请设备码…');

  try {
    const flow = await requestDeviceCode({
      clientId: OAUTH.clientId,
      proxy: OAUTH.proxy,
      scope: OAUTH.scope
    });

    $('ghUserCode').textContent = flow.userCode;
    $('ghVerify').href = flow.verificationUri;
    $('ghDevice').hidden = false;
    setStatus('等待你在 GitHub 上确认…');

    const token = await pollForToken({
      clientId: OAUTH.clientId,
      proxy: OAUTH.proxy,
      deviceCode: flow.deviceCode,
      interval: flow.interval,
      expiresIn: flow.expiresIn,
      signal: authAbort.signal
    });

    useToken(token.accessToken);
    setStatus('授权成功，可以创建 PR 了。', 'ok');
  } catch (err) {
    if (err instanceof OAuthError && err.code === 'aborted') {
      setStatus('已取消。');
    } else if (err instanceof OAuthError) {
      setStatus(err.message, 'bad');
    } else {
      setStatus(
        '连不上代理（' + err.message + '）。多半是网络屏蔽了 workers.dev —— ' +
        '改用下面的「创建 token」方式，效果完全一样，只是多一步粘贴。',
        'bad'
      );
    }
  } finally {
    $('ghDevice').hidden = true;
    $('ghAuth').disabled = !oneClickReady;
    authAbort = null;
  }
});

$('ghCancel').addEventListener('click', () => {
  if (authAbort) authAbort.abort();
});

/* ── paste box ─────────────────────────────────────────────── */

const pasteArea = $('pasteArea');

pasteArea.addEventListener('input', () => {
  $('pasteUse').disabled = !pasteArea.value.trim();
});

$('pasteUse').addEventListener('click', () => {
  clearReport();
  merged = null;
  syncButtons(true);
  acceptText(pasteArea.value, '粘贴的 JSON');
});

boot();
