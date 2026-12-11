/**
 * Pull approved submissions out of a Feishu (Lark) Bitable and merge them into
 * data/records.json.
 *
 *   FEISHU_APP_ID=... FEISHU_APP_SECRET=... \
 *   FEISHU_APP_TOKEN=... FEISHU_TABLE_ID=... \
 *   node site/scripts/sync-feishu.mjs [--dry-run]
 *
 * Only rows whose 审核 column reads 通过 are taken. Everything else is ignored,
 * so the base doubles as the review queue.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCodeIndex, validateRecords, mergeRecords } from '../validate-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const RECORDS_FILE = path.join(SITE, 'data', 'records.json');
const GEOJSON_FILE = path.join(SITE, 'data', 'china-cities.geojson');

/* ── table column names（必须和飞书表里的字段名完全一致） ────── */

export const COLUMNS = {
  city: '城市',
  year: '年份',
  yearEnd: '结束年',
  faction: '势力',
  factionLabel: '势力全称',
  characters: '人物',
  drama: '剧集',
  summary: '事件',
  tags: '标签',
  fictional: '虚构',
  fictionalName: '虚构地名',
  anchor: '锚定地市',
  status: '审核'
};

export const APPROVED = '通过';

export const FACTION_BY_LABEL = {
  抗日抵抗: 'resistance',
  日军占领: 'japanese',
  伪政权协作: 'collaborator',
  地下情报: 'clandestine',
  地下: 'clandestine',
  平民乡绅: 'civilian',
  平民: 'civilian'
};

/* ── plain helpers ──────────────────────────────────────────── */

/** Feishu cells arrive as string | number | boolean | [{ text }] | { text }. */
export function cellText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '是' : '';
  if (Array.isArray(value)) return value.map(cellText).join('').trim();
  if (typeof value === 'object' && value.text != null) return String(value.text).trim();
  return '';
}

const splitList = (text) => String(text || '')
  .split(/[,，、;；\n]/)
  .map((s) => s.trim())
  .filter(Boolean);

/** 广州 / 广州市 / 广州市区 → 广州市 */
export function resolveCity(name, cities) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const exact = cities.find((c) => c.name === raw);
  if (exact) return exact;

  const bare = raw.replace(/(市辖区|地区|盟|自治州|市|县)$/, '');
  if (bare && bare !== raw) {
    const hit = cities.find((c) => c.name.replace(/市$/, '') === bare);
    if (hit) return hit;
  }
  const loose = cities.find((c) => c.name.replace(/市$/, '') === raw.replace(/市$/, ''));
  return loose || null;
}

export function loadCities() {
  const geo = JSON.parse(fs.readFileSync(GEOJSON_FILE, 'utf8'));
  const index = buildCodeIndex(geo);
  const cities = (geo.features || [])
    .map((f) => ({
      code: String(f.properties.city_code),
      name: f.properties.name,
      alt: f.properties.alt_codes || []
    }))
    .filter((c) => c.name && c.code);
  return { cities, index };
}

/**
 * One Bitable row → one record. Returns { record, problems }.
 */
export function mapRow(fields, cities) {
  const problems = [];
  const get = (key) => fields[COLUMNS[key]];

  const fictional = cellText(get('fictional')) !== '';

  let city = null;
  let anchor = null;

  if (fictional) {
    const rawAnchor = cellText(get('anchor'));
    anchor = resolveCity(rawAnchor, cities);
    if (!anchor) {
      problems.push(rawAnchor
        ? `锚定地市「${rawAnchor}」不在底图里 —— 要填地级市名（如 保山、昆明、哈尔滨），不能填县名或泛称`
        : '勾了「虚构」就必须填「锚定地市」—— 填一个地级市名（如 保山、昆明），标记会落在它旁边');
    }
  } else {
    const rawCity = cellText(get('city'));
    city = resolveCity(rawCity, cities);
    if (!city) {
      problems.push(rawCity
        ? `城市「${rawCity}」不在底图里 —— 要填地级市名（如 广州、南京、哈尔滨），不能填县名或省名`
        : '没填「城市」');
    }
  }

  const yearRaw = get('year');
  const start = Number(typeof yearRaw === 'number' ? yearRaw : cellText(yearRaw));
  if (!Number.isInteger(start)) problems.push('年份不是数字');

  const endRaw = cellText(get('yearEnd'));
  const end = endRaw ? Number(endRaw) : null;
  if (end !== null && !Number.isInteger(end)) problems.push('结束年不是数字');
  const year = end === null ? start : [Math.min(start, end), Math.max(start, end)];

  const factionLabelText = cellText(get('faction'));
  const faction = FACTION_BY_LABEL[factionLabelText];
  if (!faction) problems.push('势力「' + factionLabelText + '」不在 5 个选项里');

  const fictionalName = cellText(get('fictionalName'));

  const record = {
    city_code: fictional ? null : (city ? city.code : null),
    city_name: fictional ? fictionalName : (city ? city.name : cellText(get('city'))),
    year,
    faction: faction || null,
    faction_label: cellText(get('factionLabel')),
    characters: splitList(cellText(get('characters'))),
    source_drama: cellText(get('drama')),
    event_summary: cellText(get('summary')),
    tags: splitList(cellText(get('tags'))),
    is_fictional: fictional,
    fictional_name: fictional ? (fictionalName || null) : null,
    anchor_city_code: fictional ? (anchor ? anchor.code : null) : null
  };

  return { record, problems };
}

/** status cell → approved? */
export const isApproved = (fields) => cellText(fields[COLUMNS.status]) === APPROVED;

/* ── Feishu API ─────────────────────────────────────────────── */

const BASE = 'https://open.feishu.cn/open-apis';

async function api(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('飞书返回的不是 JSON：' + text.slice(0, 160));
  }
  if (data.code !== 0) {
    throw new Error(`飞书接口出错 code=${data.code} ${data.msg || ''}`.trim());
  }
  return data.data;
}

export async function tenantToken({ appId, appSecret, fetchImpl }) {
  const data = await api(fetchImpl, `${BASE}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret })
  });
  if (!data.tenant_access_token) throw new Error('没拿到 tenant_access_token');
  return data.tenant_access_token;
}

/** Field definitions — row payloads only contain cells that have a value. */
export async function listFieldNames({ appToken, tableId, token, fetchImpl }) {
  const names = [];
  let pageToken = '';

  for (let page = 0; page < 20; page++) {
    const url = `${BASE}/bitable/v1/apps/${appToken}/tables/${tableId}/fields?page_size=200` +
      (pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '');
    const data = await api(fetchImpl, url, { headers: { authorization: `Bearer ${token}` } });

    for (const item of data.items || []) if (item.field_name) names.push(item.field_name);
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }

  return names;
}

export async function listRows({ appToken, tableId, token, fetchImpl }) {
  const rows = [];
  let pageToken = '';

  for (let page = 0; page < 50; page++) {
    const url = `${BASE}/bitable/v1/apps/${appToken}/tables/${tableId}/records?page_size=500` +
      (pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : '');
    const data = await api(fetchImpl, url, {
      headers: { authorization: `Bearer ${token}` }
    });

    for (const item of data.items || []) rows.push(item.fields || {});
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }

  return rows;
}

/* ── main ───────────────────────────────────────────────────── */

export async function sync(options = {}) {
  const {
    appId = process.env.FEISHU_APP_ID,
    appSecret = process.env.FEISHU_APP_SECRET,
    appToken = process.env.FEISHU_APP_TOKEN,
    tableId = process.env.FEISHU_TABLE_ID,
    fetchImpl = globalThis.fetch,
    dryRun = false
  } = options;

  if (!appId || !appSecret || !appToken || !tableId) {
    throw new Error('缺少 FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_APP_TOKEN / FEISHU_TABLE_ID');
  }

  const { cities, index } = loadCities();
  const token = await tenantToken({ appId, appSecret, fetchImpl });

  // A renamed or missing column would silently yield empty values, so name them.
  let columns = [];
  try {
    columns = await listFieldNames({ appToken, tableId, token, fetchImpl });
  } catch (err) {
    columns = [];  // fall back to no column check rather than failing the sync
  }

  const rows = await listRows({ appToken, tableId, token, fetchImpl });

  const report = {
    rows: rows.length, approved: 0, mapped: 0, skipped: [], incoming: [],
    missingColumns: []
  };

  if (columns.length) {
    const required = Object.values(COLUMNS).filter((name) => name !== COLUMNS.yearEnd);
    report.missingColumns = required.filter((name) => !columns.includes(name));
  }

  for (const fields of rows) {
    if (!isApproved(fields)) continue;
    report.approved += 1;

    const { record, problems } = mapRow(fields, cities);
    if (problems.length) {
      report.skipped.push(problems.join('；'));
      continue;
    }
    report.mapped += 1;
    report.incoming.push(record);
  }

  const current = JSON.parse(fs.readFileSync(RECORDS_FILE, 'utf8'));
  const merged = mergeRecords(current, report.incoming);
  const check = validateRecords(merged, index);

  report.added = merged.length - current.length;
  report.total = merged.length;
  report.errors = check.errors;

  if (!dryRun && report.incoming.length && !check.errors.length) {
    fs.writeFileSync(RECORDS_FILE, JSON.stringify(merged, null, 2) + '\n');
  }

  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  try {
    const report = await sync({ dryRun });
    console.log(`表格行 ${report.rows} · 已通过 ${report.approved} · 可用 ${report.mapped}`);

    if (!report.rows) {
      console.log('表里还没有任何一行 —— 先用收集表填一条测试数据看看。');
    }

    if (report.missingColumns.length) {
      console.error('✗ 表里找不到这些字段：' + report.missingColumns.join('、'));
      console.error('  字段名必须和脚本里的 COLUMNS 完全一致（见 site/README.md 的表格）。');
      process.exit(1);
    }

    if (report.skipped.length) {
      console.log('跳过 ' + report.skipped.length + ' 条：');
      for (const s of report.skipped) console.log('  - ' + s);
    }
    console.log(`合并后 ${report.total} 条（新增 ${report.added}）`);
    if (report.errors.length) {
      for (const e of report.errors) console.error('✗ ' + e);
      process.exit(1);
    }
    if (dryRun) console.log('（--dry-run，没有写文件）');
  } catch (err) {
    console.error('✗ ' + err.message);
    process.exit(1);
  }
}
