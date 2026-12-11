# 抗日宇宙 · 时间线地图（独立站点）

零依赖、零构建。一个 HTML、一个 CSS、一个 JS、两个数据文件。

```
index.html              页面骨架
upload.html             导入 / 校验 / 预览 / 提 PR
styles.css               方向 A「纸本战史」的视觉
app.js                   canvas 地图引擎 + 页面逻辑（原生 JS）
upload.js                导入页逻辑
config.js                筛选维度 + GitHub 仓库 / OAuth 配置
github-submit.js         GitHub PR 提交流（可注入 fetch，便于测试）
oauth.js                 Device Flow 客户端（轮询、slow_down、取消）
oauth-proxy/worker.js    给 Device Flow 用的 CORS 代理（Cloudflare Worker）
validate-core.js         校验与合并规则（Node 与浏览器共用）
validate.mjs             命令行校验器
serve.mjs                本地静态服务器（部署时不需要）
data/records.json        ← 内容都在这里
data/china-cities.geojson  370 个地市边界（约 2 MB）
```

## 跑起来

```
node serve.mjs
# http://127.0.0.1:4173/
```

页面用 `fetch()` 读 JSON，所以**不能直接双击 index.html**（浏览器禁止 `file://`
读本地文件），必须走 http。任意静态服务器都行：`python -m http.server`、
`npx serve`、nginx、GitHub Pages……

## 多维筛选（可配置）

筛选维度写在 `config.js` 的 `FILTERS` 里，一个维度对应记录上的一个字段：

```js
export const FILTERS = [
  { field: 'faction', label: '势力', labelled: true },
  { field: 'tags', label: '标签' },
  { field: 'source_drama', label: '剧集' }
];
```

- 取值从数据里**自动发现**，不用预先登记；值可以是字符串，也可以是字符串数组（`tags`）
- **同一维度内是「或」，不同维度之间是「与」**
- 每个维度的计数会忽略它自己的选择（标准 faceted 行为），**计数为 0 的值不出现**，所以点不出空结果
- 加一行 `{ field: 'characters', label: '人物' }` 就多一个维度，代码不用改
- 筛选同时作用于填色、地图标注、图例计数、卡片内容；年份胶囊只列筛选后仍有记录的年份
- 面板默认折叠，已选条件以胶囊常驻显示，右侧「清除」一键复位
- 深链接：`?faction=japanese&tags=谍战,刺杀`（同名字段逗号分隔）

## 导入 / 预览数据

`upload.html` 是一个纯前端的上传页：

1. 把 JSON 拖进去（或点击选择文件）
2. 用**和 `validate.mjs` 完全相同的一套规则**校验，列出错误和提醒
3. 可选「与现有数据合并」——同一地市 / 同年 / 同势力以新文件为准
4. 「在地图上预览」把结果放进 `sessionStorage` 并跳到 `index.html?preview=1`
5. 「下载 JSON」导出合并后的文件

**文件不会上传到任何服务器**，全部在浏览器里完成。所以静态站点能做的就是「校验 + 预览 + 下载」。

## 提交 PR 到 GitHub

想让人直接在网页上投稿，导入页最下面还有一个「提交到 GitHub」区块：

1. 在 `config.js` 里填好仓库：

```js
export const GITHUB = {
  owner: 'your-name',
  repo: 'kangri-universe',
  base: 'main',
  path: 'kangri-universe/site/data/records.json',
  branchPrefix: 'data/',
  prTitlePrefix: '数据更新：'
};
```

2. 投稿人准备一个 token：GitHub → Settings → Developer settings →
   **Fine-grained token**，只勾这一个仓库的 **Contents: Read and write** 与
   **Pull requests: Read and write**。
3. 在页面里填入 token，点「创建 PR」。

页面做的事：读 base 分支上的文件 → 把提交**与服务端现有的数据合并**（不是覆盖本地副本，
所以不会冲掉别人的改动）→ 校验合并结果 → 从 base 建分支 → 提交 → 开 PR。任何一步失败都会停下并给出原因，
校验不通过时根本不会建分支。

Token 只放在本标签页的 `sessionStorage`，除了 `api.github.com` 不会发往别处；关掉标签页就没了。

### 一键授权（可选）

不想让投稿人自己生成 token 的话，可以接上 Device Flow。GitHub 的 OAuth 端点**不返回 CORS 头**，
浏览器直连会被拦（实测：`api.github.com` 是 `access-control-allow-origin: *`，而
`github.com/login/device/code` 与 `github.com/login/oauth/access_token` 连预检都失败），
所以中间要一层代理 —— 仓库里已经给了一个。

**部署步骤**

1. 建一个 GitHub OAuth App：Settings → Developer settings → OAuth Apps → **New OAuth App**。
   表单里勾上 **Enable Device Flow**（GitHub 默认关闭，不勾的话设备码接口会失败），
   记下注册完成后页面上的 **Client ID**（不要用 Client secret）。
   Authorization callback URL 对 Device Flow 不生效，随便填一个合法 URL 即可。
2. 部署 `oauth-proxy/worker.js` 到 Cloudflare Workers：新建 Worker，把整个文件粘进去，
   设置环境变量 `ALLOWED_ORIGINS=https://你的站点域名`（不设则默认 `*`）。
3. 在 `config.js` 里填：

```js
export const OAUTH = {
  clientId: '你的 OAuth App Client ID',
  proxy: 'https://你的worker.workers.dev',
  scope: 'public_repo'
};
```

4. 导入页会出现「用 GitHub 授权」：点一下拿到 8 位码，在 GitHub 输入确认，token 自动填好。

拿到 Client ID 后可以先本地自检，不用等代理：

```
node check-oauth.mjs <Client ID>
```

它直接向 GitHub 发设备码请求（Node 不受 CORS 限制），能立刻分辨「应用不存在」「Device Flow 没启用」「可用」三种情况。

两处留空时按钮不出现，页面退回粘贴 token 的流程。

**这个代理不持有任何秘密**：Device Flow 只用 `client_id`，没有 client secret，所以 Worker 里没有密钥。
`ALLOWED_ORIGINS` 的作用是不让别人把它当公共中继用。它只转发两个固定端点，其他路径一律 404。

## 发布到公网（GitHub Pages）

`.github/workflows/deploy-pages.yml` 把 `site/` 作为静态站点发布：

1. 仓库 **Settings → Pages → Source** 选 **GitHub Actions**（只有这一步是手动）
2. push 到 `main`（改到 `site/**` 即触发），或手动 `workflow_dispatch`
3. 地址形如 `https://<user>.github.io/<repo>/`

要点：

- 页面用相对路径，放在子路径下也能正常跑
- 整个 `site/` 目录都会上传，**包括 `shots/` 截图**；不想公开就先删掉
- 自定义域名在 Settings → Pages 里配
- 用 Vercel / Netlify / 对象存储也一样：整个目录丢上去，指定 index 即可，Node 只在本地有用

## 合并前自动校验

`.github/workflows/validate-data.yml` 会在任何改动数据文件的 PR 上跑 `node validate.mjs`：
把输出贴成 PR 评论（`--edit-last`，重复推送只更新同一条），数据有问题时让检查失败。
用的是 `github.token`，不需要额外配置 secret。

两个前提：

1. 工作流按「仓库根目录 = 本仓库现在的根」来写路径（`kangri-universe/site/...`）。
   如果你把 `site/` 单独做成一个仓库，把 `paths` 和 `working-directory` 改掉即可。
2. 建议在仓库 **Settings → Branches** 给 `main` 加保护规则，把
   **Validate data / records.json** 设为必需检查 —— 这样即使有人绕过导入页直接改 JSON 也合不进去。

## 换背景图

背景在 `styles.css` 顶部，是三个变量，改完提交即生效：

```css
--bg-image: none;                          /* 整页背景图 */
--bg-image-opacity: 1;                     /* 调淡用，0.4 就很淡 */
--map-bg-image: none;                      /* 只给地图那块换底纹（可选） */
```

步骤：

1. 把图片传到仓库的 `site/assets/` 目录（网页上传即可，自己建这个文件夹）
2. 打开 `site/styles.css`，把 `none` 换成 `url('assets/你的图.jpg')`
3. 提交 → Pages 自动重新部署

注意：

- 建议 1600×1000 左右、小于 2 MB，用 JPG/WebP
- 图片会 `cover` 铺满，边角可能被裁
- 地图底下放照片容易抢注意力，建议 `--bg-image-opacity: 0.5` 或用低对比度、无文字的图（有文字/有地图纹理的图会和市界打架）
- 纸纹（`body::after`）始终叠在背景图之上，很淡；不想要可以整段删掉

## 别人来投稿

三条路，按对方的技术水平选：

| 方式 | 对方需要什么 | 你要做什么 |
| --- | --- | --- |
| **投稿表单**（推荐给普通粉丝） | 打开一个网页，填表，复制 JSON | 收到 JSON → 拖进导入页校验 → 提交 |
| 导入页 + PR | GitHub 账号 + 自己生成 token | 审 PR、合并 |
| 让对方用 AI 生成 JSON | 会描述需求 | 同上第一条 |

不管走哪条，**导入页会先校验**：数据有问题时报告会写清楚第几条、错在哪，进不了仓库。

## 飞书投稿（投稿人不需要 GitHub 账号）

链路：

```
投稿人填飞书收集表
   → 行进入多维表格（审核 = 待审）
   → 你在表里审阅、直接改内容、把审核改成「通过」
   → 飞书自动化发一个 HTTP 请求
   → GitHub 工作流入库并自行部署
   → 一分钟后线上更新
```

**不需要飞书 API 凭证**：记录内容跟着请求体一起推过来（GitHub 的 `repository_dispatch`）。
飞书 OpenAPI 那条路（`site/scripts/sync-feishu.mjs` 轮询）在这个账号下被平台策略拦了
（错误码 `21001`），所以脚本保留但不用。

### 表结构

字段名必须完全一致，脚本按名字取值：

| 字段名 | 类型 | 说明 |
| --- | --- | --- |
| 城市 | 文本 | 写「广州」或「广州市」都行，脚本会换成行政区划代码 |
| 年份 | 数字 | 1931–1945 |
| 结束年 | 数字 | 可选；填了就是跨年区间（如 年份 1938 + 结束年 1941） |
| 势力 | 单选 | 抗日抵抗 / 日军占领 / 伪政权协作 / 地下情报 / 平民乡绅 |
| 势力全称 | 文本 | 如 八路军第386旅 |
| 人物 | 文本 | 逗号分隔 |
| 剧集 | 文本 | 如 《亮剑》 |
| 事件 | 多行文本 | 一句话 |
| 标签 | 文本 | 逗号分隔，可留空 |
| 虚构 | 复选框 | 只有虚构地点才勾 |
| 虚构地名 | 文本 | 勾了才用 |
| 锚定地市 | 文本 | 勾了才用 |
| 审核 | 单选 | 待审 / 通过 / 驳回，默认「待审」 |

「投稿人」这一列是主字段（飞书不许删），随便用或隐藏，脚本不读它。

### 飞书自动化配置

触发器 **新增/修改的记录满足条件时**，条件 `审核 等于 通过`。

操作 **发送 HTTP 请求**：

| 项 | 值 |
| --- | --- |
| 方法 | `POST` |
| 地址 | `https://api.github.com/repos/S729465/kangri-universe/dispatches` |
| 请求头 | `Authorization: Bearer <fine-grained PAT，Contents 读写>` |
| 请求头 | `Accept: application/vnd.github+json` |
| 请求头 | `Content-Type: application/json` |

请求体（每个 `""` 用 ⊕ 插入对应字段块，**不能用打字的方式写字段名**）：

```json
{"event_type":"feishu-submission","client_payload":{"record":{
  "城市":"","年份":"","结束年":"","势力":"","势力全称":"","人物":"",
  "剧集":"","事件":"","标签":"","虚构":"","虚构地名":"","锚定地市":"","审核":""
}}}
```

⚠️ 必须包一层 `record`：GitHub 限制 `client_payload` **最多 10 个属性**，
直接摊平 13 个会返回 `422 No more than 10 properties are allowed`。

### GitHub 侧

`.github/workflows/sync-feishu.yml`：

1. 把 dispatch 的 `client_payload` 写成 `payload.json`
2. `node site/scripts/apply-push.mjs payload.json` 更新 `data/records.json`
3. 提交
4. **自己在同一个工作流里跑一遍 Pages 部署** —— 因为用 `GITHUB_TOKEN` 推送的提交
   不会触发其它工作流（GitHub 的防递归规则）

### 手动测试

Actions → **Apply Feishu submission** → Run workflow，把一段 payload 粘进去：

```json
{"client_payload":{"record":{"城市":"武汉","年份":"1939","势力":"日军占领","势力全称":"日军第11军","事件":"测试。","审核":"通过"}}}
```

### 已知限制

- **删除/清空不同步**：删行、清空单元格都不会动 `records.json`（防止误删）。要删记录就改 JSON。
- **空字段不覆盖**：推过来的某列是空的，沿用仓库里已有的值；你实际改过的照常覆盖。
- **区间改小不会清理旧年份**：把 1938–1945 改成 1938–1940 后，1941–1945 的记录仍然留着，要手动删。

仓库 Secrets 里的 `FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_APP_TOKEN` / `FEISHU_TABLE_ID`
是轮询方案留下的，现在这条链路用不到，可以留着也可以删。

## 加完数据先校验

```
node validate.mjs
```

检查 `city_code` 是否在底图里、`year` 是否在 1931–1945、`faction` 是否 5 个枚举之一、
同一地市同年同势力是否重复、必填字段是否缺失。有错误退出码为 1，可以直接接进
CI 或 pre-commit。

页面里也有一层兜底：放不上去的记录会在图例右侧标红「N 条数据有问题」（悬停看具体原因），
同时 `console.warn` 打印完整列表 —— 免得写错代码后记录无声消失。

## 加数据

编辑 `data/records.json`，刷新页面。没有构建步骤，也不用重启。

```json
{
  "city_code": "320100",
  "city_name": "南京市",
  "year": 1945,
  "faction": "clandestine",
  "faction_label": "军统局 · 南京站",
  "characters": ["余则成"],
  "source_drama": "《潜伏》",
  "event_summary": "余则成在南京刺杀汉奸李海峰，这是他最后一次亲自动手。",
  "is_fictional": false,
  "fictional_name": null,
  "anchor_city_code": null
}
```

| 字段 | 说明 |
| --- | --- |
| `city_code` | 地市级行政区划代码，对应 geojson 的 `properties.city_code`（上海 `310000`、南京 `320100`…） |
| `city_name` | 地市名；虚构地点填虚构名 |
| `year` | `1938`，或跨年写成 `[1938, 1941]`（见下） |
| `faction` | `resistance` / `japanese` / `collaborator` / `clandestine` / `civilian` |
| `faction_label` | 势力全称，如「八路军第386旅」「汪伪政权 · 特工总部」 |
| `characters` | 该势力下的人物数组 |
| `source_drama` | 出处剧集 |
| `event_summary` | 该地市该年份的一句话 |
| `tags` | 可选，字符串数组。出现在地图上方的标签筛选行里 |
| `is_fictional` | 虚构地点填 `true` |
| `fictional_name` | 仅虚构地点 |
| `anchor_city_code` | 仅虚构地点：锚定到哪个地市（此时 `city_code` 可为 `null`） |

几条已经定好的规则：

- **跨多年的作品**：`year` 可以写成 `[起始年, 结束年]`。页面、校验、合并都会在加载时把它展开成逐年记录，
  所以这条记录在区间内每一年都会出现；卡片上会标「跨 1938–1941」。
  数据里存的是展开后的逐年记录（作者只需要写一条）。
  投稿页有「跨多年」勾选框，飞书表有「结束年」列，JSON 里直接写 `[1938, 1941]` 也行。

- **同一地市同一年可以有多条记录**（不同势力）。多边形只能填一种颜色，所以取
  `resistance → japanese → collaborator → clandestine → civilian` 里优先级最高的，
  轮廓改虚线；卡片里按势力分组全部列出。
- **一个地市在不同年份各写一条**即可。卡片会把这些年份做成胶囊，点一下跳过去。
- **直辖市**（北京 `110000`、天津 `120000`、上海 `310000`、重庆 `500000`）写省级代码；
  写 `120100` 这类「市辖区」代码也能命中，页面里有别名表。
- 数据里出现图例之外的 `faction` 值会被忽略颜色（落到浅灰），不会报错。

## 换底图

`data/china-cities.geojson` 是标准 FeatureCollection，`properties` 只需
`city_code`、`name`、`center`（`[lng, lat]`），可选 `alt_codes`（别名数组）。
换掉它即可，代码不用动。

这个文件由 `../scripts/build-site.mjs` 从 `../assets/china-cities.js` 生成；
如果你有自己的一套边界数据，直接覆盖即可，不必再跑那个脚本。

## 深链接

```
/?year=1945&city=320100     直接定位年份与地市
/?faction=japanese&tags=谍战  打开时就带着筛选（字段名同 config.js）
/?preview=1                 读取上传页放进 sessionStorage 的数据
/?data=/other/records.json  换一个数据文件（相对或绝对 URL）
```

## 部署

把整个 `site/` 目录传上去就行，Node 只在本地开发时用来起服务。

唯一需要注意的是 `.geojson` 的 Content-Type：很多托管站不认这个扩展名，
返回 `application/octet-stream`。页面用 `res.json()` 解析，不看 Content-Type，
所以通常没问题；如果遇到严格 CDN 拒绝，把文件改名成 `.json` 并改
`app.js` 里的 `GEOJSON_URL` 即可。

## 现状

- 方向 A 的视觉已定稿；B/C 两个方向的稿子留在 `../0*.html`，不参与站点。
- 数据目前 5 条示例记录，用来验证管线，不是内容集。
- DSH 插件（`../../dsh-geolibre/`）是同一套设计的 GUI 内版本，数据同样取自
  `data/records.json`，但需要重新构建 bundle 才能更新。
