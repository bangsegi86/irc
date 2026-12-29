// 작은 파일 서버 보관 점검: 내가 보낸 작은 파일이 서버에 맡겨지고, 상대가 꺼진 뒤에도 그 사람이 보낸 파일을 받을 수 있는지.
// 실행: SB_NODE=$(which node) npx electron test/smoke-store.js   (서버는 이 점검이 직접 켬)
const { app, BrowserWindow, nativeImage, dialog, clipboard } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const crypto = require('node:crypto');
const WebSocket = require('../../server/node_modules/ws');

const PORT = 7193;
const URL = `ws://127.0.0.1:${PORT}`, HTTP = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-store-'));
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
  env: { ...process.env, PORT: String(PORT), FILE_DIR: path.join(tmp, 'server-files'), FILE_MB: '1', ELECTRON_RUN_AS_NODE: '' }, stdio: ['pipe', 'pipe', 'inherit'],
});
let ready = false;
readline.createInterface({ input: server.stdout }).on('line', (l) => { if (JSON.parse(l).ready) ready = true; });
const setClock = async (offset) => { server.stdin.write(JSON.stringify({ cmd: 'clock', offset }) + '\n'); await sleep(300); };

function peer() {
  const ws = new WebSocket(URL);
  let id = 1;
  const pending = new Map(), events = [];
  ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else events.push(m); });
  return {
    ws, events, open: new Promise((r) => ws.once('open', r)),
    req: (t, body = {}) => new Promise((res) => { const n = id++; pending.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }),
    next: (t, pred = () => true) => until(() => { const i = events.findIndex((e) => e.t === t && pred(e)); return i >= 0 && events.splice(i, 1)[0]; }, `상대가 ${t} 받음`),
  };
}
const expectedExpiry = () => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 2); return `${d.getMonth() + 1}월 ${d.getDate()}일 0시까지`; };

async function run() {
  await until(() => ready, '서버 켜짐');
  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '창 생성');
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { await sleep(400); fs.writeFileSync(path.join(shots, name), (await win.capturePage()).toPNG()); };
  const card = (name) => `[...document.querySelectorAll('#messages .file')].find((b) => b.querySelector('.fname span:not(.ic)')?.textContent === ${JSON.stringify(name)} || b.querySelector('.photoBtn img')?.alt === ${JSON.stringify(name)})`;

  const p = peer(); await p.open;
  const pr = await p.req('register', { nick: '맡기는사람', password: 'pass1234' });
  const { room } = await p.req('room.create', { name: '보관점검', isPublic: true });

  await until(() => js(`!document.getElementById('login').hidden`), '로그인 화면');
  await js(`fUrl.value=${JSON.stringify(URL)}; fNick.value='받는사람'; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(`!document.getElementById('app').hidden`), '가입');
  await js(`request('room.join', { roomId: ${room.id} }).then((r) => { state.rooms.set(r.room.id, r.room); renderSidebar(); return openView({ type: 'room', id: r.room.id }); })`);
  await until(() => js(`chatTitle.textContent === '보관점검'`), '방 열림');
  assert.deepEqual(await js(`state.fileStore`), { maxBytes: 1024 * 1024, days: 2 });

  // 1. 내가 보낸 작은 파일 → 서버에 보관, 카드에 언제까지인지 표시 → 상대는 서버에서 받음
  step('1');
  const mine = path.join(tmp, '회의 자료.txt');
  fs.writeFileSync(mine, crypto.randomBytes(200_000));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [mine] });
  await js(`btnAttach.click()`);
  await until(() => js(`${card('회의 자료.txt')}?.querySelector('.storeTag.ok')?.textContent === ${JSON.stringify(`${expectedExpiry()} 보관`)}`), '내 파일 서버 보관 표시');
  const stored = await p.next('msg.file');
  const got = await fetch(`${HTTP}/files/${stored.msgId}`, { headers: { authorization: `Bearer ${pr.token}` } });
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(fs.readFileSync(mine)), '상대가 서버에서 받은 내용이 원본과 같아야 함');

  // 2. 상대가 사진·문서를 보내고 서버에 맡긴 뒤 나감 → 사진은 저절로, 문서는 '받기'로 서버에서 받음
  step('2');
  const png = nativeImage.createFromBitmap(Buffer.alloc(120 * 80 * 4, 0x70), { width: 120, height: 80 }).toPNG();
  const doc = crypto.randomBytes(150_000);
  const putFile = async (name, mime, bytes) => {
    const { msg } = await p.req('msg.send', { roomId: room.id, file: { fileId: crypto.randomUUID(), name, size: bytes.length, mime } });
    const r = await fetch(`${HTTP}/files/${msg.id}`, { method: 'PUT', headers: { authorization: `Bearer ${pr.token}` }, body: bytes });
    assert.equal(r.status, 200);
    return msg;
  };
  await putFile('스크린샷.png', 'image/png', png);
  await putFile('계약서.pdf', 'application/pdf', doc);
  p.ws.close();
  await until(() => js(`!state.users.get(${pr.user.id})?.online`), '상대가 나감');
  // (사진은 상대가 접속해 있던 순간에 자동 받기를 시작 → 이 점검의 상대는 직접 전송에 응답하지 않으므로 기다렸다가 서버 보관본으로 넘어간다)
  await until(() => js(`!!${card('스크린샷.png')}?.querySelector('img') && !${card('스크린샷.png')}.querySelector('.bar')`), '보낸 사람이 없어도 사진 자동으로 받아 표시', 40000);
  const dl = path.join(tmp, 'downloads', 'Sarangbang');
  const inDl = () => (fs.existsSync(dl) ? fs.readdirSync(dl).sort() : []);
  assert.deepEqual(inDl(), [], '저절로 받은 사진은 다운로드 폴더에 저장하지 않음');
  assert.equal(fs.readdirSync(path.join(tmp, 'user', 'photo-cache')).length, 1, '반쯤 받은 파일이 남으면 안 됨');
  assert.match(await js(`${card('스크린샷.png')}.querySelector('.previewLeft').textContent`), /^24시간만 미리보기 가능 · (24시간|23시간 59분) 남음$/);
  // 대화창에서 바로 다운로드
  const save1 = `${card('스크린샷.png')}.querySelector('.photoSave').click()`;
  await js(save1);
  await until(() => js(`!saveToast.hidden && saveText.textContent === '저장했습니다: 스크린샷.png' && !btnShowSaved.hidden`), '저장 안내');
  assert.ok(fs.readFileSync(path.join(dl, '스크린샷.png')).equals(png));
  assert.equal(await js(`viewer.hidden`), true, '미리보기를 거치지 않음');
  await until(() => js(`${card('스크린샷.png')}.querySelector('.previewLeft').hidden`), '저장하면 시간 제한 표시가 없어짐');
  await js(save1);
  await until(() => js(`saveText.textContent === '이미 저장한 사진입니다'`), '두 번 눌러도 하나만');
  assert.deepEqual(inDl(), ['스크린샷.png']);
  await js(`${card('계약서.pdf')}.querySelector('.row button').click()`);
  await until(() => fs.existsSync(path.join(tmp, 'downloads', 'Sarangbang', '계약서.pdf')) && js(`[...${card('계약서.pdf')}.querySelectorAll('.row button')].some((b) => b.textContent === '열기')`), '문서를 서버에서 받음');
  assert.ok(fs.readFileSync(path.join(tmp, 'downloads', 'Sarangbang', '계약서.pdf')).equals(doc));
  assert.equal(await js(`state.stats.stored`), 2);

  // 3. 큰 파일(보관 한도 1MB 넘음)은 보관되지 않고, 보낸 사람이 없으면 안내
  step('3');
  const p2 = peer(); await p2.open;
  await p2.req('login', { nick: '맡기는사람', password: 'pass1234' });
  await p2.req('msg.send', { roomId: room.id, file: { fileId: crypto.randomUUID(), name: '동영상.mp4', size: 5 * 1024 * 1024, mime: 'video/mp4' } });
  p2.ws.close();
  await until(() => js(`${card('동영상.mp4')}?.querySelector('.status')?.textContent === '보낸 사람이 접속하면 받을 수 있음'`), '큰 파일 안내');
  await js(`document.querySelector('#messages').scrollTop = 1e9`);
  // 카드가 대화를 가리지 않게: 파일은 한 줄 높이, 사진은 180px 이하, 이름이 길어도 넘치지 않음
  const h = (name) => js(`Math.round(${card(name)}.getBoundingClientRect().height)`);
  for (const n of ['회의 자료.txt', '계약서.pdf', '동영상.mp4']) assert.ok(await h(n) <= 52, `${n} 카드 높이 ${await h(n)}`);
  const p3 = peer(); await p3.open;
  await p3.req('login', { nick: '맡기는사람', password: 'pass1234' });
  const say = (text) => p3.req('msg.send', { roomId: room.id, text });
  await say('사진 하나 더 올립니다. 이 정도 크기면 괜찮을까요?');
  const W = 1200, H = 800, big = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; big[i] = 200 - y / 8; big[i + 1] = 120 + x / 12; big[i + 2] = 90 + y / 8; big[i + 3] = 255; }
  const long = '2026년 하반기 디자인 개선 회의 화면 시안 최종 수정본 (팀장님 검토 완료).png';
  const bigPng = nativeImage.createFromBitmap(big, { width: W, height: H }).toPNG();
  const { msg: lm } = await p3.req('msg.send', { roomId: room.id, file: { fileId: crypto.randomUUID(), name: long, size: bigPng.length, mime: 'image/png' } });
  await fetch(`${HTTP}/files/${lm.id}`, { method: 'PUT', headers: { authorization: `Bearer ${pr.token}` }, body: bigPng });
  await say('확인하시고 의견 주세요.');
  p3.ws.close();
  await until(() => js(`${card(long)}?.querySelector('img')?.naturalWidth === ${W}`), '큰 사진 표시', 40000);
  const im = await js(`(() => { const r = ${card(long)}.querySelector('img').getBoundingClientRect(); return [r.width, r.height]; })()`);
  assert.ok(im[0] <= 120 && im[1] <= 80, `사진 크기 ${im}`);
  assert.ok(await js(`messages.scrollWidth <= messages.clientWidth`), '옆으로 넘치지 않음');
  await js(`document.querySelector('#messages').scrollTop = 1e9`);
  await js(`window.api.setTheme('light')`); await shot('client-stored.png');
  await js(`window.api.setTheme('dark')`); await shot('client-stored-dark.png');

  // 4. 사진 미리보기: 열기 → 확대(휠·버튼) → 끌기 → 이전 사진 → 다운로드 → Esc
  step('4');
  await js(`${card(long)}.querySelector('.photoBtn').click()`);
  await until(() => js(`!viewer.hidden && viewerImg.naturalWidth === ${W} && viewerImg.style.visibility === '' && vPct.textContent !== '100%'`), '미리보기, 화면에 맞춤');
  const pct = () => js(`parseInt(vPct.textContent)`);
  const fit = await pct();
  assert.ok(await js(`(() => { const a = viewerImg.getBoundingClientRect(), b = viewerStage.getBoundingClientRect(); return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom; })()`), '처음에는 전체가 보임');
  await shot('viewer.png');
  await js(`vIn.click()`); assert.ok(await pct() > fit, '확대 버튼');
  await js(`vOut.click()`); assert.equal(await pct(), fit, '축소 버튼');
  // 휠: 마우스가 가리키는 자리가 그대로 있어야 함
  const size = win.getContentSize(), mx = Math.round(size[0] * 0.6), my = Math.round(size[1] * 0.6);
  const under = () => js(`(() => { const r = viewerImg.getBoundingClientRect(); return [(${mx} - r.left) / r.width, (${my} - r.top) / r.height]; })()`);
  const u0 = await under();
  await js(`for (let i = 0; i < 4; i++) viewerStage.dispatchEvent(new WheelEvent('wheel', { deltaY: -150, clientX: ${mx}, clientY: ${my}, cancelable: true }))`);
  const u1 = await under();
  assert.ok(await pct() > fit * 2, '휠로 확대');
  assert.ok(Math.abs(u0[0] - u1[0]) < 0.05 && Math.abs(u0[1] - u1[1]) < 0.01, `가리킨 자리 유지 ${u0} ${u1}`);
  await shot('viewer-zoom.png');
  // 실제 마우스 끌기
  const left0 = await js(`viewerImg.getBoundingClientRect().left`);
  const mouse = (type, x, y) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  mouse('mouseDown', mx, my); mouse('mouseMove', mx + 30, my + 10); mouse('mouseMove', mx + 60, my + 20); mouse('mouseUp', mx + 60, my + 20);
  await until(() => js(`Math.abs(viewerImg.getBoundingClientRect().left - ${left0} - 60) < 2`), '끌어서 이동');
  assert.equal(await js(`viewer.hidden`), false, '끌기로 닫히지 않음');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '0' });
  await until(async () => (await pct()) === fit, '0 키로 화면에 맞춤');
  // 복사: 단추, Ctrl+C
  const copied = () => { const im2 = clipboard.readImage().getSize(); return im2.width === W && im2.height === H; };
  clipboard.clear();
  await js(`vCopy.click()`);
  await until(() => copied() && js(`saveText.textContent.startsWith('사진을 복사했습니다')`), '복사 단추');
  clipboard.clear();
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'C', modifiers: ['control'] });
  await until(copied, 'Ctrl+C로 복사');
  await shot('viewer-copy.png');
  // 다운로드(저장할 곳 고르기)
  const saved = path.join(tmp, '내가 고른 이름.png');
  let asked = null;
  dialog.showSaveDialog = async (_w, o) => { asked = o.defaultPath; return { canceled: false, filePath: saved }; };
  await js(`vSaveAs.click()`);
  await until(() => js(`saveText.textContent === '저장했습니다: 내가 고른 이름.png'`), '저장 안내');
  assert.equal(path.basename(asked), long);
  assert.ok(fs.readFileSync(saved).equals(bigPng), '저장한 사진이 원본과 같음');
  await js(`vSave.click()`);
  await until(() => js(`viewerLeft.hidden`), '저장한 사진은 시간 제한 없음');
  await until(() => fs.existsSync(path.join(dl, long)), '미리보기의 다운로드는 다운로드 폴더로');
  // 이전 사진, Esc
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
  await until(() => js(`viewerName.textContent === '스크린샷.png' && vPrev.hidden && !vNext.hidden`), '이전 사진');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(() => js(`viewer.hidden && !document.getElementById('app').inert`), 'Esc로 닫힘');
  // 바깥을 누르면 닫힘
  await js(`${card('스크린샷.png')}.querySelector('.photoBtn').click()`);
  await until(() => js(`!viewer.hidden && viewerImg.style.visibility === ''`), '다시 열림');
  mouse('mouseDown', 200, 200); mouse('mouseUp', 200, 200);
  await until(() => js(`viewer.hidden`), '바깥을 눌러 닫힘');

  // 5. 문서 '다시 받기'(보낸 사람이 없으므로 서버에서)
  step('5');
  await js(`[...${card('계약서.pdf')}.querySelectorAll('.row button')].find((b) => b.ariaLabel === '다시 받기').click()`);
  await until(() => fs.existsSync(path.join(tmp, 'downloads', 'Sarangbang', '계약서 (1).pdf')), '다시 받기');

  // 6. 한 번에 올린 사진 여러 장: 묶어 보이기, 모두 다운로드, 미리보기에서 넘기기
  step('6');
  const colors = [[60, 90, 220], [70, 170, 90], [40, 160, 240], [180, 90, 160], [200, 160, 60]];
  const shotsOf = colors.map(([b2, g, r2], k) => {
    const w = 900, h = 600, buf = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, c = Math.hypot(x - 450, y - 300) < 160 ? 60 : 0; buf[i] = Math.min(255, b2 + c); buf[i + 1] = Math.min(255, g + c); buf[i + 2] = Math.min(255, r2 + c - y / 12); buf[i + 3] = 255; }
    const file = path.join(tmp, `현장 사진 ${k + 1}.png`); fs.writeFileSync(file, nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG()); return file;
  });
  // 6-1. 내가 5장을 한 번에 올림
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: shotsOf });
  await js(`btnAttach.click()`);
  await until(() => js(`document.querySelectorAll('.album.many .file.photo').length === 5 && [...document.querySelectorAll('.msg:not(.albumRest) .albumBar')].some((b) => b.textContent === '사진 5장모두 다운로드')`), '내가 올린 5장이 한 묶음');
  // 6-2. 상대가 12장을 올리고 나감 → 10칸(+2) → 모두 다운로드
  const p4 = peer(); await p4.open;
  const auth4 = await p4.req('login', { nick: '맡기는사람', password: 'pass1234' });
  const group = crypto.randomUUID();
  for (let k = 0; k < 12; k++) {
    const bytes = fs.readFileSync(shotsOf[k % 5]);
    const { msg } = await p4.req('msg.send', { roomId: room.id, file: { fileId: crypto.randomUUID(), name: `여행 ${k + 1}.png`, size: bytes.length, mime: 'image/png', group } });
    assert.equal(msg.file.group, group, '서버가 묶음 번호를 전달');
    assert.equal((await fetch(`${HTTP}/files/${msg.id}`, { method: 'PUT', headers: { authorization: `Bearer ${auth4.token}` }, body: bytes })).status, 200);
  }
  await p4.req('msg.send', { roomId: room.id, text: '여행 사진 올렸어요. 마음에 드는 거 골라 가세요!' });
  p4.ws.close();
  const album = `[...document.querySelectorAll('.album.many')].at(-1)`;
  await until(() => js(`${album}.querySelectorAll('.file.photo').length === 12`), '12장 모두 표시', 60000);
  assert.equal(await js(`[...${album}.children].filter((b) => b.getBoundingClientRect().width > 0).length`), 10, '10칸까지만 보임');
  assert.equal(await js(`${album}.children[9].dataset.more`), '+2');
  assert.equal(inDl().filter((n) => n.startsWith('여행')).length, 0);
  await js(`document.querySelector('#messages').scrollTop = 1e9`);
  await js(`window.api.setTheme('light')`); await shot('album.png');
  assert.match(await js(`${album}.nextElementSibling.querySelector('.previewLeft').textContent`), /^24시간만 미리보기 가능 · (24시간|23시간 5\d분) 남음$/);
  await js(`${album}.children[1].querySelector('.photoBtn').click()`);
  assert.match(await js(`viewerLeft.textContent`), /남음$/); await shot('viewer-left.png');
  await js(`vClose.click()`);
  await js(`${album}.nextElementSibling.querySelector('button').click()`);
  await until(() => js(`saveText.textContent === '사진 12장을 저장했습니다'`), '모두 다운로드 안내');
  assert.equal(inDl().filter((n) => n.startsWith('여행')).length, 12);
  await shot('album-saved.png');
  // 6-3. 미리보기에서 넘기기: 몇 번째인지, 아래 작은 사진, 화살표
  await js(`${album}.children[2].querySelector('.photoBtn').click()`);
  await until(() => js(`viewerName.textContent === '여행 3.png' && viewerImg.style.visibility === ''`), '3번째 사진');
  const total = await js(`document.querySelectorAll('#messages .file.photo').length`);
  assert.equal(await js(`viewerStrip.children.length`), total);
  assert.ok((await js(`viewerMeta.textContent`)).startsWith(`${total - 9} / ${total} · `), '몇 번째인지');
  await js(`vNext.click()`); await until(() => js(`viewerName.textContent === '여행 4.png' && viewerStrip.querySelector('.on').title === '여행 4.png'`), '다음 단추');
  await js(`viewerStrip.children[viewerStrip.children.length - 1].click()`);
  await until(() => js(`viewerName.textContent === '여행 12.png' && vNext.hidden`), '아래 작은 사진 눌러 이동');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
  await until(() => js(`viewerName.textContent === '여행 11.png'`), '← 키');
  await js(`viewerStrip.children[viewerStrip.children.length - 8].click()`); await sleep(6200);
  await shot('viewer-strip.png');
  await js(`vClose.click()`);
  // 6-4. 다른 방에 다녀와도(기록에서 다시 그려도) 묶음 유지
  await js(`openView({ type: 'room', id: ${room.id} })`);
  await until(() => js(`document.querySelectorAll('.album.many').length === 2 && ${album}.querySelectorAll('.file.photo').length === 12`), '다시 열어도 묶음 유지');

  // 7. 24시간: 곧 끝나는 사진 → 시간이 되면 화면과 PC에서 지워짐, 원하면 '받기'로 저장
  step('7');
  const DAY = 24 * 3600 * 1000, cacheDir = path.join(tmp, 'user', 'photo-cache');
  const p5 = peer(); await p5.open;
  const auth5 = await p5.req('login', { nick: '맡기는사람', password: 'pass1234' });
  const sendOld = async (name, group) => {
    const bytes = fs.readFileSync(shotsOf[0]);
    const { msg } = await p5.req('msg.send', { roomId: room.id, file: { fileId: crypto.randomUUID(), name, size: bytes.length, mime: 'image/png', ...(group ? { group } : {}) } });
    assert.equal((await fetch(`${HTTP}/files/${msg.id}`, { method: 'PUT', headers: { authorization: `Bearer ${auth5.token}` }, body: bytes })).status, 200);
  };
  const before = fs.readdirSync(cacheDir).length;
  await setClock(-(DAY - 50_000));
  await sendOld('곧끝.png'); const g2 = crypto.randomUUID(); await sendOld('묶음끝 1.png', g2); await sendOld('묶음끝 2.png', g2);
  p5.ws.close();
  await until(() => js(`!!${card('곧끝.png')}?.querySelector('.previewLeft.soon') && ${album}.querySelectorAll('.photo').length === 2`), '곧 끝나는 사진 표시', 40000);
  assert.equal(await js(`${card('곧끝.png')}.querySelector('.previewLeft').textContent`), '24시간만 미리보기 가능 · 1분 미만 남음');
  assert.equal(fs.readdirSync(cacheDir).length, before + 3);
  await js(`${card('곧끝.png')}.querySelector('.photoBtn').click()`);
  await until(() => js(`viewer.hidden && ${card('곧끝.png')}?.querySelector('.status')?.textContent === '미리보기 24시간 지남'`), '시간이 지나 미리보기 닫힘·카드로 바뀜', 70000);
  await until(() => fs.readdirSync(cacheDir).length === before, 'PC에서도 지워짐');
  assert.equal(await js(`${album}.nextElementSibling.querySelector('.previewLeft').textContent`), '미리보기 24시간이 지났습니다');
  await sleep(6500);
  await js(`document.querySelector('#messages').scrollTop = 1e9`); await shot('preview-ended.png');
  assert.equal(fs.readdirSync(cacheDir).length, before, '저절로 다시 받지 않음');
  await js(`${album}.nextElementSibling.querySelector('button').click()`);
  await until(() => inDl().filter((n) => n.startsWith('묶음끝')).length === 2, '지난 사진도 모두 다운로드');
  await until(() => js(`${album}.querySelectorAll('.photo').length === 2 && ${album}.nextElementSibling.querySelector('.previewLeft').hidden`), '저장한 사진은 계속 보임');

  console.log(`STORE_OK shots=${shots}`);
}

run().then(() => { server.kill(); app.exit(0); }, (e) => { console.error('STORE_FAIL', e); server.kill(); app.exit(1); });
