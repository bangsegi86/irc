// 코드 칸 점검: 줄 맞춤(JSON·JS·SQL·파이썬), 자동 들여쓰기·Tab·되돌리기, 치는 동안 색, 받은 코드의 줄 맞춤.
// 실행: SB_NODE=$(which node) npx electron test/smoke-code.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow, clipboard } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PORT = 7198, URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-code-'));
app.setPath('userData', path.join(tmp, 'user'));
const shots = process.env.SB_SHOTS || tmp;
const step = (n) => { if (process.env.SB_VERBOSE) console.log(`STEP ${n}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; }
  throw new Error(`시간 초과: ${what}`);
}
const server = spawn(process.env.SB_NODE || 'node', [path.join(__dirname, '..', '..', 'server', 'scripts', 'admin-harness.mjs')], {
  env: { ...process.env, PORT: String(PORT), ELECTRON_RUN_AS_NODE: '' }, stdio: ['pipe', 'pipe', 'inherit'],
});
let ready = false;
readline.createInterface({ input: server.stdout }).on('line', (l) => { if (JSON.parse(l).ready) ready = true; });

async function run() {
  await until(() => ready, '서버 켜짐');
  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '창 생성');
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { await sleep(350); fs.writeFileSync(path.join(shots, name), (await win.capturePage()).toPNG()); };
  const click = async (x, y, count = 1) => {
    for (let i = 1; i <= count; i++) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i });
    await sleep(150);
  };
  const type = async (text) => { for (const ch of text) win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(150); };
  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='세기'; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  const roomId = await js(`request('room.create', { name: '코드방', isPublic: true }).then(async (r) => { state.rooms.set(r.room.id, r.room); await openView({ type: 'room', id: r.room.id }); return r.room.id; })`);
  await until(() => js(`chatTitle.textContent === '코드방'`), '방 열림');
  const fmt = (lang, text) => js(`Formatter.format(${JSON.stringify(lang)}, ${JSON.stringify(text)})`);
  const show = (name, r) => { if (process.env.DBG) console.log(`--- ${name}${r.note ? ` [${r.note}]` : ''}\n${r.text}`); };

  // 1. JSON: 한 줄로 뭉친 것, 큰 숫자·한글·글자열 속 괄호, 문법 오류
  step('1');
  let r = await fmt('json', '{"id":12345678901234567890,"name":"홍길동 {a:1}","tags":["a","b"],"빈":{},"empty":[],"nested":{"x":1.50,"ok":true,"n":null}}');
  show('json', r);
  assert.equal(r.text, ['{', '  "id": 12345678901234567890,', '  "name": "홍길동 {a:1}",', '  "tags": [', '    "a",', '    "b"', '  ],', '  "빈": {},', '  "empty": [],', '  "nested": {', '    "x": 1.50,', '    "ok": true,', '    "n": null', '  }', '}'].join('\n'));
  assert.equal(r.note, '');
  assert.equal((await fmt('json', r.text)).text, r.text, '두 번 맞춰도 같음');
  r = await fmt('json', '{"a":1,\n"b":[1,2,],\n// 메모\n"c":{"d":2}}'); show('json 오류', r);
  assert.match(r.note, /5번째 줄: 끝에 쉼표가 남아/); assert.ok(r.text.includes('\n  ],\n  // 메모\n  "c": {\n    "d": 2\n  }\n}'));

  // 2. JS: 들쭉날쭉한 코드, 한 줄로 뭉친 코드, 쓰던 따옴표·세미콜론 유지, 문법 오류면 들여쓰기만
  step('2');
  r = await fmt('javascript', "function hello(name){\nif(name){\nconsole.log('안녕 '+name);\n      return {a:1,b:[1,2]};\n}else{return null;}\n}"); show('js', r);
  assert.equal(r.text, "function hello(name) {\n  if (name) {\n    console.log('안녕 ' + name);\n    return { a: 1, b: [1, 2] };\n  } else {\n    return null;\n  }\n}");
  r = await fmt('javascript', "const a = 1\nconst f = async (x) => {\nawait go(x)\n}"); show('js 세미콜론 없음', r);
  assert.equal(r.text, 'const a = 1\nconst f = async (x) => {\n  await go(x)\n}');
  r = await fmt('javascript', "app.get('/', (req, res) => {\nif (ok) {\nres.send({\na: 1\n})\n}\n"); show('js 오류', r);
  assert.match(r.note, /들여쓰기만/); assert.ok(r.text.includes("\n  if (ok) {\n    res.send({\n      a: 1\n    })\n  }"));
  r = await fmt('javascript', 'interface A{x:number;y?:string}\nconst a:A={x:1}'); show('ts', r); assert.equal(r.note, '');

  // 3. SQL: 끼워 넣는 값(#{}·@·:), 조인·하위 쿼리, SQL Server·MySQL 문법
  step('3');
  for (const q of ["select a.id,a.name,count(*) cnt from users a left join orders b on a.id=b.user_id where a.age>20 and b.status in ('A','B') group by a.id,a.name having count(*)>1 order by cnt desc",
    'select * from T_USER where USER_ID = #{userId} and USE_YN=\'Y\' and REG_DT >= :startDt', 'SELECT TOP 10 [이름], @p AS v FROM #tmp WITH (NOLOCK) WHERE id=@id', 'select `a`,`b` from `t` limit 10,20',
    'select nvl(a,0), decode(b,1,\'Y\',\'N\') from dual where rownum <= 10 and x = y(+)', 'with t as (select 1 as n) insert into z(n) select n from t where exists (select 1 from k where k.n=t.n)']) {
    r = await fmt('sql', q); show('sql', r); assert.equal(r.note, '', q); assert.ok(r.text.split('\n').length > 3, q);
  }

  r = await fmt('sql', 'select nvl(a,0),b::text from t where d >= :startDt and c in(1,2) -- 끝 주석\n and e=@x and f!=1'); show('sql 값', r);
  for (const part of ['d >= :startDt', 'nvl(a, 0)', 'b::text', 'in (1, 2)', '-- 끝 주석\n', 'e = @x', 'f != 1']) assert.ok(r.text.includes(part), `${part} 그대로`);
  for (const [bad, why] of [['{"a" 1}', '콜론이 빠졌'], ["{'a':1}", '작은따옴표'], ['{"a":[1,2}', '괄호 짝'], ['{"a":abc}', 'abc 은(는)'], ['{"a":{"b":1}', '닫히지 않았']]) assert.ok((await fmt('json', bad)).note.includes(why), `${bad}: ${(await fmt('json', bad)).note}`);

  // 4. 파이썬은 구조를 바꾸지 않음, 모르는 글
  step('4');
  r = await fmt('python', '    def f(x):\n\t    if x:\n            return 1   \n    print(f(1))'); show('python', r);
  assert.ok(r.text.startsWith('def f(x):\n    if x:\n        return 1\nprint(f(1))'));
  assert.match((await fmt('text', '그냥 글입니다')).note, /언어를 고른 뒤/);

  // 5. 코드 칸에서: 줄 맞춤 단추, Ctrl+Z, Enter 자동 들여쓰기, 닫는 괄호, Tab / Shift+Tab, 색
  step('5');
  const code = () => js(`document.querySelector('#input pre') && Editor.getContent()?.rich[0].text`);
  const key = async (keyCode, ...modifiers) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); if (keyCode === 'Enter' || keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(80); };
  await js(`(() => { input.focus(); const dt = new DataTransfer(); dt.setData('text/plain', '{"code":200,"data":{"items":[{"id":1,"name":"가"}]}}'); input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  assert.equal(await js(`!btnFormat.hidden && !!document.querySelector('#input pre')`), true, '한 줄 JSON도 코드 칸으로, 단추 보임');
  // 5-0. 붙여넣으면 저절로 맞춤(빈 입력란 / 이미 연 코드 칸), Ctrl+Z로 원래대로, 문법이 틀리면 그대로
  const paste = (t) => js(`(() => { input.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(t)}); input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  const nice = JSON.stringify({ user: { id: 1, name: 'John Doe', email: 'john@example.com', website: 'https://vivoldi.com', age: 30, active: true, roles: ['admin', 'user'], address: { street: '123 Main St', city: 'New York', country: 'USA' }, metadata: null } }, null, 2);
  const messy = nice.replace(/^ {6}("admin|"user"$|"street|"city|"country)/gm, ' $1');
  assert.ok(messy !== nice && messy.includes('\n "admin",\n "user"\n    ],'));
  await js(`Editor.clear()`); await paste(messy.replace(/\n/g, '\r\n'));
  await until(async () => (await code()) === nice, '입력란에 붙여넣으면 저절로 맞춤');
  await shot('code-paste.png');
  await key('Z', 'control'); assert.equal(await code(), messy, 'Ctrl+Z로 붙여넣은 그대로');
  for (const lang of ['auto', 'json']) {
    await js(`Editor.clear(); Editor.insertCode('', '${lang}')`); await paste(messy);
    await until(async () => (await code()) === nice, `코드 칸(${lang})에 붙여넣기`);
  }
  await js(`Editor.clear(); Editor.insertCode('', 'javascript')`); await paste('function a(){\nreturn 1;\n}');
  await until(async () => (await code()) === 'function a() {\n  return 1;\n}', 'JS 붙여넣기');
  await js(`getSelection().collapse(document.querySelector('#input pre').firstChild, 0)`); await paste('let  b=1;\n'); await sleep(500);
  assert.ok((await code()).startsWith('let  b=1;\nfunction'), '쓰던 JS 사이에 붙이면 건드리지 않음');
  await js(`Editor.clear(); Editor.insertCode('', 'json')`); await paste('{\n"a":1,\n}'); await sleep(400);
  assert.equal(await code(), '{\n"a":1,\n}', '문법이 틀리면 붙여넣은 그대로(단추를 누르면 맞춤)');
  await js(`Editor.clear(); Editor.insertCode('{"code":200,"data":{"items":[{"id":1,"name":"가"}]}}', 'json')`);
  await js(`btnFormat.click()`);
  await until(async () => (await code())?.includes('\n          "name": "가"') || (await code())?.split('\n').length === 11, '단추로 줄 맞춤');
  await shot('code-json.png');
  await key('Z', 'control');
  assert.equal(await code(), '{"code":200,"data":{"items":[{"id":1,"name":"가"}]}}', 'Ctrl+Z로 되돌림');
  await js(`Editor.clear(); Editor.insertCode('', 'javascript')`);
  await type('function a() {}'); await key('Left'); await key('Return'); // 괄호 사이에서 Enter
  await type('if (x) {'); await key('Return'); await type('go();'); await key('Return');
  await sleep(50); win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '}' }); win.webContents.sendInputEvent({ type: 'char', keyCode: '}' }); await sleep(150);
  assert.equal(await code(), 'function a() {\n  if (x) {\n    go();\n  }\n}', '자동 들여쓰기');
  assert.ok(await js(`CSS.highlights.get('tok-kw').size >= 2`), '치는 동안 색');
  await shot('code-js.png');
  await js(`(() => { const p = document.querySelector('#input pre'), s = getSelection(); s.selectAllChildren(p); })()`);
  await key('Tab'); assert.ok((await code()).startsWith('  function a() {\n    if'), '여러 줄 Tab');
  await key('Tab', 'shift'); assert.ok((await code()).startsWith('function a() {\n  if'), '여러 줄 Shift+Tab');
  assert.equal(await js(`document.querySelectorAll('#input pre').length`), 1);
  await js(`Editor.clear(); Editor.insertCode('', 'python')`); await type('def f():'); await key('Return'); await type('return 1');
  assert.equal(await code(), 'def f():\n    return 1', '파이썬은 : 뒤에서 네 칸');
  await js(`Editor.clear()`);

  // 6. 받은 코드: 내 화면에서만 줄 맞춤 → 복사도 맞춘 것으로 → 원래대로
  step('6');
  await js(`sendMessage({ rich: [{ t: 'code', lang: 'sql', text: 'select a,b from t where a=1 and b=2' }] })`);
  await until(() => js(`!!document.querySelector('.msg .tidy')`), '줄 맞춤 단추');
  await js(`document.querySelector('.msg .tidy').click()`);
  await until(() => js(`document.querySelector('.msg .tidy').textContent === '원래대로'`), '맞춤');
  await js(`document.querySelector('.msg .code .copy').click()`);
  await until(() => clipboard.readText().split('\n').length > 5, '맞춘 코드 복사');
  await shot('code-received.png');
  await js(`document.querySelector('.msg .tidy').click()`);
  assert.equal(await js(`document.querySelector('.msg .code pre').textContent`), 'select a,b from t where a=1 and b=2');
  console.log(`CODE_OK shots=${shots}`);
}
run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('CODE_FAIL', e); server.kill(); app.exit(1); });
