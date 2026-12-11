/**
 * Site configuration.
 *
 * FILTERS drives the facet panel: one row per dimension, values discovered from
 * the data. Within a dimension values are OR-ed, across dimensions AND-ed.
 * Add `{ field: 'source_drama', label: '剧集' }` and it just works — any record
 * key whose value is a string or an array of strings can be a dimension.
 *
 * GITHUB drives the "submit as pull request" flow on the import page. Fill it in
 * with the repository that hosts this site. The token is never stored here.
 */
export const FILTERS = [
  { field: 'faction', label: '势力', labelled: true },
  { field: 'tags', label: '标签' },
  { field: 'source_drama', label: '剧集' }
];

export const GITHUB = {
  owner: 'S729465',
  repo: 'kangri-universe',
  // branch the PR targets
  base: 'main',
  // path of the data file inside the repository
  path: 'site/data/records.json',

  // Branch prefix for submissions, e.g. "data/2026-12-10-a1b2c3"
  branchPrefix: 'data/',
  prTitlePrefix: '数据更新：'
};

/**
 * The public submission form (飞书收集表). Contributors fill it and the row lands
 * in the review table; approving it there publishes the record automatically.
 * Leave the url empty to hide that entry point.
 */
export const SUBMIT_FORM = {
  url: 'https://my.feishu.cn/share/base/form/shrc6PVgnEr7EN2QQseSkRS6VGc'
};

/**
 * Where contributor submissions should go when there is no working API.
 *
 * The import page hands the contributor a JSON blob; this address becomes a
 * "发送邮件" button on the submit page, so they can send it without signing up
 * for anything. Leave it empty to hide that button.
 */
export const CONTACT = {
  email: 'kangriuniverse@163.com'
};

/**
 * One-click authorization (GitHub OAuth Device Flow, through a proxy).
 *
 * GitHub's OAuth endpoints send no CORS headers, so a static page cannot talk to
 * them directly — deploy `oauth-proxy/worker.js` and put its URL here.
 *
 * Leaving either field empty hides the one-click button and keeps the
 * paste-a-token flow, which needs no infrastructure.
 */
export const OAUTH = {
  // client id of a GitHub OAuth App (Settings → Developer settings → OAuth Apps)
  clientId: 'Iv23linEooA0r7MDPfDf',
  // deployed proxy, e.g. 'https://kangri-oauth.example.workers.dev'
  proxy: 'https://kangri-oauth.980959297.workers.dev',
  // device flow issues classic OAuth tokens; public_repo is enough to open PRs
  scope: 'public_repo'
};

