import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../src/server.js';

let server, url;
before(async () => { server = startServer({ port: 0, host: '127.0.0.1' }); await server.ready; url = `ws://127.0.0.1:${server.port}`; });
after(() => server.close());

// 테스트용 간이 클라이언트
async function client() {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  let nextId = 1;
  const pending = new Map(), events = [], waiters = [], binary = [];
  ws.on('message', (data, isBinary) => {
    if (isBinary) { binary.push(data); c.onBinary?.(data); return; }
    const m = JSON.parse(data.toString());
    if ((m.t === 'ok' || m.t === 'err') && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      return m.t === 'ok' ? p.res(m) : p.rej(Object.assign(new Error(m.message), { code: m.code }));
    }
    const i = waiters.findIndex((w) => w.t === m.t);
    if (i >= 0) waiters.splice(i, 1)[0].res(m); else events.push(m);
  });
  const c = {
    ws, binary,
    req: (t, body = {}) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); ws.send(JSON.stringify({ t, id, ...body })); }),
    emit: (t, body = {}) => ws.send(JSON.stringify({ t, ...body })),
    next: (t) => {
      const i = events.findIndex((e) => e.t === t);
      if (i >= 0) return Promise.resolve(events.splice(i, 1)[0]);
      return new Promise((res, rej) => { waiters.push({ t, res }); setTimeout(() => rej(new Error(`'${t}' 이벤트가 오지 않음`)), 2000); });
    },
    close: () => new Promise((res) => { ws.once('close', res); ws.close(); }),
  };
  return c;
}
async function user(nick) { const c = await client(); c.me = (await c.req('register', { nick, password: 'pass1234' })).user; return c; }

test('가입, 로그인, 토큰 재접속', async () => {
  const a = await client();
  const r = await a.req('register', { nick: '철수', password: 'pass1234' });
  assert.equal(r.user.nick, '철수');
  await assert.rejects(a.req('register', { nick: '철수', password: 'pass1234' }), { code: 'nick_taken' });
  const b = await client();
  await assert.rejects(b.req('login', { nick: '철수', password: 'wrong' }), { code: 'bad_login' });
  assert.equal((await b.req('login', { nick: '철수', password: 'pass1234' })).user.id, r.user.id);
  const c = await client();
  assert.equal((await c.req('login', { token: r.token })).user.id, r.user.id);
  await assert.rejects((await client()).req('room.list'), { code: 'auth' });
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('비공개 방: 초대 → 수락 → 대화 → 답글 → @호출', async () => {
  const a = await user('영희'), b = await user('민수'), c = await user('외부인');
  const { room } = await a.req('room.create', { name: '비밀방', isPublic: false });
  await assert.rejects(b.req('room.join', { roomId: room.id }), { code: 'private_room' });
  await assert.rejects(b.req('msg.send', { roomId: room.id, text: '몰래' }), { code: 'not_member' });
  assert.equal((await b.req('room.list')).rooms.some((r) => r.id === room.id), false);

  await a.req('room.invite', { roomId: room.id, nick: '민수' });
  const { invite } = await b.next('invite');
  assert.equal(invite.roomName, '비밀방');
  const joined = await b.req('invite.accept', { inviteId: invite.id });
  assert.equal(joined.room.members.length, 2);

  const first = (await a.req('msg.send', { roomId: room.id, text: '안녕하세요' })).msg;
  assert.equal((await b.next('msg')).msg.text, '안녕하세요');

  const reply = (await b.req('msg.send', { roomId: room.id, text: '반가워요 @영희', replyTo: first.id })).msg;
  assert.deepEqual(reply.replyTo, { id: first.id, nick: '영희', text: '안녕하세요' });
  const mention = (await a.next('notice')).notice;
  assert.deepEqual([mention.kind, mention.msgId, mention.roomName, mention.from.nick, mention.text], ['mention', reply.id, '비밀방', '민수', '반가워요 @영희']);

  const hist = await b.req('history', { roomId: room.id });
  assert.deepEqual(hist.messages.map((m) => m.text), ['안녕하세요', '반가워요 @영희']);
  await assert.rejects(c.req('history', { roomId: room.id }), { code: 'not_member' });

  await a.req('call', { userId: b.me.id, roomId: room.id });
  const call = (await b.next('notice')).notice;
  assert.deepEqual([call.kind, call.roomId, call.from.nick], ['call', room.id, '영희']);
  await assert.rejects(c.req('call', { userId: b.me.id, roomId: room.id }), { code: 'not_member' });
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('오프라인 초대는 다음 로그인 때 전달된다', async () => {
  const a = await user('방장'), b = await user('지각생');
  const token = (await b.req('login', { nick: '지각생', password: 'pass1234' })).token;
  await b.close();
  const { room } = await a.req('room.create', { name: '나중방', isPublic: false });
  await a.req('room.invite', { roomId: room.id, nick: '지각생' });
  const b2 = await client();
  const session = await b2.req('login', { token });
  assert.equal(session.invites[0].roomName, '나중방');
  await Promise.all([a.close(), b2.close()]);
});

test('공개 방 참여와 1:1 대화', async () => {
  const a = await user('가'.repeat(2)), b = await user('나'.repeat(2)), c = await user('다'.repeat(2));
  const { room } = await a.req('room.create', { name: '광장', isPublic: true });
  assert.ok((await b.req('room.list')).rooms.some((r) => r.id === room.id));
  await b.req('room.join', { roomId: room.id });

  await a.req('msg.send', { toUserId: b.me.id, text: '둘만의 이야기' });
  assert.equal((await b.next('msg')).msg.text, '둘만의 이야기');
  assert.equal((await b.req('history', { peerId: a.me.id })).messages.length, 1);
  assert.equal((await c.req('history', { peerId: a.me.id })).messages.length, 0);
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('파일 중계: 내용이 그대로 전달되고 서버에는 정보만 남는다', async () => {
  const a = await user('보낸이'), b = await user('받는이'), c = await user('남남');
  const { room } = await a.req('room.create', { name: '자료방', isPublic: false });
  await a.req('room.invite', { roomId: room.id, nick: '받는이' });
  await b.req('invite.accept', { inviteId: (await b.next('invite')).invite.id });

  const content = randomBytes(700_000);
  const CHUNK = 256 * 1024;
  const { msg } = await a.req('msg.send', { roomId: room.id, file: { fileId: 'f1', name: '사진.png', size: content.length, mime: 'image/png' } });
  assert.equal(msg.file.name, '사진.png');
  await assert.rejects(c.req('file.request', { msgId: msg.id }), { code: 'forbidden' });

  // 받는 쪽: 조각을 받을 때마다 ack
  const received = [];
  b.onBinary = (data) => { received.push(data.subarray(4)); b.emit('file.ack', { transferId: data.readUInt32BE(0) }); };

  const { transferId, file } = await b.req('file.request', { msgId: msg.id });
  assert.equal(file.size, content.length);

  // 보낸 쪽: offer → accept → go → 조각 전송(ack 기다리며)
  const offer = await a.next('file.offer');
  assert.equal(offer.fileId, 'f1');
  await a.req('file.accept', { transferId });
  await a.next('file.go');
  for (let off = 0; off < content.length; off += CHUNK) {
    const head = Buffer.alloc(4); head.writeUInt32BE(transferId);
    a.ws.send(Buffer.concat([head, content.subarray(off, off + CHUNK)]));
    await a.next('file.ack');
  }
  a.emit('file.end', { transferId });
  await b.next('file.end');
  assert.ok(Buffer.concat(received).equals(content));

  // 보낸 사람이 오프라인이면 받을 수 없다
  await a.close();
  await assert.rejects(b.req('file.request', { msgId: msg.id }), { code: 'sender_offline' });
  await Promise.all([b.close(), c.close()]);
});

test('보낸 쪽에 원본이 없으면 실패 알림', async () => {
  const a = await user('삭제한이'), b = await user('기다린이');
  const { msg } = await a.req('msg.send', { toUserId: b.me.id, file: { fileId: 'gone', name: 'a.zip', size: 10 } });
  const { transferId } = await b.req('file.request', { msgId: msg.id });
  await a.next('file.offer');
  await a.req('file.reject', { transferId });
  assert.equal((await b.next('file.fail')).transferId, transferId);
  await Promise.all([a.close(), b.close()]);
});

test('P2P 신호 전달: 당사자끼리만 오가고, 완료 알림 후 전송이 정리된다', async () => {
  const a = await user('직접보냄'), b = await user('직접받음'), c = await user('엿보는이');
  const { msg } = await a.req('msg.send', { toUserId: b.me.id, file: { fileId: 'p2p', name: 'big.iso', size: 10 } });
  const { transferId } = await b.req('file.request', { msgId: msg.id, p2p: true });
  assert.equal((await a.next('file.offer')).p2p, true);
  await a.req('file.accept', { transferId });
  assert.equal((await a.next('file.go')).p2p, true);

  a.emit('file.signal', { transferId, data: { sdp: 'offer' } });
  assert.deepEqual((await b.next('file.signal')).data, { sdp: 'offer' });
  b.emit('file.signal', { transferId, data: { sdp: 'answer' } });
  assert.deepEqual((await a.next('file.signal')).data, { sdp: 'answer' });

  c.emit('file.signal', { transferId, data: { sdp: 'evil' } }); // 제3자의 신호는 무시
  c.emit('file.done', { transferId });
  a.emit('file.signal', { transferId, data: { n: 2 } });
  assert.deepEqual((await b.next('file.signal')).data, { n: 2 });

  b.emit('file.done', { transferId });
  await b.req('users.list'); // 서버가 file.done 을 처리할 때까지 기다림
  await assert.rejects(a.req('file.accept', { transferId }), { code: 'no_transfer' });
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('알림 내역: 꺼져 있던 동안의 호출도 다음 접속 때 보이고, 지울 수 있다', async () => {
  const a = await user('부르는이'), b = await user('자리비움');
  const token = (await b.req('login', { nick: '자리비움', password: 'pass1234' })).token;
  const { room } = await a.req('room.create', { name: '알림방', isPublic: true });
  await b.req('room.join', { roomId: room.id });
  await b.close();

  await a.req('msg.send', { roomId: room.id, text: '@자리비움 회의 시작해요' });
  assert.equal((await a.req('call', { userId: b.me.id, roomId: room.id })).online, false);
  await assert.rejects(a.req('call', { userId: a.me.id }), { code: 'self' });

  const b2 = await client();
  const { notices } = await b2.req('login', { token });
  assert.deepEqual(notices.map((n) => n.kind), ['call', 'mention']); // 최신순
  assert.equal(notices[1].text, '@자리비움 회의 시작해요');

  await b2.req('notice.clear', { noticeId: notices[1].id });
  await a.req('notice.clear', { noticeId: notices[0].id }); // 남의 알림은 못 지운다
  const b3 = await client();
  assert.deepEqual((await b3.req('login', { token })).notices.map((n) => n.kind), ['call']);
  await b3.req('notice.clear');
  const b4 = await client();
  assert.equal((await b4.req('login', { token })).notices.length, 0);
  await Promise.all([a.close(), b2.close(), b3.close(), b4.close()]);
});

test('서식 메시지: 허용된 서식만 남고, 일반 글자도 함께 저장된다', async () => {
  const a = await user('꾸미는이'), b = await user('읽는이');
  const { msg } = await a.req('msg.send', { toUserId: b.me.id, rich: [
    { s: '중요: ', b: 1, bg: 'yellow', onclick: 'alert(1)', style: 'x' },
    { s: '<script>alert(1)</script>', u: 1, sz: 'xl', bg: 'url(evil)' },
    { s: ' 끝', sz: 'huge' },
    { t: 'code', lang: 'sql', text: 'SELECT 1;' },
    { t: 'code', lang: 'evil', text: 'x = 1' },
    { t: 'iframe', src: 'http://evil' }, null, 'text',
  ] });
  assert.deepEqual(msg.rich, [
    { s: '중요: ', b: 1, bg: 'yellow' },
    { s: '<script>alert(1)</script>', u: 1, sz: 'xl' },
    { s: ' 끝' },
    { t: 'code', lang: 'sql', text: 'SELECT 1;' },
    { t: 'code', lang: 'text', text: 'x = 1' },
  ]);
  assert.equal(msg.text, '중요: <script>alert(1)</script> 끝\nSELECT 1;\n\nx = 1');
  assert.deepEqual((await b.next('msg')).msg.rich, msg.rich);
  assert.deepEqual((await b.req('history', { peerId: a.me.id })).messages[0].rich, msg.rich);

  // 서식이 하나도 없으면 일반 메시지로 저장
  const plain = (await a.req('msg.send', { toUserId: b.me.id, rich: [{ s: '그냥 글자' }] })).msg;
  assert.equal(plain.text, '그냥 글자');
  assert.equal(plain.rich, undefined);
  await assert.rejects(a.req('msg.send', { toUserId: b.me.id, rich: 'not-array' }), { code: 'bad_rich' });
  await assert.rejects(a.req('msg.send', { toUserId: b.me.id, rich: [{ s: '   ' }] }), { code: 'empty' });
  await Promise.all([a.close(), b.close()]);
});

test('기록(로그): 접속·로그인·메시지 등을 남기되 메시지 내용은 남기지 않고, 끄면 아무것도 남기지 않는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-log-'));
  const srv = startServer({ port: 0, host: '127.0.0.1', log: { enabled: true, dir, echo: false } });
  await srv.ready;
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.once('open', r)); let id = 1; const wait = new Map();
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); wait.get(m.id)?.(m); });
    return { ws, req: (t, body = {}) => new Promise((res) => { const n = id++; wait.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }) }; };
  const a = await open(), b = await open();
  await a.req('login', { nick: '없는사람', password: 'x' });
  await a.req('register', { nick: '기록자', password: 'pass1234' });
  const bob = await b.req('register', { nick: '상대방', password: 'pass1234' });
  const { room } = await a.req('room.create', { name: '기록방', isPublic: false });
  await a.req('msg.send', { roomId: room.id, text: '비밀내용ABC 절대남으면안됨' });
  await a.req('msg.send', { toUserId: bob.user.id, rich: [{ s: '귓속말XYZ', b: 1 }], file: { fileId: 'f', name: '기밀문서이름.pdf', size: 1234 } });
  await a.req('room.join', { roomId: 9999 });
  a.ws.close(); b.ws.close();
  await new Promise((r) => setTimeout(r, 150));
  await srv.close();

  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.log$/);
  const text = readFileSync(join(dir, files[0]), 'utf8');
  for (const expected of ['[접속 시도]  ip=127.0.0.1', '[로그인 실패]  ip=127.0.0.1  닉네임=없는사람  사유=bad_login', '[가입]  ip=127.0.0.1  닉네임=기록자',
    '[방 생성]', '방=기록방(#', '[메시지]', '글자수=15', '[1:1 메시지]', '상대=상대방', '서식=있음', '파일크기=1234', '[요청 실패]', '요청=room.join  사유=no_room', '[접속 종료]  ip=127.0.0.1  닉네임=기록자']) {
    assert.ok(text.includes(expected), `기록에 있어야 함: ${expected}\n${text}`);
  }
  for (const secret of ['비밀내용ABC', '절대남으면안됨', '귓속말XYZ', '기밀문서이름', 'pass1234']) assert.ok(!text.includes(secret), `기록에 남으면 안 됨: ${secret}`);

  // 끈 경우
  const dir2 = join(mkdtempSync(join(tmpdir(), 'sb-log-')), 'logs');
  const srv2 = startServer({ port: 0, host: '127.0.0.1', log: { enabled: false, dir: dir2 } });
  await srv2.ready;
  const ws = new WebSocket(`ws://127.0.0.1:${srv2.port}`); await new Promise((r) => ws.once('open', r)); ws.close();
  await new Promise((r) => setTimeout(r, 100));
  await srv2.close();
  assert.equal(existsSync(dir2), false);
});

test('닉네임 변경: 모두에게 알리고, 지난 메시지·구성원 목록·로그인에 새 이름이 쓰인다', async () => {
  const a = await user('옛이름'), b = await user('구경꾼');
  const { room } = await a.req('room.create', { name: '개명방', isPublic: true });
  await b.req('room.join', { roomId: room.id });
  await a.req('msg.send', { roomId: room.id, text: '이름 바꾸기 전 메시지' });

  await assert.rejects(a.req('user.rename', { nick: '구경꾼' }), { code: 'nick_taken' });
  await assert.rejects(a.req('user.rename', { nick: '옛이름' }), { code: 'same_nick' });
  await assert.rejects(a.req('user.rename', { nick: '공백 있음' }), { code: 'bad_nick' });
  const r = await a.req('user.rename', { nick: '새이름' });
  assert.deepEqual(r.user, { id: a.me.id, nick: '새이름' });
  assert.deepEqual((await b.next('user.update')).user, { id: a.me.id, nick: '새이름' });

  assert.equal((await b.req('history', { roomId: room.id })).messages[0].from.nick, '새이름');
  assert.ok((await b.req('users.list')).users.some((u) => u.nick === '새이름') );
  assert.equal((await a.req('msg.send', { roomId: room.id, text: '바꾼 뒤' })).msg.from.nick, '새이름');
  await b.req('msg.send', { roomId: room.id, text: '@새이름 불러 봅니다' });
  assert.equal((await a.next('notice')).notice.kind, 'mention');

  const c = await client();
  await assert.rejects(c.req('login', { nick: '옛이름', password: 'pass1234' }), { code: 'bad_login' });
  assert.equal((await c.req('login', { nick: '새이름', password: 'pass1234' })).user.id, a.me.id);
  await a.req('user.rename', { nick: '새이름2' }); // 옛 이름은 다른 사람이 쓸 수 있게 된다
  const d = await client();
  assert.equal((await d.req('register', { nick: '옛이름', password: 'pass1234' })).user.nick, '옛이름');
  await Promise.all([a.close(), b.close(), c.close(), d.close()]);
});

test('클라이언트 업데이트: 등록된 설치 파일을 로그인한 사람에게 알리고 같은 포트에서 내려 준다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-upd-'));
  const srv = startServer({ port: 0, host: '127.0.0.1', updatesDir: dir });
  await srv.ready;
  const base = `http://127.0.0.1:${srv.port}`;
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.once('open', r)); let id = 1; const wait = new Map(); const events = [];
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (wait.has(m.id)) wait.get(m.id)(m); else events.push(m); });
    return { ws, events, req: (t, body = {}) => new Promise((res) => { const n = id++; wait.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }) }; };

  const a = await open();
  const first = await a.req('register', { nick: '업데이트', password: 'pass1234', client: { version: '0.9.0', platform: 'win32' } });
  assert.equal(first.clientUpdate, null, '등록 전에는 업데이트 정보가 없어야 함');
  assert.deepEqual(srv.status().connections.map((c) => [c.nick, c.version, c.platform]), [['업데이트', '0.9.0', 'win32']]);
  assert.equal((await fetch(`${base}/update/client?token=${first.token}`)).status, 404);

  const installer = randomBytes(300_000);
  const sha256 = createHash('sha256').update(installer).digest('hex');
  writeFileSync(join(dir, 'client-win.exe'), installer);
  writeFileSync(join(dir, 'client-win.json'), JSON.stringify({ version: '1.2.3', name: 'Sarangbang Setup 1.2.3.exe', sha256 }));
  assert.equal(srv.announceUpdate().version, '1.2.3');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(a.events.find((e) => e.t === 'update.available').update, { version: '1.2.3', name: 'Sarangbang Setup 1.2.3.exe', size: 300_000, sha256, platform: 'win32' });

  const b = await open();
  assert.equal((await b.req('login', { nick: '업데이트', password: 'pass1234' })).clientUpdate.version, '1.2.3');
  assert.equal((await fetch(`${base}/update/client`)).status, 401, '로그인 없이 받을 수 없어야 함');
  assert.equal((await fetch(`${base}/update/client?token=wrong`)).status, 401);
  const res = await fetch(`${base}/update/client?token=${first.token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), '300000');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(installer), '받은 파일이 등록한 파일과 같아야 함');
  const root = await fetch(`${base}/`);
  assert.equal(root.status, 426);
  assert.match(await root.text(), /사랑방 서버입니다/);

  rmSync(join(dir, 'client-win.json'));
  assert.equal(srv.announceUpdate(), null);
  a.ws.close(); b.ws.close();
  await srv.close();
});

test('대화 검색과 검색 결과 주변 불러오기: 볼 수 있는 대화만 찾고, 찾은 말은 기록에 남지 않는다', async () => {
  const a = await user('검색자'), b = await user('검색상대'), c = await user('남의방');
  const { room } = await a.req('room.create', { name: '검색방', isPublic: false });
  const other = (await c.req('room.create', { name: '남의검색방', isPublic: false })).room;
  const ids = [];
  for (let i = 1; i <= 30; i++) ids.push((await a.req('msg.send', { roomId: room.id, text: i === 15 ? '회의는 금요일 3시_특별' : `일반 메시지 ${i}` })).msg.id);
  await a.req('msg.send', { roomId: room.id, file: { fileId: 'x', name: '금요일_회의록.xlsx', size: 10 } });
  await a.req('msg.send', { toUserId: b.me.id, text: '금요일에 따로 봐요' });
  await c.req('msg.send', { roomId: other.id, text: '금요일 비밀' });

  const inRoom = await a.req('msg.search', { roomId: room.id, q: '금요일' });
  assert.deepEqual(inRoom.results.map((r) => r.text || r.file.name), ['', '회의는 금요일 3시_특별'].map((t, i) => (i === 0 ? '금요일_회의록.xlsx' : t)));
  assert.equal(inRoom.results[1].roomName, '검색방');
  assert.equal((await a.req('msg.search', { roomId: room.id, q: '3시_특' })).results.length, 1, '밑줄(_)도 글자 그대로 찾아야 함');
  assert.equal((await a.req('msg.search', { roomId: room.id, q: '금요일 회의' })).results.length, 2, '여러 낱말은 모두 들어 있는 것만');
  assert.equal((await a.req('msg.search', { roomId: room.id, q: '%' })).results.length, 0, '% 는 글자 그대로');
  const all = await a.req('msg.search', { q: '금요일' });
  assert.equal(all.results.length, 3, '내 방 2건 + 1:1 1건, 남의 방은 제외');
  assert.equal(all.results.find((r) => r.dm).peer.nick, '검색상대');
  assert.equal((await b.req('msg.search', { q: '금요일' })).results.length, 1, '상대도 1:1 대화는 찾을 수 있음');
  await assert.rejects(c.req('msg.search', { roomId: room.id, q: '금요일' }), { code: 'not_member' });
  await assert.rejects(a.req('msg.search', { q: '   ' }), { code: 'empty' });

  const around = await a.req('history', { roomId: room.id, around: ids[14], limit: 10 });
  assert.deepEqual(around.messages.map((m) => m.id), ids.slice(9, 20));
  assert.equal(around.latest, false);
  const after = await a.req('history', { roomId: room.id, after: ids[19], limit: 50 });
  assert.equal(after.messages[0].id, ids[20]);
  assert.equal(after.latest, true);
  assert.equal((await a.req('history', { roomId: room.id })).latest, true);
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('서버를 끌 때 접속자에게 이유를 알린다', async () => {
  const srv = startServer({ port: 0, host: '127.0.0.1' });
  await srv.ready;
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`);
  await new Promise((r) => ws.once('open', r));
  const got = new Promise((r) => ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.t === 'server.closing') r(m); }));
  await srv.close({ reason: 'restart' });
  assert.equal((await got).reason, 'restart');
});

test('비밀번호 변경·재설정 요청·관리자 초기화(임시 비밀번호): 임시로 들어오면 바꿔야 하고, 기록에 비밀번호가 남지 않는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-admin-'));
  const events = [];
  const srv = startServer({ port: 0, host: '127.0.0.1', log: { enabled: true, dir, echo: false }, onAdmin: (e) => events.push(e) });
  await srv.ready;
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.once('open', r)); let id = 1; const wait = new Map(); const ev = [];
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (wait.has(m.id)) wait.get(m.id)(m); else ev.push(m); });
    return { ws, ev, req: (t, body = {}) => new Promise((res) => { const n = id++; wait.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }) }; };

  const a = await open();
  const reg = await a.req('register', { nick: '잊는사람', password: 'oldpass' });
  assert.equal(reg.mustChange, false);
  assert.equal((await a.req('password.change', { current: 'wrong', password: 'newpass' })).code, 'bad_password_current');
  assert.equal((await a.req('password.change', { current: 'oldpass', password: 'oldpass' })).code, 'same_password');
  assert.equal((await a.req('password.change', { current: 'oldpass', password: 'mypass1' })).t, 'ok');

  // 로그인 없이 재설정 요청(없는 닉네임이어도 같은 대답)
  const b = await open();
  assert.equal((await b.req('password.forgot', { nick: '잊는사람' })).t, 'ok');
  assert.equal((await b.req('password.forgot', { nick: '잊는사람' })).t, 'ok', '두 번 요청해도 한 건');
  assert.equal((await b.req('password.forgot', { nick: '없는사람' })).t, 'ok');
  assert.deepEqual(srv.admin.requests().map((r) => r.nick), ['잊는사람']);
  assert.deepEqual(events, [{ kind: 'reset-request', nick: '잊는사람' }]);
  assert.equal(srv.status().resetRequests, 1);

  // 관리자가 초기화 → 접속 중이던 사람은 이유와 함께 끊기고, 자동 로그인도 막힌다
  const { temp } = srv.admin.resetPassword(reg.user.id);
  assert.match(temp, /^[A-HJ-NP-Z2-9]{6}$/);
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(a.ev.find((e) => e.t === 'account.kicked'), { t: 'account.kicked', reason: 'reset' });
  assert.equal(a.ws.readyState, WebSocket.CLOSED);
  assert.equal(srv.admin.requests().length, 0, '요청이 처리됨');
  const c = await open();
  assert.equal((await c.req('login', { token: reg.token })).code, 'bad_token');
  assert.equal((await c.req('login', { nick: '잊는사람', password: 'mypass1' })).code, 'bad_login');
  const tempLogin = await c.req('login', { nick: '잊는사람', password: temp });
  assert.equal(tempLogin.mustChange, true);
  assert.equal((await c.req('password.change', { password: 'brandnew' })).wasTemporary, true, '임시 비밀번호일 때는 지금 비밀번호를 묻지 않음');
  const d = await open();
  assert.equal((await d.req('login', { nick: '잊는사람', password: 'brandnew' })).mustChange, false);

  // 정지 → 접속 중이면 끊기고 로그인 불가, 해제하면 다시 가능
  srv.admin.setSuspended(reg.user.id, true);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(d.ev.find((e) => e.t === 'account.kicked').reason, 'suspended');
  const e = await open();
  assert.equal((await e.req('login', { nick: '잊는사람', password: 'brandnew' })).code, 'suspended');
  assert.equal(srv.admin.users().find((u) => u.nick === '잊는사람').suspended, true);
  srv.admin.setSuspended(reg.user.id, false);
  const relog = await e.req('login', { nick: '잊는사람', password: 'brandnew' });
  assert.equal(relog.t, 'ok');

  // 강제 로그아웃: 끊기고 자동 로그인 정보가 무효
  srv.admin.logout(reg.user.id);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(e.ev.find((x) => x.t === 'account.kicked').reason, 'logout');
  const f = await open();
  assert.equal((await f.req('login', { token: relog.token })).code, 'bad_token');

  // 방 삭제: 구성원에게 알리고 대화도 지운다
  const g = await open();
  const owner = await g.req('register', { nick: '방주인', password: 'pass1234' });
  const { room } = await g.req('room.create', { name: '지울방', isPublic: true });
  await g.req('msg.send', { roomId: room.id, text: '곧 사라질 글' });
  assert.equal(srv.admin.rooms().find((r) => r.name === '지울방').messages, 1);
  srv.admin.deleteRoom(room.id);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(g.ev.find((x) => x.t === 'room.left'), { t: 'room.left', roomId: room.id, reason: 'deleted' });
  assert.equal(srv.admin.rooms().length, 0);
  assert.equal((await g.req('history', { roomId: room.id })).code, 'not_member');
  assert.ok(srv.admin.users().find((u) => u.nick === '방주인').lastSeen >= owner.user.id);

  for (const x of [a, b, c, d, e, f, g]) x.ws.close();
  await srv.close();
  const logText = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8');
  for (const k of ['[비밀번호 변경]', '[비밀번호 재설정 요청]', '[관리자: 비밀번호 초기화]', '[관리자: 계정 정지]', '[관리자: 정지 해제]', '[관리자: 강제 로그아웃]', '[관리자: 방 삭제]']) assert.ok(logText.includes(k), k);
  for (const secret of [temp, 'oldpass', 'mypass1', 'brandnew']) assert.ok(!logText.includes(secret), `기록에 비밀번호가 남으면 안 됨: ${secret}`);
});

test('작은 파일 서버 보관: 보낸 사람이 꺼져도 받고, 보낸 날짜 기준 2일 뒤 0시에 지워진다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-files-'));
  const logDir = mkdtempSync(join(tmpdir(), 'sb-files-log-'));
  let clockNow = new Date(2026, 11, 23, 15, 30).getTime(); // 12월 23일 오후 3시 30분
  const srv = startServer({ port: 0, host: '127.0.0.1', files: { dir, maxMB: 1, days: 2, totalMB: 2 }, clock: () => clockNow, log: { enabled: true, dir: logDir, echo: false } });
  await srv.ready;
  const base = `http://127.0.0.1:${srv.port}`;
  const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.once('open', r)); let id = 1; const wait = new Map(); const ev = [];
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d.toString()); if (wait.has(m.id)) wait.get(m.id)(m); else ev.push(m); });
    return { ws, ev, req: (t, body = {}) => new Promise((res) => { const n = id++; wait.set(n, res); ws.send(JSON.stringify({ t, id: n, ...body })); }) }; };
  const put = (msgId, token, body) => fetch(`${base}/files/${msgId}`, { method: 'PUT', headers: { authorization: `Bearer ${token}` }, body });
  const get = (msgId, token) => fetch(`${base}/files/${msgId}`, { headers: { authorization: `Bearer ${token}` } });

  const a = await open(), b = await open(), c = await open();
  const ra = await a.req('register', { nick: '보내미', password: 'pass1234' });
  const rb = await b.req('register', { nick: '받으미', password: 'pass1234' });
  const rc = await c.req('register', { nick: '남남', password: 'pass1234' });
  assert.deepEqual(ra.fileStore, { maxBytes: 1024 * 1024, days: 2 });
  const { room } = await a.req('room.create', { name: '보관방' });
  await a.req('room.invite', { roomId: room.id, nick: '받으미' });
  const inv = await new Promise((r) => { const t = setInterval(() => { const e = b.ev.find((x) => x.t === 'invite'); if (e) { clearInterval(t); r(e); } }, 20); });
  await b.req('invite.accept', { inviteId: inv.invite.id });

  const content = randomBytes(300_000);
  const { msg } = await a.req('msg.send', { roomId: room.id, file: { fileId: 'f1', name: '회의록.pdf', size: content.length, mime: 'application/pdf' } });
  // 올리기 권한·크기 확인
  assert.equal((await put(msg.id, 'nope', content)).status, 401);
  assert.equal((await put(msg.id, rb.token, content)).status, 403, '보낸 사람만 올릴 수 있음');
  assert.equal((await put(msg.id, ra.token, content.subarray(0, 1000))).status, 400, '크기가 다르면 거절');
  const up = await put(msg.id, ra.token, content);
  assert.equal(up.status, 200);
  const expires = new Date(2026, 11, 25, 0, 0).getTime(); // 25일 0시
  assert.equal((await up.json()).stored.expires, expires);
  assert.equal((await put(msg.id, ra.token, content)).status, 409, '두 번 올리지 않음');
  // 방 사람들에게 보관 알림, 대화 기록에도 표시
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(b.ev.find((e) => e.t === 'msg.file'), { t: 'msg.file', msgId: msg.id, stored: { expires } });
  const hist = await b.req('history', { roomId: room.id });
  assert.deepEqual(hist.messages.find((m) => m.id === msg.id).file.stored, { expires });

  // 보낸 사람이 나가도(접속 끊김) 받을 수 있음
  a.ws.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await b.req('file.request', { msgId: msg.id })).code, 'sender_offline');
  const got = await get(msg.id, rb.token);
  assert.equal(got.status, 200);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(content), '받은 내용이 원본과 같아야 함');
  assert.equal((await get(msg.id, rc.token)).status, 403, '방 사람이 아니면 못 받음');
  assert.equal(srv.status().stored.n, 1);

  // 너무 큰 파일, 전체 한도
  const big = await (async () => { const a2 = await open(); const r = await a2.req('login', { nick: '보내미', password: 'pass1234' }); return { a2, token: r.token }; })();
  const { msg: bigMsg } = await big.a2.req('msg.send', { roomId: room.id, file: { fileId: 'f2', name: '큰.zip', size: 2 * 1024 * 1024, mime: '' } });
  assert.equal((await put(bigMsg.id, big.token, Buffer.alloc(2 * 1024 * 1024))).status, 413);
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await big.a2.req('msg.send', { roomId: room.id, file: { fileId: `g${i}`, name: `${i}.bin`, size: 400_000, mime: '' } })).msg.id);
  const codes = [];
  for (const id of ids) codes.push((await put(id, big.token, Buffer.alloc(400_000))).status);
  assert.ok(codes.includes(507), `전체 한도(2MB)를 넘으면 거절: ${codes}`);

  // 24일 23시 59분: 아직 있음 → 25일 0시: 지워짐
  clockNow = new Date(2026, 11, 24, 23, 59).getTime();
  srv.sweepStored();
  assert.equal((await get(msg.id, rb.token)).status, 200);
  clockNow = expires;
  assert.equal((await get(msg.id, rb.token)).status, 404, '기한이 되면 바로 못 받음');
  srv.sweepStored();
  assert.ok(!readdirSync(dir).includes(`${msg.id}.bin`), '파일이 지워져야 함');
  assert.equal((await b.req('history', { roomId: room.id })).messages.find((m) => m.id === msg.id).file.stored, undefined);
  assert.equal(srv.status().stored.n, 0);

  // 방이 지워지면 보관 파일도 지움
  clockNow = new Date(2026, 11, 26, 9, 0).getTime();
  const { msg: m3 } = await big.a2.req('msg.send', { roomId: room.id, file: { fileId: 'f3', name: '사진.png', size: 1000, mime: 'image/png' } });
  assert.equal((await put(m3.id, big.token, Buffer.alloc(1000))).status, 200);
  srv.admin.deleteRoom(room.id);
  assert.ok(!readdirSync(dir).includes(`${m3.id}.bin`));

  await srv.close();
  const logText = readFileSync(join(logDir, readdirSync(logDir)[0]), 'utf8');
  for (const k of ['[파일 서버 보관]', '[파일 서버에서 받기]', '[보관 파일 삭제]']) assert.ok(logText.includes(k), k);
  assert.ok(!logText.includes('회의록'), '파일 이름은 기록에 남기지 않음');
});

test('파일 보관을 끄면 올리기를 거절하고, 정책도 알리지 않는다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-files-off-'));
  const srv = startServer({ port: 0, host: '127.0.0.1', files: { dir, enabled: false } });
  await srv.ready;
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.once('open', r));
  const reply = await new Promise((r) => { ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.id === 1) r(m); }); ws.send(JSON.stringify({ t: 'register', id: 1, nick: '끈사람', password: 'pass1234' })); });
  assert.equal(reply.fileStore, null);
  const res = await fetch(`http://127.0.0.1:${srv.port}/files/1`, { method: 'PUT', headers: { authorization: `Bearer ${reply.token}` }, body: 'x' });
  assert.equal(res.status, 404);
  await srv.close();
});
