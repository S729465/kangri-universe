/**
 * Apply one record pushed by a Feishu Bitable automation.
 *
 * The automation POSTs to GitHub's repository_dispatch endpoint; this script
 * receives that payload, maps the Chinese column names to the record schema,
 * validates and merges it into data/records.json.
 *
 *   node site/scripts/apply-push.mjs payload.json [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapRow, COLUMNS, cellText, loadCities } from './sync-feishu.mjs';
import { validateRecords, mergeRecords, recordKey, recordBaseKey } from '../validate-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const RECORDS_FILE = path.join(SITE, 'data', 'records.json');

const FALSE_WORDS = new Set(['', '否', 'false', '0', 'no', 'n', '未勾选', '未通过', '没有']);

const TEXT_FIELDS = ['faction_label', 'source_drama', 'event_summary'];
const LIST_FIELDS = ['characters', 'tags'];

/**
 * Which stored record this submission is updating, if any.
 *
 * 内容完全一致 → 就是它；否则如果"同城同年同势力"只有一条，也认定是它
 * （这样你改了措辞再通过，是在改原来那条，而不是留下两份）。
 */
function findExisting(record, current) {
  const exact = current.find((r) => recordKey(r) === recordKey(record));
  if (exact) return exact;

  const base = recordBaseKey(record);
  const same = current.filter((r) => recordBaseKey(r) === base);
  return same.length === 1 ? same[0] : null;
}

/**
 * A blank cell in the Bitable must not wipe data that is already in the repo:
 * if the automation sends an empty value for a field the record already has,
 * keep the stored one. Everything the editor actually typed still wins.
 */
export function keepFilled(incoming, existing) {
  const kept = [];

  for (const field of TEXT_FIELDS) {
    if (!incoming[field] && existing[field]) {
      incoming[field] = existing[field];
      kept.push(field);
    }
  }

  for (const field of LIST_FIELDS) {
    const next = incoming[field] || [];
    const prev = existing[field] || [];
    if (!next.length && prev.length) {
      incoming[field] = prev;
      kept.push(field);
    }
  }

  return kept;
}

/** Checkbox columns arrive as 是/否, true/false, or 1/0 — normalise to 是 / ''. */
function normaliseBoolean(value) {
  if (typeof value === 'boolean') return value ? '是' : '';
  const text = cellText(value).trim().toLowerCase();
  return FALSE_WORDS.has(text) ? '' : '是';
}

/** Keep only the columns we know, and normalise the checkbox. */
export function normaliseFields(raw) {
  const fields = {};
  for (const name of Object.values(COLUMNS)) {
    if (raw[name] !== undefined) fields[name] = raw[name];
  }
  fields[COLUMNS.fictional] = normaliseBoolean(raw[COLUMNS.fictional]);
  return fields;
}

export function applyPayload(payload, { dryRun = false } = {}) {
  // GitHub limits client_payload to 10 top-level properties, so the automation
  // nests the columns under `record`. Accept every shape we might receive.
  const raw = payload && typeof payload === 'object'
    ? (payload.client_payload?.record
      ?? payload.client_payload
      ?? payload.record
      ?? payload)
    : null;

  if (!raw || typeof raw !== 'object') throw new Error('payload 是空的');

  const { cities, index } = loadCities();
  const fields = normaliseFields(raw);
  const { record, problems } = mapRow(fields, cities);

  if (problems.length) {
    return { ok: false, problems, record };
  }

  const current = JSON.parse(fs.readFileSync(RECORDS_FILE, 'utf8'));

  const existing = findExisting(record, current);
  const kept = existing ? keepFilled(record, existing) : [];

  // 命中旧记录时按它的键替换，避免"同城同年同势力只有一条"的兜底规则
  // 反而把措辞改过的记录插成第二条
  const merged = mergeRecords(
    existing && recordKey(existing) !== recordKey(record)
      ? current.filter((r) => r !== existing)
      : current,
    [record]
  );
  const check = validateRecords(merged, index);

  if (check.errors.length) {
    return { ok: false, problems: check.errors, record };
  }

  const added = merged.length - current.length;

  if (!dryRun) {
    fs.writeFileSync(RECORDS_FILE, JSON.stringify(merged, null, 2) + '\n');
  }

  return { ok: true, problems: [], record, kept, added, total: merged.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const file = process.argv.find((a) => a.endsWith('.json')) || 'payload.json';
  const dryRun = process.argv.includes('--dry-run');

  try {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    const result = applyPayload(payload, { dryRun });

    if (!result.ok) {
      console.error('✗ 这条记录不能入库：');
      for (const p of result.problems) console.error('  - ' + p);
      process.exit(1);
    }

    console.log(`✓ ${result.record.city_name || result.record.fictional_name} · ${result.record.year} · ${result.record.faction_label}`);
    if (result.kept.length) console.log('  空字段沿用仓库里已有的内容：' + result.kept.join('、'));
    console.log(`  合并后 ${result.total} 条（新增 ${result.added}）`);
    if (dryRun) console.log('  （--dry-run，没有写文件）');
  } catch (err) {
    console.error('✗ ' + err.message);
    process.exit(1);
  }
}
