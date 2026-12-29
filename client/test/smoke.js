// 클라이언트 자동 점검: 실제 서버에 붙어서 화면을 조작해 본다.
// 실행: (서버를 PORT=7171 로 켠 뒤)  npx electron test/smoke.js
const { app, dialog, BrowserWindow, nativeImage, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const WebSocket = require('../../server/node_modules/ws');

const URL = process.env.SB_URL || 'ws://127.0.0.1:7171';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-smoke-'));
app.setPath('userData', path.join(tmp, 'user'));
app.setPath('downloads', path.join(tmp, 'downloads'));
process.env.SARANGBANG_DATA = path.join(tmp, 'data');
process.env.SARANGBANG_NO_RUN = '1';        // 업데이트 점검 때 설치 프로그램을 실제로 실행하지 않는다
process.env.SARANGBANG_PLATFORM = 'win32'; // 윈도우용 업데이트 안내를 점검한다 // 점검 중 만든 이미지가 실제 프로그램 폴더에 쌓이지 않게
const shots = process.env.SB_SHOTS || tmp;

const step = (name) => { if (process.env.SB_VERBOSE) console.log(`STEP ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v; }
  throw new Error(`시간 초과: ${what}`);
}

// 상대 역할을 하는 간이 클라이언트
function peer() {
  const ws = new WebSocket(URL);
  let nextId = 1;
  const pending = new Map(), events = [];
  const p = {
    ws, events, binary: [], onBinary: null,
    opened: new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }),
    req: (t, body = {}) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); ws.send(JSON.stringify({ t, id, ...body })); }),
    emit: (t, body = {}) => ws.send(JSON.stringify({ t, ...body })),
    next: (t, pred = () => true) => until(() => { const i = events.findIndex((e) => e.t === t && pred(e)); return i >= 0 && events.splice(i, 1)[0]; }, `상대가 '${t}' 수신`),
  };
  ws.on('message', (data, isBinary) => {
    if (isBinary) return p.onBinary?.(data);
    const m = JSON.parse(data.toString());
    if ((m.t === 'ok' || m.t === 'err') && pending.has(m.id)) { const q = pending.get(m.id); pending.delete(m.id); return m.t === 'ok' ? q.res(m) : q.rej(new Error(m.message)); }
    events.push(m);
  });
  return p;
}

async function run() {
  const suffix = Date.now() % 100000;
  let myNick = `나${suffix}`;
  const peerNick = `상대${suffix}`, roomName = `점검방${suffix}`;
  const bigFile = path.join(tmp, '보고서.bin');
  const bigContent = require('node:crypto').randomBytes(700_000);
  fs.writeFileSync(bigFile, bigContent);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [bigFile] });
  const openedUrls = [];
  shell.openExternal = async (u) => { openedUrls.push(u); }; // 점검 중에는 실제 브라우저를 열지 않는다

  require('../main.js');
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], '주 창 생성');
  const js = (w, code) => w.webContents.executeJavaScript(code, true);
  const shot = async (w, name) => { await sleep(400); fs.writeFileSync(path.join(shots, name), (await w.capturePage()).toPNG()); };
  await until(() => js(win, `!document.getElementById('login').hidden`), '로그인 화면');

  const b = peer();
  await b.opened;
  b.me = (await b.req('register', { nick: peerNick, password: 'pass1234' })).user;

  // 1. 가입
  step('1');
  await js(win, `fUrl.value=${JSON.stringify(URL)}; fNick.value=${JSON.stringify(myNick)}; fPass.value='pass1234'; btnRegister.click()`);
  await until(() => js(win, `!document.getElementById('app').hidden`), '가입 후 채팅 화면');

  // 1-2. 업데이트: 서버에 새 버전이 등록되어 있으면 안내가 뜨고, 서버에서 받아 온다
  step('1-2');
  if (process.env.SB_SERVER_DATA) {
    const cur = await js(win, `state.app.version`);
    assert.equal(cur, require('../package.json').version);
    await until(() => js(win, `!updateBar.hidden && updateText.textContent.includes('새 버전 99.0.0') && updateText.textContent.includes('지금 ${cur}') && !btnUpdate.hidden`), '새 버전 안내');
    await shot(win, 'update.png');
    await js(win, `btnUpdate.click()`);
    await until(() => js(win, `updateText.textContent === '새 버전 99.0.0 설치 파일을 받았습니다.'`), '서버에서 내려받기 완료');
    assert.deepEqual((await js(win, `window.api.runUpdate(true)`)).args, ['--updated', '/S', '--force-run'], '창 없이 설치하고 다시 켜기');
    assert.equal(await js(win, `localStorage.getItem('sb.updateTried')`), '99.0.0');
    assert.deepEqual((await js(win, `window.api.runUpdate(false)`)).args, ['--updated'], '두 번째는 설치 창');
    const got = fs.readFileSync(path.join(tmp, 'user', 'updates', 'Sarangbang Setup 99.0.0.exe'));
    assert.ok(got.equals(fs.readFileSync(path.join(process.env.SB_SERVER_DATA, 'updates', 'client-win.exe'))), '받은 설치 파일이 서버의 것과 같아야 함');
    // 받은 파일이 손상된 경우(해시 불일치)에는 실행하지 않고 알린다
    assert.match(await js(win, `window.api.downloadUpdate({ url: localStorage.getItem('sb.url').replace(/^ws/, 'http') + '/update/client?token=' + localStorage.getItem('sb.token'), sha256: '00', name: 'x.exe' }).then(() => 'ok', (e) => e.message)`), /손상/);
    await js(win, `btnUpdateLater.hidden = false; btnUpdateLater.click()`);
    await until(() => js(win, `updateBar.hidden`), '나중에');
  }

  // 1-3. 아이콘 파일이 제대로 들어 있다(창 아이콘·트레이·알림 점)
  for (const name of ['icon.png', 'tray.png', 'tray@2x.png', 'tray-alert.png', 'tray-alert@2x.png', 'overlay-alert.png']) {
    assert.equal(nativeImage.createFromPath(path.join(__dirname, '..', 'assets', name)).isEmpty(), false, `아이콘 ${name}`);
  }
  assert.deepEqual(nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).getSize(), { width: 256, height: 256 });
  assert.ok(fs.statSync(path.join(__dirname, '..', 'assets', 'icon.ico')).size > 10000, '설치 파일용 아이콘');
  assert.equal(await js(win, `window.api.setBadge(3)`), 3);
  assert.equal(await js(win, `window.api.setBadge(0)`), 0);
  assert.ok((await js(win, `getComputedStyle(document.querySelector('#sidebar .logo')).backgroundImage`)).includes('assets/icon.png'), '화면의 표지도 아이콘 그림이어야 함');

  // 2. 방 만들기
  step('2');
  await js(win, `btnCreate.click(); document.querySelector('#modalBody input').value=${JSON.stringify(roomName)}; modalOk.click()`);
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(roomName)}`), '방 생성');

  // 3. 초대 → 상대 수락
  step('3');
  await js(win, `btnInvite.click(); document.querySelector('#modalBody input').value=${JSON.stringify(peerNick)}; modalOk.click()`);
  const { invite } = await b.next('invite');
  const { room } = await b.req('invite.accept', { inviteId: invite.id });
  await until(() => js(win, `document.querySelectorAll('#memberList li.member').length === 2`), '구성원 2명 표시');

  // 4. 상대의 메시지(@호출 포함) → 답글
  step('4');
  await b.req('msg.send', { roomId: room.id, text: `안녕하세요 @${myNick} 잘 보이나요?` });
  await until(() => js(win, `!!document.querySelector('.msg .mention')`), '호출 강조 표시');
  await until(() => js(win, `document.querySelectorAll('#noticeList .notice').length === 1`), '알림 내역에 호출 표시');
  await js(win, `document.querySelector('.msg .replyBtn').click(); input.textContent='네, 잘 보입니다'; composer.requestSubmit()`);
  const reply = await b.next('msg', (e) => e.msg.text === '네, 잘 보입니다');
  assert.equal(reply.msg.replyTo.nick, peerNick);
  await until(() => js(win, `!!document.querySelector('.msg .quote')`), '답글 인용 표시');

  // 4-2. 서식: 굵게 + 배경색 + 크기를 입혀 보내면 상대가 서식 조각으로 받는다
  step('4-2');
  await js(win, `(() => {
    input.focus();
    document.execCommand('insertText', false, '보통 ');
    document.querySelector('[data-cmd="bold"]').click();
    document.execCommand('insertText', false, '굵게');
    document.querySelector('[data-cmd="bold"]').click();
    document.execCommand('insertText', false, ' 색칠');
    const sel = getSelection(); sel.modify('extend', 'backward', 'word');
    document.querySelector('[data-bg="yellow"]').click();
    document.querySelector('[data-size="s"]').click();
    document.querySelector('[data-size="s"]').click(); // 같은 크기를 다시 누르면 보통으로
    document.querySelector('[data-size="l"]').click();
    document.querySelector('[data-cmd="strikeThrough"]').click();
    document.querySelector('[data-cmd="underline"]').click();
    composer.requestSubmit();
  })()`);
  const fancy = (await b.next('msg', (e) => e.msg.rich)).msg;
  assert.equal(fancy.text, '보통 굵게 색칠');
  assert.deepEqual(fancy.rich.find((r) => r.s === '굵게'), { s: '굵게', b: 1 });
  assert.deepEqual(fancy.rich.find((r) => r.s.includes('색칠')), { s: '색칠', bg: 'yellow', sz: 'l', x: 1, u: 1 });
  await until(() => js(win, `!!document.querySelector('.msg .f-b') && !!document.querySelector('.msg .bg-yellow.sz-l.f-x.f-u') && input.textContent === ''`), '보낸 서식 메시지 표시, 입력란 비워짐');

  // 4-3. 한 메시지에 서식 글자 + 코드 블록: 코드 블록은 항상 맨 위, 글은 그 아래
  step('4-3');
  assert.equal(await js(win, `document.getElementById('toolbar').firstElementChild === btnAttach`), true, '파일 첨부 버튼은 서식 줄 맨 왼쪽(굵게 앞)에 있어야 함');
  await js(win, `(() => {
    input.focus();
    document.querySelector('[data-cmd="bold"]').click();
    document.execCommand('insertText', false, '확인 부탁');
    document.querySelector('[data-cmd="bold"]').click();
    const dt = new DataTransfer();
    dt.setData('text/plain', 'SELECT name, age\\nFROM users\\nWHERE age > 20 -- 성인만');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
  await until(() => js(win, `(() => { const p = input.querySelector('pre'); return !!p && input.firstChild === p && p.dataset.lang === 'sql' && !codeLang.hidden && codeLang.value === 'sql' && btnCode.textContent === '코드 밖으로' && /코드 블록 안/.test(composeHint.textContent); })()`), '코드 블록이 맨 위에 삽입 + 언어 인식 + 도구 줄 전환');
  await js(win, `(() => { btnCode.click(); document.execCommand('insertText', false, ' 결과 알려 주세요'); })()`);
  await until(() => js(win, `codeLang.hidden && btnCode.textContent.includes('코드') && composeHint.textContent === ''`), '블록 밖으로 나오면 서식 도구 줄로 복귀');
  await js(win, `composer.requestSubmit()`);
  const code = (await b.next('msg', (e) => e.msg.rich?.some((n) => n.t === 'code'))).msg;
  assert.deepEqual(code.rich, [
    { t: 'code', lang: 'sql', text: 'SELECT name, age\nFROM users\nWHERE age > 20 -- 성인만' },
    { s: '확인 부탁 결과 알려 주세요', b: 1 }, // 블록 밖으로 나오면 글의 맨 끝에서 이어 쓴다(직전 글의 서식을 잇는다)
  ]);
  assert.equal(code.text, 'SELECT name, age\nFROM users\nWHERE age > 20 -- 성인만\n확인 부탁 결과 알려 주세요');
  await until(() => js(win, `(() => { const m = [...document.querySelectorAll('.msg')].pop(); const c = m.querySelector('.code'); return !!c && !!m.querySelector('.f-b') && m.querySelector('.text').firstElementChild === c && m.querySelector('.text').textContent.includes('결과 알려 주세요') && c.querySelector('.codeHead span').textContent === 'SQL' && c.querySelectorAll('.tok-kw').length >= 3 && !!c.querySelector('.tok-com') && !input.querySelector('pre'); })()`), '코드 블록(위)과 서식 글자(아래)가 한 메시지에 표시');

  // 4-3b. 코드 블록은 하나만: 글 중간에서 눌러도 맨 위에 생기고, 다시 눌러도 늘지 않는다. 블록 안 Enter는 줄바꿈
  step('4-3b');
  const sentBefore = await js(win, `document.querySelectorAll('#messages .msg').length`);
  const typed = await js(win, `(() => {
    const key = (k, more = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
    input.focus();
    document.execCommand('insertText', false, '앞글 뒷글');
    const t = input.firstChild; getSelection().collapse(t, 3);           // 글 중간에 커서
    btnCode.click();                                                       // → 블록은 맨 위에
    document.execCommand('insertText', false, 'def f(x):');
    key('Enter'); key('Tab');
    document.execCommand('insertText', false, 'return x');
    codeLang.value = 'python'; codeLang.dispatchEvent(new Event('change'));
    const first = Editor.getContent();
    btnCode.click();                                                       // 밖으로
    btnCode.click();                                                       // 다시 누르면 같은 블록으로 들어간다
    const inSame = !!input.querySelector('pre').contains(getSelection().anchorNode);
    Editor.insertCode('두 번째 블록 시도');
    btnCode.click();                                                       // 밖으로 나와서 여러 줄 코드를 붙여도 블록은 늘지 않는다
    const dt = new DataTransfer(); dt.setData('text/plain', 'SELECT 1\\nFROM dual');
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    // 블록 앞에 글을 쳐도 블록이 맨 위를 지킨다
    getSelection().collapse(input, 0);
    document.execCommand('insertText', false, '맨앞');
    return { first, inSame, pres: input.querySelectorAll('pre').length, top: input.firstChild.nodeName, text: Editor.getContent().rich.filter((n) => !n.t).map((n) => n.s).join(''), code: Editor.getContent().rich.find((n) => n.t).text, order: Editor.getContent().rich.map((n) => n.t || 'text').join(',') };
  })()`);
  assert.deepEqual(typed.first, { rich: [{ t: 'code', lang: 'python', text: 'def f(x):\n  return x' }, { s: '앞글 뒷글' }] });
  assert.deepEqual([typed.inSame, typed.pres, typed.top], [true, 1, 'PRE'], '코드 블록은 하나만, 맨 위에 있어야 함');
  assert.equal(typed.order, 'code,text', '보낼 내용도 코드 → 글 순서여야 함');
  assert.ok(typed.text.includes('앞글 뒷글') && typed.text.includes('SELECT 1'), `블록 밖의 글은 블록 아래에 남아야 함: ${typed.text}`);
  assert.ok((typed.code + typed.text).includes('맨앞') && typed.code.startsWith('def f(x):') === !typed.code.startsWith('맨앞'), `맨 앞에서 친 글은 블록 위에 따로 놓이지 않아야 함: ${JSON.stringify(typed)}`);
  assert.equal(await js(win, `document.querySelectorAll('#messages .msg').length`), sentBefore, '코드 블록 안의 Enter는 전송하지 않아야 함');
  await shot(win, 'rich-edit.png');
  // 빈 블록에서 Backspace → 블록 삭제, 서식 없는 글만 남으면 일반 메시지
  assert.deepEqual(await js(win, `(() => {
    Editor.clear(); input.focus();
    document.execCommand('insertText', false, '글만 남김');
    Editor.insertCode();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    const r = [!!input.querySelector('pre'), Editor.getContent()];
    Editor.clear();
    return r;
  })()`), [false, { text: '글만 남김' }]);

  // 4-4. 상대가 보낸 서식은 글자로만 표시된다(태그가 실행되지 않음)
  step('4-4');
  await b.req('msg.send', { roomId: room.id, rich: [{ s: '<img src=x onerror=window.hacked=1> 위험해 보이는 글자', b: 1 }, { t: 'code', lang: 'json', text: '{"a": 1, "ok": true}' }] });
  await until(() => js(win, `[...document.querySelectorAll('.msg .f-b')].some((n) => n.textContent.startsWith('<img'))`), '태그가 글자로 표시');
  assert.equal(await js(win, `document.querySelectorAll('#messages img').length + (window.hacked ? 100 : 0)`), 0, '태그가 실행되면 안 됨');
  await until(() => js(win, `!!document.querySelector('.msg .code .tok-key')`), 'JSON 색 입힘');
  assert.equal(await js(win, `document.querySelectorAll('#toolbar [data-size].on').length`), 0, '빈 입력란에서는 크기 버튼이 눌린 상태가 아니어야 함');
  // 4-5. 화면 밝기: 어둡게/밝게 전환이 모든 창에 적용되고, 다시 켜도 유지되도록 저장된다
  step('4-5');
  for (const [theme, bg] of [['dark', 'rgb(15, 23, 42)'], ['light', 'rgb(255, 255, 255)']]) {
    assert.equal(await js(win, `window.api.setTheme('${theme}')`), theme);
    await until(() => js(win, `getComputedStyle(document.body).backgroundColor === '${bg}'`), `${theme} 모드 색 적용`);
    await sleep(150);
    await shot(win, `theme-${theme}.png`);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'user', 'settings.json'), 'utf8')).theme, 'light');
  await js(win, `pTheme.value = 'dark'; pTheme.dispatchEvent(new Event('change'))`);
  await until(() => js(win, `getComputedStyle(document.body).backgroundColor === 'rgb(15, 23, 42)'`), '설정 창의 밝기 선택으로 전환');
  await shot(win, 'rich.png');

  // 4-6. 서버 주소 변경: 틀린 주소면 안내 후 원래 연결 유지, 맞는 주소면 로그인 유지한 채 옮겨 붙음
  step('4-6');
  assert.deepEqual(await js(win, `['192.168.0.10', '192.168.0.10:8080', 'ws://host.example:7070/', ' WS://10.0.0.1 '].map(normalizeUrl)`),
    ['ws://192.168.0.10:7070', 'ws://192.168.0.10:8080', 'ws://host.example:7070', 'ws://10.0.0.1:7070']);
  await js(win, `btnServer.click()`);
  assert.equal(await js(win, `!modal.hidden && document.querySelector('#modalBody input').value`), URL);
  await js(win, `document.querySelector('#modalBody input').value = '127.0.0.1:1'; modalOk.click()`);
  await until(() => js(win, `/연결할 수 없습니다/.test(modalError.textContent)`), '틀린 주소 안내');
  assert.equal((await js(win, `request('users.list').then((r) => r.users.length > 0)`)), true, '틀린 주소를 넣어도 기존 연결은 유지되어야 함');
  const altUrl = URL.replace('127.0.0.1', 'localhost');
  await js(win, `document.querySelector('#modalBody input').value = ${JSON.stringify(altUrl.replace('ws://', ''))}; modalOk.click()`);
  await until(() => js(win, `modal.hidden && localStorage.getItem('sb.url') === ${JSON.stringify(altUrl)} && banner.hidden && state.ws.url.startsWith(${JSON.stringify(altUrl)})`), '새 주소로 옮겨 붙음');
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(roomName)} && document.querySelectorAll('#messages .msg').length >= 5`), '옮긴 뒤에도 같은 방과 대화가 보임');
  assert.equal(await js(win, `state.me.nick`), myNick, '로그인이 유지되어야 함');

  // 4-7. 웹 주소는 누를 수 있는 링크로 보이고, 누르면 기본 브라우저로 연다
  step('4-7');
  await b.req('msg.send', { roomId: room.id, text: '자료는 https://example.com/docs?page=2 와 www.test.co.kr. 에 있어요 (javascript:alert(1) 은 링크 아님)' });
  await until(() => js(win, `[...document.querySelectorAll('.msg')].pop().querySelectorAll('.text a').length === 2`), '링크 2개 표시');
  assert.deepEqual(await js(win, `[...[...document.querySelectorAll('.msg')].pop().querySelectorAll('.text a')].map((a) => [a.textContent, a.getAttribute('href')])`),
    [['https://example.com/docs?page=2', 'https://example.com/docs?page=2'], ['www.test.co.kr', 'https://www.test.co.kr']]);
  await js(win, `[...document.querySelectorAll('.msg')].pop().querySelector('.text a').click()`);
  await until(() => openedUrls.length === 1, '링크를 누르면 브라우저로 열기 요청');
  assert.deepEqual(openedUrls, ['https://example.com/docs?page=2']);
  assert.ok((await js(win, `location.href`)).includes('index.html'), '프로그램 창 자체는 다른 곳으로 이동하지 않아야 함');

  // 4-8. @ 를 치면 방 구성원이 뜨고, 방향키로 고른 뒤 Enter 하면 닉네임이 들어간다(전송은 안 됨)
  step('4-8');
  const beforeMention = await js(win, `document.querySelectorAll('#messages .msg').length`);
  await js(win, `(() => { input.focus(); document.execCommand('insertText', false, '잠깐 @'); })()`);
  await until(() => js(win, `!mentionBox.hidden && document.querySelectorAll('#mentionBox .mItem').length === 1 && document.querySelector('#mentionBox .mItem.on .name').textContent === ${JSON.stringify(peerNick)}`), '호출 목록 표시(나는 빠짐)');
  await shot(win, 'mention.png');
  await js(win, `(() => { const key = (k) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); key('ArrowDown'); key('ArrowUp'); key('Enter'); })()`);
  await until(() => js(win, `mentionBox.hidden && input.textContent === ${JSON.stringify(`잠깐 @${peerNick} `)}`), '고른 닉네임이 입력됨');
  assert.equal(await js(win, `document.querySelectorAll('#messages .msg').length`), beforeMention, '목록에서 Enter는 전송이 아니라 선택이어야 함');
  await js(win, `(() => { document.execCommand('insertText', false, '@없는'); })()`);
  await until(() => js(win, `mentionBox.hidden`), '맞는 사람이 없으면 목록이 닫힘');
  await js(win, `(() => { for (let i = 0; i < 3; i++) document.execCommand('delete'); document.execCommand('insertText', false, '봐 주세요'); composer.requestSubmit(); })()`);
  assert.equal((await b.next('msg', (e) => e.msg.text.endsWith('봐 주세요'))).msg.text, `잠깐 @${peerNick} 봐 주세요`);
  assert.equal((await b.next('notice')).notice.kind, 'mention', '자동 완성으로 넣은 호출도 상대에게 알림이 가야 함');

  // 4-9. 닉네임 변경: 내 화면·상대 화면·지난 메시지에 새 이름으로 보인다
  step('4-9');
  const newNick = `새${suffix}`;
  await js(win, `btnRename.click()`);
  assert.equal(await js(win, `!modal.hidden && document.querySelector('#modalBody input').value`), myNick);
  await js(win, `document.querySelector('#modalBody input').value = ${JSON.stringify(peerNick)}; modalOk.click()`);
  await until(() => js(win, `/이미 사용 중/.test(modalError.textContent)`), '겹치는 닉네임 안내');
  await js(win, `document.querySelector('#modalBody input').value = ${JSON.stringify(newNick)}; modalOk.click()`);
  await until(() => js(win, `modal.hidden && meNick.textContent === ${JSON.stringify(newNick)} && localStorage.getItem('sb.nick') === ${JSON.stringify(newNick)}`), '내 닉네임 표시 변경');
  assert.equal((await b.next('user.update')).user.nick, newNick);
  await until(() => js(win, `[...document.querySelectorAll('#memberList li.member .name')].some((n) => n.textContent.startsWith(${JSON.stringify(newNick)})) && ![...document.querySelectorAll('.msg .nick')].some((n) => n.textContent === ${JSON.stringify(myNick)})`), '구성원 목록과 지난 메시지의 이름 변경');
  myNick = newNick;

  // 5. 파일 보내기(클라이언트 → 상대)
  step('5');
  await js(win, `btnAttach.click()`);
  const fileMsg = (await b.next('msg', (e) => e.msg.file)).msg;
  assert.equal(fileMsg.file.name, '보고서.bin');
  const got = [];
  b.onBinary = (data) => { got.push(data.subarray(4)); b.emit('file.ack', { transferId: data.readUInt32BE(0) }); };
  await b.req('file.request', { msgId: fileMsg.id });
  await b.next('file.end');
  assert.ok(Buffer.concat(got).equals(bigContent), '상대가 받은 파일이 원본과 같아야 함');

  // 5-2. 상대가 직접 전송(P2P)을 요청했지만 연결이 안 되는 경우 → 서버 경유로 자동 전환
  step('5-2');
  got.length = 0;
  await b.req('file.request', { msgId: fileMsg.id, p2p: true });
  await b.next('file.signal', (e) => e.data.sdp);
  await until(() => b.events.some((e) => e.t === 'file.end'), '직접 연결 실패 후 서버 경유 전송', 20000);
  assert.ok(b.events.some((e) => e.t === 'file.signal' && e.data.fallback), '전환 알림이 와야 함');
  assert.ok(Buffer.concat(got).equals(bigContent), '서버 경유로 받은 파일이 원본과 같아야 함');

  // 5-3. 이미지 붙여넣기: 입력란 위 미리보기 → 취소 → 다시 붙여넣기 → 전송(파일 전송으로 나감)
  step('5-3');
  const pasteImage = `(async () => {
    const c = document.createElement('canvas'); c.width = 120; c.height = 80;
    const g = c.getContext('2d'); g.fillStyle = '#2a7f63'; g.fillRect(0, 0, 120, 80); g.fillStyle = '#fff'; g.fillRect(20, 20, 40, 40);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    input.focus();
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return blob.size;
  })()`;
  const beforePaste = await js(win, `document.querySelectorAll('#messages .msg').length`);
  await js(win, pasteImage);
  await until(() => js(win, `!pasteBar.hidden && document.querySelectorAll('#pasteThumbs .thumb img').length === 1 && pasteLabel.textContent.includes('1장') && !input.querySelector('img')`), '미리보기 표시(입력란에는 들어가지 않음)');
  await sleep(300);
  await shot(win, 'paste.png');
  await js(win, `btnPasteCancel.click()`);
  await until(() => js(win, `pasteBar.hidden && document.querySelectorAll('#pasteThumbs .thumb').length === 0`), '취소하면 미리보기 사라짐');
  assert.equal(await js(win, `document.querySelectorAll('#messages .msg').length`), beforePaste, '취소하면 아무것도 보내지 않아야 함');
  const pastedSize = await js(win, pasteImage);
  await until(() => js(win, `!pasteBar.hidden`), '다시 붙여넣기');
  await js(win, `btnPasteSend.click()`);
  const pastedMsg = (await b.next('msg', (e) => e.msg.file?.mime === 'image/png')).msg;
  assert.match(pastedMsg.file.name, /^붙여넣은 이미지 \d{4}-\d{2}-\d{2} \d{6}\.png$/);
  assert.equal(pastedMsg.file.size, pastedSize);
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'pasted', pastedMsg.file.name)), '붙여넣은 이미지는 프로그램 data\\pasted 폴더에 저장되어야 함');
  await until(() => js(win, `pasteBar.hidden && [...document.querySelectorAll('.file img')].some((i) => i.naturalWidth === 120)`), '보낸 이미지가 대화창에 표시, 미리보기 닫힘');
  got.length = 0;
  b.events.splice(0, b.events.length, ...b.events.filter((e) => e.t !== 'file.end')); // 앞 단계의 완료 알림 비우기
  await b.req('file.request', { msgId: pastedMsg.id });
  await b.next('file.end');
  assert.equal(Buffer.concat(got).length, pastedSize, '상대가 받은 이미지 크기가 같아야 함');
  assert.deepEqual([...Buffer.concat(got).subarray(1, 4)], [0x50, 0x4e, 0x47], 'PNG 파일이어야 함');

  // 6. 이미지 받기(상대 → 클라이언트, 자동 수신)
  step('6');
  const png = nativeImage.createFromBitmap(Buffer.alloc(300 * 160 * 4, 0x90), { width: 300, height: 160 }).toPNG();
  await b.req('msg.send', { roomId: room.id, text: '사진 보냅니다', file: { fileId: `p${suffix}`, name: '풍경.png', size: png.length, mime: 'image/png' } });
  const offer = await b.next('file.offer');
  await b.req('file.accept', { transferId: offer.transferId });
  await b.next('file.go');
  const head = Buffer.alloc(4); head.writeUInt32BE(offer.transferId);
  b.ws.send(Buffer.concat([head, png]));
  await b.next('file.ack');
  b.emit('file.end', { transferId: offer.transferId });
  await until(() => js(win, `[...document.querySelectorAll('.file img')].some((i) => i.naturalWidth === 300)`), '받은 이미지 표시');
  assert.equal(fs.existsSync(path.join(tmp, 'downloads', 'Sarangbang', '풍경.png')), false, '저절로 받은 사진은 다운로드 폴더에 저장하지 않음');
  await shot(win, 'main.png');

  // 6-2. 이미 받은 파일도 '다시 받기'로 한 번 더 받을 수 있다(새 이름으로 저장)
  step('6-2');
  await js(win, `(() => { const box = [...document.querySelectorAll('.file.photo')].at(-1); download(box.photo.msg, box); })()`);
  const offer2 = await b.next('file.offer');
  await b.req('file.accept', { transferId: offer2.transferId });
  await b.next('file.go');
  const head2 = Buffer.alloc(4); head2.writeUInt32BE(offer2.transferId);
  b.ws.send(Buffer.concat([head2, png]));
  await b.next('file.ack');
  b.emit('file.end', { transferId: offer2.transferId });
  await until(() => fs.existsSync(path.join(tmp, 'downloads', 'Sarangbang', '풍경.png')), '다시 받은 파일 저장');
  assert.ok(fs.readFileSync(path.join(tmp, 'downloads', 'Sarangbang', '풍경.png')).equals(png), '다시 받은 파일도 원본과 같아야 함');
  await until(() => js(win, `[...document.querySelectorAll('.file.photo img')].some((i) => i.naturalWidth === 300) && !document.querySelector('.file .bar')`), '다시 받은 뒤 사진 복귀');

  // 7. 1:1 대화: 기본은 본 창 안에서 열린다
  step('7');
  const roomMsgCount = await js(win, `document.querySelectorAll('#messages .msg').length`);
  const meId = (await b.req('users.list')).users.find((u) => u.nick === myNick).id;
  await js(win, `document.querySelector('#userList li').click()`);
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(`${peerNick} 님과 1:1 대화`)} && !btnPopout.hidden && !btnCloseDm.hidden && btnPopin.hidden && members.hidden && document.querySelector('#userList li.active')`), '본 창에서 1:1 대화 열림');
  assert.equal(BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('dm=')).length, 0, '새 창이 뜨면 안 됨');
  await b.req('msg.send', { toUserId: meId, text: '1:1로 따로 이야기해요' });
  await until(() => js(win, `[...document.querySelectorAll('#messages .msg .text')].some((n) => n.textContent === '1:1로 따로 이야기해요')`), '본 창에 1:1 메시지 표시');
  await js(win, `input.textContent='좋아요'; composer.requestSubmit()`);
  assert.equal((await b.next('msg', (e) => e.msg.dm && e.msg.text === '좋아요')).msg.from.nick, myNick);
  await shot(win, 'dm-main.png');

  // 7-2. '새 창으로' → 따로 뜬 창에서 이어지고, 본 창은 원래 방으로 돌아간다
  step('7-2');
  await js(win, `btnPopout.click()`);
  let dm = await until(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('dm=')), '1:1 새 창 열림');
  await until(() => js(dm, `!document.getElementById('composer').hidden && document.querySelectorAll('.msg').length === 2 && !btnPopin.hidden && btnPopout.hidden`), '새 창에 지난 1:1 대화 표시');
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(roomName)}`), '본 창은 방으로 복귀');
  assert.equal(await js(win, `document.querySelectorAll('#messages .msg').length`), roomMsgCount, '1:1 메시지는 방에 나타나지 않아야 함');
  await b.req('msg.send', { toUserId: meId, text: '새 창에서 받아요' });
  await until(() => js(dm, `document.querySelectorAll('.msg').length === 3`), '새 창이 1:1 메시지를 받음');
  await shot(dm, 'dm.png');

  // 7-3. 새 창의 '본 창으로' → 창이 닫히고 본 창에서 같은 대화가 열린다. ✕ 는 방으로 돌아간다
  step('7-3');
  await js(dm, `btnPopin.click()`).catch(() => {});
  await until(() => dm.isDestroyed(), '새 창 닫힘');
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(`${peerNick} 님과 1:1 대화`)} && document.querySelectorAll('#messages .msg').length === 3`), '본 창에서 다시 열림');
  await js(win, `btnCloseDm.click()`);
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(roomName)} && btnCloseDm.hidden`), '닫으면 방으로');

  // 7-4. 설정에서 '처음부터 새 창으로'를 켜면 바로 새 창이 뜬다
  step('7-4');
  await js(win, `(() => { state.prefs.dmPopup = true; savePrefs(); document.querySelector('#userList li').click(); })()`);
  dm = await until(() => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('dm=')), '설정에 따라 새 창');
  await until(() => js(dm, `!document.getElementById('composer').hidden`), '1:1 창 준비');
  await js(win, `(() => { state.prefs.dmPopup = false; savePrefs(); })()`);

  // 8. 창 닫기 → 트레이, 호출 → 우측 하단 팝업 → 팝업을 누르면 해당 방으로 이동
  step('8');
  dm.destroy();
  await js(win, `(() => { state.current = null; showNoRoom(); })()`); // 다른 화면을 보던 상황
  win.close();
  await until(() => !win.isDestroyed() && !win.isVisible(), '닫으면 숨겨짐(종료되지 않음)');
  await sleep(300);
  for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('toast.html')) w.destroy(); // 트레이 안내 등 앞의 팝업 정리
  await b.req('msg.send', { roomId: room.id, text: `@${myNick} 자리에 계신가요? 급한 일입니다` });
  const findToast = (text) => BrowserWindow.getAllWindows().find((w) => { const u = decodeURIComponent(w.webContents.getURL()).replace(/\+/g, ' '); return u.includes('toast.html') && u.includes(text); });
  const toast = await until(() => findToast('급한 일'), '알림 팝업');
  await until(() => js(toast, `document.getElementById('toast').classList.contains('in')`), '팝업 올라옴');
  assert.match(await js(toast, `document.getElementById('body').textContent`), /급한 일입니다/);
  const { workArea } = require('electron').screen.getPrimaryDisplay();
  const tb = toast.getBounds();
  assert.ok(tb.x + tb.width <= workArea.x + workArea.width && tb.y + tb.height === workArea.y + workArea.height, '팝업은 화면 우측 하단에 있어야 함');
  await sleep(450);
  await shot(toast, 'toast.png');
  js(toast, `document.getElementById('toast').click()`).catch(() => {}); // 누르면 팝업 창이 바로 닫히므로 결과를 기다리지 않는다
  await until(() => win.isVisible(), '팝업을 누르면 창이 다시 열림');
  await until(() => js(win, `chatTitle.textContent === ${JSON.stringify(roomName)}`), '호출된 방으로 이동');
  await until(() => js(win, `document.querySelectorAll('#noticeList .notice').length === 1`), '이동한 알림은 내역에서 빠짐(처음 호출 1건만 남음)');
  await until(() => js(win, `[...document.querySelectorAll('.msg .text')].some((n) => n.textContent.includes('급한 일'))`), '이동한 방에 호출 메시지 표시');
  await shot(win, 'main.png');

  // 9. 팝업은 정한 시간(여기서는 5초) 뒤 스스로 사라진다
  step('9');
  assert.equal(await js(win, `state.prefs.toastSec`), 10, '기본 10초');
  await js(win, `btnPrefs.click()`);
  await js(win, `pToast.value = '5'; pToast.dispatchEvent(new Event('change')); pToast.scrollIntoView({ block: 'center' })`);
  await shot(win, 'prefs-toast.png');
  await js(win, `closePrefs()`);
  win.hide();
  await b.req('call', { userId: (await b.req('users.list')).users.find((u) => u.nick === myNick).id, roomId: room.id });
  const t0 = Date.now();
  const toast2 = await until(() => findToast('방에서 찾고'), '두 번째 팝업');
  await until(() => toast2.isDestroyed(), '팝업 자동 사라짐', 9000);
  const shown = Date.now() - t0;
  assert.ok(shown > 5000 && shown < 7500, `팝업 표시 시간이 5초 남짓이어야 함 (${shown}ms)`);

  // 9-1. 여러 개는 쌓이고, 마우스를 올리면 안 사라지고, ✕로 닫고, '직접 닫을 때까지'
  step('9-1');
  const popups = () => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('toast.html')).sort((x, y) => y.getBounds().y - x.getBounds().y);
  await until(() => popups().length === 0, '앞의 팝업이 모두 사라짐', 12000);
  const pop = async (text) => { js(win, `window.api.notify(${JSON.stringify(text)}, '쌓기 점검')`); return until(() => findToast(text), text); };
  const [p1, p2, p3] = [await pop('첫째 알림'), await pop('둘째 알림'), await pop('셋째 알림')];
  await until(async () => await js(p3, `document.getElementById('toast').classList.contains('in')`), '셋째 올라옴');
  assert.deepEqual(popups().map((w) => w.id), [p1.id, p2.id, p3.id], '아래부터 온 순서대로 쌓임');
  assert.equal(p1.getBounds().y - p2.getBounds().y, 92);
  await js(p1, `document.getElementById('toast').dispatchEvent(new MouseEvent('mouseenter'))`);
  js(p2, `document.getElementById('close').click()`).catch(() => {});
  await until(() => p2.isDestroyed(), '✕로 닫힘');
  assert.equal(win.isVisible(), false, '✕는 창을 열지 않음');
  await until(() => p1.getBounds().y - p3.getBounds().y === 92, '빈자리는 내려와 채움');
  await until(() => p3.isDestroyed(), '셋째는 시간이 되어 사라짐', 9000);
  await sleep(1500);
  assert.equal(p1.isDestroyed(), false, '마우스를 올려 둔 알림은 남음');
  await js(p1, `document.getElementById('toast').dispatchEvent(new MouseEvent('mouseleave'))`);
  await until(() => p1.isDestroyed(), '마우스를 떼면 사라짐', 9000);
  await js(win, `state.prefs.toastSec = 0; savePrefs()`);
  const kept = [];
  for (let i = 1; i <= 5; i++) kept.push(await pop(`계속 ${i}번`));
  await sleep(6500);
  assert.deepEqual(kept.map((w) => w.isDestroyed()), [true, false, false, false, false], '직접 닫을 때까지 남고, 4개를 넘으면 오래된 것부터 닫힘');
  for (const w of kept.slice(1)) js(w, `document.getElementById('close').click()`).catch(() => {});
  await until(() => popups().length === 0, '모두 닫힘');
  await js(win, `state.prefs.toastSec = 10; savePrefs()`);
  win.show();
  await js(win, `document.querySelector('#noticeList .notice').click()`);
  await until(() => js(win, `document.querySelectorAll('#noticeList .notice').length === 1`), '알림을 누르면 내역에서 빠짐');
  await js(win, `btnNoticeClear.click()`);
  await until(() => js(win, `document.querySelector('#noticeList .none') && btnNoticeClear.hidden`), '모두 지우기');

  // 10. 대화 검색: 찾고, 누르면 그 메시지로 이동한다. 지난 대화를 보는 중에는 '최근 대화로'
  step('10');
  await b.req('msg.send', { roomId: room.id, text: '검색표적 회의실은 3층입니다' });
  for (let i = 1; i <= 60; i++) await b.req('msg.send', { roomId: room.id, text: `채우기 ${i}` });
  await until(() => js(win, `[...document.querySelectorAll('#messages .msg .text')].some((n) => n.textContent === '채우기 60')`), '많은 메시지 도착');
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true }))`);
  await until(() => js(win, `!searchPanel.hidden && members.hidden && document.activeElement === searchInput && scopeHere.textContent === '이 방'`), 'Ctrl+F 로 검색 열림');
  await js(win, `searchInput.value = '검색표적 3층'; searchInput.dispatchEvent(new Event('input'))`);
  await until(() => js(win, `document.querySelectorAll('#searchResults li').length === 1 && document.querySelectorAll('#searchResults mark').length === 2`), '검색 결과(낱말 강조)');
  await shot(win, 'search.png');
  await js(win, `document.querySelector('#searchResults li').click()`);
  await until(() => js(win, `(() => { const m = [...document.querySelectorAll('#messages .msg')].find((x) => x.textContent.includes('검색표적')); return !!m && m.classList.contains('flash') && !jumpBar.hidden && !searchPanel.hidden; })()`), '검색 결과로 이동해 반짝임, 지난 대화 표시줄');
  await b.req('msg.send', { roomId: room.id, text: '지난 대화 보는 중에 온 메시지' });
  await until(() => js(win, `jumpBar.classList.contains('news') && ![...document.querySelectorAll('#messages .msg .text')].some((n) => n.textContent === '지난 대화 보는 중에 온 메시지')`), '새 메시지 알림(중간에 끼우지 않음)');
  await js(win, `btnJumpLatest.click()`);
  await until(() => js(win, `jumpBar.hidden && [...document.querySelectorAll('#messages .msg .text')].pop().textContent === '지난 대화 보는 중에 온 메시지'`), '최근 대화로 돌아옴');
  await js(win, `document.querySelector('#searchForm input[value="all"]').click(); searchInput.value = '따로 이야기'; searchInput.dispatchEvent(new Event('input'))`);
  await until(() => js(win, `document.querySelectorAll('#searchResults li').length === 1 && document.querySelector('#searchResults .where').textContent.startsWith('1:1')`), '모든 대화에서 1:1 메시지 찾기');
  await js(win, `document.querySelector('#searchResults li').click()`);
  await until(() => js(win, `chatTitle.textContent.includes('1:1 대화') && [...document.querySelectorAll('#messages .msg.flash')].length === 1`), '1:1 결과로 이동(본 창)');
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(() => js(win, `searchPanel.hidden`), 'Esc 로 검색 닫힘');
  await js(win, `btnCloseDm.click()`);

  // 11. 화면 설정: 글자 크기·글꼴·배경(색·사진)·기본값
  step('11');
  await js(win, `btnPrefs.click()`);
  await until(() => js(win, `!prefs.hidden && pFont.options.length > 2`), '설정 창과 글꼴 목록');
  await js(win, `pFontSize.value = 20; pFontSize.dispatchEvent(new Event('input'))`);
  assert.equal(await js(win, `getComputedStyle(document.querySelector('#messages .msg .text')).fontSize`), '20px', '대화 글자 크기');
  assert.equal(await js(win, `getComputedStyle(input).fontSize`), '21px', '입력란 글자 크기');
  await js(win, `pFontSize.value = 11; pFontSize.dispatchEvent(new Event('input'))`);
  assert.equal(await js(win, `getComputedStyle(document.querySelector('#messages .msg .text')).fontSize`), '11px', '더 작게도');
  const fontName = await js(win, `pFont.options[1].value`);
  await js(win, `pFont.selectedIndex = 1; pFont.dispatchEvent(new Event('change'))`);
  assert.ok((await js(win, `getComputedStyle(document.querySelector('#messages .msg .text')).fontFamily`)).includes(fontName), '고른 글꼴 적용');
  await js(win, `pFont.value = '__custom'; pFont.dispatchEvent(new Event('change')); pFontCustom.value = '나눔고딕'; pFontCustom.dispatchEvent(new Event('input'))`);
  assert.ok((await js(win, `getComputedStyle(document.querySelector('#messages .msg .text')).fontFamily`)).startsWith('나눔고딕'), '글꼴 직접 입력');
  await js(win, `[...pBgSwatches.children].find((x) => x.textContent === '밤하늘').click()`);
  assert.deepEqual(await js(win, `[getComputedStyle(messages).backgroundColor, messages.classList.contains('pal-dark')]`), ['rgb(29, 42, 63)', true], '어두운 배경 → 밝은 글자');
  await js(win, `pBgColor.value = '#fff4cc'; pBgColor.dispatchEvent(new Event('input'))`);
  await until(() => js(win, `[getComputedStyle(messages).backgroundColor, messages.classList.contains('pal-light'), getComputedStyle(document.querySelector('#messages .msg .text')).color].join('|') === 'rgb(255, 244, 204)|true|rgb(15, 23, 42)'`), '밝은 배경 → 어두운 글자(색 바뀜 효과가 끝난 뒤)');
  const bgFile = path.join(tmp, '배경.png');
  fs.writeFileSync(bgFile, nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 0x60), { width: 64, height: 64 }).toPNG());
  const keepDialog = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [bgFile] });
  await js(win, `pBgImage.click()`);
  await until(() => js(win, `getComputedStyle(messages).backgroundImage.includes('background-') && !pBgDimRow.hidden`), '사진 배경');
  dialog.showOpenDialog = keepDialog;
  await js(win, `pFontSize.value = 16; pFontSize.dispatchEvent(new Event('input'))`);
  await shot(win, 'prefs.png');
  const saved = await js(win, `JSON.parse(localStorage.getItem('sb.prefs'))`);
  assert.deepEqual([saved.fontSize, saved.font, saved.bg], [16, '나눔고딕', 'image'], '설정 저장');
  await js(win, `pReset.click()`);
  assert.deepEqual(await js(win, `[messages.className, messages.style.backgroundImage, getComputedStyle(document.querySelector('#messages .msg .text')).fontSize]`), ['', '', '15px'], '기본값으로');
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(() => js(win, `prefs.hidden`), 'Esc 로 설정 닫힘');

  // 12. 도움말: F1, 목차, 연결 문제 안내
  step('12');
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', code: 'F1', bubbles: true }))`);
  await until(() => js(win, `!help.hidden && helpNav.children.length >= 10`), '도움말 열림');
  await js(win, `[...helpNav.children].find((x) => x.textContent === '서버에 연결되지 않을 때').click()`);
  await until(() => js(win, `helpNav.querySelector('.on').textContent === '서버에 연결되지 않을 때'`), '목차로 이동');
  await shot(win, 'help.png');
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(() => js(win, `help.hidden`), '도움말 닫힘');

  console.log(`SMOKE_OK shots=${shots}`);
}

run().then(() => app.exit(0), (e) => { console.error('SMOKE_FAIL', e); app.exit(1); });
