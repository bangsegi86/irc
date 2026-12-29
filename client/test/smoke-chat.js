// 대화창 다듬기 점검(0.23): 맨 아래로 버튼, 형광펜 선택 표시, 메시지 복사, 로그아웃 확인, 창을 열면 알림 지우기, 코드 블록 입력.
// 실행: SB_NODE=$(which node) npx electron test/smoke-chat.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow, clipboard } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const WebSocket = require('../../server/node_modules/ws');

const PORT = 7197, URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-chat-'));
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
  const roomId = await js(`request('room.create', { name: '다듬기방', isPublic: true }).then(async (r) => { state.rooms.set(r.room.id, r.room); await openView({ type: 'room', id: r.room.id }); return r.room.id; })`);
  await until(() => js(`chatTitle.textContent === '다듬기방'`), '방 열림');
  const ws = new WebSocket(URL); await new Promise((r) => ws.once('open', r));
  let id = 1; const pending = new Map();
  ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const req = (t, body = {}) => new Promise((res) => { const n = id++; pending.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); });
  await req('register', { nick: '이서연', password: 'pass1234' }); await req('room.join', { roomId });
  const say = (text, extra = {}) => req('msg.send', { roomId, text, ...extra });

  // 1. 코드 블록: 안팎을 오가도 입력란 크기가 그대로, 블록 아래 빈 곳을 두 번·세 번 눌러도 코드가 선택되지 않음
  step('1');
  const height = () => js(`Math.round(composer.getBoundingClientRect().height)`);
  await js(`btnCode.click()`); await type('select last_word');
  const inside = await height();
  await js(`btnCode.click()`); // 코드 밖으로
  const outside = await height();
  assert.equal(inside, outside, `코드 안팎에서 입력창 높이가 같아야 함 ${inside}/${outside}`);
  assert.equal(await js(`!!document.getElementById('composeHint') || !!document.getElementById('btnClearFmt')`), false, '설명·지움 없음');
  const below = await js(`(() => { const p = document.querySelector('#input pre').getBoundingClientRect(), i = input.getBoundingClientRect(); return { x: i.left + 200, y: Math.min(i.bottom - 5, p.bottom + 14) }; })()`);
  const where = () => js(`(() => { const s = getSelection(); const pre = document.querySelector('#input pre'); return { text: s.toString(), inPre: !!s.anchorNode && pre.contains(s.anchorNode) }; })()`);
  for (const from of ['안', '밖']) for (const n of [1, 2, 3]) {
    if (from === '안') await js(`Editor.insertCode()`); // 커서가 코드 안에 있던 때
    await click(below.x, below.y, n);
    assert.deepEqual(await where(), { text: '', inPre: false }, `${from}에서 블록 아래 ${n}번 누름`);
    await sleep(600);
  }
  await click(below.x, below.y, 2); await type('아래글');
  assert.deepEqual(await js(`Editor.getContent().rich.map((n) => n.text || n.s)`), ['select last_word', '아래글'], '더블클릭한 뒤 친 글은 블록 아래로');
  const word = await js(`(() => { const n = document.querySelector('#input pre').firstChild, r = document.createRange(); r.setStart(n, 8); r.setEnd(n, 12); const b = r.getBoundingClientRect(); return { x: b.left + 5, y: b.top + 6 }; })()`);
  await sleep(600); await click(word.x, word.y, 2);
  assert.equal(await js(`getSelection().toString().trim()`), 'last_word', '코드 안의 더블클릭은 그대로 낱말 선택');
  await shot('chat-code.png');
  await js(`Editor.clear()`);

  // 2. 배경색: 고르면 단추에 표시, 다시 누르면 없어짐
  step('2');
  const on = () => js(`[...document.querySelectorAll('#toolbar [data-bg].on')].map((b) => b.dataset.bg).join()`);
  await js(`input.focus()`); await type('앞 ');
  assert.equal(await on(), '');
  await js(`document.querySelector('[data-bg="green"]').click()`);
  assert.equal(await on(), 'green', '이제부터 칠 글자의 배경색 표시');
  await type('초록'); assert.equal(await on(), 'green');
  await shot('chat-swatch.png');
  await js(`document.querySelector('[data-bg="green"]').click()`); await type('뒤');
  if (process.env.DBG) console.log('DBG', await js(`input.innerHTML + ' @' + getSelection().anchorNode.parentNode.outerHTML`));
  assert.equal(await on(), '', '다시 누르면 꺼짐');
  assert.deepEqual(await js(`Editor.getContent().rich`), [{ s: '앞 ' }, { s: '초록', bg: 'green' }, { s: '뒤' }]);
  await js(`(() => { const r = document.createRange(); r.selectNodeContents(input); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('[data-bg="pink"]').click(); })()`); await sleep(100);
  assert.equal(await on(), 'pink', '글자를 골라 칠했을 때');
  await js(`Editor.clear()`);

  // 3. 맨 아래로 단추
  step('3');
  for (let i = 1; i <= 40; i++) await say(`지난 이야기 ${i}번째 줄입니다.`);
  await until(() => js(`document.querySelectorAll('.msg').length === 40`), '40줄');
  await sleep(200);
  assert.equal(await js(`btnBottom.hidden`), true, '맨 아래에서는 안 보임');
  await js(`messages.scrollTop = 100`);
  await until(() => js(`!btnBottom.hidden && bottomText.textContent === ''`), '위로 올리면 보임');
  await shot('chat-bottom.png');
  const top = await js(`messages.scrollTop`);
  await say('새 소식 1'); await say('새 소식 2');
  await until(() => js(`bottomText.textContent === '새 메시지 2개'`), '새 메시지 수');
  assert.equal(await js(`messages.scrollTop`), top, '읽던 자리를 지킴');
  await shot('chat-bottom-news.png');
  await js(`btnBottom.click()`);
  await until(() => js(`btnBottom.hidden && fromBottom() < 5 && state.newBelow === 0`), '맨 아래로 이동하고 사라짐');
  await say('맨 아래에서 받은 글'); await until(() => js(`fromBottom() < 5 && document.querySelectorAll('.msg').length === 43`), '맨 아래에 있으면 따라 내려감');

  // 4. 메시지 복사: 답글 왼쪽, 글과 코드
  step('4');
  assert.deepEqual(await js(`[...document.querySelectorAll('.msg:last-child .msgActs button')].map((b) => b.textContent)`), ['복사', '답글']);
  await req('msg.send', { roomId, rich: [{ t: 'code', lang: 'sql', text: 'select *\nfrom a' }, { s: '이거 ', b: 1 }, { s: '봐 주세요' }] });
  await until(() => js(`!!document.querySelector('.msg:last-child .code')`), '코드 메시지');
  await js(`document.querySelector('.msg:last-child .copyBtn').click()`);
  await until(() => clipboard.readText() === 'select *\nfrom a\n이거 봐 주세요', '복사한 글');
  assert.equal(await js(`document.querySelector('.msg:last-child .copyBtn').textContent`), '복사됨');
  const m = await js(`(() => { const r = document.querySelector('.msg:last-child').getBoundingClientRect(); return { x: r.left + 300, y: r.top + 12 }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(m.x), y: Math.round(m.y) }); await sleep(1300);
  await shot('chat-copy.png');

  // 5. 채팅창을 열면 떠 있던 알림이 모두 사라짐('직접 닫을 때까지'여도)
  step('5');
  const popups = () => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('toast.html'));
  await js(`state.prefs.toastSec = 0; savePrefs()`);
  win.hide(); await sleep(300);
  for (const t of ['하나', '둘']) js(`window.api.notify('${t}', '점검')`);
  await until(() => popups().length === 2, '알림 두 개'); await sleep(500);
  assert.equal(popups().length, 2);
  win.show(); win.focus();
  await until(() => popups().length === 0, '창을 열면 알림이 사라짐');

  // 6. 로그아웃: 확인을 거친다
  step('6');
  assert.equal(await js(`btnLogout.textContent`), '로그아웃');
  await js(`btnLogout.click()`);
  await until(() => js(`!modal.hidden && modalTitle.textContent === '로그아웃할까요?'`), '확인 창');
  await shot('chat-logout.png');
  await js(`modalCancel.click()`);
  assert.equal(await js(`app.hidden || !modal.hidden || !state.loggedIn`), false, '취소하면 그대로');
  await js(`btnLogout.click()`); await js(`modalOk.click()`);
  await until(() => js(`!login.hidden && modal.hidden && !localStorage.getItem('sb.token')`), '로그아웃');
  console.log(`CHAT_OK shots=${shots}`);
}
run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('CHAT_FAIL', e); server.kill(); app.exit(1); });
