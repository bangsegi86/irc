// 코드 줄 맞춤. 모두 이 프로그램 안에서 처리한다(인터넷에 보내지 않음).
//   JSON  직접 만든 정리기: 값은 글자 그대로 두고 줄과 들여쓰기만 바꾼다(큰 숫자·중복 키도 그대로). 문법이 틀려도 맞추고 틀린 줄을 알려 준다
//   JavaScript  Prettier(vendor/prettier*.js), 문법 오류가 있으면 괄호를 보고 들여쓰기만
//   SQL   sql-formatter(vendor/sql-formatter.js)
'use strict';

const Formatter = (() => {
  // 도구는 처음 쓸 때만 읽는다(약 1MB)
  const loaded = {};
  const load = (file) => (loaded[file] ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = `vendor/${file}`;
    s.onload = ok;
    s.onerror = () => { delete loaded[file]; fail(new Error('줄 맞춤 도구를 읽지 못했습니다.')); };
    document.head.append(s);
  }));
  const squash = (t) => t.replace(/\s+/g, '');

  function json(text) {
    const found = [...text.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}[\],:]|[^\s{}[\],:"']+|["']/g)], tokens = found.map((m) => m[0]);
    const newLineBefore = (i) => i > 0 && text.slice(found[i - 1].index, found[i].index).includes('\n');
    let out = '', depth = 0, fresh = true; // fresh: 줄의 맨 앞
    const line = () => { out = `${out.trimEnd()}\n${'  '.repeat(Math.max(0, depth))}`; fresh = true; };
    const put = (s) => { out += s; fresh = false; };
    tokens.forEach((t, i) => {
      const next = tokens[i + 1];
      if (t === '{' || t === '[') {
        if (!fresh && !/[\s[{]$/.test(out)) put(' ');
        if (next === (t === '{' ? '}' : ']')) return put(t);
        put(t); depth++; line();
      } else if (t === '}' || t === ']') {
        const empty = tokens[i - 1] === (t === '}' ? '{' : '[');
        if (!empty) { depth--; line(); }
        put(t);
      } else if (t === ',') { put(','); if (next?.startsWith('//') && !newLineBefore(i + 1)) put(' '); else line(); } // 줄 끝 주석은 그 줄에 둔다
      else if (t === ':') put(': ');
      else if (t.startsWith('//')) { if (!fresh && !out.endsWith(' ')) put(' '); put(t); line(); }
      else { if (!fresh && !out.endsWith(' ')) put(' '); put(t); if (t.startsWith('/*')) line(); }
    });
    out = out.split('\n').map((l) => l.trimEnd()).filter((l, i, a) => l || i === a.length - 1).join('\n').trimEnd();
    let note = '';
    try { JSON.parse(out); } catch {
      const why = jsonProblem(out);
      note = `줄은 맞췄지만 JSON 문법에 맞지 않는 곳이 있습니다${why ? ` — ${why}` : ''}`;
    }
    return { text: out, note };
  }

  // 맞춘 글에서 흔한 실수를 찾아 몇 번째 줄인지 알려 준다
  function jsonProblem(text) {
    const at = (i) => `${text.slice(0, i).split('\n').length}번째 줄`;
    const list = [...text.matchAll(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}[\],:]|[^\s{}[\],:"]+|"/g)];
    const open = [];
    for (let i = 0; i < list.length; i++) {
      const [t] = list[i], next = list[i + 1]?.[0], where = at(list[i].index);
      if (/^\/[/*]/.test(t)) return `${where}: 주석은 쓸 수 없습니다`;
      if (t === ',' && (next === '}' || next === ']' || !next)) return `${where}: 끝에 쉼표가 남아 있습니다`;
      if (t === '"') return `${where}: 따옴표가 닫히지 않았습니다`;
      if (t[0] === "'") return `${where}: 작은따옴표 대신 큰따옴표를 써야 합니다`;
      if ('{['.includes(t)) open.push([t, where]);
      else if ('}]'.includes(t)) { if (open.pop()?.[0] !== (t === '}' ? '{' : '[')) return `${where}: 괄호 짝이 맞지 않습니다`; }
      else if (!'",:'.includes(t[0]) && !/^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)$/.test(t)) return `${where}: ${t.slice(0, 20)} 은(는) 큰따옴표로 감싸야 합니다`;
      if (!'{[,:'.includes(t) && next && !'}],:'.includes(next)) return `${where}: 뒤에 쉼표나 콜론이 빠졌습니다`;
    }
    return open.length ? `${open[open.length - 1][1]}: 괄호가 닫히지 않았습니다` : '';
  }

  // 괄호만 보고 들여쓰기를 다시 매긴다(줄은 나누지 않음). 글자열·주석 안의 괄호는 세지 않는다
  function reindent(text, unit = '  ') {
    const stack = []; // 열린 괄호: 그 줄에서 처음 열린 것만 한 단계 들여쓴다
    let mode = null, out = []; // mode: 여러 줄 문자열(`) 또는 주석(/*) 안
    for (const raw of text.split('\n')) {
      const startMode = mode, body = startMode === '`' ? raw : raw.trim();
      let lead = true, opened = [], depth = null;
      const indent = () => stack.filter((s) => s.indent).length;
      for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (mode === '`') { if (c === '\\') i++; else if (c === '`') mode = null; continue; }
        if (mode === '/*') { if (c === '*' && body[i + 1] === '/') { mode = null; i++; } continue; }
        if (c === '/' && body[i + 1] === '/') { if (lead) depth ??= indent(); break; }
        if (c === '/' && body[i + 1] === '*') { depth ??= indent(); mode = '/*'; lead = false; i++; continue; }
        if (c === '`') { depth ??= indent(); mode = '`'; lead = false; continue; }
        if (c === '"' || c === "'") { depth ??= indent(); lead = false; for (i++; i < body.length && body[i] !== c; i++) if (body[i] === '\\') i++; continue; }
        if ('}])'.includes(c)) { const s = stack.pop(); const k = opened.indexOf(s); if (k >= 0) opened.splice(k, 1); if (!lead) depth ??= indent(); continue; }
        if (/\s/.test(c)) continue;
        if (lead) { depth ??= indent(); lead = false; }
        if ('{[('.includes(c)) { const s = { indent: false }; stack.push(s); opened.push(s); }
      }
      depth ??= indent();
      if (opened[0]) opened[0].indent = true;
      if (startMode === '`') out.push(raw);
      else if (!body) out.push('');
      else out.push(unit.repeat(depth + (/^\.(?!\.)/.test(body) ? 1 : 0)) + (startMode === '/*' && body.startsWith('*') ? ' ' : '') + body);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  async function javascript(text) {
    if (/^\s*[{[]/.test(text) && /^\s*\{\s*(["'\w$]+\s*:|\})|^\s*\[/.test(text)) { // 앞에 이름이 없는 객체·배열만 붙여넣은 경우
      const r = await prettier(`(${text.trim().replace(/;$/, '')})`).catch(() => null);
      if (r) return { text: r.replace(/^\(|\);?$/g, ''), note: '' };
    }
    try { return { text: await prettier(text), note: '' }; } catch (e) {
      const at = e.loc?.start?.line;
      return { text: reindent(text), note: `문법에 맞지 않는 곳이 있어${at ? ` (${at}번째 줄 근처)` : ''} 들여쓰기만 맞췄습니다` };
    }
  }
  async function prettier(text) {
    await load('prettier.js');
    await Promise.all([load('prettier-babel.js'), load('prettier-estree.js')]);
    const single = (text.match(/'/g) || []).length > (text.match(/"/g) || []).length;
    // 따옴표·세미콜론·끝 쉼표는 쓰던 방식을 따른다(내용을 바꾸지 않으려고)
    const opts = { plugins: [window.prettierPlugins.babel, window.prettierPlugins.estree], tabWidth: 2, printWidth: 90, singleQuote: single, quoteProps: 'preserve',
      semi: /;\s*(\n|$|\/\/)/.test(text) || (!text.includes('\n') && text.includes(';')), trailingComma: /,\s*[}\]]/.test(text) ? 'es5' : 'none' };
    try { return (await window.prettier.format(text, { ...opts, parser: 'babel' })).trimEnd(); } catch (e) {
      try { return (await window.prettier.format(text, { ...opts, parser: 'babel-ts' })).trimEnd(); } catch { throw e; } // 타입스크립트
    }
  }

  // 쿼리를 뜻이 있는 조각으로 나눈다: 맞추기 전과 뒤가 완전히 같은지 확인하는 데 쓴다
  const sqlParts = (t) => [...t.matchAll(/--[^\n]*|\/\*[\s\S]*?\*\/|N?'(?:[^']|'')*'|"[^"]*"|`[^`]*`|\[[^\]\n]*\]|[#$]\{[^}]*\}|::|:=|[:@#]+[A-Za-z_가-힣][\w가-힣$#.]*|[\w가-힣$]+(?:\.[\w가-힣$]+)*|[<>=!|&~^+*/%-]+|\S/g)];
  const SPACE_BEFORE_PAREN = /^(in|values|and|or|on|as|exists|not|over|from|join|where|select|when|then|else|any|all|some|with|using|union|except|intersect|minus|by|having|between|like|is|case|partition|insert|into|update|set|table|index|key|primary|unique|references|check|limit|top|return|if|while|apply)$/i;
  async function sql(text) {
    await load('sql-formatter.js');
    // DB마다 문법이 조금씩 다르다. 그 DB에서만 쓰는 말이 보이면 그것부터 해 본다
    const hint = /\b(nvl2?|decode|rownum|sysdate|to_char|to_date|dual|connect\s+by|listagg)\b|\(\+\)/i.test(text) ? 'plsql'
      : /\bnolock\b|\btop\s*\(?\d|\[[\w가-힣 ]+\]|\bgetdate\(|\bisnull\(|@@?\w/i.test(text) ? 'transactsql'
        : /`|\bifnull\(|\bdate_format\(|\bgroup_concat\(/i.test(text) ? 'mysql' : /::|\bilike\b|\$\d/i.test(text) ? 'postgresql' : 'sql';
    // #{이름}·${이름}(MyBatis), :이름, @이름 처럼 끼워 넣는 값
    const custom = [{ regex: String.raw`[#$]\{[^}]+\}` }, { regex: String.raw`@[A-Za-z_가-힣][\w가-힣.]*` }];
    const named = { regex: String.raw`:[A-Za-z_가-힣][\w가-힣.]*` };
    const want = sqlParts(text).map((m) => m[0].trimEnd());
    for (const params of [[...custom, named], custom]) {
      for (const language of new Set([hint, 'sql', 'transactsql', 'mysql', 'postgresql', 'plsql', 'sqlite', 'bigquery'])) {
        try {
          const out = window.sqlFormatter.format(text, { language, tabWidth: 2, keywordCase: 'preserve', paramTypes: { custom: params } }).trimEnd();
          const got = sqlParts(out);
          if (got.length !== want.length || got.some((m, i) => m[0].trimEnd() !== want[i])) continue; // 한 조각이라도 달라지면 쓰지 않는다
          // 함수 이름과 괄호 사이에 없던 빈칸이 생겼으면 없앤다: nvl (a) → nvl(a)
          const src = sqlParts(text);
          let tidy = out;
          for (let i = got.length - 2; i >= 0; i--) {
            const end = got[i].index + got[i][0].length;
            if (got[i + 1][0] === '(' && /^[\w가-힣$.]+$/.test(got[i][0]) && !SPACE_BEFORE_PAREN.test(got[i][0]) && src[i].index + src[i][0].length === src[i + 1].index && out.slice(end, got[i + 1].index) === ' ') tidy = tidy.slice(0, end) + tidy.slice(end + 1);
          }
          return { text: tidy, note: '' };
        } catch { /* 다음 문법으로 */ }
      }
    }
    return { text, note: '이 쿼리는 자동으로 맞추지 못해 그대로 두었습니다' };
  }

  function python(text) { // 들여쓰기가 문법이라 함부로 바꾸지 않는다
    const lines = text.replace(/^[ \t]+/gm, (w) => w.replace(/\t/g, '    ')).split('\n').map((l) => l.trimEnd());
    const common = Math.min(...lines.filter(Boolean).map((l) => l.length - l.trimStart().length));
    return { text: lines.map((l) => l.slice(common)).join('\n').trim(), note: '파이썬은 들여쓰기가 문법이라 탭과 바깥 여백만 정리했습니다' };
  }

  // { text, note }. note 가 있으면 사용자에게 보여 준다
  async function format(lang, text) {
    text = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    if (!text.trim()) return { text, note: '' };
    if (lang === 'json') { const r = json(text); return squash(r.text) === squash(text) ? r : { text, note: 'JSON을 이해하지 못해 그대로 두었습니다' }; }
    if (lang === 'javascript') return javascript(text);
    if (lang === 'sql') return sql(text);
    if (lang === 'python') return python(text);
    if (/[{[(]\s*$/m.test(text)) return { text: reindent(text), note: '언어를 알 수 없어 괄호를 보고 들여쓰기만 맞췄습니다' };
    return { text, note: '어떤 언어인지 알 수 없습니다. 언어를 고른 뒤 다시 눌러 주세요' };
  }
  return { format, reindent, CAN: ['json', 'javascript', 'sql'] };
})();
