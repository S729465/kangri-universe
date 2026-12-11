/**
 * Lenient parsing for pasted submissions.
 *
 * Contributors copy JSON out of chat apps, note apps and emails, so the text
 * arrives with code fences, smart quotes, full-width punctuation, a leading
 * sentence, or as a single object instead of an array. Fix what is unambiguous,
 * then report the exact line/column for what is not.
 */

/** Locate the first structural problem. Returns null when the text is valid. */
export function locateProblem(text) {
  let i = 0;

  const lineCol = (pos) => {
    const before = text.slice(0, pos).split('\n');
    return { line: before.length, col: before[before.length - 1].length + 1 };
  };

  const fail = (expecting) => {
    const { line, col } = lineCol(i);
    const ch = text[i] === undefined ? '（文本结束）' : `"${text[i]}"`;
    const err = new Error(`第 ${line} 行第 ${col} 列：这里应该是${expecting}，实际遇到 ${ch}`);
    err.line = line;
    err.col = col;
    throw err;
  };

  const skipWs = () => {
    while (i < text.length && /[\s\u00a0\ufeff]/.test(text[i])) i++;
  };

  function parseValue() {
    skipWs();
    const c = text[i];
    if (c === '{') return parseObject();
    if (c === '[') return parseArray();
    if (c === '"') return parseString();
    if (c === '-' || (c >= '0' && c <= '9')) return parseNumber();
    if (text.startsWith('true', i)) { i += 4; return; }
    if (text.startsWith('false', i)) { i += 5; return; }
    if (text.startsWith('null', i)) { i += 4; return; }
    fail('一个值（字符串、数字、对象或数组）');
  }

  function parseString() {
    i++; // opening quote
    for (;;) {
      if (i >= text.length) fail('一个结束的引号');
      const c = text[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '"') { i++; return; }
      if (c === '\n') fail('字符串里的换行要写成 \\n');
      i++;
    }
  }

  function parseNumber() {
    const start = i;
    if (text[i] === '-') i++;
    while (i < text.length && /[0-9.eE+-]/.test(text[i])) i++;
    if (i === start) fail('一个数字');
  }

  function parseObject() {
    i++; // {
    skipWs();
    if (text[i] === '}') { i++; return; }
    for (;;) {
      skipWs();
      if (text[i] !== '"') fail('一个字段名（要带双引号）');
      parseString();
      skipWs();
      if (text[i] !== ':') fail('冒号 ":"');
      i++;
      parseValue();
      skipWs();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === '}') { i++; return; }
      fail('逗号 "," 或右花括号 "}"');
    }
  }

  function parseArray() {
    i++; // [
    skipWs();
    if (text[i] === ']') { i++; return; }
    for (;;) {
      parseValue();
      skipWs();
      if (text[i] === ',') { i++; continue; }
      if (text[i] === ']') { i++; return; }
      fail('逗号 "," 或右方括号 "]"');
    }
  }

  try {
    parseValue();
    skipWs();
    if (i < text.length) fail('文本结束（后面还有多余内容）');
    return null;
  } catch (err) {
    return err;
  }
}

const STRUCTURAL = { '，': ',', '：': ':', '“': '"', '”': '"', '‘': "'", '’': "'" };

// characters that look like whitespace but that JSON.parse rejects:
// BOM, NBSP, the various Unicode spaces, and zero-width joiners
const ODD_SPACE = /[\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const ZERO_WIDTH = /[\u200b\u200c\u200d\ufeff]/;

/**
 * Fix full-width punctuation and invisible characters, but never touch the
 * inside of a string (a Chinese comma in an event summary is content).
 */
function normalise(text) {
  let out = '';
  let inString = false;
  let punct = false;
  let space = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];

    if (inString) {
      if (c === '\\') { out += c + (text[i + 1] || ''); i++; continue; }
      if (c === '"') inString = false;
      out += c;
      continue;
    }

    if (c === '"') { inString = true; out += c; continue; }

    if (STRUCTURAL[c]) { out += STRUCTURAL[c]; punct = true; continue; }

    if (ODD_SPACE.test(c)) {
      if (!ZERO_WIDTH.test(c)) {
        out += (c === '\u2028' || c === '\u2029') ? '\n' : ' ';
      }
      space = true;
      continue;
    }

    out += c;
  }

  return { text: out, punct, space };
}

/** Pull the outermost array/object out of surrounding prose or a code fence. */
function extractPayload(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;

  const start = body.search(/[[{]/);
  if (start < 0) return body.trim();

  const open = body[start];
  const close = open === '[' ? ']' : '}';
  const end = body.lastIndexOf(close);
  if (end <= start) return body.slice(start).trim();

  return body.slice(start, end + 1).trim();
}

/**
 * @returns {{ ok: true, records: any[], repaired: string[] } | { ok: false, message: string }}
 */
export function parseRecordsText(raw) {
  if (!raw || !raw.trim()) {
    return { ok: false, message: '粘贴框是空的。' };
  }

  const repaired = [];

  // 1. exact parse of what was pasted
  try {
    const value = JSON.parse(raw);
    return finish(value, repaired);
  } catch {
    /* fall through to the repairs */
  }

  // 2. strip code fences / leading prose
  let text = extractPayload(raw);
  if (text !== raw.trim()) repaired.push('去掉了 Markdown 代码块或前后的说明文字');

  // 3. full-width punctuation and invisible spaces → ascii (outside strings only)
  const clean = normalise(text);
  if (clean.punct) repaired.push('把全角逗号/冒号/引号换成了半角');
  if (clean.space) repaired.push('清掉了看不见的空格或 BOM 字符');
  text = clean.text;

  try {
    return finish(JSON.parse(text), repaired);
  } catch {
    /* keep going */
  }

  // 4. drop trailing commas, e.g. {"a":1,}
  const noTrailing = text.replace(/,\s*([}\]])/g, '$1');
  if (noTrailing !== text) {
    repaired.push('去掉了结尾多余的逗号');
    try {
      return finish(JSON.parse(noTrailing), repaired);
    } catch {
      /* keep going */
    }
  }

  // 5. say exactly where it breaks
  const problem = locateProblem(noTrailing) || locateProblem(text);
  if (problem) {
    const snippetStart = Math.max(0, text.slice(0, Math.max(0, (problem.line - 1))).length);
    const lineText = text.split('\n')[problem.line - 1] || '';
    return {
      ok: false,
      message: problem.message + (lineText ? `\n    ${lineText.trim().slice(0, 120)}` : '')
    };
  }

  return { ok: false, message: '这段文字不是合法的 JSON，请从投稿页重新复制一次。' };

  function finish(value, notes) {
    let records = value;

    if (records && !Array.isArray(records) && typeof records === 'object') {
      records = [records];
      notes.push('只有一个对象，已经自动包成数组');
    }

    if (!Array.isArray(records)) {
      return { ok: false, message: '顶层应该是一个数组（或一个对象），收到的是 ' + typeof value };
    }

    return { ok: true, records, repaired: notes };
  }
}
