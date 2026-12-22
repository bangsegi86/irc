// 대화 가독성 점검: 읽지 않은 메시지 앞 '여기부터 새 메시지' 줄, 사람마다 이름 색, 날짜 알약. 화면도 찍는다.
// 실행: SB_NODE=$(which node) npx electron test/smoke-read.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const WebSocket = require('../../server/node_modules/ws');

const PORT = 7194;
const URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-read-'));
app.setPath('userData', path.join(tmp, 'user'));
const shots = process.env.SB_SHOTS || tmp;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await fn(); if (v) return v; }
  throw new Error(`시간 초과: ${what}`);
}
const server = spawn(process.env.SB_NODE || 'node', [path.join(__dirname, '..', '..', 'server', 'scripts', 'admin-harness.mjs')], {
  env: { ...process.env, PORT: String(PORT), ELECTRON_RUN_AS_NODE: '' }, stdio: ['pipe', 'pipe', 'inherit'],
});
let ready = false;
readline.createInterface({ input: server.stdout }).on('line', (l) => { if (JSON.parse(l).ready) ready = true; });
async function peer(nick) {
  const ws = new WebSocket(URL); await new Promise((r) => ws.once('open', r));
  let id = 1; const pending = new Map(), events = [];
  ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else events.push(m); });
  const p = { events, req: (t, body = {}) => new Promise((res) => { const n = id++; pending.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }) };
  p.me = (await p.req('register', { nick, password: 'pass1234' })).user;
  return p;
}

async function run() {
  await until(() => ready, '서버 켜짐');
  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '창 생성');
  win.setSize(1100, 760);
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { await sleep(500); fs.writeFileSync(path.join(shots, name), (await win.capturePage()).toPNG()); };

  const a = await peer('김민수'), b = await peer('이서연'), c = await peer('박지훈');
  const { room } = await a.req('room.create', { name: '디자인 회의', isPublic: true });
  await b.req('room.join', { roomId: room.id }); await c.req('room.join', { roomId: room.id });
  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='세기'; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  await js(`request('room.join', { roomId: ${room.id} }).then((r) => { state.rooms.set(r.room.id, r.room); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '디자인 회의'`), '방 열림');
  const say = (p, text, extra = {}) => p.req('msg.send', { roomId: room.id, text, ...extra });
  await say(a, '오늘 회의는 3시에 시작합니다. 자료는 공유 폴더에 올려 두었어요.');
  await js(`composer.requestSubmit ? (input.focus(), document.execCommand('insertText', false, '네 확인했습니다. 3시에 들어갈게요.'), composer.requestSubmit()) : 0`);
  await sleep(300);
  // 다른 방으로 옮긴 사이에 대화가 쌓인다
  await js(`request('room.create', { name: '잡담', isPublic: true }).then((r) => { state.rooms.set(r.room.id, r.room); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '잡담'`), '다른 방');
  const first = (await say(b, '메인 화면 시안 두 가지 중에 어떤 게 나을까요? 첫 번째는 카드형이고 두 번째는 목록형입니다. 카드형은 한눈에 보기 좋지만 화면을 많이 차지하고, 목록형은 많이 보여 주지만 조금 빽빽해 보일 수 있어요.')).msg;
  await say(b, '각각 장단점 정리해서 올렸습니다.');
  await say(c, '저는 목록형이요. 자주 쓰는 사람한테는 많이 보이는 게 편해요.');
  await say(a, '@세기 님 의견도 궁금해요. 오늘 안에 정해야 해서요.');
  await say(c, '참고로 지난번 조사에서도 목록형 선호가 더 많았습니다.', { replyTo: first.id });
  await say(b, '좋아요, 그럼 목록형으로 가고 여백만 조금 더 주는 걸로 할게요.');
  await until(() => js(`state.unread.get('room:${room.id}') === 6`), '읽지 않은 수 6');
  await js(`[...document.querySelectorAll('#roomList li')].find((li) => li.textContent.includes('디자인 회의')).click()`);
  await until(() => js(`chatTitle.textContent === '디자인 회의' && !!document.querySelector('.newSep')`), '새 메시지 줄');
  assert.equal(await js(`document.querySelector('.newSep').textContent`), '여기부터 새 메시지 6개');
  assert.equal(await js(`document.querySelector('.newSep').nextElementSibling.querySelector('.text').textContent.startsWith('메인 화면 시안')`), true, '첫 새 메시지 바로 앞');
  const colors = await js(`[...new Set([...document.querySelectorAll('#messages .msg:not(.mine) .nick')].map((n) => getComputedStyle(n).color))].length`);
  assert.ok(colors >= 3, `사람마다 이름 색이 달라야 함: ${colors}`);
  assert.equal(await js(`!!document.querySelector('.day span')`), true, '날짜 알약');
  await js(`window.api.setTheme('dark')`); await shot('read-dark.png');
  await js(`window.api.setTheme('light')`); await shot('read-light.png');
  // 다른 방에 갔다 오면 새 메시지 줄은 사라진다(다 읽음)
  await js(`[...document.querySelectorAll('#roomList li')].find((li) => li.textContent.includes('잡담')).click()`);
  await until(() => js(`chatTitle.textContent === '잡담'`), '잡담');
  await js(`[...document.querySelectorAll('#roomList li')].find((li) => li.textContent.includes('디자인 회의')).click()`);
  await until(() => js(`chatTitle.textContent === '디자인 회의' && document.querySelectorAll('#messages .msg').length === 8`), '다시 열기');
  assert.equal(await js(`!!document.querySelector('.newSep')`), false);
  console.log(`READ_OK shots=${shots}`);
}
run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('READ_FAIL', e); server.kill(); app.exit(1); });
