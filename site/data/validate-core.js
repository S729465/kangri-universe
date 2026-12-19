/**
 * Record validation, shared by the Node CLI (`validate.mjs`) and the upload
 * page (`upload.html`) so the rules cannot drift apart.
 */

export const FACTIONS = ['resistance', 'japanese', 'collaborator', 'clandestine', 'civilian'];
export const YEAR_MIN = 1931;
export const YEAR_MAX = 1945;

/** Index the boundary file into a code set plus the municipality aliases. */
export function buildCodeIndex(geojson) {
  const codes = new Set();
  const aliases = Object.create(null);

  for (const feature of (geojson && geojson.features) || []) {
    const p = feature.properties || {};
    if (p.city_code == null) continue;
    const code = String(p.city_code);
    codes.add(code);
    for (const alt of p.alt_codes || []) aliases[alt] = code;
  }

  return { codes, aliases };
}

/** A record's years: `1938` → [1938]; `[1938, 1941]` → [1938, 1939, 1940, 1941]. */
export function yearsOf(rec) {
  const y = rec && rec.year;
  if (Array.isArray(y)) {
    const a = Number(y[0]);
    const b = Number(y[1] === undefined || y[1] === null ? y[0] : y[1]);
    if (!Number.isInteger(a) || !Number.isInteger(b)) return [];
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const out = [];
    for (let v = lo; v <= hi && out.length < (YEAR_MAX - YEAR_MIN + 1); v++) out.push(v);
    return out;
  }
  return Number.isInteger(y) ? [y] : [];
}

/**
 * Expand `[start, end]` records into one record per year so the map, the card and
 * the merge keys all deal with plain years. Single-year records pass through
 * untouched (same object identity), so this is cheap and idempotent.
 */
export function expandYears(records) {
  if (!Array.isArray(records)) return [];
  const out = [];

  for (const rec of records) {
    if (!rec || typeof rec !== 'object' || !Array.isArray(rec.year)) {
      out.push(rec);
      continue;
    }
    const years = yearsOf(rec);
    if (!years.length) {
      out.push(rec);
      continue;
    }
    for (const year of years) {
      out.push({ ...rec, year, span: [years[0], years[years.length - 1]] });
    }
  }

  return out;
}

/**
 * Identity of a record for merging.
 *
 * 同一座城市、同一年、同一势力下可以有多条不同的记录（比如抗联在同一年的
 * 三次战斗），所以键里带上事件文字：内容相同的重投会覆盖，内容不同就并存。
 *
 * 如果一条记录带了 `origin_id`（投稿来源那边的行 ID），就直接用它作键 ——
 * 这样"改了措辞再审核"仍然会更新原来那一条，而不是新增。
 */
const baseKeyOf = (r) => `${r.city_code || r.anchor_city_code}|${r.year}|${r.faction}`;

export function recordKey(r) {
  if (r && r.origin_id) return 'id:' + r.origin_id;
  // 结尾标点/空白不参与比较：'……辩护。' 与 '……辩护' 是同一条
  const text = String(r.event_summary || '')
    .trim()
    .replace(/[\s。！？，、；：）】》”"'.!?,;:)\]}]+$/g, '');
  return baseKeyOf(r) + '|' + text;
}

export const recordBaseKey = baseKeyOf;

/**
 * Merge an uploaded set into the current one.
 *
 * 同一条记录（键相同）以新数据为准 → 重投修正会覆盖而不是重复。
 * 键不同就并存 —— 一座城市同一年同一势力下可以有多条记录。
 */
export function mergeRecords(current, incoming) {
  const map = new Map();
  for (const r of expandYears(Array.isArray(current) ? current : [])) map.set(recordKey(r), r);
  for (const r of expandYears(Array.isArray(incoming) ? incoming : [])) map.set(recordKey(r), r);
  return [...map.values()];
}

/**
 * @returns {{ errors: string[], warnings: string[], stats: object }}
 */
export function validateRecords(records, index) {
  const errors = [];
  const warnings = [];

  if (!Array.isArray(records)) {
    return {
      errors: ['数据必须是一个 JSON 数组'],
      warnings,
      stats: { count: 0, places: 0, years: [] }
    };
  }

  const { codes, aliases } = index;
  const seen = new Map();

  records.forEach((rec, i) => {
    const name = (rec && (rec.city_name || rec.fictional_name)) || '?';
    const yr = rec && Array.isArray(rec.year)
      ? `${rec.year[0]}–${rec.year[1]}`
      : (rec && rec.year != null ? rec.year : '?');
    const at = `#${i + 1} ${name} ${yr}`;

    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      errors.push(`${at}: 不是对象`);
      return;
    }

    const rawCode = rec.city_code || rec.anchor_city_code;
    if (!rawCode) {
      errors.push(`${at}: 缺少 city_code（虚构地点用 anchor_city_code）`);
    } else {
      const code = String(rawCode);
      const canon = aliases[code] || code;
      if (!codes.has(canon)) {
        errors.push(`${at}: city_code "${code}" 不在底图里，这条会被静默丢掉`);
      }
    }

    const span = yearsOf(rec);
    if (!span.length) {
      errors.push(`${at}: year 必须是整数，或 [起, 止] 两年份`);
    } else {
      const bad = span.find((y) => y < YEAR_MIN || y > YEAR_MAX);
      if (bad !== undefined) {
        errors.push(`${at}: 年份 ${bad} 超出 ${YEAR_MIN}–${YEAR_MAX}，滑杆够不到`);
      }
    }

    if (!FACTIONS.includes(rec.faction)) {
      errors.push(`${at}: faction "${rec.faction}" 不是 ${FACTIONS.join(' / ')} 之一`);
    }

    if (rec.is_fictional && !rec.fictional_name) {
      errors.push(`${at}: is_fictional 为 true 但没有 fictional_name`);
    }

    if (rec.tags != null) {
      if (!Array.isArray(rec.tags)) {
        errors.push(`${at}: tags 必须是字符串数组`);
      } else if (rec.tags.some((t) => typeof t !== 'string' || !t.trim())) {
        errors.push(`${at}: tags 里有空值或非字符串`);
      }
    }

    if (!rec.faction_label) warnings.push(`${at}: 缺 faction_label`);
    if (!rec.event_summary) warnings.push(`${at}: 缺 event_summary`);
    // 剧集出处是可选的：史实条目不来自影视，没有 source_drama 是正常的
    if (!Array.isArray(rec.characters)) warnings.push(`${at}: characters 不是数组`);
    else if (!rec.characters.length) warnings.push(`${at}: characters 是空数组`);

    // 同城同年同势力可以有多条不同事件；只有「事件文字也相同」才算重复
    const key = recordKey({ ...rec, city_code: rawCode, anchor_city_code: rec.anchor_city_code || rawCode });
    if (seen.has(key)) {
      warnings.push(`${at} 与 #${seen.get(key) + 1} 重复：同城同年同势力同事件写成两条`);
    } else {
      seen.set(key, i);
    }
  });

  const years = [...new Set(
    records
      .filter((r) => r && typeof r === 'object')
      .flatMap((r) => yearsOf(r))
  )].sort((a, b) => a - b);
  const places = new Set(
    records.map((r) => r && (r.city_code || r.anchor_city_code)).filter(Boolean)
  );

  return {
    errors,
    warnings,
    stats: { count: records.length, places: places.size, years }
  };
}
