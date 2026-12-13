/**
 * 抗日宇宙 · 时间线地图 — standalone site.
 *
 * No framework, no build step. Two runtime fetches:
 *   data/records.json          the content you edit to add data
 *   data/china-cities.geojson  prefecture boundaries
 *
 * Both are overridable: ?data=/some/other/records.json
 */

import { FILTERS } from './config.js';
import { expandYears } from './validate-core.js';

const PALETTE = {
  resistance: '#1d3f6c',
  japanese: '#7d2019',
  collaborator: '#bd8420',
  clandestine: '#543a6e',
  civilian: '#4c6838',
  empty: '#d8cfb9',
  stroke: '#ab9b7c',
  accent: '#8f2b1c'
};

const ORDER = ['resistance', 'japanese', 'collaborator', 'clandestine', 'civilian'];
const FACTION_LABEL = {
  resistance: '抗日抵抗',
  japanese: '日军占领',
  collaborator: '伪政权协作',
  clandestine: '地下 / 情报',
  civilian: '平民 · 乡绅'
};
const FACTION_SHORT = {
  resistance: '抵抗',
  japanese: '日军',
  collaborator: '伪政权',
  clandestine: '地下',
  civilian: '平民'
};

const YEAR_MIN = 1931;
const YEAR_MAX = 1945;
const RAD = Math.PI / 180;

/** Boundary file. Rename it and update this line if your host rejects .geojson. */
const GEOJSON_URL = 'data/china-cities.geojson';

const $ = (id) => document.getElementById(id);

/* ── geometry ───────────────────────────────────────────────── */

function mercY(lat) {
  let s = Math.sin(lat * RAD);
  if (s >= 1) s = 0.9999999;
  if (s <= -1) s = -0.9999999;
  return -Math.atanh(s) / RAD;
}

function collectRings(geometry, out) {
  if (!geometry) return;
  if (geometry.type === 'Polygon') {
    for (const ring of geometry.coordinates) out(ring);
  } else if (geometry.type === 'MultiPolygon') {
    for (const poly of geometry.coordinates) {
      for (const ring of poly) out(ring);
    }
  }
}

/* ── state ──────────────────────────────────────────────────── */

let CITIES = null;
let RECORDS = [];
let MAP = null;

const INDEX = Object.create(null);       // "code|year" -> [record]
const ALIASES = Object.create(null);     // 310100 -> 310000
const YEARS_BY_CITY = Object.create(null);
const FICTIONAL = [];
const EMPTY = [];

let year = 1937;
let selected = null;
let stats = new Map();
let engine = null;
let overlays = [];                       // { el, mx, my }
let hoverNode = null;
let tipEl = null;
let dataIssues = [];                     // records the map cannot place

/* ── data ───────────────────────────────────────────────────── */

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(url + ' → HTTP ' + res.status);
  return res.json();
}

/** GitHub Pages 在部分网络下连不上，失败就换 jsDelivr 镜像再试一次。 */
const MIRROR_BASE = 'https://cdn.jsdelivr.net/gh/S729465/kangri-universe@main/site/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJsonResilient(path) {
  const absolute = /^https?:|^\//.test(path);
  const candidates = absolute ? [path] : [path, MIRROR_BASE + path];
  let lastError = null;

  for (const url of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetchJson(url);
      } catch (err) {
        lastError = err;
        await sleep(350 * (attempt + 1));
      }
    }
  }

  throw lastError || new Error('加载失败');
}

function indexAll() {
  for (const feature of CITIES.features || []) {
    const p = feature.properties || {};
    const code = String(p.city_code);
    for (const alt of p.alt_codes || []) ALIASES[alt] = code;
  }

  for (const rec of RECORDS) {
    let code = rec.city_code || rec.anchor_city_code;
    code = code ? String(code) : null;
    if (code && ALIASES[code]) code = ALIASES[code];
    rec.__code = code;
    if (!code) continue;

    const key = code + '|' + rec.year;
    (INDEX[key] || (INDEX[key] = [])).push(rec);

    const years = YEARS_BY_CITY[code] || (YEARS_BY_CITY[code] = []);
    if (!years.includes(rec.year)) years.push(rec.year);
  }

  for (const code in YEARS_BY_CITY) YEARS_BY_CITY[code].sort((a, b) => a - b);

  // one entry per fictional place; a place may have records in several years
  FICTIONAL.length = 0;
  const places = new Map();

  for (const rec of RECORDS) {
    if (!rec.is_fictional || !rec.fictional_name || !rec.__code) continue;

    const key = rec.__code + '|' + rec.fictional_name;
    let place = places.get(key);
    if (!place) {
      place = { name: rec.fictional_name, code: rec.__code, records: [] };
      places.set(key, place);
      FICTIONAL.push(place);
    }
    place.records.push(rec);
  }
}

/* ── facets ─────────────────────────────────────────────────── */

const recordsFor = (code, y) => INDEX[code + '|' + y] || EMPTY;

/** field -> Set of selected values. OR within a field, AND across fields. */
const activeFilters = new Map();

function filterValues(rec, field) {
  const v = rec[field];
  if (Array.isArray(v)) return v;
  return v == null ? [] : [String(v)];
}

function passes(rec, skipField) {
  for (const [field, set] of activeFilters) {
    if (!set.size || field === skipField) continue;
    const values = filterValues(rec, field);
    if (!values.some((v) => set.has(v))) return false;
  }
  return true;
}

function activeFilterCount() {
  let n = 0;
  for (const set of activeFilters.values()) n += set.size;
  return n;
}

/** Records for a place/year that survive the active filter. */
function recsFor(code, y) {
  const all = recordsFor(code, y);
  if (!activeFilters.size) return all;
  return all.filter((r) => passes(r, null));
}

/** Value counts for one dimension, ignoring that dimension's own selection. */
function facetCounts(field) {
  const counts = new Map();
  if (!MAP) return counts;
  for (const rec of RECORDS) {
    if (rec.year !== year) continue;
    if (!rec.__code || !MAP.byCode[rec.__code]) continue;
    if (!passes(rec, field)) continue;
    for (const v of filterValues(rec, field)) counts.set(v, (counts.get(v) || 0) + 1);
  }
  return counts;
}

/** Years of this place that still have a record under the current filter. */
function yearsForCity(code) {
  return (YEARS_BY_CITY[code] || []).filter((y) => recsFor(code, y).length);
}

function labelForValue(dim, value) {
  return dim.labelled && FACTION_LABEL[value] ? FACTION_LABEL[value] : String(value);
}

function renderFilters() {
  const count = activeFilterCount();
  const toggle = $('filterToggle');
  const countEl = $('filterCount');

  countEl.textContent = String(count);
  countEl.hidden = count === 0;
  $('filterClear').hidden = count === 0;

  // active chips, always visible
  const active = [];
  for (const [field, set] of activeFilters) {
    const dim = FILTERS.find((d) => d.field === field);
    for (const value of set) {
      active.push(
        '<button type="button" class="gl-tag is-on" data-field="' + escAttr(field) +
        '" data-value="' + escAttr(value) + '">' +
        escAttr(dim ? labelForValue(dim, value) : value) +
        '<span class="gl-tag-x">×</span></button>'
      );
    }
  }
  $('filterActive').innerHTML = active.join('');

  // facet rows
  const rows = [];
  for (const dim of FILTERS) {
    const counts = facetCounts(dim.field);
    const selected = activeFilters.get(dim.field);

    const values = [...counts.keys()].sort(
      (a, b) => counts.get(b) - counts.get(a) || String(a).localeCompare(String(b), 'zh')
    );
    if (selected) {
      for (const v of selected) if (!values.includes(v)) values.push(v);
    }
    if (!values.length) continue;

    const chips = values.map((value) => {
      const on = Boolean(selected && selected.has(value));
      const n = counts.get(value) || 0;
      const dot = dim.labelled && PALETTE[value]
        ? '<i class="gl-tag-dot" style="background:' + PALETTE[value] + '"></i>'
        : '';
      return '<button type="button" class="gl-tag' + (on ? ' is-on' : '') + '" data-field="' +
        escAttr(dim.field) + '" data-value="' + escAttr(value) + '" aria-pressed="' + on + '">' +
        dot + escAttr(labelForValue(dim, value)) + '<b>' + n + '</b></button>';
    }).join('');

    rows.push('<div class="gl-facet"><span class="gl-facet-label">' + escAttr(dim.label) +
      '</span>' + chips + '</div>');
  }

  $('filterBody').innerHTML = rows.length
    ? rows.join('')
    : '<div class="gl-facet gl-facet--empty">这一年没有可筛选的值</div>';

  toggle.hidden = false;
}

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/**
 * A record the map cannot place would otherwise vanish without a trace, which
 * is the most likely outcome of a typo while adding data.
 */
function auditData() {
  const issues = [];
  for (const rec of RECORDS) {
    const label = rec.city_name || rec.fictional_name || rec.city_code || '?';
    if (!rec.__code || !MAP.byCode[rec.__code]) {
      issues.push(`${label}：city_code ${rec.city_code || rec.anchor_city_code || '（空）'} 在底图里找不到`);
    } else if (!(rec.year >= YEAR_MIN && rec.year <= YEAR_MAX)) {
      issues.push(`${label}：year ${rec.year} 超出 ${YEAR_MIN}–${YEAR_MAX}`);
    } else if (!ORDER.includes(rec.faction)) {
      issues.push(`${label}：faction "${rec.faction}" 不认识，会画成浅灰`);
    }
  }
  return issues;
}

function dominant(recs) {
  for (const f of ORDER) {
    for (const r of recs) if (r.faction === f) return f;
  }
  return recs.length ? recs[0].faction : null;
}

function defaultYear() {
  const tally = Object.create(null);
  for (const rec of RECORDS) tally[rec.year] = (tally[rec.year] || 0) + 1;
  let best = 1937;
  let bestN = 0;
  for (const y in tally) {
    const n = tally[y];
    if (n > bestN || (n === bestN && Number(y) < best)) {
      best = Number(y);
      bestN = n;
    }
  }
  return bestN ? best : 1937;
}

/* ── projected geometry ─────────────────────────────────────── */

function buildMap() {
  if (MAP) return MAP;

  const nodes = [];
  const byCode = Object.create(null);
  const home = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  for (const feature of CITIES.features || []) {
    const p = feature.properties || {};
    const rings = [];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    let minLat = 90;

    collectRings(feature.geometry, (ring) => {
      if (!ring || ring.length < 3) return;
      const arr = new Float64Array(ring.length * 2);
      for (let i = 0; i < ring.length; i++) {
        const lng = ring[i][0];
        const lat = ring[i][1];
        const x = lng;
        const y = mercY(lat);
        arr[i * 2] = x;
        arr[i * 2 + 1] = y;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
        if (lat < minLat) minLat = lat;
      }
      rings.push(arr);
    });

    if (!rings.length) continue;

    const path = new Path2D();
    for (const a of rings) {
      path.moveTo(a[0], a[1]);
      for (let i = 2; i < a.length; i += 2) path.lineTo(a[i], a[i + 1]);
      path.closePath();
    }

    const c = p.center;
    const center = Array.isArray(c) ? [c[0], mercY(c[1])] : [(bx0 + bx1) / 2, (by0 + by1) / 2];

    const node = {
      code: String(p.city_code),
      name: p.name,
      rings,
      path,
      bbox: { x0: bx0, y0: by0, x1: bx1, y1: by1 },
      center,
      minLat
    };
    nodes.push(node);
    byCode[node.code] = node;
  }

  for (const node of nodes) {
    if (node.minLat < 17.5) continue;   // South China Sea island groups
    home.x0 = Math.min(home.x0, node.bbox.x0);
    home.y0 = Math.min(home.y0, node.bbox.y0);
    home.x1 = Math.max(home.x1, node.bbox.x1);
    home.y1 = Math.max(home.y1, node.bbox.y1);
  }

  MAP = { nodes, byCode, home };
  return MAP;
}

function pointInRing(ring, x, y) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1];
    const xj = ring[j], yj = ring[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ── canvas engine ──────────────────────────────────────────── */

function createEngine(canvas, onView) {
  const g = canvas.getContext('2d');
  const map = buildMap();
  const view = { scale: 1, ox: 0, oy: 0, w: 0, h: 0 };
  let dpr = 1;
  let homeScale = 1;
  let hovered = null;
  let sel = null;
  let drawYear = year;
  let fitted = false;      // the national view has been framed once
  let userMoved = false;   // the visitor panned or zoomed themselves

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function resize(w, h) {
    dpr = clamp(window.devicePixelRatio || 1, 1, 3);
    view.w = Math.max(1, w);
    view.h = Math.max(1, h);
    canvas.width = Math.round(view.w * dpr);
    canvas.height = Math.round(view.h * dpr);
    canvas.style.width = view.w + 'px';
    canvas.style.height = view.h + 'px';

    // re-frame while the visitor has not taken over — this also recovers from a
    // first paint at 0 height (the container may still be collapsing a row)
    if (!fitted || !userMoved) {
      fitted = true;
      fitHome();
      return;
    }
    draw();
    onView();
  }

  function fitHome() {
    const pad = 24;
    const bw = map.home.x1 - map.home.x0;
    const bh = map.home.y1 - map.home.y0;
    // a degenerate container (e.g. a collapsed grid row during the first paint)
    // must never produce a zero or negative scale
    const usableW = Math.max(view.w - pad * 2, 1);
    const usableH = Math.max(view.h - pad * 2, 1);
    const s = Math.max(0.05, Math.min(usableW / bw, usableH / bh));
    homeScale = s;
    view.scale = s;
    view.ox = view.w / 2 - ((map.home.x0 + map.home.x1) / 2) * s;
    view.oy = view.h / 2 - ((map.home.y0 + map.home.y1) / 2) * s;
    userMoved = false;
    draw();
    onView();
  }

  function zoomAt(px, py, factor) {
    userMoved = true;
    const ns = clamp(view.scale * factor, homeScale * 0.72, homeScale * 20);
    const k = ns / view.scale;
    view.ox = px - (px - view.ox) * k;
    view.oy = py - (py - view.oy) * k;
    view.scale = ns;
    draw();
    onView();
  }

  function panBy(dx, dy) {
    view.ox += dx;
    view.oy += dy;
  }

  function graticule(x0, y0, x1, y1) {
    g.strokeStyle = 'rgba(90, 72, 40, 0.10)';
    g.lineWidth = 1 / view.scale;
    g.beginPath();
    const step = view.scale > homeScale * 4 ? 1 : 5;
    for (let gx = Math.floor(x0 / step) * step; gx <= x1; gx += step) {
      g.moveTo(gx, y0);
      g.lineTo(gx, y1);
    }
    for (let gy = Math.floor(y0 / step) * step; gy <= y1; gy += step) {
      g.moveTo(x0, gy);
      g.lineTo(x1, gy);
    }
    g.stroke();
  }

  function draw() {
    const s = view.scale;
    const ox = view.ox;
    const oy = view.oy;

    if (!(s > 0) || !isFinite(s)) return;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    g.lineJoin = 'round';
    g.lineCap = 'round';

    const x0 = (0 - ox) / s;
    const x1 = (view.w - ox) / s;
    const y0 = (0 - oy) / s;
    const y1 = (view.h - oy) / s;

    graticule(x0, y0, x1, y1);

    const baseW = 0.75 / s;
    for (const node of map.nodes) {
      const b = node.bbox;
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1) continue;

      const recs = recsFor(node.code, drawYear);
      const dom = dominant(recs);
      g.fillStyle = dom ? PALETTE[dom] || PALETTE.empty : PALETTE.empty;
      g.fill(node.path);

      const multi = recs.length > 1;
      g.setLineDash(multi ? [4 / s, 2.5 / s] : []);
      g.strokeStyle = multi ? PALETTE.accent : PALETTE.stroke;
      g.lineWidth = multi ? 1.4 / s : baseW;
      g.stroke(node.path);
    }
    g.setLineDash([]);

    if (hovered && hovered !== sel) {
      g.strokeStyle = PALETTE.accent;
      g.lineWidth = 2 / s;
      g.stroke(hovered.path);
    }

    if (sel) {
      g.strokeStyle = PALETTE.accent;
      g.lineWidth = 2.6 / s;
      g.stroke(sel.path);

      const cx = sel.center[0];
      const cy = sel.center[1];
      g.lineWidth = 1.3 / s;
      g.beginPath();
      g.arc(cx, cy, Math.max(0.6, 8 / s), 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = 0.3;
      g.lineWidth = 0.8 / s;
      g.beginPath();
      g.arc(cx, cy, Math.max(1, 16 / s), 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  function nodeAt(px, py) {
    const x = (px - view.ox) / view.scale;
    const y = (py - view.oy) / view.scale;
    const nodes = map.nodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const b = n.bbox;
      if (x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) continue;
      for (const ring of n.rings) if (pointInRing(ring, x, y)) return n;
    }
    return null;
  }

  return {
    resize,
    fitHome,
    zoomAt,
    panBy,
    draw,
    nodeAt,
    view,
    byCode: map.byCode,
    onView,
    markUser() { userMoved = true; },
    setYear(y) { drawYear = y; draw(); },
    setSelected(node) { sel = node; draw(); },
    setHovered(node) {
      if (hovered === node) return;
      hovered = node;
      draw();
    }
  };
}

/* ── page ───────────────────────────────────────────────────── */

function renderLegend() {
  const counts = {};
  for (const f of ORDER) counts[f] = 0;

  stats.forEach((entry) => {
    for (const f of ORDER) {
      if (entry.recs.some((r) => r.faction === f)) counts[f]++;
    }
  });

  let noRecord = 0;
  for (const node of MAP.nodes) {
    if (!recsFor(node.code, year).length) noRecord++;
  }

  const parts = ORDER.map((f) =>
    '<span class="gl-legend-item">' +
      '<i class="gl-swatch" style="background:' + PALETTE[f] + '"></i>' +
      '<span>' + FACTION_LABEL[f] + '</span>' +
      '<b class="gl-legend-count">' + counts[f] + '</b>' +
    '</span>'
  );

  const fictionalThisYear = FICTIONAL.filter((p) => p.records.some((r) => r.year === year)).length;

  parts.push('<i class="gl-legend-sep"></i>',
    '<span class="gl-legend-item">' +
      '<i class="gl-swatch" style="background:' + PALETTE.empty + '"></i>' +
      '<span>无记录</span><b class="gl-legend-count">' + noRecord + '</b></span>',
    '<i class="gl-legend-sep"></i>',
    '<span class="gl-legend-item">' +
      '<i class="gl-swatch gl-swatch--fic"></i>' +
      '<span>虚构地点</span><b class="gl-legend-count">' + fictionalThisYear + '</b></span>');

  if (dataIssues.length) {
    parts.push('<i class="gl-legend-sep"></i>',
      '<span class="gl-legend-item gl-warn" title="' + escAttr(dataIssues.join('\n')) + '">' +
        '<b>' + dataIssues.length + '</b> 条数据有问题</span>');
  }

  $('legend').innerHTML = parts.join('');
}

function renderMeta() {
  let factions = 0;
  for (const f of ORDER) {
    let has = false;
    stats.forEach((entry) => {
      if (!has && entry.recs.some((r) => r.faction === f)) has = true;
    });
    if (has) factions++;
  }
  $('cityCount').textContent = String(stats.size);
  $('factionCount').textContent = String(factions);
}

function renderTicks() {
  const host = $('ticks');
  const frag = document.createDocumentFragment();

  for (let y = YEAR_MIN; y <= YEAR_MAX; y++) {
    const seen = new Set();
    for (const rec of RECORDS) {
      if (rec.year === y && rec.__code) seen.add(rec.__code);
    }
    const h = 3 + Math.min(seen.size, 4) * 3.4;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gl-tick' + (y === year ? ' is-on' : '');
    btn.dataset.year = String(y);
    btn.tabIndex = -1;
    btn.title = y + ' 年 · ' + seen.size + ' 个地市有记录';
    btn.innerHTML = '<i style="height:' + h + 'px"></i>';
    frag.appendChild(btn);
  }

  host.innerHTML = '';
  host.appendChild(frag);
}

function highlightTicks() {
  for (const btn of $('ticks').children) {
    btn.classList.toggle('is-on', Number(btn.dataset.year) === year);
  }
}

function renderOverlays() {
  const host = $('overlays');
  host.innerHTML = '';
  overlays = [];

  // recorded prefectures get a label; fictional places get their own marker
  for (const node of MAP.nodes) {
    const recs = recsFor(node.code, year);
    if (!recs.length) continue;
    if (!recs.some((r) => !r.is_fictional)) continue;

    const el = document.createElement('div');
    el.className = 'gl-clabel' + (selected === node.code ? ' is-on' : '');
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.title = node.name;
    el.innerHTML = '<i class="gl-clabel-dot" style="background:' +
      (PALETTE[dominant(recs)] || PALETTE.empty) + '"></i><span>' + node.name + '</span>';
    el.addEventListener('click', () => selectCity(node.code));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectCity(node.code); }
    });
    host.appendChild(el);
    overlays.push({ el, mx: node.center[0], my: node.center[1] });
  }

  const visiblePlaces = FICTIONAL.filter((p) => p.records.some((r) => r.year === year));

  visiblePlaces.forEach((place, i) => {
    const node = MAP.byCode[place.code];
    if (!node) return;

    const rec = place.records.find((r) => r.year === year) || place.records[0];
    const angle = i * 137.5 * RAD;
    const mx = node.center[0] + 1.15 * Math.cos(angle);
    const my = node.center[1] + 0.78 * Math.sin(angle) - 0.3;

    const el = document.createElement('div');
    el.className = 'gl-fmark';
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.title = '虚构地点 · 地理原型约在 ' + node.name;
    el.innerHTML = '<span class="gl-fmark-dot"></span><span class="gl-fmark-text">' +
      place.name + '</span>';
    el.addEventListener('mouseenter', () => {
      const r = el.getBoundingClientRect();
      const box = $('mapwrap').getBoundingClientRect();
      showTip(r.left - box.left + r.width / 2, r.top - box.top - 6,
        '虚构地点 · 地理原型约在 ' + node.name, rec.source_drama + ' · ' + rec.year + ' 年');
    });
    el.addEventListener('mouseleave', hideTip);
    el.addEventListener('click', () => {
      selectCity(place.code);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectCity(place.code);
      }
    });

    host.appendChild(el);
    overlays.push({ el, mx, my });
  });

  positionOverlays();
}

function positionOverlays() {
  const v = engine.view;
  for (const item of overlays) {
    item.el.style.left = (v.ox + v.scale * item.mx) + 'px';
    item.el.style.top = (v.oy + v.scale * item.my) + 'px';
  }
}

function renderCard(animate) {
  const card = $('card');
  const empty = $('empty');

  if (!selected) {
    card.classList.remove('is-in');
    empty.classList.remove('is-hide');
    return;
  }

  const node = MAP.byCode[selected];
  const recs = recsFor(selected, year).slice();
  recs.sort((a, b) => {
    const d = ORDER.indexOf(a.faction) - ORDER.indexOf(b.faction);
    return d !== 0 ? d : String(a.faction_label).localeCompare(String(b.faction_label));
  });

  const html = [];

  html.push('<header class="gl-card-head">',
    '<div class="gl-card-cityrow">',
      '<h2 class="gl-card-city">' + (node ? node.name : selected) + '</h2>',
      '<span class="gl-code">' + selected + '</span>',
    '</div>',
    '<div class="gl-card-year">' + year + '</div>',
    '<button type="button" class="gl-card-close" aria-label="关闭">×</button>',
  '</header>');

  const cityYears = yearsForCity(selected);
  if (cityYears.length > 1 || (cityYears.length === 1 && cityYears[0] !== year)) {
    html.push('<div class="gl-years"><span class="gl-years-label">该地市年份</span>');
    for (const y of cityYears) {
      const on = y === year;
      html.push('<button type="button" class="gl-ychip' + (on ? ' is-on' : '') + '" data-year="' + y + '"' +
        (on ? ' disabled' : '') + '>' + y + '</button>');
    }
    html.push('</div>');
  }

  if (!recs.length) {
    html.push('<p class="gl-none">' + year + ' 年 · ' +
      (activeFilterCount() ? '当前筛选下没有匹配记录。' : '此地在数据中暂无势力记录。') +
      '<br>拖动底部年份滑杆查看其它年份。</p>');
  } else {
    for (const f of ORDER) {
      const group = recs.filter((r) => r.faction === f);
      if (!group.length) continue;

      html.push('<section class="gl-group"><div class="gl-group-head">',
        '<i class="gl-group-dot" style="background:' + PALETTE[f] + '"></i>',
        '<span class="gl-faction">' + FACTION_LABEL[f] + '</span>',
        '<span class="gl-gcount">' + group.length + '</span>',
        '</div>');

      for (const r of group) {
        html.push('<article class="gl-rec"><div class="gl-rec-head">',
          '<span class="gl-flabel">' + r.faction_label + '</span>',
          r.is_fictional ? '<span class="gl-badge-fic">虚构</span>' : '',
          r.span ? '<span class="gl-span">跨 ' + r.span[0] + '–' + r.span[1] + '</span>' : '',
          '</div>');
        if (r.event_summary) html.push('<p class="gl-event">' + r.event_summary + '</p>');
        if (r.characters && r.characters.length) {
          html.push('<div class="gl-chars">' +
            r.characters.map((c) => '<span class="gl-char">' + c + '</span>').join('') + '</div>');
        }
        if (r.source_drama) {
          html.push('<div class="gl-source"><b>来源剧集</b>' + r.source_drama + '</div>');
        }
        html.push('</article>');
      }
      html.push('</section>');
    }
  }

  card.innerHTML = html.join('');
  empty.classList.add('is-hide');

  if (animate) {
    card.classList.remove('is-in');
    void card.offsetWidth;
  }
  card.classList.add('is-in');
  card.scrollTop = 0;
}

/* ── actions ────────────────────────────────────────────────── */

function rebuildStats() {
  const next = new Map();
  for (const node of MAP.nodes) {
    const recs = recsFor(node.code, year);
    if (!recs.length) continue;
    next.set(node.code, { recs });
  }
  stats = next;
}

function setYear(y) {
  const next = Math.max(YEAR_MIN, Math.min(YEAR_MAX, Number(y)));
  if (!Number.isFinite(next) || next === year) return;
  year = next;
  syncYear();
}

function selectCity(code) {
  const next = code && MAP.byCode[code] ? code : null;
  if (next === selected && next !== null) {
    renderCard(true);
    return;
  }
  selected = next;
  engine.setSelected(next ? MAP.byCode[next] : null);
  renderOverlays();
  renderCard(true);
}

function syncYear() {
  rebuildStats();
  engine.setYear(year);
  renderLegend();
  renderOverlays();
  highlightTicks();
  renderMeta();
  renderFilters();
  renderCard(false);

  $('year').textContent = String(year);
  $('range').value = String(year);
  positionOverlays();
}

/* ── tooltip ────────────────────────────────────────────────── */

function showTip(x, y, title, sub) {
  if (!tipEl) tipEl = $('tip');
  tipEl.innerHTML = title + '<span class="gl-tip-sub">' + sub + '</span>';
  tipEl.style.left = x + 'px';
  tipEl.style.top = y + 'px';
  tipEl.hidden = false;
}

function hideTip() {
  if (tipEl) tipEl.hidden = true;
}

/* ── boot ───────────────────────────────────────────────────── */

function fatal(message) {
  $('fatalMsg').textContent = message;

  const box = document.querySelector('.gl-fatal-box');
  if (box && !box.querySelector('.gl-fatal-retry')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gl-btn gl-fatal-retry';
    btn.textContent = '重试';
    btn.addEventListener('click', () => location.reload());
    box.appendChild(btn);
  }

  $('fatal').hidden = false;
  document.querySelector('.gl-app').style.display = 'none';
}

async function main() {
  const params = new URLSearchParams(location.search);
  const dataUrl = params.get('data') || 'data/records.json';

  let payload;
  try {
    if (params.get('preview')) {
      const raw = sessionStorage.getItem('ku.preview');
      if (!raw) throw new Error('没有待预览的数据，请先到「导入数据」页选择文件');
      payload = { records: JSON.parse(raw), cities: await fetchJsonResilient(GEOJSON_URL) };
    } else {
      const [records, cities] = await Promise.all([
        fetchJsonResilient(dataUrl),
        fetchJsonResilient(GEOJSON_URL)
      ]);
      payload = { records, cities };
    }
  } catch (err) {
    const network = /Failed to fetch|NetworkError|Load failed/i.test(err.message);
    fatal(location.protocol === 'file:'
      ? '直接双击打开时浏览器禁止读取本地 JSON。'
      : (network
        ? '网络没能连上本站和备用 CDN。GitHub Pages 在部分网络下不稳定 —— 换个网络（比如用手机流量）、或稍后点重试。'
        : '（' + err.message + '）'));
    return;
  }

  if (!Array.isArray(payload.records)) {
    fatal(dataUrl + ' 必须是一个数组。');
    return;
  }

  RECORDS = expandYears(payload.records);
  CITIES = payload.cities;
  indexAll();
  buildMap();

  dataIssues = auditData();
  if (dataIssues.length) {
    console.warn('[时间线地图] 以下记录被忽略：\n' + dataIssues.join('\n'));
  }

  const qYear = Number(params.get('year'));
  year = qYear ? Math.max(YEAR_MIN, Math.min(YEAR_MAX, qYear)) : defaultYear();

  for (const dim of FILTERS) {
    const raw = params.get(dim.field);
    if (!raw) continue;
    const set = new Set(raw.split(',').map((v) => v.trim()).filter(Boolean));
    if (set.size) activeFilters.set(dim.field, set);
  }

  renderTicks();
  $('range').value = String(year);
  $('year').textContent = String(year);

  // render the tag row first: while it is hidden the grid collapses the map row
  // and the canvas would be measured at zero height
  rebuildStats();
  renderFilters();

  const canvas = $('canvas');
  engine = createEngine(canvas, () => {
    positionOverlays();
  });

  const wrap = $('mapwrap');
  const measure = () => {
    const rect = wrap.getBoundingClientRect();
    engine.resize(rect.width, rect.height);
  };
  measure();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(measure).observe(wrap);
  } else {
    window.addEventListener('resize', measure);
  }

  rebuildStats();
  renderLegend();
  renderMeta();
  renderOverlays();
  renderCard(false);

  const qCity = params.get('city');
  if (qCity && MAP.byCode[qCity]) {
    selected = qCity;
    engine.setSelected(MAP.byCode[qCity]);
    renderOverlays();
    renderCard(false);
  }

  /* interactions */

  let drag = null;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    engine.markUser();
    const rect = canvas.getBoundingClientRect();
    drag = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      ox: engine.view.ox,
      oy: engine.view.oy,
      moved: 0
    };
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic */ }
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (drag) {
      const dx = x - drag.x;
      const dy = y - drag.y;
      drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
      engine.view.ox = drag.ox + dx;
      engine.view.oy = drag.oy + dy;
      engine.draw();
      positionOverlays();
      return;
    }

    const node = engine.nodeAt(x, y);
    engine.setHovered(node);

    if (!node) { hideTip(); return; }

    const recs = recsFor(node.code, year);
    const sub = recs.length
      ? year + ' · ' + recs.map((r) => FACTION_SHORT[r.faction]).join(' / ')
      : year + ' · 无记录';
    showTip(x, y - 10, node.name, sub);
  });

  canvas.addEventListener('pointerup', (e) => {
    const rect = canvas.getBoundingClientRect();
    const wasDrag = drag && drag.moved > 4;
    drag = null;
    if (wasDrag) return;
    const node = engine.nodeAt(e.clientX - rect.left, e.clientY - rect.top);
    selectCity(node ? node.code : null);
  });

  canvas.addEventListener('pointerleave', () => {
    engine.setHovered(null);
    hideTip();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    engine.zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  $('zoomIn').addEventListener('click', () => engine.zoomAt(engine.view.w / 2, engine.view.h / 2, 1.6));
  $('zoomOut').addEventListener('click', () => engine.zoomAt(engine.view.w / 2, engine.view.h / 2, 1 / 1.6));
  $('reset').addEventListener('click', () => engine.fitHome());

  $('range').addEventListener('input', (e) => setYear(e.currentTarget.value));

  $('ticks').addEventListener('click', (e) => {
    const t = e.target.closest('.gl-tick');
    if (t) setYear(t.dataset.year);
  });

  $('filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.gl-tag[data-field]');
    if (chip) {
      const field = chip.dataset.field;
      const value = chip.dataset.value;
      let set = activeFilters.get(field);
      if (!set) {
        set = new Set();
        activeFilters.set(field, set);
      }
      if (set.has(value)) set.delete(value);
      else set.add(value);
      if (!set.size) activeFilters.delete(field);
      syncYear();
      return;
    }

    if (e.target.closest('#filterClear')) {
      activeFilters.clear();
      syncYear();
      return;
    }

    const toggle = e.target.closest('#filterToggle');
    if (toggle) {
      const body = $('filterBody');
      body.hidden = !body.hidden;
      toggle.setAttribute('aria-expanded', String(!body.hidden));
    }
  });

  $('card').addEventListener('click', (e) => {
    const chip = e.target.closest('.gl-ychip');
    if (chip) { setYear(chip.dataset.year); return; }
    if (e.target.closest('.gl-card-close')) selectCity(null);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') selectCity(null);
    else if (e.key === 'ArrowLeft') { setYear(year - 1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { setYear(year + 1); e.preventDefault(); }
  });

  window.addEventListener('resize', () => positionOverlays());
}

main();
