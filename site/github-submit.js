/**
 * Open a pull request with updated records, entirely from the browser.
 *
 * Flow (GitHub REST, no backend):
 *   1. read the data file on the base branch  → sha + current content
 *   2. merge the submission into that content (the server copy wins as the
 *      starting point, so a stale local copy cannot clobber concurrent edits)
 *   3. create a branch from the base ref
 *   4. commit the merged file onto that branch
 *   5. open a PR from the branch into the base
 *
 * `fetchImpl` is injectable so the whole sequence can be tested without GitHub.
 */

export class SubmitError extends Error {
  constructor(message, step) {
    super(message);
    this.name = 'SubmitError';
    this.step = step;
  }
}

const API = 'https://api.github.com';

function headers(token, extra) {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    ...extra
  };
}

async function call(fetchImpl, token, method, url, body) {
  const res = await fetchImpl(url, {
    method,
    headers: headers(token, body ? { 'content-type': 'application/json' } : undefined),
    body: body ? JSON.stringify(body) : undefined
  });

  if (res.status === 401) throw new SubmitError('Token 无效或已过期。', method + ' ' + url);
  if (res.status === 403) throw new SubmitError('权限不足：这个 token 需要对该仓库有 Contents 与 Pull requests 的写权限。', method + ' ' + url);
  if (res.status === 404) throw new SubmitError('仓库或路径不存在（检查 config.js 里的 owner / repo / path）。', method + ' ' + url);
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).message || '';
    } catch {}
    throw new SubmitError(`GitHub 返回 ${res.status}${detail ? '：' + detail : ''}`, method + ' ' + url);
  }

  return res.status === 204 ? null : res.json();
}

const utf8ToBase64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

const base64ToUtf8 = (b64) => {
  const binary = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

export function suggestBranch(prefix, date = new Date()) {
  const stamp = date.toISOString().slice(0, 10);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}${stamp}-${rand}`;
}

/**
 * @param {object} opts
 * @param {string} opts.token       GitHub token with contents + pull_requests
 * @param {string} opts.owner
 * @param {string} opts.repo
 * @param {string} opts.base        base branch name
 * @param {string} opts.path        path of the data file in the repo
 * @param {Array}  opts.records     the set to merge into the repo copy
 * @param {(string,string)=>Array}  opts.merge   mergeRecords from validate-core
 * @param {(records:Array)=>object} opts.validate validation result for the merged set
 * @param {string} [opts.branch]
 * @param {string} [opts.title]
 * @param {string} [opts.body]
 * @param {Function} [opts.fetchImpl]
 * @returns {Promise<{prUrl:string, branch:string, mergedCount:number}>}
 */
export async function submitPullRequest(opts) {
  const {
    token, owner, repo, base, path, records,
    merge, validate,
    branch = suggestBranch('data/'),
    title,
    body,
    fetchImpl = globalThis.fetch
  } = opts;

  if (!token || !token.trim()) throw new SubmitError('请先填入 GitHub token。', 'auth');
  if (!owner || !repo || owner === 'CHANGE-ME') {
    throw new SubmitError('站点还没有配置仓库（config.js 里的 GITHUB.owner / repo）。', 'config');
  }

  const repoUrl = `${API}/repos/${owner}/${repo}`;

  // 1. current file on the base branch
  const file = await call(fetchImpl, token, 'GET',
    `${repoUrl}/contents/${path}?ref=${encodeURIComponent(base)}`);

  if (!file || !file.content) {
    throw new SubmitError('目标文件为空或太大，无法通过接口读取。', 'read');
  }

  let current;
  try {
    current = JSON.parse(base64ToUtf8(file.content));
  } catch (err) {
    throw new SubmitError('仓库里的数据文件不是合法 JSON：' + err.message, 'read');
  }

  // 2. merge against the server copy, not the local one
  const merged = merge(current, records);
  const check = validate(merged);
  if (check.errors.length) {
    throw new SubmitError('合并后的数据没通过校验，已取消提交：' + check.errors[0], 'validate');
  }

  // 3. branch off the base ref
  const ref = await call(fetchImpl, token, 'GET',
    `${repoUrl}/git/ref/heads/${encodeURIComponent(base)}`);
  await call(fetchImpl, token, 'POST', `${repoUrl}/git/refs`, {
    ref: `refs/heads/${branch}`,
    sha: ref.object.sha
  });

  // 4. commit
  const content = JSON.stringify(merged, null, 2) + '\n';
  await call(fetchImpl, token, 'PUT', `${repoUrl}/contents/${path}`, {
    message: `data: add ${records.length} record(s) via the import page`,
    content: utf8ToBase64(content),
    sha: file.sha,
    branch
  });

  // 5. pull request
  const pr = await call(fetchImpl, token, 'POST', `${repoUrl}/pulls`, {
    title: title || `数据更新：+${records.length} 条`,
    head: branch,
    base,
    body: body || `通过站点导入页提交，新增 ${records.length} 条记录，合并后共 ${merged.length} 条。`
  });

  return { prUrl: pr.html_url, branch, mergedCount: merged.length };
}
