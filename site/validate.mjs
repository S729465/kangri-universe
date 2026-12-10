/**
 * Validate data/records.json against data/china-cities.geojson.
 *
 *   node validate.mjs
 *
 * The rules live in validate-core.js, which the upload page imports too.
 * Errors exit 1. Warnings do not — the page can still render those records.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCodeIndex, validateRecords } from './validate-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RECORDS = path.join(HERE, 'data', 'records.json');
const GEOJSON = path.join(HERE, 'data', 'china-cities.geojson');

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`✗ 读不了 ${path.basename(file)}: ${e.message}`);
    process.exit(1);
  }
};

const records = readJson(RECORDS);
const geo = readJson(GEOJSON);

const index = buildCodeIndex(geo);
const { errors, warnings, stats } = validateRecords(records, index);

console.log(`记录 ${stats.count} 条 · 地市 ${stats.places} 个 · 年份 ${stats.years.join(', ') || '—'}`);
console.log(`底图 ${index.codes.size} 个地市级单元`);

for (const w of warnings) console.log('⚠ ' + w);

if (errors.length) {
  for (const e of errors) console.error('✗ ' + e);
  console.error(`\n${errors.length} 个错误，页面会忽略这些记录。`);
  process.exit(1);
}

console.log(warnings.length ? `\n通过，${warnings.length} 条提醒。` : '\n通过，没有问题。');
