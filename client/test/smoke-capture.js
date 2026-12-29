// 화면 캡처 점검: 단추 → 창 숨김 → 끌어서 고르기 → 입력란 위 → 전송. 취소(Esc·오른쪽 단추), 전체(Enter), 창 숨기지 않기.
// 실행: SB_NODE=$(which node) npx electron test/smoke-capture.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow, nativeImage, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const PORT = 7195, URL = `ws://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cap-'));
app.setPath('userData', path.join(tmp, 'user'));
const shots = process.env.SB_SHOTS || tmp;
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
  const { bounds } = screen.getPrimaryDisplay();
  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='캡처점검'; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  await js(`request('room.create', { name: '캡처방', isPublic: false }).then((r) => { state.rooms.set(r.room.id, r.room); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '캡처방'`), '방 열림');

  // 뒤에 깔 '다른 프로그램': 왼쪽 위 200×100 빨강, 나머지 파랑
  const other = new BrowserWindow({ ...bounds, frame: false, focusable: false });
  await other.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:rgb(0,0,255)"><div style="position:fixed;left:300px;top:200px;width:200px;height:100px;background:rgb(255,0,0)"></div>'));
  win.show(); win.moveTop(); await sleep(500);

  const overlay = () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('capture.html'));
  const open = async () => { const w = await until(overlay, '고르는 창'); await until(() => w.isVisible(), '고르는 창 보임'); await sleep(300); return w; };
  const mouse = (w, type, x, y, button = 'left') => w.webContents.sendInputEvent({ type, x, y, button, clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
  const key = (w, keyCode) => w.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  const count = () => js(`state.pasted.length`);
  // 마지막으로 캡처한 그림의 크기와 색
  const last = () => js(`createImageBitmap(state.pasted.at(-1).file).then((b) => { const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0); const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3); return { w: b.width, h: b.height, first: at(0, 0), end: at(b.width - 1, b.height - 1), mid: at(b.width >> 1, b.height >> 1) }; })`);
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 12);

  // 1. 단추 → 사랑방 창은 숨고 뒤의 화면이 찍힌다. 빨간 상자만 정확히 끌어서 고른다(오른쪽 아래에서 왼쪽 위로)
  await js(`btnCapture.click()`);
  let w = await open();
  assert.equal(win.isVisible(), false, '캡처하는 동안 사랑방 창 숨김');
  const wb = w.getBounds();
  assert.ok(wb.x === bounds.x && wb.y === bounds.y && bounds.width - wb.width <= 1 && bounds.height - wb.height <= 1, `화면을 꽉 채움 ${JSON.stringify(wb)}`); // 가상 화면에서는 1픽셀 작게 잡힌다
  fs.writeFileSync(path.join(shots, 'capture-start.png'), (await w.capturePage()).toPNG());
  mouse(w, 'mouseDown', 500, 300); mouse(w, 'mouseMove', 400, 250); mouse(w, 'mouseMove', 300, 200);
  await sleep(300);
  assert.match(await w.webContents.executeJavaScript(`size.textContent`), /^20[01] × 10[01]$/);
  fs.writeFileSync(path.join(shots, 'capture-drag.png'), (await w.capturePage()).toPNG());
  mouse(w, 'mouseUp', 300, 200);
  await until(async () => (await count()) === 1, '입력란 위에 올라옴');
  assert.ok(win.isVisible() && !overlay(), '사랑방 창이 돌아오고 고르는 창은 닫힘');
  let p = await last();
  assert.ok(Math.abs(p.w - 200) <= 1 && Math.abs(p.h - 100) <= 1, `크기 ${p.w}×${p.h}`);
  assert.ok(near(p.mid, [255, 0, 0]) && near(p.first, [255, 0, 0]), `고른 자리만 정확히: ${JSON.stringify(p)}`);

  // 2. 단축키, 누르기만 하면 다시 고르게, Esc 취소, 오른쪽 단추 취소
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'S', modifiers: ['control', 'shift'] });
  w = await open();
  mouse(w, 'mouseDown', 50, 50); mouse(w, 'mouseUp', 50, 50); await sleep(300);
  assert.ok(overlay(), '끌지 않고 누르기만 하면 닫히지 않음');
  key(w, 'Escape');
  await until(() => !overlay() && win.isVisible(), 'Esc 취소');
  await js(`btnCapture.click()`); w = await open();
  mouse(w, 'mouseDown', 50, 50, 'right');
  await until(() => !overlay() && win.isVisible(), '오른쪽 단추 취소');
  assert.equal(await count(), 1);

  // 3. 창을 숨기지 않고 화면 전체(Enter) → 가운데에 사랑방 창이 함께 찍힘
  await js(`btnPrefs.click()`); await until(() => js(`!prefs.hidden && pCapHide.checked`), '화면 설정, 기본은 숨기기');
  await js(`pCapHide.click()`); await js(`closePrefs()`);
  assert.equal(await js(`state.prefs.capHide`), false);
  await sleep(300);
  await js(`btnCapture.click()`); w = await open();
  assert.equal(win.isVisible(), true, '숨기지 않음');
  key(w, 'Return');
  await until(async () => (await count()) === 2, '화면 전체');
  p = await last();
  assert.deepEqual([p.w, p.h], [bounds.width, bounds.height]);
  assert.ok(!near(p.mid, [0, 0, 255]), '사랑방 창이 함께 찍힘');
  await sleep(400);
  fs.writeFileSync(path.join(shots, 'capture-pasted.png'), (await win.capturePage()).toPNG());

  // 3-1. 단축키 바꾸기·끄기·겹침 막기
  const press = (keyCode, ...modifiers) => win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  const row = (i) => `pKeys.children[${i}]`, label = (i) => js(`${row(i)}.querySelector('.keyBtn').textContent`), note = () => js(`pKeysNote.textContent`);
  await js(`btnPrefs.click()`); await until(() => js(`!prefs.hidden && pKeys.children.length === 3`), '단축키 목록');
  assert.deepEqual([await label(0), await label(1), await label(2)], ['Ctrl+Shift+S', 'Ctrl+F', 'F1']);
  await js(`${row(0)}.querySelector('.keyBtn').click()`);
  assert.equal(await label(0), '키를 누르세요…');
  press('F', 'control'); await until(async () => (await note()).includes("'대화 검색'에서 이미"), '겹치는 키 거절');
  press('C', 'control'); await until(async () => (await note()).includes('글쓰기나 창 닫기'), '글쓰기 키 거절');
  press('K'); await until(async () => (await note()).includes('Ctrl이나 Alt와 함께'), '글자 하나만은 거절');
  press('Q', 'control', 'alt'); await until(async () => (await label(0)) === 'Ctrl+Alt+Q', '새 단축키 저장');
  assert.equal(await js(`btnCapture.title`), '화면 캡처 (Ctrl+Alt+Q)');
  await js(`${row(2)}.querySelector('.keyBtn').click()`); press('Escape'); await until(async () => (await label(2)) === 'F1', 'Esc로 그만두기');
  assert.equal(await js(`prefs.hidden`), false, '설정 창은 닫히지 않음');
  await js(`${row(1)}.querySelector('input').click()`); // 검색 단축키 끄기
  await sleep(200); fs.writeFileSync(path.join(shots, 'prefs-keys.png'), (await win.capturePage()).toPNG());
  await js(`closePrefs()`);
  press('S', 'control', 'shift'); press('F', 'control'); await sleep(900);
  assert.ok(!overlay() && await js(`searchPanel.hidden`), '예전 캡처 키와 꺼 둔 검색 키는 동작하지 않음');
  assert.equal(await js(`document.querySelector('td[data-key="search"]').textContent + document.querySelector('td[data-key="capture"]').textContent`), '꺼짐Ctrl+Alt+Q', '도움말도 바뀜');
  press('Q', 'control', 'alt'); w = await open(); key(w, 'Escape'); await until(() => !overlay(), '새 단축키로 캡처');
  assert.equal(await js(`shortcut('capture').combo === JSON.parse(localStorage.getItem('sb.prefs')).keys.capture.combo`), true, '다시 켜도 유지되게 저장');
  await js(`btnPrefs.click()`); await until(() => js(`!prefs.hidden`), '설정'); await js(`${row(0)}.querySelector('.ghost').click()`);
  assert.equal(await label(0), 'Ctrl+Shift+S', '기본값으로'); await js(`closePrefs()`);

  // 4. 전송 → 대화창에 묶음으로
  await js(`sendPasted()`);
  await until(() => js(`document.querySelectorAll('.album.many .file.photo').length === 2`), '캡처 두 장 전송');
  console.log(`CAPTURE_OK shots=${shots}`);
}
run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('CAPTURE_FAIL', e); server.kill(); app.exit(1); });
