// 비밀번호 찾기·변경과 관리자 조치(초기화·정지·강제 로그아웃·방 삭제)를 받았을 때의 클라이언트 화면 점검.
// 실행: SB_NODE=$(which node) npx electron test/smoke-admin.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PORT = 7192;
const URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-admin-'));
app.setPath('userData', path.join(tmp, 'user'));
app.setPath('downloads', path.join(tmp, 'downloads'));
const shots = process.env.SB_SHOTS || tmp;
const step = (name) => { if (process.env.SB_VERBOSE) console.log(`STEP ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const v = await fn(); if (v) return v; }
  throw new Error(`시간 초과: ${what}`);
}

const server = spawn(process.env.SB_NODE || 'node', [path.join(__dirname, '..', '..', 'server', 'scripts', 'admin-harness.mjs')], {
  env: { ...process.env, PORT: String(PORT), ELECTRON_RUN_AS_NODE: '' }, stdio: ['pipe', 'pipe', 'inherit'],
});
const lines = [];
readline.createInterface({ input: server.stdout }).on('line', (l) => lines.push(JSON.parse(l)));
async function admin(cmd) {
  const n = lines.length;
  server.stdin.write(JSON.stringify(cmd) + '\n');
  const r = await until(() => lines[n], `관리 명령 ${cmd.cmd}`);
  if (!r.ok) throw new Error(r.error);
  return r.result;
}

async function run() {
  await until(() => lines[0]?.ready, '서버 켜짐');
  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '창 생성');
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { await sleep(400); fs.writeFileSync(path.join(shots, name), (await win.capturePage()).toPNG()); };
  const modal = () => js(`modal.hidden ? null : { title: modalTitle.textContent, body: modalBody.innerText, error: modalError.textContent, cancel: !modalCancel.hidden }`);
  const fill = (values) => js(`(() => { const ins = [...modalBody.querySelectorAll('input')]; ${JSON.stringify(values)}.forEach((v, i) => { ins[i].value = v; }); modalOk.click(); })()`);

  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='관리점검'; fPass.value='first111'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  await js(`request('room.create', { name: '지울방', isPublic: false }).then((r) => { state.rooms.set(r.room.id, r.room); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '지울방'`), '방 열림');

  // 1. 화면 설정 → 비밀번호 변경: 틀린 지금 비밀번호 / 두 칸이 다름 / 성공
  step('1');
  await js(`btnPrefs.click()`);
  await until(() => js(`!prefs.hidden`), '화면 설정');
  await js(`pPassword.click()`);
  await until(async () => (await modal())?.title === '비밀번호 변경', '비밀번호 변경 창');
  await fill(['wrong', 'second222', 'second222']);
  await until(async () => (await modal())?.error.includes('지금 비밀번호'), '틀린 지금 비밀번호 안내');
  await fill(['first111', 'second222', 'second333']);
  await until(async () => (await modal())?.error === '새 비밀번호 두 칸이 서로 다릅니다.', '두 칸 다름 안내');
  await fill(['first111', 'second222', 'second222']);
  await until(async () => (await modal())?.title === '비밀번호를 바꿨습니다', '변경 완료');
  await js(`modalCancel.click()`);

  // 2. 방 삭제 → 안내 후 방 목록에서 사라짐
  step('2');
  await admin({ cmd: 'deleteRoom', name: '지울방' });
  await until(async () => (await modal())?.body.includes("서버 관리자가 '지울방' 방을 삭제했습니다."), '방 삭제 안내');
  assert.equal(await js(`state.rooms.size`), 0);
  await js(`modalCancel.click()`);

  // 3. 강제 로그아웃 → 로그인 화면 + 이유
  step('3');
  await admin({ cmd: 'logout', nick: '관리점검' });
  await until(() => js(`!login.hidden && loginError.textContent === '관리자가 로그아웃시켰습니다. 다시 로그인해 주세요.'`), '강제 로그아웃 안내');
  assert.equal(await js(`localStorage.getItem('sb.token')`), null);

  // 4. 비밀번호를 잊음 → 요청 → 관리자 목록에 올라감
  step('4');
  await js(`btnForgot.click()`);
  await until(async () => (await modal())?.title === '비밀번호를 잊으셨나요?', '비밀번호 찾기 창');
  assert.equal(await js(`modalBody.querySelector('input').value`), '관리점검', '닉네임 미리 채움');
  await shot('client-forgot.png');
  await js(`modalOk.click()`);
  await until(async () => (await modal())?.title === '요청을 보냈습니다', '요청 완료 안내');
  assert.deepEqual((await admin({ cmd: 'requests' })).map((r) => r.nick), ['관리점검']);
  await js(`modalCancel.click()`);

  // 5. 관리자가 임시 비밀번호 발급 → 그걸로 로그인 → 새 비밀번호를 정해야 함(닫기 없음)
  step('5');
  const { temp } = await admin({ cmd: 'reset', nick: '관리점검' });
  await js(`fPass.value=${JSON.stringify(temp)}; loginForm.requestSubmit()`);
  await until(async () => { const m = await modal(); return m?.title === '새 비밀번호를 정해 주세요' && !m.cancel; }, '새 비밀번호 강제 창');
  assert.equal(await js(`modalBody.querySelectorAll('input').length`), 2, '지금 비밀번호는 묻지 않음');
  await shot('client-must-change.png');
  await fill(['third333', 'third333']);
  await until(async () => (await modal())?.title === '비밀번호를 바꿨습니다', '새 비밀번호 저장');
  await js(`modalCancel.click()`);

  // 6. 로그인한 채로 관리자가 비밀번호 초기화 → 로그인 화면으로, 이유 안내
  step('6');
  await admin({ cmd: 'reset', nick: '관리점검' });
  await until(() => js(`!login.hidden && loginError.textContent.startsWith('관리자가 비밀번호를 초기화했습니다.')`), '초기화 안내');
  await js(`fPass.value='third333'; loginForm.requestSubmit()`);
  await until(() => js(`loginError.textContent.length > 0 && login.hidden === false`), '옛 비밀번호 거절');

  // 7. 정지 → 로그인 거절 문구, 해제 후 다시 로그인
  step('7');
  const { temp: temp2 } = await admin({ cmd: 'reset', nick: '관리점검' });
  await admin({ cmd: 'suspend', nick: '관리점검', on: true });
  await js(`loginError.textContent=''; fPass.value=${JSON.stringify(temp2)}; loginForm.requestSubmit()`);
  await until(() => js(`loginError.textContent === '관리자가 이 계정을 정지했습니다. 서버 관리자에게 문의해 주세요.'`), '정지 안내');
  await shot('client-suspended.png');
  await admin({ cmd: 'suspend', nick: '관리점검', on: false });
  await js(`loginForm.requestSubmit()`);
  await until(async () => (await modal())?.title === '새 비밀번호를 정해 주세요', '해제 후 로그인');
  await fill(['fourth444', 'fourth444']);
  await until(async () => (await modal())?.title === '비밀번호를 바꿨습니다', '새 비밀번호');
  await js(`modalCancel.click()`);

  // 8. 접속 중에 정지 → 로그인 화면 + 정지 안내
  step('8');
  await admin({ cmd: 'suspend', nick: '관리점검', on: true });
  await until(() => js(`!login.hidden && loginError.textContent === '관리자가 이 계정을 정지했습니다. 서버 관리자에게 문의해 주세요.'`), '접속 중 정지 안내');

  console.log(`ADMIN_OK shots=${shots}`);
}

run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('ADMIN_FAIL', e); server.kill(); app.exit(1); });
