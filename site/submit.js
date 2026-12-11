/**
 * Contributor form: turns a filled-in form into records.json entries.
 *
 * The city is picked from the real boundary file, so `city_code` can never be a
 * typo; everything else is assembled and validated with the same rules the import
 * page and the CI use.
 */
import { buildCodeIndex, validateRecords } from './validate-core.js';
import { CONTACT, SUBMIT_FORM } from './config.js';

const $ = (id) => document.getElementById(id);

let INDEX = null;
let CITIES = [];
const list = [];

/* ── city combobox ──────────────────────────────────────────── */

function cityPicker(input, panel) {
  let items = [];
  let active = -1;
  let picked = null;

  function render() {
    const q = input.value.trim().toLowerCase();
    if (!q) { panel.hidden = true; return; }

    items = CITIES.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 8);
    if (!items.length) { panel.hidden = true; return; }

    active = Math.min(Math.max(active, 0), items.length - 1);
    panel.innerHTML = items.map((c, i) =>
      '<button type="button" data-i="' + i + '" class="' + (i === active ? 'is-active' : '') + '">' +
      '<span>' + c.name + '</span><small>' + c.code + '</small></button>'
    ).join('');
    panel.hidden = false;
  }

  function pick(city) {
    picked = city;
    input.value = city.name;
    panel.hidden = true;
  }

  input.addEventListener('input', () => { picked = null; active = -1; render(); });
  input.addEventListener('focus', render);
  input.addEventListener('keydown', (e) => {
    if (panel.hidden) return;
    if (e.key === 'ArrowDown') { active += 1; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active -= 1; render(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[active]) { pick(items[active]); e.preventDefault(); }
    else if (e.key === 'Escape') { panel.hidden = true; }
  });

  // keep focus in the input when a suggestion is pressed, so the panel does not
  // close before the click lands
  panel.addEventListener('mousedown', (e) => { e.preventDefault(); });

  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-i]');
    if (btn) pick(items[Number(btn.dataset.i)]);
  });

  input.addEventListener('blur', () => { setTimeout(() => { panel.hidden = true; }, 120); });

  return {
    get: () => picked,
    /** Accept a typed name even when the suggestion list was never clicked. */
    resolve() {
      if (picked) return picked;
      const q = input.value.trim().replace(/市$/, '');
      if (!q) return null;
      const hit =
        CITIES.find((c) => c.name === input.value.trim()) ||
        CITIES.find((c) => c.name.replace(/市$/, '') === q);
      if (hit) {
        picked = hit;
        input.value = hit.name;
      }
      return picked;
    },
    clear: () => { picked = null; input.value = ''; panel.hidden = true; }
  };
}

/* ── helpers ────────────────────────────────────────────────── */

const splitList = (text) => String(text || '')
  .split(/[,，、;；]/)
  .map((s) => s.trim())
  .filter(Boolean);

function setMessage(text, kind) {
  const el = $('formMsg');
  el.textContent = text || '';
  el.className = 'gl-form-msg' + (kind ? ' is-' + kind : '');
}

/* ── form -> record ─────────────────────────────────────────── */

let cityPick = null;
let anchorPick = null;

function buildRecord() {
  const city = cityPick.resolve();
  const fictional = $('fictional').checked;
  const anchor = anchorPick.resolve();

  const start = Number($('year').value);
  const endRaw = $('yearEnd').value;
  const useSpan = $('span').checked && endRaw !== '';
  const end = useSpan ? Number(endRaw) : null;
  const year = useSpan ? [Math.min(start, end), Math.max(start, end)] : start;

  const rec = {
    city_code: fictional ? null : (city ? city.code : null),
    city_name: fictional ? $('fictionalName').value.trim() : (city ? city.name : ''),
    year,
    faction: $('faction').value,
    faction_label: $('factionLabel').value.trim(),
    characters: splitList($('characters').value),
    source_drama: $('drama').value.trim(),
    event_summary: $('summary').value.trim(),
    tags: splitList($('tags').value),
    is_fictional: fictional,
    fictional_name: fictional ? ($('fictionalName').value.trim() || null) : null,
    anchor_city_code: fictional ? (anchor ? anchor.code : null) : null
  };

  return rec;
}

function resetForm() {
  cityPick.clear();
  anchorPick.clear();
  $('year').value = '';
  $('span').checked = false;
  $('yearEnd').value = '';
  $('yearEnd').hidden = true;
  $('faction').value = '';
  $('factionLabel').value = '';
  $('characters').value = '';
  $('drama').value = '';
  $('tags').value = '';
  $('summary').value = '';
  $('fictional').checked = false;
  $('fictionalName').value = '';
  $('fictionalBox').hidden = true;
}

/** Readable checks before the generic validator gets a chance to be cryptic. */
function localProblem(rec) {
  if (!rec.is_fictional && !rec.city_code) {
    return '「地市」没选上：输入城市名后从下拉建议里点一下，或者把完整名字打对再提交';
  }
  if (rec.is_fictional && !rec.anchor_city_code) {
    return '这是虚构地点，需要选一个「锚定地市」';
  }
  if (!Number.isInteger(rec.year) && !Array.isArray(rec.year)) {
    return '请填年份（1931–1945）';
  }
  if (!rec.faction) return '请选择势力';
  if (!rec.faction_label) return '请填势力全称';
  return null;
}

/* ── output ─────────────────────────────────────────────────── */

function renderOutput() {
  const json = JSON.stringify(list, null, 2);
  $('json').textContent = json;
  $('count').textContent = String(list.length);

  $('items').innerHTML = list.map((r, i) => {
    const years = Array.isArray(r.year) ? r.year[0] + '–' + r.year[1] : r.year;
    return '<li><b>' + (r.city_name || '?') + '</b> ' + years + ' · ' +
      (r.faction_label || r.faction) +
      '<button type="button" class="gl-mini" data-remove="' + i + '" title="移除">×</button></li>';
  }).join('');

  const empty = list.length === 0;
  $('copy').disabled = empty;
  $('download').disabled = empty;
  $('clear').disabled = empty;

  // one-click hand-off: mailto with the JSON already in the body
  const mail = $('mailSend');
  const body = JSON.stringify(list, null, 2);
  if (CONTACT.email && !empty) {
    const tooLong = body.length > 1500;
    mail.href = 'mailto:' + CONTACT.email +
      '?subject=' + encodeURIComponent('抗日宇宙投稿（' + list.length + ' 条）') +
      '&body=' + encodeURIComponent(body);
    mail.textContent = tooLong ? '发送邮件（内容较长，建议改用下载文件）' : '发送邮件';
    mail.hidden = false;
  } else {
    mail.hidden = true;
    mail.removeAttribute('href');
  }
}

/* ── boot ───────────────────────────────────────────────────── */

async function boot() {
  try {
    const geo = await fetch('data/china-cities.geojson').then((r) => r.json());
    INDEX = buildCodeIndex(geo);
    CITIES = (geo.features || [])
      .map((f) => ({ code: String(f.properties.city_code), name: f.properties.name }))
      .filter((c) => c.name && c.code)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  } catch (err) {
    $('fatalMsg').textContent = '读取地市数据失败：' + err.message;
    $('fatal').hidden = false;
    document.querySelector('.gl-doc').style.display = 'none';
    return;
  }

  cityPick = cityPicker($('cityInput'), $('cityList'));
  anchorPick = cityPicker($('anchorInput'), $('anchorList'));

  const feishu = $('feishuForm');
  if (SUBMIT_FORM.url) feishu.href = SUBMIT_FORM.url;
  else feishu.hidden = true;

  $('fictional').addEventListener('change', (e) => {
    $('fictionalBox').hidden = !e.target.checked;
    if (!e.target.checked) { $('fictionalName').value = ''; anchorPick.clear(); }
  });

  $('span').addEventListener('change', (e) => {
    $('yearEnd').hidden = !e.target.checked;
    if (!e.target.checked) $('yearEnd').value = '';
  });

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();

    const rec = buildRecord();

    const local = localProblem(rec);
    if (local) {
      setMessage(local, 'bad');
      return;
    }

    const { errors } = validateRecords([rec], INDEX);

    if (errors.length) {
      setMessage(errors[0], 'bad');
      return;
    }

    list.push(rec);
    renderOutput();
    setMessage('已添加（共 ' + list.length + ' 条）', 'ok');
    resetForm();
    $('cityInput').focus();
  });

  $('items').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove]');
    if (!btn) return;
    list.splice(Number(btn.dataset.remove), 1);
    renderOutput();
  });

  $('copy').addEventListener('click', async () => {
    const text = JSON.stringify(list, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setMessage('已复制到剪贴板', 'ok');
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      setMessage('已复制到剪贴板', 'ok');
    }
  });

  $('download').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(list, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'records-submit.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('clear').addEventListener('click', () => {
    list.length = 0;
    renderOutput();
    setMessage('');
  });

  renderOutput();
}

boot();
