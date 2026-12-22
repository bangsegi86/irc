// 서버가 꺼졌을 때의 안내 점검: 실제 서버를 켰다 껐다 하며 클라이언트 화면을 확인한다.
// 실행: npx electron test/smoke-offline.js   (서버를 따로 켤 필요 없음 — 이 점검이 직접 켠다)
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const PORT = 7191;
const URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-offline-'));
app.setPath('userData', path.join(tmp, 'user'));
app.setPath('downloads', path.join(tmp, 'downloads'));
process.env.SARANGBANG_DATA = path.join(tmp, 'data');
const shots = process.env.SB_SHOTS || tmp;
const step = (name) => { if (process.env.SB_VERBOSE) console.log(`STEP ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await fn(); if (v) return v; }
  throw new Error(`시간 초과: ${what}`);
}

// 서버 켜기/끄기 (화면 없는 서버를 따로 띄운다)
let server = null;
function startServer() {
  server = spawn(process.env.SB_NODE || 'node', [path.join(__dirname, '..', '..', 'server', 'src', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, 'server-data'), LOG: 'off', ELECTRON_RUN_AS_NODE: '' }, stdio: 'ignore',
  });
  return until(portOpen, '서버 켜짐');
}
function portOpen() { return new Promise((r) => { const s = require('node:net').connect(PORT, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); }); }
async function stopServer(signal) {
  const p = server; server = null;
  const gone = new Promise((r) => p.once('exit', r));
  p.kill(signal);
  await gone;
}

async function run() {
  await startServer();
  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '창 생성');
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { await sleep(400); fs.writeFileSync(path.join(shots, name), (await win.capturePage()).toPNG()); };
  const banner = () => js(`[banner.hidden, banner.className, banner.querySelector('.connTitle').textContent, banner.querySelector('.connRetry').textContent]`);
  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='오프라인점검'; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  await js(`request('room.create', { name: '연결방', isPublic: true }).then((r) => { state.rooms.set(r.room.id, r.room); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '연결방'`), '방 열림');

  // 1. 운영자가 서버를 끔 → 이유와 함께 안내, 자동 재시도 카운트다운
  step('1');
  await stopServer('SIGTERM');
  await until(async () => { const [hidden, , title, retry] = await banner(); return !hidden && title === '서버 운영자가 서버를 껐습니다' && /초 뒤 다시 연결합니다 \(\d+번째\)/.test(retry) && /부터 끊김/.test(retry); }, '서버 끔 안내');

  // 2. 끊긴 동안 보내기 → 쓴 글은 그대로, 안내 문구
  step('2');
  await js(`input.focus(); document.execCommand('insertText', false, '끊긴 동안 쓴 글'); composer.requestSubmit()`);
  await until(() => js(`/연결이 끊겨 지금은 보낼 수 없습니다/.test(sendHint.textContent) && input.textContent === '끊긴 동안 쓴 글' && composer.classList.contains('offline')`), '보내기 막힘 안내, 글 유지');
  await shot('offline-stopped.png');

  // 3. 서버가 다시 켜지면 자동으로 연결 → "다시 연결되었습니다" → 잠시 뒤 사라짐 → 남겨 둔 글 보내기
  step('3');
  await startServer();
  await until(async () => { const [hidden, cls, title] = await banner(); return !hidden && cls.includes('ok') && title === '다시 연결되었습니다'; }, '다시 연결 안내', 40000);
  await shot('offline-back.png');
  await until(async () => (await banner())[0], '안내가 사라짐', 6000);
  assert.equal(await js(`[composer.classList.contains('offline'), sendHint.textContent].join('|')`), 'false|');
  await js(`composer.requestSubmit()`);
  await until(() => js(`[...document.querySelectorAll('#messages .msg .text')].some((n) => n.textContent === '끊긴 동안 쓴 글') && input.textContent === ''`), '다시 연결 후 보내기');

  // 4. 서버가 갑자기 꺼짐(알림 없이) → 원인을 확인해 "서버 프로그램이 꺼져 있습니다"
  step('4');
  await stopServer('SIGKILL');
  await until(async () => { const [hidden, , title] = await banner(); return !hidden && title === '서버 프로그램이 꺼져 있습니다'; }, '서버 꺼짐 원인 안내');
  assert.ok(await js(`banner.querySelectorAll('.connTips li').length >= 2`), '해결 방법 안내');
  await shot('offline-refused.png');
  // '지금 다시 연결' 버튼은 기다리지 않고 바로 시도한다
  await js(`btnRetry.click()`);
  await until(async () => /\(\d+번째\)/.test((await banner())[3]), '바로 다시 시도');

  // 5. 원인 알아보기: 꺼진 포트 / 응답 없는 PC / 다른 프로그램
  step('5');
  assert.equal((await js(`window.api.diagnose('ws://127.0.0.1:${PORT}')`)).kind, 'refused');
  // '응답 없는 PC'(unreachable)는 네트워크 환경에 따라 흉내 내기 어려워 안내 문구만 점검한다
  assert.equal((await js(`window.api.diagnose('이상한 주소')`)).kind, 'bad-url');
  const other = require('node:http').createServer((_q, r) => r.end('hello')).listen(7192, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  assert.equal((await js(`window.api.diagnose('ws://127.0.0.1:7192')`)).kind, 'other');
  other.close();
  assert.match(await js(`describeConn({ kind: 'unreachable' }).title`), /서버 PC에 연결할 수 없습니다/);
  assert.match(await js(`describeConn({ kind: 'notfound' }).title`), /서버 주소를 찾을 수 없습니다/);
  assert.match(await js(`describeConn({ kind: 'refused' }, 'restart').title`), /다시 시작하는 중/);

  // 6. 서버가 꺼진 상태에서 프로그램을 켬 → 로그인 화면에 원인 안내 + 자동 재시도 → 서버가 켜지면 들어감
  step('6');
  win.webContents.reload();
  await until(() => js(`!document.getElementById('login').hidden && !loginConn.hidden && loginConn.querySelector('.connTitle').textContent === '서버 프로그램이 꺼져 있습니다' && /서버가 켜지면 자동으로 연결합니다/.test(loginConn.querySelector('.connRetry').textContent)`), '시작 시 안내와 자동 재시도');
  await shot('offline-login.png');
  await startServer();
  await until(() => js(`!document.getElementById('app').hidden && document.getElementById('login').hidden`), '서버가 켜지면 자동으로 들어감', 40000);

  console.log(`OFFLINE_OK shots=${shots}`);
}

run().then(async () => { if (server) await stopServer('SIGTERM'); app.exit(0); }, async (e) => { console.error('OFFLINE_FAIL', e); if (server) server.kill('SIGKILL'); app.exit(1); });
