// 사랑방 클라이언트 화면. 주 창과 1:1 창이 같은 코드를 쓴다(?dm=상대ID 이면 1:1 창).
'use strict';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DM_MODE = params.has('dm');
const CHUNK = 256 * 1024;
const AUTO_IMAGE_MAX = 20 * 1024 * 1024; // 이 크기 이하 이미지는 자동으로 받는다
const PAGE = 50;
const DC_CHUNK = 64 * 1024;          // 직접 전송 한 조각
const DC_HIGH = 4 * 1024 * 1024;     // 이만큼 쌓이면 잠시 멈춘다
const P2P_TIMEOUT = 8000;            // 이 시간 안에 직접 연결이 안 되면 서버 경유로 바꾼다
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

const state = {
  me: null, ws: null, nextId: 1, pending: new Map(),
  rooms: new Map(), users: new Map(), invites: [],
  notices: [],              // 나를 호출한 내역(최신순). 서버에 저장되어 꺼져 있던 동안의 호출도 보인다
  current: null,            // { type: 'room' | 'dm', id, nick? }
  unread: new Map(),        // 'room:1' | 'dm:2' -> 개수
  replyTo: null, oldestId: null,
  pasted: [],               // 붙여넣고 아직 보내지 않은 이미지: { file, url }
  incoming: new Map(),      // 받는 중인 전송
  outgoing: new Map(),      // 보내는 중인 전송
  fileBoxes: new Map(),     // 메시지 ID -> 파일 표시 상자
  reconnectTimer: null, loggedIn: false,
  app: { version: '0', platform: '', packaged: false }, update: null, updateDismissed: null,
  lastRoom: null,            // 1:1 대화를 닫으면 돌아갈 방
  newBelow: 0, // 위를 보는 동안 아래에 쌓인 새 메시지 수
  atLatest: true, newestId: null, loadingNewer: false, // 검색 결과로 이동해 지난 대화를 보는 중인지
  conn: { attempt: 0, since: null, closeReason: null, timer: null, tick: null, nextAt: 0, diag: null }, // 서버 연결이 끊겼을 때
  stats: { p2p: 0, relay: 0, stored: 0 },  // 받은 파일 수(전송 방식별)
  fileStore: null,          // 서버의 작은 파일 보관 정책 { maxBytes, days } (끄면 null)
  fileMsgs: new Map(),      // 메시지 ID -> 파일 메시지(보관 정보가 바뀌면 다시 그린다)
  uploads: new Map(),       // 서버에 올리는 중: 메시지 ID -> { sent, total } | { error }
  saveAfter: new Set(),     // 다 받으면 다운로드 폴더에도 저장할 사진(메시지 ID)
  fetching: new Set(),      // 서버에서 받는 중인 메시지 ID
};

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
// 선으로 그린 아이콘(고정된 그림만 넣는다 — 사용자 입력은 여기로 오지 않는다)
const ICONS = {
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  reply: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  folder: '<path d="M3 6h6l2 2.5h10V19H3z"/>',
  again: '<path d="M12 4v10M8 10.5l4 4 4-4M5 19h14"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.6A3.8 3.8 0 0 1 17.5 18z"/>',
  file: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5.5-5 4 3.5 2.5-2L20 18"/>',
};
function icon(name, size = 18) {
  const span = el('span', { className: 'ic' });
  span.innerHTML = `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}
// 이름 첫 글자를 넣은 동그란 프로필. 색은 사용자마다 고정
const AVATAR_COLORS = ['#3b6fb5', '#a8562b', '#7a56b8', '#2a7f63', '#a8437a', '#74661c'];
function avatar(user, size = 38) {
  const node = el('div', { className: 'av' }, [...user.nick][0] || '?');
  node.setAttribute('aria-hidden', 'true');
  Object.assign(node.style, { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px`, background: AVATAR_COLORS[user.id % AVATAR_COLORS.length] });
  return node;
}
const fmtClock = (ts) => new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const fmtTime = (ts) => new Date(ts).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const keyOf = (c) => `${c.type}:${c.id}`;
const peerOf = (msg) => (msg.dm[0] === state.me.id ? msg.dm[1] : msg.dm[0]);

// ---------------- 서버 연결 ----------------
const connError = (message) => Object.assign(new Error(message), { kind: 'conn' });

function connect(url) {
  return new Promise((resolve, reject) => {
    let ws;
    try { ws = new WebSocket(url); } catch { return reject(Object.assign(connError('서버 주소 형식이 올바르지 않습니다. 예: 192.168.0.10:7070'), { badUrl: true })); }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { state.ws = ws; resolve(); };
    ws.onerror = () => reject(connError('서버에 연결할 수 없습니다.'));
    ws.onmessage = (e) => (typeof e.data === 'string' ? onJson(JSON.parse(e.data)) : onBinary(e.data));
    ws.onclose = () => { if (state.ws === ws) onDisconnect(); };
  });
}

function request(t, body = {}) {
  return new Promise((resolve, reject) => {
    if (!state.ws || state.ws.readyState !== 1) return reject(connError('서버와 연결되어 있지 않습니다.'));
    const id = state.nextId++;
    if (t === 'login' || t === 'register') body = { ...body, client: { version: state.app.version, platform: state.app.platform } }; // 서버가 누가 구버전인지 알 수 있게
    state.pending.set(id, { resolve, reject });
    state.ws.send(JSON.stringify({ t, id, ...body }));
  });
}
const emit = (t, body = {}) => { if (state.ws?.readyState === 1) state.ws.send(JSON.stringify({ t, ...body })); };
const connected = () => state.ws?.readyState === 1;

function onDisconnect() {
  for (const p of state.pending.values()) p.reject(connError('서버와 연결이 끊어졌습니다.'));
  state.pending.clear();
  for (const [id, tr] of state.incoming) failIncoming(id, '서버와 연결이 끊어졌습니다.');
  for (const out of state.outgoing.values()) abortOutgoing(out);
  state.outgoing.clear();
  if (!state.loggedIn) return;
  state.conn.since ??= Date.now();
  setOffline(true);
  showConnProblem(); // 우선 짐작으로 보여 주고
  diagnoseNow().then(() => showConnProblem()); // 원인을 확인해 고친다
  scheduleReconnect();
}

// 끊긴 이유를 알아본다(서버 PC가 응답하는지, 사랑방 서버가 켜져 있는지)
async function diagnoseNow(url = localStorage.getItem('sb.url')) {
  try { state.conn.diag = await window.api.diagnose(url); } catch { state.conn.diag = null; }
  return state.conn.diag;
}

// 사람이 읽을 안내: { title, detail, tips[] }
function describeConn(diag, reason) {
  const kind = diag?.kind;
  if (!navigator.onLine || kind === 'nonet') return { title: '이 PC가 네트워크에 연결되어 있지 않습니다', detail: '와이파이나 랜선 연결을 확인해 주세요. 연결되면 자동으로 서버에 다시 붙습니다.', tips: [] };
  if (reason === 'restart' && kind !== 'unreachable') return { title: '서버가 다시 시작하는 중입니다', detail: '서버 운영자가 설정을 바꿔 서버를 다시 켜고 있습니다. 잠시 후 자동으로 연결됩니다.', tips: [] };
  if (reason === 'stop' && (kind === 'refused' || kind == null)) return { title: '서버 운영자가 서버를 껐습니다', detail: '서버가 다시 켜지면 자동으로 연결됩니다. 오래 걸리면 서버 운영자에게 알려 주세요.', tips: [] };
  switch (kind) {
    case 'refused': return { title: '서버 프로그램이 꺼져 있습니다', detail: '서버 PC는 응답하지만 사랑방 서버가 실행 중이 아닙니다.', tips: ['서버 PC에서 사랑방 서버를 켜 주세요.', '서버의 포트 번호가 바뀌었다면 "서버 주소 변경"에서 새 포트를 넣어 주세요.'] };
    case 'unreachable': return { title: '서버 PC에 연결할 수 없습니다', detail: '서버 PC가 응답하지 않습니다.', tips: ['서버 PC가 꺼져 있거나 잠자기 상태인지 확인해 주세요.', '이 PC와 서버 PC가 같은 공유기(네트워크)에 있는지 확인해 주세요.', '서버 PC의 IP가 바뀌었다면 "서버 주소 변경"에서 새 주소를 넣어 주세요.'] };
    case 'notfound': return { title: '서버 주소를 찾을 수 없습니다', detail: '주소에 오타가 있는지 확인해 주세요.', tips: ['서버 화면에 표시된 주소(예: 192.168.0.10:7070)를 그대로 넣어 주세요.'] };
    case 'other': return { title: '그 주소에는 사랑방 서버가 아닌 다른 프로그램이 있습니다', detail: '포트 번호가 맞는지 확인해 주세요.', tips: ['서버 화면의 "참여자에게 알려 줄 주소"를 확인해 주세요.'] };
    case 'bad-url': return { title: '서버 주소 형식이 올바르지 않습니다', detail: '예: 192.168.0.10:7070', tips: [] };
    case 'ok': return { title: '서버에 다시 연결하는 중입니다', detail: '서버는 켜져 있습니다. 곧 연결됩니다.', tips: [] };
    default: return { title: '서버와 연결이 끊겼습니다', detail: '원인을 확인하는 중입니다…', tips: [] };
  }
}

function fillConnBox(box, info) {
  box.querySelector('.connTitle').textContent = info.title;
  box.querySelector('.connDetail').textContent = info.detail;
  box.querySelector('.connTips').replaceChildren(...info.tips.map((t) => el('li', {}, t)));
}

function showConnProblem() {
  if (!state.loggedIn || connected()) return;
  const box = $('banner');
  box.classList.remove('ok');
  box.hidden = false;
  fillConnBox(box, describeConn(state.conn.diag, state.conn.closeReason));
  updateRetryText();
}

function updateRetryText() {
  const since = state.conn.since ? `${fmtClock(state.conn.since)}부터 끊김` : '';
  const left = Math.max(0, Math.ceil((state.conn.nextAt - Date.now()) / 1000));
  const text = state.conn.nextAt ? (left > 0 ? `${left}초 뒤 다시 연결합니다 (${state.conn.attempt}번째)` : '연결하는 중…') : '';
  for (const n of document.querySelectorAll('.connRetry')) n.textContent = [text, since].filter(Boolean).join(' · ');
}

const RETRY_SECONDS = [2, 3, 5, 10, 15, 30];
function scheduleReconnect(run = reconnect) {
  clearTimeout(state.conn.timer);
  clearInterval(state.conn.tick);
  state.conn.attempt++;
  const wait = (state.conn.closeReason === 'restart' ? 2 : RETRY_SECONDS[Math.min(state.conn.attempt - 1, RETRY_SECONDS.length - 1)]) * 1000;
  state.conn.nextAt = Date.now() + wait;
  state.conn.timer = setTimeout(run, wait);
  state.conn.tick = setInterval(updateRetryText, 1000);
  updateRetryText();
}

function stopRetrying() {
  clearTimeout(state.conn.timer);
  clearInterval(state.conn.tick);
  state.conn.nextAt = 0;
}

async function reconnect() {
  if (!state.loggedIn) return;
  stopRetrying();
  updateRetryText();
  try {
    await connect(localStorage.getItem('sb.url'));
    await enter(await request('login', { token: localStorage.getItem('sb.token') }));
  } catch (e) {
    if (e.code === 'bad_token') return logout();
    if (e.code === 'suspended') return kicked('suspended');
    if (connected()) { const ws = state.ws; state.ws = null; ws.close(); }
    await diagnoseNow();
    showConnProblem();
    scheduleReconnect();
  }
}

// 다시 연결되었을 때: 잠깐 "다시 연결되었습니다"를 보여 주고 사라진다
function showConnOk() {
  const box = $('banner');
  box.classList.add('ok');
  box.hidden = false;
  fillConnBox(box, { title: '다시 연결되었습니다', detail: state.conn.since ? `${fmtClock(state.conn.since)}부터 끊겼던 연결이 돌아왔습니다.` : '', tips: [] });
  clearTimeout(showConnOk.timer);
  showConnOk.timer = setTimeout(() => { if (connected()) box.hidden = true; }, 2500);
}

function setOffline(off) {
  $('composer').classList.toggle('offline', off);
  if (!off) setSendHint('');
}
function setSendHint(text) {
  $('sendHint').textContent = text;
  $('sendHint').classList.toggle('warn', !!text);
}

// ---------------- 업데이트: 서버에 등록된 새 버전을 서버에서 직접 받아 설치 ----------------
function cmpVersion(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}

function checkUpdate(update) {
  const newer = update && cmpVersion(update.version, state.app.version) > 0 ? update : null;
  state.update = newer;
  const show = !!newer && state.updateDismissed !== newer.version;
  $('updateBar').hidden = !show;
  if (!newer && state.app.updated && !state.updatedShown) { // 방금 업데이트로 다시 켜졌다
    state.updatedShown = true;
    localStorage.removeItem('sb.updateTried');
    showSaved(`새 버전 ${state.app.version}(으)로 업데이트했습니다`, false);
  }
  if (!show) return;
  const windows = state.app.platform === 'win32';
  $('updateText').textContent = `새 버전 ${newer.version} 이 있습니다. (지금 ${state.app.version})${windows ? ' 누르면 설치 후 저절로 다시 켜집니다.' : ' 윈도우용 설치 파일만 제공됩니다.'}`;
  $('btnUpdate').hidden = !windows;
  $('btnUpdate').disabled = false;
  $('btnUpdate').textContent = '지금 업데이트';
}

async function doUpdate() {
  const u = state.update;
  if (!u) return;
  $('btnUpdate').disabled = true;
  $('btnUpdateLater').hidden = true;
  try {
    const base = localStorage.getItem('sb.url').replace(/^ws/i, 'http'); // ws://주소 → http://주소 (같은 포트)
    $('updateText').textContent = `새 버전 ${u.version} 을 서버에서 받는 중… 0%`;
    await window.api.downloadUpdate({ url: `${base}/update/client?token=${encodeURIComponent(localStorage.getItem('sb.token'))}`, sha256: u.sha256, name: u.name });
    // 같은 버전을 조용히 설치하려 했는데 여전히 옛 버전이면(백신 등이 막은 경우) 이번에는 설치 창을 띄운다
    const silent = localStorage.getItem('sb.updateTried') !== u.version;
    localStorage.setItem('sb.updateTried', u.version);
    $('updateText').textContent = silent ? '설치하는 중입니다. 잠시 닫혔다가 새 버전으로 다시 켜집니다…' : '자동 설치가 되지 않아 설치 창을 엽니다. 안내에 따라 설치해 주세요…';
    await new Promise((ok) => setTimeout(ok, 1500)); // 안내를 읽을 틈
    const r = await window.api.runUpdate(silent);
    if (r.skipped) $('updateText').textContent = `새 버전 ${u.version} 설치 파일을 받았습니다.`;
  } catch (e) {
    $('updateText').textContent = `업데이트 실패: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`;
    $('btnUpdate').disabled = false;
    $('btnUpdate').textContent = '다시 시도';
    $('btnUpdateLater').hidden = false;
  }
}

// ---------------- 서버 주소 ----------------
// '192.168.0.10', '192.168.0.10:8080', 'ws://...' 어느 형태로 넣어도 받아 준다(포트를 생략하면 7070)
const normalizeUrlSafe = (v) => { try { return normalizeUrl(v); } catch { return String(v || ''); } };
function normalizeUrl(value) {
  let u = String(value || '').trim();
  if (!u) throw new Error('서버 주소를 입력해 주세요.');
  if (!/^wss?:\/\//i.test(u)) u = `ws://${u}`;
  let parsed;
  try { parsed = new URL(u); } catch { throw new Error('서버 주소 형식이 올바르지 않습니다. 예: 192.168.0.10:7070'); }
  if (!parsed.hostname) throw new Error('서버 주소 형식이 올바르지 않습니다. 예: 192.168.0.10:7070');
  if (!parsed.port && parsed.protocol === 'ws:') parsed.port = '7070';
  return `${parsed.protocol}//${parsed.host}`;
}

// 그 주소에 서버가 있는지만 확인한다(지금 연결은 건드리지 않음)
function probe(url) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error(`${url} 에 연결할 수 없습니다. 주소·포트와 서버 실행 여부를 확인해 주세요.`));
    let ws;
    try { ws = new WebSocket(url); } catch { return fail(); }
    const timer = setTimeout(() => { ws.close(); fail(); }, 5000);
    ws.onopen = () => { clearTimeout(timer); ws.close(); resolve(); };
    ws.onerror = () => { clearTimeout(timer); fail(); };
  });
}

// 서버 PC의 IP·포트가 바뀌었을 때: 로그인은 유지한 채 새 주소로 옮겨 붙는다
async function changeServer(value) {
  const url = normalizeUrl(value);
  await probe(url);
  stopRetrying();
  const dropWs = () => { const ws = state.ws; state.ws = null; ws?.close(); };
  state.loggedIn = false;
  dropWs();
  onDisconnect(); // 진행 중이던 요청·전송 정리
  try {
    await connect(url);
    const session = await request('login', { token: localStorage.getItem('sb.token') });
    localStorage.setItem('sb.url', url); // 1:1 창들도 이 값을 보고 새 주소로 다시 붙는다
    await enter(session);
  } catch (e) {
    dropWs();
    state.loggedIn = true; // 실패하면 원래 주소로 되돌아간다
    state.conn.since ??= Date.now();
    showConnProblem();
    state.conn.timer = setTimeout(reconnect, 0);
    throw new Error(e.code === 'bad_token' ? '그 주소는 다른 서버로 보입니다(지금 로그인 정보가 없음). 왼쪽 아래 로그아웃을 누른 뒤 새 주소로 로그인해 주세요.' : e.message);
  }
}

function askServer() {
  ask({
    title: '서버 주소 변경', okLabel: '연결',
    body: el('p', { className: 'note' }, '서버 PC의 IP나 포트가 바뀌었을 때 사용합니다. 로그인은 그대로 유지됩니다.'),
    fields: [{ key: 'url', label: '새 서버 주소 (IP:포트)', value: localStorage.getItem('sb.url') || '', placeholder: '192.168.0.10:7070' }],
    onSubmit: (v) => changeServer(v.url),
  });
}

// ---------------- 로그인 ----------------
async function showLoginConnProblem(url) {
  const diag = await window.api.diagnose(url).catch(() => null);
  $('loginError').textContent = '';
  const box = $('loginConn');
  fillConnBox(box, describeConn(diag, null));
  box.hidden = false;
}

async function doLogin(kind) {
  $('loginError').textContent = '';
  $('loginConn').hidden = true;
  stopLoginRetry();
  let url;
  try {
    url = normalizeUrl($('fUrl').value);
    $('fUrl').value = url;
    await connect(url);
    const body = { nick: $('fNick').value.trim(), password: $('fPass').value, serverPassword: $('fServerPass').value };
    const session = await request(kind, body);
    localStorage.setItem('sb.url', url);
    localStorage.setItem('sb.token', session.token);
    localStorage.setItem('sb.nick', session.user.nick);
    await enter(session);
  } catch (e) {
    state.ws?.close();
    if (e.kind === 'conn' && url) await showLoginConnProblem(url);
    else $('loginError').textContent = e.message;
  }
}

// 프로그램을 켰는데 서버가 꺼져 있을 때: 저장된 로그인으로 계속 다시 시도한다(주소를 고치면 멈춤)
const loginRetry = { timer: null, tick: null, attempt: 0, nextAt: 0 };
function stopLoginRetry() { clearTimeout(loginRetry.timer); clearInterval(loginRetry.tick); loginRetry.nextAt = 0; $('loginConn').querySelector('.connRetry').textContent = ''; }
function scheduleLoginRetry() {
  stopLoginRetry();
  loginRetry.attempt++;
  loginRetry.nextAt = Date.now() + RETRY_SECONDS[Math.min(loginRetry.attempt - 1, RETRY_SECONDS.length - 1)] * 1000;
  const show = () => { const left = Math.max(0, Math.ceil((loginRetry.nextAt - Date.now()) / 1000)); $('loginConn').querySelector('.connRetry').textContent = left ? `서버가 켜지면 자동으로 연결합니다 · ${left}초 뒤 다시 시도 (${loginRetry.attempt}번째)` : '연결하는 중…'; };
  loginRetry.timer = setTimeout(tryResume, loginRetry.nextAt - Date.now());
  loginRetry.tick = setInterval(show, 1000);
  show();
}
async function tryResume() {
  const url = localStorage.getItem('sb.url'), token = localStorage.getItem('sb.token');
  if (!url || !token) return;
  try {
    await connect(url);
    await enter(await request('login', { token }));
  } catch (e) {
    state.ws?.close();
    if (e.code === 'bad_token' || e.code === 'suspended') { stopLoginRetry(); $('loginConn').hidden = true; $('loginError').textContent = e.code === 'suspended' ? KICKED.suspended : '로그인이 만료되었습니다. 닉네임과 비밀번호로 로그인해 주세요.'; return; }
    await showLoginConnProblem(url);
    scheduleLoginRetry();
  }
}

// 관리자가 계정을 정리했을 때: 로그인 화면으로 돌아가 이유를 알려 준다
const KICKED = {
  reset: '관리자가 비밀번호를 초기화했습니다. 관리자에게 받은 임시 비밀번호로 다시 로그인해 주세요.',
  suspended: '관리자가 이 계정을 정지했습니다. 서버 관리자에게 문의해 주세요.',
  logout: '관리자가 로그아웃시켰습니다. 다시 로그인해 주세요.',
};
function kicked(reason) {
  logout();
  $('loginConn').hidden = true;
  $('loginError').textContent = KICKED[reason] || KICKED.logout;
  if (reason === 'reset') { $('fPass').value = ''; $('fPass').focus(); }
}

// 로그인 화면: 비밀번호를 잊었을 때 관리자에게 재설정 요청
function forgotPassword() {
  ask({
    title: '비밀번호를 잊으셨나요?', okLabel: '요청 보내기',
    fields: [{ key: 'nick', label: '닉네임', value: $('fNick').value.trim() }],
    body: el('p', { className: 'hint' }, '서버 관리자에게 비밀번호 재설정을 요청합니다. 관리자가 임시 비밀번호를 알려 주면 그걸로 로그인하세요. 로그인하면 바로 새 비밀번호를 정하게 됩니다.'),
    onSubmit: async (v) => {
      if (!v.nick) throw new Error('닉네임을 입력해 주세요.');
      const url = normalizeUrl($('fUrl').value);
      try {
        await connect(url);
        await request('password.forgot', { nick: v.nick });
      } catch (e) {
        throw new Error(e.kind === 'conn' ? '서버에 연결할 수 없습니다. 위의 서버 주소를 확인하거나 서버가 켜질 때 다시 시도해 주세요.' : e.message);
      } finally { const ws = state.ws; state.ws = null; ws?.close(); }
      $('fNick').value = v.nick;
      $('loginError').textContent = '';
      ask({ title: '요청을 보냈습니다', body: el('p', {}, '서버 관리자가 확인하면 임시 비밀번호를 알려 줍니다. 받은 임시 비밀번호로 로그인해 주세요.') });
      throw Object.assign(new Error(''), { keepOpen: true });
    },
  });
}

// 비밀번호 바꾸기(임시 비밀번호로 들어왔을 때는 지금 비밀번호를 묻지 않고, 닫을 수도 없다)
function changePassword({ forced = false } = {}) {
  ask({
    title: forced ? '새 비밀번호를 정해 주세요' : '비밀번호 변경', okLabel: '바꾸기',
    fields: [
      ...(forced ? [] : [{ key: 'current', type: 'password', label: '지금 비밀번호' }]),
      { key: 'password', type: 'password', label: '새 비밀번호 (4자 이상)' },
      { key: 'again', type: 'password', label: '새 비밀번호 한 번 더' },
    ],
    body: forced ? el('p', { className: 'hint' }, '관리자가 준 임시 비밀번호로 로그인했습니다. 앞으로 쓸 비밀번호를 정해야 대화를 이어 갈 수 있습니다.') : null,
    onSubmit: async (v) => {
      if (v.password !== v.again) throw new Error('새 비밀번호 두 칸이 서로 다릅니다.');
      await request('password.change', { current: v.current, password: v.password });
      state.me.mustChange = false;
      $('modalCancel').hidden = false;
      ask({ title: '비밀번호를 바꿨습니다', body: el('p', {}, forced ? '이제 새 비밀번호로 로그인하면 됩니다. 다른 PC에 로그인되어 있던 곳은 로그아웃되었습니다.' : '다른 PC에 로그인되어 있던 곳은 로그아웃되었습니다.') });
      throw Object.assign(new Error(''), { keepOpen: true });
    },
  });
  $('modalCancel').hidden = forced;
}

function logout() {
  state.loggedIn = false;
  closeModal();
  closeViewer();
  $('modalCancel').hidden = false;
  stopRetrying();
  $('banner').hidden = true;
  localStorage.removeItem('sb.token');
  state.ws?.close();
  if (DM_MODE) return window.close();
  $('app').hidden = true;
  $('login').hidden = false;
}

async function enter(session) {
  state.loggedIn = true;
  state.me = session.user;
  state.rooms = new Map(session.rooms.map((r) => [r.id, r]));
  state.invites = session.invites;
  state.notices = session.notices || [];
  state.fileStore = session.fileStore || null;
  const { users } = await request('users.list');
  state.users = new Map(users.map((u) => [u.id, u]));
  $('login').hidden = true;
  $('app').hidden = false;
  stopLoginRetry();
  stopRetrying();
  setOffline(false);
  if (state.conn.since) showConnOk(); else $('banner').hidden = true;
  state.conn = { ...state.conn, attempt: 0, since: null, closeReason: null, nextAt: 0, diag: null };
  $('meNick').textContent = state.me.nick;
  if (!DM_MODE) checkUpdate(session.clientUpdate);
  if (session.mustChange && !DM_MODE) { state.me.mustChange = true; changePassword({ forced: true }); }

  if (DM_MODE) {
    await openView({ type: 'dm', id: Number(params.get('dm')), nick: params.get('nick') });
  } else {
    renderSidebar();
    const cur = state.current?.type === 'dm' ? state.current : state.current && state.rooms.has(state.current.id) ? state.current : null;
    if (cur) await openView(cur);
    else if (state.rooms.size) await openView({ type: 'room', id: state.rooms.keys().next().value });
    else showNoRoom();
  }
}

// ---------------- 서버에서 오는 알림 ----------------
function onJson(m) {
  if (m.t === 'ok' || m.t === 'err') {
    const p = state.pending.get(m.id);
    if (!p) return;
    state.pending.delete(m.id);
    return m.t === 'ok' ? p.resolve(m) : p.reject(Object.assign(new Error(m.message), { code: m.code }));
  }
  if (!state.me) return;
  switch (m.t) {
    case 'msg': return onMessage(m.msg);
    case 'presence': {
      const u = state.users.get(m.userId) || { id: m.userId, nick: m.nick };
      u.online = m.online;
      state.users.set(u.id, u);
      for (const r of state.rooms.values()) for (const mem of r.members) if (mem.id === u.id) mem.online = m.online;
      for (const [id, fm] of state.fileMsgs) if (fm.from.id === u.id && fm.from.id !== state.me.id) refreshFileBox(id); // '보낸 사람이 접속해 있을 때…' 안내를 바로 고친다
      if (!DM_MODE) { renderSidebar(); renderMembers(); }
      return;
    }
    case 'user.update': { // 누군가 닉네임을 바꿈
      const u = m.user;
      const known = state.users.get(u.id);
      if (known) known.nick = u.nick; else state.users.set(u.id, { ...u, online: true });
      for (const r of state.rooms.values()) for (const mem of r.members) if (mem.id === u.id) mem.nick = u.nick;
      if (u.id === state.me.id) { state.me.nick = u.nick; localStorage.setItem('sb.nick', u.nick); $('meNick').textContent = u.nick; }
      for (const node of document.querySelectorAll(`.msg[data-uid="${u.id}"]`)) { node.querySelector('.nick').textContent = u.nick; node.querySelector('.av').replaceWith(avatar(u)); }
      if (state.current?.type === 'dm' && state.current.id === u.id) { state.current.nick = u.nick; $('chatTitle').textContent = `${u.nick} 님과 1:1 대화`; if (DM_MODE) document.title = `${u.nick} — 1:1 대화`; }
      if (!DM_MODE) { renderSidebar(); renderMembers(); }
      return;
    }
    case 'server.closing': state.conn.closeReason = m.reason; return;
    case 'account.kicked': return DM_MODE ? (state.loggedIn = false, window.close()) : kicked(m.reason);
    case 'msg.file': return setStored(m.msgId, m.stored);
    case 'file.offer': return onFileOffer(m);
    case 'file.go': return m.p2p && window.RTCPeerConnection ? sendFileP2P(m.transferId) : sendFile(m.transferId);
    case 'file.signal': return onFileSignal(m);
    case 'file.ack': return state.outgoing.get(m.transferId)?.onAck?.();
    case 'file.end': return finishIncoming(m.transferId);
    case 'file.fail': {
      const out = state.outgoing.get(m.transferId);
      if (out) { abortOutgoing(out); state.outgoing.delete(m.transferId); }
      return failIncoming(m.transferId, m.reason);
    }
  }
  if (DM_MODE) return; // 아래는 주 창에서만 처리
  switch (m.t) {
    case 'update.available': return checkUpdate(m.update);
    case 'room.update':
      state.rooms.set(m.room.id, m.room);
      renderSidebar();
      if (state.current?.type === 'room' && state.current.id === m.room.id) renderMembers();
      else if (!state.current) openView({ type: 'room', id: m.room.id });
      return;
    case 'room.left': {
      const gone = state.rooms.get(m.roomId);
      if (m.reason === 'deleted' && gone) ask({ title: '방이 삭제되었습니다', body: el('p', {}, `서버 관리자가 '${gone.name}' 방을 삭제했습니다.`) });
      state.rooms.delete(m.roomId);
      if (state.current?.type === 'room' && state.current.id === m.roomId) showNoRoom();
      return renderSidebar();
    }
    case 'invite':
      if (!state.invites.some((i) => i.id === m.invite.id)) state.invites.push(m.invite);
      window.api.notify('채팅방 초대', `${m.invite.from} 님이 '${m.invite.roomName}' 방에 초대했습니다.`);
      return renderSidebar();
    case 'notice': { // 누군가 나를 호출함
      const n = m.notice;
      state.notices.unshift(n);
      renderSidebar();
      window.api.notify(`${n.from.nick} 님이 호출했습니다${n.roomName ? ` · ${n.roomName}` : ''}`, noticeText(n), { onlyIfAway: true, noticeId: n.id });
      if (n.msgId && state.current?.type === 'room' && state.current.id === n.roomId) flashMessage(n.msgId);
      return;
    }
  }
}

function onMessage(msg) {
  const mine = msg.from.id === state.me.id;
  const view = msg.roomId != null ? { type: 'room', id: msg.roomId } : { type: 'dm', id: peerOf(msg) };
  const visible = state.current && keyOf(state.current) === keyOf(view);
  if (visible) {
    if (state.atLatest) {
      // 위로 올려 지난 대화를 읽는 중이면 끌어내리지 않고, 맨 아래로 단추에 새 메시지 수를 보여 준다
      const stay = msg.from.id !== state.me.id && fromBottom() > 150;
      appendMessage(msg);
      if (stay) { state.newBelow++; showBottomButton(); } else scrollToBottom();
    }
    else { $('jumpBar').classList.add('news'); $('jumpText').textContent = '새 메시지가 왔습니다. 지난 대화를 보고 있습니다.'; }
  }
  if (DM_MODE || mine) return;
  if (view.type === 'dm') {
    const preview = msg.text || `[파일] ${msg.file?.name}`;
    // 1:1 창이 따로 열려 있으면 그 창이 받는다. 아니면 본 창에서 보고 있지 않을 때 알림 + 안 읽음 표시
    window.api.dmIncoming(view.id, msg.from.nick, preview.slice(0, 100), { shownInMain: visible }).then((r) => {
      if (!r.window && !visible) { bump(view); renderSidebar(); }
    });
  } else if (!visible) { bump(view); renderSidebar(); }
}
const bump = (view) => state.unread.set(keyOf(view), (state.unread.get(keyOf(view)) || 0) + 1);

// ---------------- 옆 목록 ----------------
const noticeText = (n) => (n.kind === 'mention' ? n.text : n.roomName ? '방에서 찾고 있어요.' : '1:1 대화에서 찾고 있어요.');

// 알림을 누르면 해당 방(또는 1:1 창)으로 이동하고 그 알림은 내역에서 지운다
async function gotoNotice(n) {
  state.notices = state.notices.filter((x) => x.id !== n.id);
  request('notice.clear', { noticeId: n.id }).catch(() => {});
  renderSidebar();
  if (n.roomId == null) return openDm(n.from, { inMain: true });
  if (!state.rooms.has(n.roomId)) return window.api.notify('이동할 수 없습니다', '이미 나간 방의 알림입니다.');
  await openView({ type: 'room', id: n.roomId });
  if (n.msgId) flashMessage(n.msgId);
}

function clearNotices() {
  state.notices = [];
  request('notice.clear').catch(() => {});
  renderSidebar();
}

function renderSidebar() {
  window.api.setBadge(state.notices.length); // 확인하지 않은 호출이 있으면 트레이·작업 표시줄 아이콘에 빨간 점
  $('meAvatar').replaceChildren(avatar(state.me, 32));
  $('noticeCount').hidden = $('btnNoticeClear').hidden = !state.notices.length;
  $('noticeCount').textContent = String(state.notices.length);
  $('noticeList').replaceChildren(...(state.notices.length ? state.notices.map((n) => el('li', { className: 'notice', title: '눌러서 이동', tabIndex: 0, role: 'button', onclick: () => gotoNotice(n) },
    el('span', { className: 'nIcon' }, icon('bell')),
    el('div', { className: 'nBody' },
      el('div', { className: 'who' }, `${n.from.nick}${n.roomName ? ` · ${n.roomName}` : ''}`),
      el('div', { className: 'what' }, noticeText(n)),
      el('div', { className: 'when' }, fmtTime(n.ts))))) : [el('li', { className: 'none' }, '새 알림이 없습니다.')]));

  $('invites').replaceChildren(...state.invites.map((inv) => el('div', { className: 'invite' },
    el('div', {}, `${inv.from} 님이 '${inv.roomName}' 방에 초대했습니다.`),
    el('div', { className: 'row' },
      el('button', { className: 'primary', onclick: () => answerInvite(inv, true) }, '들어가기'),
      el('button', { onclick: () => answerInvite(inv, false) }, '거절')))));

  $('roomList').replaceChildren(...[...state.rooms.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map((r) => {
    const n = state.unread.get(`room:${r.id}`);
    const active = state.current?.type === 'room' && state.current.id === r.id;
    return el('li', { className: `${active ? 'active' : ''} ${n ? 'unread' : ''}`, title: r.isPublic ? '공개 방' : '비공개 방', tabIndex: 0, role: 'button', ariaCurrent: active ? 'true' : null, ariaLabel: `${r.name}${n ? `, 안 읽은 메시지 ${n}개` : ''}`, onclick: () => openView({ type: 'room', id: r.id }) },
      icon(r.isPublic ? 'hash' : 'lock'), el('span', { className: 'name' }, r.name), n ? el('span', { className: 'badge' }, String(n)) : null);
  }));

  const others = [...state.users.values()].filter((u) => u.id !== state.me.id)
    .sort((a, b) => (b.online - a.online) || a.nick.localeCompare(b.nick, 'ko'));
  $('userList').replaceChildren(...others.map((u) => {
    const n = state.unread.get(`dm:${u.id}`);
    const active = state.current?.type === 'dm' && state.current.id === u.id;
    return el('li', { className: `${u.online ? 'online' : ''} ${n ? 'unread' : ''} ${active ? 'active' : ''}`, title: '1:1 대화', tabIndex: 0, role: 'button', ariaCurrent: active ? 'true' : null, ariaLabel: `${u.nick} 님과 1:1 대화, ${u.online ? '접속 중' : '자리 비움'}${n ? `, 안 읽은 메시지 ${n}개` : ''}`, onclick: () => openDm(u) },
      avatar(u, 28), el('span', { className: 'name' }, u.nick), n ? el('span', { className: 'badge' }, String(n)) : null, el('span', { className: `dot ${u.online ? 'on' : ''}`, title: u.online ? '접속 중' : '자리 비움' }));
  }));
}

// 1:1 대화 열기: 기본은 본 창 안에서. 설정에서 '새 창으로 열기'를 켰거나 이미 따로 열린 창이 있으면 그 창으로
async function openDm(u, { inMain = false } = {}) {
  state.unread.delete(`dm:${u.id}`);
  const nick = u.nick || state.users.get(u.id)?.nick || '';
  if (DM_MODE) return;
  if (!inMain && (state.prefs.dmPopup || await window.api.dmWindowOpen(u.id))) { renderSidebar(); return window.api.openDm(u.id, nick); }
  await openView({ type: 'dm', id: u.id, nick });
}

// 본 창의 1:1 대화를 닫고 원래 보던 방으로
async function closeDmView() {
  const back = state.lastRoom && state.rooms.has(state.lastRoom.id) ? state.lastRoom : state.rooms.size ? { type: 'room', id: [...state.rooms.keys()][0] } : null;
  if (back) await openView(back); else showNoRoom();
}

async function answerInvite(inv, accept) {
  try {
    const r = await request(accept ? 'invite.accept' : 'invite.decline', { inviteId: inv.id });
    if (accept) { state.rooms.set(r.room.id, r.room); openView({ type: 'room', id: r.room.id }); }
  } catch (e) { window.api.notify('초대 처리 실패', e.message); }
  state.invites = state.invites.filter((i) => i.id !== inv.id);
  renderSidebar();
}

function renderMembers() {
  const room = state.current?.type === 'room' ? state.rooms.get(state.current.id) : null;
  $('members').hidden = !room || !$('searchPanel').hidden; // 검색 중에는 검색 결과가 그 자리를 쓴다
  if (!room) return;
  $('chatSub').textContent = `구성원 ${room.members.length}명`;
  const row = (m) => el('li', { className: `member ${m.online ? 'online' : ''}` },
    avatar(m, 30),
    el('span', { className: 'name' }, m.nick, m.id === room.ownerId ? el('small', {}, ' 방장') : null),
    m.id !== state.me.id ? el('button', { className: 'ghost iconBtn', title: '호출', ariaLabel: `${m.nick} 호출`, onclick: () => callUser(m, room) }, icon('bell', 16)) : null,
    m.id !== state.me.id ? el('button', { className: 'ghost iconBtn', title: '1:1 대화', ariaLabel: `${m.nick} 님과 1:1 대화`, onclick: () => openDm(m) }, icon('chat', 16)) : null);
  const on = room.members.filter((m) => m.online), off = room.members.filter((m) => !m.online);
  $('memberList').replaceChildren(
    ...(on.length ? [el('li', { className: 'group' }, `접속 중 — ${on.length}`), ...on.map(row)] : []),
    ...(off.length ? [el('li', { className: 'group' }, `자리 비움 — ${off.length}`), ...off.map(row)] : []));
}

async function callUser(m, room) {
  try {
    const { online } = await request('call', { userId: m.id, roomId: room.id });
    window.api.notify(`${m.nick} 님을 호출했습니다`, online ? '상대 화면에 알림이 떴습니다.' : '지금은 접속 중이 아닙니다. 다음에 접속하면 알림 내역에 나타납니다.');
  } catch (e) { window.api.notify('호출 실패', e.message); }
}

// ---------------- 대화 화면 ----------------
function showNoRoom() {
  state.current = null;
  $('chatTitle').textContent = '방을 선택하세요';
  $('chatSub').textContent = '';
  $('chatIcon').replaceChildren();
  $('btnInvite').hidden = $('btnLeave').hidden = $('composer').hidden = $('btnSearch').hidden = true;
  $('btnPopout').hidden = $('btnPopin').hidden = $('btnCloseDm').hidden = $('jumpBar').hidden = true;
  $('members').hidden = true;
  closeSearch();
  $('messages').replaceChildren(el('p', { className: 'empty' }, "참여 중인 방이 없습니다. 왼쪽의 '＋'로 방을 만들거나 '찾기'로 공개 방에 들어가 보세요."));
}

// around: 그 메시지 앞뒤를 불러와 보여 준다(검색 결과로 이동)
async function openView(view, { around = null } = {}) {
  const same = state.current && keyOf(state.current) === keyOf(view);
  state.current = view;
  if (view.type === 'room') state.lastRoom = view;
  if (!same) closeViewer();
  const unreadCount = same ? 0 : state.unread.get(keyOf(view)) || 0; // '여기부터 새 메시지' 줄을 넣을 자리
  state.unread.delete(keyOf(view));
  state.fileBoxes.clear();
  state.fileMsgs.clear();
  if (!same) { setReply(null); clearPasted(); } // 다른 방으로 잘못 보내지 않도록 비운다
  const isRoom = view.type === 'room';
  $('chatTitle').textContent = isRoom ? state.rooms.get(view.id)?.name ?? '' : `${view.nick} 님과 1:1 대화`;
  $('chatSub').textContent = '';
  $('chatIcon').replaceChildren(icon(isRoom ? (state.rooms.get(view.id)?.isPublic ? 'hash' : 'lock') : 'user'));
  if (DM_MODE) document.title = `${view.nick} — 1:1 대화`;
  $('btnInvite').hidden = $('btnLeave').hidden = !isRoom;
  $('btnPopout').hidden = $('btnCloseDm').hidden = isRoom || DM_MODE;
  $('btnPopin').hidden = !DM_MODE;
  $('btnSearch').hidden = false;
  $('composer').hidden = false;
  if (!DM_MODE) { renderSidebar(); renderMembers(); }
  if (!$('searchPanel').hidden) $('scopeHere').textContent = isRoom ? '이 방' : '이 1:1 대화';
  $('messages').replaceChildren();
  state.oldestId = state.newestId = null;
  state.atLatest = true;
  state.newBelow = 0;
  $('jumpBar').classList.remove('news');
  $('jumpText').textContent = '지난 대화를 보고 있습니다.';
  if (around != null) await loadAround(around); else await loadHistory();
  $('jumpBar').hidden = state.atLatest;
  if (around == null) {
    const sep = unreadCount ? markNew(unreadCount) : null;
    if (sep && sep.offsetTop < $('messages').scrollHeight - $('messages').clientHeight) $('messages').scrollTop = sep.offsetTop - 12; // 새 메시지가 화면보다 많으면 첫 새 메시지부터
    else scrollToBottom();
  }
  Editor.focus();
}

const viewBody = (view) => (view.type === 'room' ? { roomId: view.id } : { peerId: view.id });

async function loadHistory() {
  const view = state.current;
  let res;
  try { res = await request('history', { ...viewBody(view), limit: PAGE, before: state.oldestId || undefined }); }
  catch { return; }
  if (state.current !== view) return;
  const box = $('messages');
  box.querySelector('.more')?.remove();
  const before = box.scrollHeight;
  box.prepend(...res.messages.map(buildMessage));
  if (res.messages.length) {
    state.oldestId = res.messages[0].id;
    if (state.newestId == null) state.newestId = res.messages[res.messages.length - 1].id;
  }
  if (res.messages.length === PAGE) {
    box.prepend(el('p', { className: 'empty more' }, el('button', { onclick: loadHistory }, '이전 대화 더 보기')));
  }
  fixDays();
  box.scrollTop += box.scrollHeight - before;
}

async function loadAround(msgId) {
  const view = state.current;
  let res;
  try { res = await request('history', { ...viewBody(view), limit: PAGE, around: msgId }); }
  catch { return; }
  if (state.current !== view) return;
  const box = $('messages');
  box.append(...res.messages.map(buildMessage));
  if (res.messages.length) { state.oldestId = res.messages[0].id; state.newestId = res.messages[res.messages.length - 1].id; }
  box.prepend(el('p', { className: 'empty more' }, el('button', { onclick: loadHistory }, '이전 대화 더 보기')));
  state.atLatest = res.latest;
  fixDays();
}

// 지난 대화를 보다가 아래로 내려가면 그다음 대화를 이어서 불러온다
async function loadNewer() {
  if (state.atLatest || state.loadingNewer || state.newestId == null) return;
  const view = state.current;
  state.loadingNewer = true;
  try {
    const res = await request('history', { ...viewBody(view), limit: PAGE, after: state.newestId });
    if (state.current !== view) return;
    $('messages').append(...res.messages.map(buildMessage));
    if (res.messages.length) state.newestId = res.messages[res.messages.length - 1].id;
    state.atLatest = res.latest;
    fixDays();
    if (state.atLatest) { $('jumpBar').hidden = true; $('jumpBar').classList.remove('news'); }
  } catch { /* 연결 끊김 등: 다음에 다시 */ } finally { state.loadingNewer = false; }
}

const fromBottom = () => { const b = $('messages'); return b.scrollHeight - b.scrollTop - b.clientHeight; };
// 맨 아래로 단추: 위로 올려 보는 동안에만. (검색 결과 등 중간 대화를 볼 때는 그 자리에 '최근 대화로' 줄이 있다)
function showBottomButton() {
  const far = fromBottom();
  if (far < 40) state.newBelow = 0;
  $('btnBottom').hidden = !state.current || !state.atLatest || far <= 150;
  $('btnBottom').classList.toggle('news', state.newBelow > 0);
  $('bottomText').textContent = state.newBelow ? `새 메시지 ${state.newBelow}개` : '';
}
const scrollToBottom = () => { $('messages').scrollTop = $('messages').scrollHeight; };
const appendMessage = (msg) => { $('messages').append(buildMessage(msg)); state.newestId = msg.id; fixDays(); };

// 날짜가 바뀌는 자리에 날짜 구분선을 다시 놓는다
function fixDays() {
  const box = $('messages');
  box.querySelectorAll('.day').forEach((n) => n.remove());
  let last = null, prev = null;
  for (const m of box.querySelectorAll('.msg')) {
    const d = new Date(Number(m.dataset.ts));
    const newDay = d.toDateString() !== last;
    if (newDay) {
      last = d.toDateString();
      m.before(el('div', { className: 'day', role: 'separator' }, el('span', {}, d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }))));
    }
    // 같은 사람이 5분 안에 이어 보낸 메시지는 이름·사진을 한 번만 보여 준다(답글은 따로)
    const afterSep = m.previousElementSibling?.classList.contains('newSep');
    const cont = !newDay && !afterSep && prev && prev.dataset.uid === m.dataset.uid && !m.dataset.reply && Number(m.dataset.ts) - Number(prev.dataset.ts) < 5 * 60 * 1000;
    m.classList.toggle('cont', !!cont);
    prev = m;
  }
  gatherAlbums();
}

// 한 번에 올린 사진들을 첫 메시지 자리에 모아 보여 준다(나머지 메시지는 숨김)
const ALBUM_SHOW = 10;
function gatherAlbums() {
  let head = null, before = null;
  const albums = new Map(); // 첫 메시지 -> 사진 상자들
  for (const m of $('messages').querySelectorAll('.msg')) {
    const joins = head && m.dataset.album && m.dataset.album === head.dataset.album && m.dataset.uid === head.dataset.uid && m.previousElementSibling === before;
    if (!joins) head = m.dataset.album ? m : null;
    m.classList.toggle('albumRest', !!joins);
    if (head) albums.set(head, [...(albums.get(head) || []), state.fileBoxes.get(Number(m.dataset.msg))]);
    before = m;
  }
  for (const [m, boxes] of albums) {
    const grid = m.querySelector('.album'), bar = m.querySelector('.albumBar'), many = boxes.length > 1;
    if (boxes.length !== grid.children.length || boxes.some((b, i) => b !== grid.children[i])) grid.replaceChildren(...boxes);
    grid.classList.toggle('many', many);
    boxes.forEach((b, i) => {
      b.classList.toggle('over', i >= ALBUM_SHOW);
      if (i === ALBUM_SHOW - 1 && boxes.length > ALBUM_SHOW) b.dataset.more = `+${boxes.length - ALBUM_SHOW}`; else delete b.dataset.more;
    });
    bar.hidden = !many;
    if (many && bar.dataset.count !== String(boxes.length)) {
      bar.dataset.count = boxes.length;
      bar.replaceChildren(el('span', {}, `사진 ${boxes.length}장`), el('button', { type: 'button', onclick: () => saveBoxes([...grid.children]) }, icon('again', 15), '모두 다운로드'), el('span', { className: 'previewLeft', hidden: true }));
      showPreviewLeft();
    }
  }
}

// 사진 저장: 이미 받아 둔 것은 바로 저장하고, 아직 못 받은 것은 받아서 저장한다
async function saveBoxes(boxes) {
  const have = boxes.filter((b) => b.photo), missing = boxes.filter((b) => !b.photo);
  let waiting = 0;
  for (const b of missing) {
    const id = [...state.fileBoxes].find(([, x]) => x === b)?.[0], msg = state.fileMsgs.get(id);
    if (!msg) continue;
    waiting++;
    if (state.fetching.has(id) || [...state.incoming.values()].some((t) => t.msg.id === id)) state.saveAfter.add(id);
    else download(msg, b, false); // 직접 누른 받기는 바로 다운로드 폴더로
  }
  await savePhotos(have.map((b) => b.photo.msg), waiting);
}
async function savePhotos(msgs, waiting = 0) {
  const r = msgs.length ? await window.api.savePhotos(msgs.map((m) => ({ fileId: m.file.fileId, name: m.file.name }))) : { saved: 0, already: 0, failed: 0 };
  const done = r.saved + r.already;
  // 저장한 사진은 이제 24시간 제한이 없다: 남은 시간 표시를 없앤다
  for (const p of view.list) if (r.saved && msgs.some((m) => m.id === p.msg.id)) p.expires = null;
  for (const m of msgs) { const b = state.fileBoxes.get(m.id); if (b?.photo?.expires) await renderFile(m, b, false); }
  showPreviewLeft();
  const parts = [];
  if (r.saved) parts.push(done === 1 ? `저장했습니다: ${r.name}` : `사진 ${r.saved}장을 저장했습니다`);
  if (r.already) parts.push(done === 1 ? '이미 저장한 사진입니다' : `${r.already}장은 이미 저장되어 있습니다`);
  if (r.failed) parts.push(`${r.failed}장은 저장하지 못했습니다`);
  if (waiting) parts.push(`${waiting}장은 받는 중입니다`);
  showSaved(parts.join(' · '), done > 0, r.failed > 0);
}
let savedTimer = null;
function showSaved(text, canOpen, bad) {
  if (!text) return;
  $('saveText').textContent = text;
  $('btnShowSaved').hidden = !canOpen;
  $('saveToast').classList.toggle('bad', !!bad);
  $('saveToast').hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { $('saveToast').hidden = true; }, 6000);
}

// 읽지 않은 메시지 앞에 '여기부터 새 메시지' 줄
function markNew(count) {
  const box = $('messages');
  box.querySelector('.newSep')?.remove();
  const others = [...box.querySelectorAll('.msg')].filter((m) => Number(m.dataset.uid) !== state.me.id);
  const first = others[others.length - count];
  if (!first) return null;
  const sep = el('div', { className: 'newSep', role: 'separator' }, el('span', {}, `여기부터 새 메시지 ${count}개`));
  first.before(sep);
  fixDays();
  return sep;
}

function flashMessage(id) {
  let node = document.querySelector(`[data-msg="${id}"]`);
  while (node?.classList.contains('albumRest')) node = node.previousElementSibling; // 묶음 사진은 묶음 자리로
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 1500);
}

// 글자를 화면 조각으로: 웹 주소는 누를 수 있는 링크로, @닉네임은 강조로. 사용자 입력은 항상 글자로만 넣는다(HTML로 해석하지 않음).
const URL_RE = /((?:https?:\/\/|www\.)[^\s<>"']+)/giu;
function textNodes(text) {
  const out = [];
  for (const part of text.split(URL_RE)) {
    if (!part) continue;
    if (/^(?:https?:\/\/|www\.)/i.test(part)) {
      const tail = /[.,!?;:)\]}'"]+$/.exec(part)?.[0] || ''; // 문장 끝의 마침표·괄호는 주소에서 뺀다
      const shown = tail ? part.slice(0, -tail.length) : part;
      const href = /^www\./i.test(shown) ? `https://${shown}` : shown;
      if (shown.length > 4 && /\.[a-z0-9-]{2,}|localhost|\d+\.\d+/i.test(shown)) {
        out.push(el('a', { href, title: `${href} — 기본 브라우저로 엽니다`, onclick: (e) => { e.preventDefault(); window.api.openUrl(href); } }, shown));
        if (tail) out.push(tail);
        continue;
      }
    }
    out.push(...part.split(/(@[^\s@]{2,20})/gu).map((p) => (p.startsWith('@') && p.length > 2 ? el('span', { className: 'mention' }, p) : p)));
  }
  return out;
}

function buildMessage(msg) {
  const mine = msg.from.id === state.me.id;
  const called = !mine && (msg.text || '').toLowerCase().split(/[\s]+/).some((w) => w.startsWith(`@${state.me.nick.toLowerCase()}`));
  const node = el('div', { className: `msg ${mine ? 'mine' : ''} ${called ? 'called' : ''}` });
  node.dataset.msg = msg.id;
  node.dataset.ts = msg.ts;
  node.dataset.uid = msg.from.id;
  node.dataset.clock = new Date(msg.ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // 이어 보낸 메시지 옆 짧은 시각
  if (msg.replyTo) node.dataset.reply = '1';
  const body = el('div', { className: 'body' });
  // 이름 색: 차례로 가입한 사람끼리 비슷한 색이 되지 않게 3칸씩 건너뛴다
  body.append(el('div', { className: 'head' }, el('span', { className: `nick n${(msg.from.id * 3) % 8}` }, msg.from.nick), el('span', { className: 'time', title: fmtTime(msg.ts) }, fmtClock(msg.ts))));
  if (msg.replyTo) {
    body.append(el('div', { className: 'quote', title: '원문으로 이동', onclick: () => flashMessage(msg.replyTo.id) }, icon('reply', 14), el('span', { className: 'qt' }, el('b', {}, msg.replyTo.nick), ` ${msg.replyTo.text}`)));
  }
  if (msg.rich) body.append(Editor.renderRich(msg.rich, textNodes));
  else if (msg.text) body.append(el('div', { className: 'text' }, ...textNodes(msg.text)));
  if (msg.file) {
    const box = el('div', { className: 'file' });
    state.fileBoxes.set(msg.id, box);
    state.fileMsgs.set(msg.id, msg);
    if (msg.file.group) { node.dataset.album = msg.file.group; body.append(el('div', { className: 'album' }, box), el('div', { className: 'albumBar', hidden: true })); }
    else body.append(box);
    renderFile(msg, box, true);
  }
  const single = msg.file && isPhotoFile(msg.file) && !msg.file.group; // 사진 한 장이면 그림을 복사
  const copyBtn = plainText(msg) || single ? el('button', { className: 'copyBtn', title: single && !plainText(msg) ? '사진 복사' : '메시지 복사', onclick: async () => {
    if (plainText(msg)) await window.api.copyText(plainText(msg));
    else return copyPhoto(msg);
    copyBtn.textContent = '복사됨';
    setTimeout(() => { copyBtn.textContent = '복사'; }, 1200);
  } }, '복사') : null;
  node.append(avatar(msg.from), body, el('div', { className: 'msgActs' }, copyBtn || '', el('button', { className: 'replyBtn', onclick: () => setReply(msg) }, '답글')));
  return node;
}

function setReply(msg) {
  state.replyTo = msg;
  $('replyBar').hidden = !msg;
  if (msg) {
    $('replyText').textContent = `↪ ${msg.from.nick} 님에게 답글: ${(msg.text || `[파일] ${msg.file?.name}`).slice(0, 80)}`;
    Editor.focus();
  }
}

async function sendText() {
  if (state.pasted.length) await sendPasted(); // 미리보기 중인 이미지가 있으면 함께 보낸다
  const content = Editor.getContent(); // { text } 또는 { rich }
  if (!content || !state.current) return;
  if (!connected()) return setSendHint('서버와 연결이 끊겨 지금은 보낼 수 없습니다. 쓴 내용은 그대로 남아 있고, 다시 연결되면 보낼 수 있습니다.');
  try {
    await sendMessage(content);
    Editor.clear();
    Editor.focus();
    setSendHint('');
  } catch (e) {
    if (e.kind === 'conn') setSendHint('보내는 중에 서버와 연결이 끊겼습니다. 쓴 내용은 그대로 남아 있습니다.');
    else window.api.notify('전송 실패', e.message);
  }
}

async function sendMessage(body) {
  const view = state.current;
  const target = view.type === 'room' ? { roomId: view.id } : { toUserId: view.id };
  const { msg } = await request('msg.send', { ...target, ...body, replyTo: state.replyTo?.id });
  setReply(null);
  if (msg?.file) uploadStored(msg); // 작은 파일은 서버에도 맡겨 둔다(기다리지 않음)
  return msg;
}

// 사진을 두 장 이상 한꺼번에 올리면 같은 묶음 번호를 붙여 대화창에서 한 덩어리로 보이게 한다
const isPhotoFile = (f) => f?.mime?.startsWith('image/');
function groupPhotos(files) {
  const photos = files.filter(isPhotoFile), rest = files.filter((f) => f && !isPhotoFile(f));
  if (photos.length < 2) return files.filter(Boolean);
  const group = crypto.randomUUID();
  return [...photos.map((f) => ({ ...f, group })), ...rest];
}

async function sendFiles(files) {
  for (const file of groupPhotos(files)) {
    try { await sendMessage({ file }); }
    catch (e) { window.api.notify('파일 전송 실패', e.message); }
  }
}

// ---------------- 붙여넣은 이미지: 입력란 위 미리보기 → 전송 / 취소 ----------------
function addPasted(files) {
  for (const file of files) state.pasted.push({ file, url: URL.createObjectURL(file) });
  renderPasted();
  Editor.focus();
}

// 메시지의 글자만(서식은 빼고 코드는 줄바꿈까지 그대로)
function plainText(msg) {
  if (!msg.rich) return msg.text || '';
  let out = '';
  for (const n of msg.rich) {
    if (n.t === 'code') out += `${out && !out.endsWith('\n') ? '\n' : ''}${n.text}\n`;
    else out += n.s;
  }
  return out.replace(/\n$/, '');
}

// 화면 캡처: 끌어서 고른 자리를 붙여넣은 이미지처럼 입력란 위에 올린다
async function captureToPaste() {
  if (!state.current) return;
  const r = await window.api.captureStart(state.prefs.capHide);
  if (r.ok) addPasted([new File([r.png], '캡처.png', { type: 'image/png' })]);
  else if (r.message) showSaved(r.message, false, true);
}

function removePasted(item) {
  URL.revokeObjectURL(item.url);
  state.pasted = state.pasted.filter((p) => p !== item);
  renderPasted();
}

function clearPasted() {
  for (const p of state.pasted) URL.revokeObjectURL(p.url);
  state.pasted = [];
  renderPasted();
}

function renderPasted() {
  $('pasteBar').hidden = !state.pasted.length;
  $('pasteLabel').textContent = `이미지 ${state.pasted.length}장을 보낼까요?`;
  $('pasteThumbs').replaceChildren(...state.pasted.map((p) => el('div', { className: 'thumb' },
    el('img', { src: p.url, alt: '붙여넣은 이미지 미리보기' }),
    el('button', { type: 'button', title: '이 이미지 빼기', ariaLabel: '이 이미지 빼기', onclick: () => removePasted(p) }, '✕'))));
}

async function sendPasted() {
  const items = state.pasted;
  state.pasted = []; // 두 번 눌러도 한 번만 보낸다
  renderPasted();
  const metas = [];
  for (const { file, url } of items) {
    try {
      // 탐색기에서 복사한 파일은 그 파일을 그대로, 캡처 화면처럼 파일이 없는 이미지는 이 PC에 저장한 뒤 보낸다
      const meta = window.api.pathOf(file) ? await window.api.registerDropped(file) : await window.api.savePasted(new Uint8Array(await file.arrayBuffer()), file.type);
      if (!meta) throw new Error('이미지를 저장하지 못했습니다. (지원 형식: PNG, JPG, GIF, WEBP, BMP · 50MB 이하)');
      metas.push(meta);
    } catch (e) { window.api.notify('이미지 전송 실패', e.message); }
    URL.revokeObjectURL(url);
  }
  await sendFiles(metas);
  Editor.focus();
}

// ---------------- 화면 설정: 글자 크기·글꼴·대화창 배경·1:1 창 ----------------
// 이 PC에 저장(localStorage)되고, 열려 있는 1:1 창에도 바로 적용된다
const PREF_DEFAULTS = { fontSize: 15, font: '', bg: 'default', bgColor: '#e3f1fb', bgImage: '', bgDim: 40, dmPopup: false, toastSec: 10, capHide: true, keys: {} };
const BG_PRESETS = [
  { id: 'default', label: '기본' }, { id: 'paper', label: '종이', color: '#f5efe3' }, { id: 'sky', label: '하늘', color: '#e1f0fb' },
  { id: 'mint', label: '민트', color: '#def3ea' }, { id: 'peach', label: '살구', color: '#fbe7dd' }, { id: 'lavender', label: '보라', color: '#ebe6f8' },
  { id: 'night', label: '밤하늘', color: '#1d2a3f' }, { id: 'forest', label: '숲', color: '#1d3129' }, { id: 'ink', label: '먹색', color: '#18191c' },
];
const COMMON_FONTS = ['맑은 고딕', '나눔고딕', '나눔바른고딕', '나눔스퀘어', '나눔명조', '굴림', '돋움', '바탕', '궁서', 'Pretendard', 'Noto Sans KR', 'Apple SD Gothic Neo', 'D2Coding', 'Segoe UI', 'Arial', 'Georgia', 'Consolas'];
function loadPrefs() {
  try { return { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem('sb.prefs') || '{}') }; } catch { return { ...PREF_DEFAULTS }; }
}
// ---------------- 단축키: 다른 프로그램과 겹치면 바꾸거나 끌 수 있다 ----------------
// 저장 모양은 'Ctrl+Shift+KeyS'. 글자가 아니라 자판 위치(code)로 봐서 한글 입력 상태에서도 된다.
const SHORTCUTS = {
  capture: { label: '화면 캡처', combo: 'Ctrl+Shift+KeyS', button: 'btnCapture' },
  search: { label: '대화 검색', combo: 'Ctrl+KeyF', button: 'btnSearch' },
  help: { label: '도움말', combo: 'F1', button: 'btnHelp' },
};
const shortcut = (id) => ({ on: true, combo: SHORTCUTS[id].combo, ...state.prefs.keys?.[id] });
const KEY_SIGNS = { Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backquote: '`', Minus: '-', Equal: '=', Backslash: '\\', Space: 'Space' };
const IS_MAC = /mac/i.test(navigator.platform);
// 글을 쓰거나 프로그램을 닫을 때 쓰는 키는 빼앗지 않는다
const KEYS_TAKEN = ['Ctrl+KeyA', 'Ctrl+KeyC', 'Ctrl+KeyV', 'Ctrl+KeyX', 'Ctrl+KeyZ', 'Ctrl+KeyY', 'Ctrl+Shift+KeyZ', 'Ctrl+Shift+KeyV', 'Ctrl+KeyB', 'Ctrl+KeyI', 'Ctrl+KeyU', 'Alt+F4', 'Ctrl+KeyW', 'Ctrl+KeyQ'];
function comboOf(e) {
  return [(e.ctrlKey || (IS_MAC && e.metaKey)) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code].filter(Boolean).join('+');
}
const keyParts = (combo) => combo.split('+').map((k) => KEY_SIGNS[k] || k.replace(/^(Key|Digit)/, ''));
const keyText = (combo) => keyParts(combo).join('+');
// 쓸 수 없는 조합이면 이유
function comboProblem(e, id) {
  const combo = comboOf(e), fn = /^F([1-9]|1[0-2])$/.test(e.code);
  if (e.metaKey && !IS_MAC) return '윈도우 키는 쓸 수 없습니다.';
  if (!fn && !/^(Key[A-Z]|Digit\d)$/.test(e.code) && !KEY_SIGNS[e.code]) return '글자·숫자·기호 키나 F1~F12를 써 주세요.';
  if (!fn && !e.ctrlKey && !e.altKey && !(IS_MAC && e.metaKey)) return 'Ctrl이나 Alt와 함께 눌러 주세요. (F1~F12는 하나만 눌러도 됩니다)';
  if (KEYS_TAKEN.includes(combo)) return `${keyText(combo)}는 글쓰기나 창 닫기에 쓰는 키라 바꿀 수 없습니다.`;
  const other = Object.keys(SHORTCUTS).find((k) => k !== id && shortcut(k).on && shortcut(k).combo === combo);
  return other ? `${keyText(combo)}는 '${SHORTCUTS[other].label}'에서 이미 쓰고 있습니다.` : null;
}
function setShortcut(id, change) {
  state.prefs.keys = { ...state.prefs.keys, [id]: { ...shortcut(id), ...change } };
  savePrefs();
  renderKeys();
}
let recording = null; // 새 단축키를 누르기를 기다리는 항목
function keyNote(text = '', bad = false) { $('pKeysNote').textContent = text; $('pKeysNote').classList.toggle('bad', bad); }
function renderKeys() {
  $('pKeys').replaceChildren(...Object.entries(SHORTCUTS).map(([id, s]) => {
    const now = shortcut(id), rec = recording === id;
    return el('div', { className: 'keyRow' },
      el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: now.on, onchange: (e) => {
        const same = e.target.checked && Object.keys(SHORTCUTS).find((k) => k !== id && shortcut(k).on && shortcut(k).combo === now.combo);
        recording = null;
        if (same) { keyNote(`${keyText(now.combo)}는 '${SHORTCUTS[same].label}'에서 쓰고 있습니다. 먼저 다른 키로 바꿔 주세요.`, true); return renderKeys(); }
        keyNote();
        setShortcut(id, { on: e.target.checked });
      } }), ` ${s.label}`),
      el('button', { type: 'button', className: `keyBtn ${rec ? 'rec' : ''}`, disabled: !now.on, ariaLabel: `${s.label} 단축키 바꾸기, 지금 ${keyText(now.combo)}`, title: '눌러서 바꾸기', onclick: () => {
        recording = rec ? null : id;
        keyNote(rec ? '' : '새로 쓸 키를 누르세요. 그만두려면 Esc');
        renderKeys();
      } }, rec ? '키를 누르세요…' : keyText(now.combo)),
      el('button', { type: 'button', className: 'ghost', title: `기본값(${keyText(s.combo)})으로`, ariaLabel: `${s.label} 단축키 기본값으로`, disabled: now.combo === s.combo && now.on, onclick: () => {
        recording = null;
        const same = Object.keys(SHORTCUTS).find((k) => k !== id && shortcut(k).on && shortcut(k).combo === s.combo);
        if (same) { keyNote(`${keyText(s.combo)}는 지금 '${SHORTCUTS[same].label}'에서 쓰고 있습니다.`, true); return renderKeys(); }
        keyNote();
        setShortcut(id, { on: true, combo: s.combo });
      } }, '기본값'));
  }));
}
// 버튼 설명과 도움말에 지금 단축키를 보여 준다
function showKeyLabels() {
  for (const [id, s] of Object.entries(SHORTCUTS)) {
    const now = shortcut(id);
    $(s.button).title = now.on ? `${s.label} (${keyText(now.combo)})` : s.label;
    for (const n of document.querySelectorAll(`[data-key="${id}"]`)) {
      if (now.on) n.replaceChildren(...keyParts(now.combo).flatMap((k, i) => [...(i ? ['+'] : []), el('kbd', {}, k)]));
      else n.textContent = '꺼짐';
    }
  }
}
function initShortcuts() {
  // 새 단축키를 누르기를 기다리는 동안에는 다른 곳보다 먼저 받는다
  window.addEventListener('keydown', (e) => {
    if (!recording) return;
    if (e.key === 'Tab') { recording = null; keyNote(); return renderKeys(); }
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape') { recording = null; keyNote(); return renderKeys(); }
    if (/^(Control|Shift|Alt|Meta|OS|HangulMode|HanjaMode|Lang\d)/.test(e.key) || /^(Control|Shift|Alt|Meta)/.test(e.code)) return; // 아직 조합을 누르는 중
    const id = recording, why = comboProblem(e, id);
    if (why) return keyNote(why, true);
    recording = null;
    keyNote(`${SHORTCUTS[id].label}: ${keyText(comboOf(e))}로 바꿨습니다.`);
    setShortcut(id, { combo: comboOf(e) });
  }, true);
  const free = () => !$('app').hidden && ['modal', 'prefs', 'help'].every((x) => $(x).hidden);
  const run = {
    capture: () => free() && state.current && captureToPaste(),
    search: () => free() && state.current && openSearch(),
    help: () => openHelp(),
  };
  document.addEventListener('keydown', (e) => {
    if (e.metaKey && !IS_MAC) return;
    const combo = comboOf(e), id = Object.keys(SHORTCUTS).find((k) => shortcut(k).on && shortcut(k).combo === combo);
    if (!id) return;
    e.preventDefault();
    if (!e.repeat) run[id]();
  });
}

function savePrefs() { localStorage.setItem('sb.prefs', JSON.stringify(state.prefs)); applyPrefs(); }

// 색이 밝은지(글자를 어둡게 써야 하는지)
function isLight(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35;
}
const cssUrl = (u) => `url("${String(u).replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;

function applyPrefs() {
  const p = state.prefs;
  if (!DM_MODE) window.api.setToastTime(p.toastSec);
  showKeyLabels();
  const root = document.documentElement.style;
  root.setProperty('--chat-font', `${Math.min(26, Math.max(11, Number(p.fontSize) || 14))}px`);
  if (p.font) root.setProperty('--chat-family', `"${String(p.font).replace(/["\\]/g, '')}", "Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", system-ui, sans-serif`);
  else root.removeProperty('--chat-family');
  for (const box of [$('messages'), $('pPreview')]) {
    box.classList.remove('pal-light', 'pal-dark', 'hasBg');
    box.style.backgroundColor = box.style.backgroundImage = '';
    if (p.bg === 'image' && p.bgImage) {
      const chat = getComputedStyle(document.documentElement).getPropertyValue('--chat').trim() || '#272a31';
      const a = Math.min(90, Math.max(0, Number(p.bgDim) || 0)) / 100;
      const veil = `color-mix(in srgb, ${chat} ${Math.round(a * 100)}%, transparent)`;
      box.style.backgroundImage = `linear-gradient(${veil}, ${veil}), ${cssUrl(p.bgImage)}`;
      box.classList.add('hasBg');
    } else if (p.bg !== 'default') {
      const color = p.bg === 'custom' ? p.bgColor : BG_PRESETS.find((b) => b.id === p.bg)?.color;
      if (color) { box.style.backgroundColor = color; box.classList.add('hasBg', isLight(color) ? 'pal-light' : 'pal-dark'); }
    }
  }
}

async function fillFontList() {
  const sel = $('pFont');
  if (sel.dataset.filled) return;
  sel.dataset.filled = '1';
  let fonts = [];
  try { fonts = [...new Set((await window.queryLocalFonts()).map((f) => f.family))]; } catch { /* 글꼴 목록을 못 읽으면 흔한 글꼴만 보여 준다 */ }
  $('pFontNote').textContent = fonts.length ? `이 PC에 설치된 글꼴 ${fonts.length}개에서 고를 수 있습니다.` : '이 PC에 없는 글꼴을 고르면 기본 글꼴로 보입니다.';
  const list = fonts.length ? fonts.sort((a, b) => (/[가-힣]/.test(b) - /[가-힣]/.test(a)) || a.localeCompare(b, 'ko')) : COMMON_FONTS;
  sel.replaceChildren(el('option', { value: '' }, '기본 (맑은 고딕)'), ...list.map((f) => { const o = el('option', { value: f }, f); o.style.fontFamily = `"${f}"`; return o; }), el('option', { value: '__custom' }, '직접 입력…'));
}

function renderPrefs() {
  const p = state.prefs;
  $('pFontSize').value = p.fontSize;
  $('pFontSizeVal').textContent = `${p.fontSize}px${p.fontSize === PREF_DEFAULTS.fontSize ? ' (기본)' : ''}`;
  const known = [...$('pFont').options].some((o) => o.value === p.font);
  $('pFont').value = known ? p.font : '__custom';
  $('pFontCustomRow').hidden = known;
  if (!known) $('pFontCustom').value = p.font;
  $('pBgColor').value = /^#[0-9a-f]{6}$/i.test(p.bgColor) ? p.bgColor : PREF_DEFAULTS.bgColor;
  $('pBgDimRow').hidden = p.bg !== 'image';
  $('pBgDim').value = p.bgDim;
  $('pBgDimVal').textContent = `${p.bgDim}%`;
  $('pDmPopup').checked = !!p.dmPopup;
  $('pToast').value = String(p.toastSec);
  $('pCapHide').checked = !!p.capHide;
  renderKeys();
  $('pBgSwatches').replaceChildren(...BG_PRESETS.map((b) => {
    const btn = el('button', { type: 'button', className: p.bg === b.id ? 'on' : '', title: `배경: ${b.label}`, onclick: () => { state.prefs.bg = b.id; savePrefs(); renderPrefs(); } }, b.label);
    btn.style.background = b.color || 'var(--chat)';
    btn.style.color = b.color ? (isLight(b.color) ? '#1d2126' : '#e7e9ec') : 'var(--text)';
    return btn;
  }));
}

async function openPrefs() {
  await fillFontList();
  $('pTheme').value = await window.api.getTheme();
  renderPrefs();
  $('prefs').hidden = false;
  $('pFontSize').focus();
}
const closePrefs = () => { recording = null; keyNote(); $('prefs').hidden = true; Editor.focus(); };

function wirePrefs() {
  $('pFontSize').oninput = () => { state.prefs.fontSize = Number($('pFontSize').value); savePrefs(); renderPrefs(); };
  $('pFont').onchange = () => {
    if ($('pFont').value === '__custom') { $('pFontCustomRow').hidden = false; $('pFontCustom').focus(); return; }
    state.prefs.font = $('pFont').value; savePrefs(); renderPrefs();
  };
  $('pFontCustom').oninput = () => { state.prefs.font = $('pFontCustom').value.trim(); savePrefs(); };
  $('pBgColor').oninput = () => { state.prefs.bg = 'custom'; state.prefs.bgColor = $('pBgColor').value; savePrefs(); renderPrefs(); };
  $('pBgImage').onclick = async () => {
    const url = await window.api.pickBackground();
    if (!url) return;
    Object.assign(state.prefs, { bg: 'image', bgImage: url });
    savePrefs(); renderPrefs();
  };
  $('pBgDim').oninput = () => { state.prefs.bgDim = Number($('pBgDim').value); savePrefs(); renderPrefs(); };
  $('pDmPopup').onchange = () => { state.prefs.dmPopup = $('pDmPopup').checked; savePrefs(); };
  $('pPassword').onclick = () => { closePrefs(); changePassword(); };
  $('pCapHide').onchange = () => { state.prefs.capHide = $('pCapHide').checked; savePrefs(); };
  $('pToast').onchange = () => { state.prefs.toastSec = Number($('pToast').value); savePrefs(); };
  $('pToastTry').onclick = () => window.api.sampleToast();
  $('pReset').onclick = () => { recording = null; keyNote(); state.prefs = { ...PREF_DEFAULTS }; savePrefs(); renderPrefs(); };
  $('prefsForm').onsubmit = (e) => { e.preventDefault(); closePrefs(); };
  $('prefs').onclick = (e) => { if (e.target === $('prefs')) closePrefs(); };
  // 다른 창(1:1 창)에서 바꾼 설정도 바로 따라간다
  window.addEventListener('storage', (e) => { if (e.key === 'sb.prefs') { state.prefs = loadPrefs(); applyPrefs(); } });
  // 화면 밝기가 바뀌면 사진 배경의 덧칠 색도 바뀐다
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyPrefs);
}

// ---------------- 도움말 ----------------
function openHelp(section) {
  const nav = $('helpNav');
  if (!nav.childElementCount) {
    for (const sec of document.querySelectorAll('#helpText section')) {
      nav.append(el('button', { type: 'button', onclick: () => showHelpSection(sec.id) }, sec.querySelector('h4').textContent));
    }
    $('helpText').addEventListener('scroll', () => {
      const top = $('helpText').getBoundingClientRect().top;
      const cur = [...document.querySelectorAll('#helpText section')].findLast((x) => x.getBoundingClientRect().top - top < 60) || document.querySelector('#helpText section');
      markHelpNav(cur.id);
    });
  }
  $('help').hidden = false;
  showHelpSection(section || 'h-start');
  $('btnHelpClose').focus();
}
function markHelpNav(id) {
  const secs = [...document.querySelectorAll('#helpText section')];
  [...$('helpNav').children].forEach((b, i) => b.classList.toggle('on', secs[i].id === id));
}
function showHelpSection(id) {
  const sec = document.getElementById(id);
  if (!sec) return;
  $('helpText').scrollTop = sec.offsetTop - $('helpText').offsetTop;
  markHelpNav(id);
}
const closeHelp = () => { $('help').hidden = true; };

// ---------------- 대화 검색 ----------------
function openSearch() {
  if (!state.current || $('app').hidden) return;
  $('searchPanel').hidden = false;
  $('members').hidden = true;
  $('scopeHere').textContent = state.current.type === 'room' ? '이 방' : '이 1:1 대화';
  if (DM_MODE) document.querySelector('#searchForm input[value="all"]').closest('label').hidden = true; // 1:1 창은 그 대화 안에서만
  $('searchInput').focus();
  $('searchInput').select();
  if ($('searchInput').value.trim()) runSearch();
}

function closeSearch() {
  if ($('searchPanel').hidden) return;
  $('searchPanel').hidden = true;
  if (!DM_MODE && state.current) renderMembers();
}

let searchTimer = null, searchSeq = 0;
function scheduleSearch() { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); }

async function runSearch() {
  const q = $('searchInput').value.trim();
  const seq = ++searchSeq;
  if (!q) { $('searchResults').replaceChildren(); $('searchInfo').textContent = ''; return; }
  const all = document.querySelector('#searchForm input[name="scope"]:checked').value === 'all';
  const body = all ? {} : viewBody(state.current);
  $('searchInfo').textContent = '찾는 중…';
  let res;
  try { res = await request('msg.search', { ...body, q }); }
  catch (e) { if (seq === searchSeq) $('searchInfo').textContent = e.kind === 'conn' ? '서버와 연결되어 있지 않아 찾을 수 없습니다.' : e.message; return; }
  if (seq !== searchSeq) return;
  const words = q.split(/\s+/).filter(Boolean);
  $('searchInfo').textContent = res.results.length ? `${res.results.length}건${res.more ? ' (최근 100건까지만 표시)' : ''} · 누르면 그 메시지로 이동합니다` : '찾는 말이 들어 있는 메시지가 없습니다.';
  $('searchResults').replaceChildren(...res.results.map((r) => {
    const where = r.roomId != null ? `# ${r.roomName ?? '방'}` : `1:1 · ${r.peer?.nick ?? ''}`;
    const item = el('li', { tabIndex: 0, title: '이 메시지로 이동', onclick: () => jumpTo(r), onkeydown: (e) => { if (e.key === 'Enter') jumpTo(r); } },
      el('div', { className: 'where' }, el('span', {}, where), el('span', {}, fmtTime(r.ts))),
      el('div', { className: 'who' }, r.from.nick),
      el('div', { className: 'snip' }, ...markWords(r.text || `[파일] ${r.file?.name ?? ''}`, words)));
    return item;
  }));
}

// 찾은 낱말을 노랗게(글자로만 넣는다)
function markWords(text, words) {
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'giu');
  return text.split(re).filter(Boolean).map((part) => (words.some((w) => w.toLowerCase() === part.toLowerCase()) ? el('mark', {}, part) : part));
}

async function jumpTo(r) {
  let view;
  if (r.roomId != null) {
    if (!state.rooms.has(r.roomId) && !DM_MODE) return window.api.notify('이동할 수 없습니다', '이미 나간 방의 메시지입니다.');
    view = { type: 'room', id: r.roomId };
  } else {
    view = { type: 'dm', id: r.peer.id, nick: r.peer.nick };
  }
  await openView(view, { around: r.id });
  flashMessage(r.id);
}

// ---------------- 파일: 표시 ----------------
async function renderFile(msg, box, allowAuto) {
  const f = msg.file;
  const mine = msg.from.id === state.me.id;
  const isImage = f.mime.startsWith('image/');
  const local = await window.api.localFile(f.fileId);
  const status = el('div', { className: 'status' });
  const tag = storeTag(msg);
  // 한 줄 카드: [아이콘] 이름 / 크기·보관 기한 [버튼]
  const open = () => window.api.openFile(f.fileId);
  const line = (...buttons) => el('div', { className: 'fline' }, icon(isImage ? 'image' : 'file', 20),
    el('div', { className: 'finfo' },
      el('div', { className: 'fname', title: f.name }, el('span', local ? { className: 'canOpen', onclick: open } : {}, f.name)),
      el('div', { className: 'fmeta' }, el('small', {}, fmtSize(f.size)), tag, status)),
    buttons.length ? el('div', { className: 'row' }, ...buttons) : null);
  const iconButton = (name, label, title, onclick) => el('button', { className: 'fIcon', ariaLabel: label, title, onclick }, icon(name, 17));
  box.title = '';
  const photo = !!(local && isImage && !msg.noPreview);
  box.classList.toggle('photo', photo);
  box.photo = photo ? { msg, url: local.url, expires: local.expires } : null;
  // 사진: 대화창에는 작은 사진만. 이름·저장 등은 눌러서 뜨는 미리보기에 있다
  if (photo) {
    const thumb = el('button', { type: 'button', className: 'photoBtn', ariaLabel: `사진 크게 보기: ${f.name}`, title: `${f.name} · ${fmtSize(f.size)}`, onclick: () => openViewer(box) },
      el('img', { src: local.url, alt: f.name, onload: keepBottom, onerror: () => { msg.noPreview = true; renderFile(msg, box, false); } })); // 못 여는 형식은 일반 파일 카드로
    const save = el('button', { type: 'button', className: 'photoSave', ariaLabel: `다운로드: ${f.name}`, title: '다운로드', onclick: () => savePhotos([msg]) }, icon('again', 15));
    box.replaceChildren(el('div', { className: 'photoWrap' }, thumb, save), el('div', { className: 'previewLeft', hidden: true }), ...(tag && !storedValid(f) ? [tag] : []));
    showPreviewLeft();
    if (state.saveAfter.delete(msg.id)) savePhotos([msg]); // '모두 다운로드'를 눌렀을 때 받는 중이던 사진
    return;
  }

  if (local) {
    const again = storedValid(f) ? '다시 받기: 서버에서 한 번 더 받습니다(새 이름으로 저장)' : '다시 받기: 보낸 사람 PC에서 한 번 더 받습니다(새 이름으로 저장)';
    box.replaceChildren(
      line(el('button', { onclick: open }, '열기'),
        iconButton('folder', '폴더 보기', '폴더 보기', () => window.api.showFile(f.fileId)),
        ...(mine ? [] : [iconButton('again', '다시 받기', again, () => download(msg, box))])));
    return;
  }
  const senderOnline = mine || !!state.users.get(msg.from.id)?.online;
  if (mine && !storedValid(f)) {
    status.textContent = '이 PC에 원본이 없어 보낼 수 없음';
    status.title = '이 PC에 원본 파일이 없어 다른 사람이 받을 수 없습니다.';
    box.replaceChildren(line());
    return;
  }
  const ready = storedValid(f) || senderOnline;
  const ended = isImage && f.size <= AUTO_IMAGE_MAX && !mine && previewEnds(msg) <= Date.now();
  box.title = ended ? `${f.name} · 미리보기 24시간이 지났습니다.` : '';
  if (ended) status.textContent = '미리보기 24시간 지남';
  if (!ready) {
    status.textContent = '보낸 사람이 접속하면 받을 수 있음';
    if (f.stored) status.title = `서버 보관 기간(${fmtExpiry(f.stored.expires)})이 끝났습니다.`;
  }
  box.replaceChildren(line(el('button', { className: ready ? 'get' : '', onclick: () => download(msg, box) }, '받기')));
  if (allowAuto && isImage && f.size <= AUTO_IMAGE_MAX && !mine && !ended && (storedValid(f) || senderOnline)) download(msg, box, true);
}

// ---------------- 사진 미리보기 시간: 보낸 때부터 24시간 ----------------
// 저장하지 않은 사진만 해당한다. 다운로드한 사진과 내가 보낸 사진은 이 PC에 파일이 있으므로 계속 보인다.
const PREVIEW_MS = 24 * 60 * 60 * 1000;
const previewEnds = (msg) => Math.min(msg.ts, Date.now()) + PREVIEW_MS;
function fmtLeft(ms) {
  const min = Math.floor(ms / 60000), h = Math.floor(min / 60);
  if (min < 1) return '1분 미만';
  return h ? `${h}시간${min % 60 ? ` ${min % 60}분` : ''}` : `${min}분`;
}
function putLeft(node, expires, text = '24시간만 미리보기 가능') {
  node.hidden = !expires;
  if (!expires) return;
  const left = expires - Date.now();
  node.replaceChildren(`${text} · `, el('b', {}, `${fmtLeft(left)} 남음`));
  node.classList.toggle('soon', left < 60 * 60 * 1000);
  node.title = '시간이 지나면 이 PC에서 지워집니다. 다운로드하면 계속 볼 수 있습니다.';
}
function showPreviewLeft() {
  for (const box of document.querySelectorAll('#messages .file.photo')) {
    const n = box.querySelector('.previewLeft');
    if (n) putLeft(n, box.photo?.expires);
  }
  for (const bar of document.querySelectorAll('#messages .albumBar:not([hidden])')) {
    const boxes = [...bar.previousElementSibling.children], ends = boxes.map((b) => b.photo?.expires).filter(Boolean);
    const n = bar.querySelector('.previewLeft');
    putLeft(n, ends.length ? Math.min(...ends) : 0);
    if (!ends.length && boxes.some((b) => b.title)) { n.hidden = false; n.classList.remove('soon'); n.textContent = '미리보기 24시간이 지났습니다'; }
  }
  if (!$('viewer').hidden) putLeft($('viewerLeft'), view.list[view.at].expires, '24시간만 미리보기 가능 (다운로드하면 계속 볼 수 있음)');
}
function tickPreviews() {
  const over = [...document.querySelectorAll('#messages .file.photo')].filter((b) => b.photo?.expires && b.photo.expires <= Date.now());
  if (over.length) {
    if (view.list.some((p) => p.expires && p.expires <= Date.now())) { closeViewer(); showSaved('미리보기 24시간이 지나 사진을 닫았습니다', false); }
    Promise.all(over.map((b) => renderFile(b.photo.msg, b, false))).then(showPreviewLeft);
  }
  showPreviewLeft();
}

// ---------------- 사진 미리보기(확대·축소·이동·다운로드) ----------------
const view = { list: [], at: 0, scale: 1, x: 0, y: 0, back: null };
const VIEW_MAX = 8;
function openViewer(box) {
  view.list = [...document.querySelectorAll('#messages .file.photo')].map((b) => b.photo).filter(Boolean);
  view.at = Math.max(0, view.list.findIndex((p) => p === box.photo));
  view.back = document.activeElement;
  $('viewer').hidden = false;
  $('app').inert = true;
  $('viewerStrip').hidden = view.list.length < 2;
  $('viewerStrip').replaceChildren(...view.list.map((p, i) => el('button', { type: 'button', title: p.msg.file.name, ariaLabel: `${i + 1}번째 사진: ${p.msg.file.name}`, onclick: () => { view.at = i; showPhoto(); } }, el('img', { src: p.url, alt: '', draggable: false }))));
  showPhoto();
  $('vClose').focus({ focusVisible: false });
}
function closeViewer() {
  if ($('viewer').hidden) return;
  $('viewer').hidden = true;
  $('app').inert = false;
  $('viewerImg').removeAttribute('src');
  if (view.back?.isConnected) view.back.focus({ preventScroll: true, focusVisible: false });
  view.list = [];
}
function showPhoto() {
  const { msg, url } = view.list[view.at];
  const f = msg.file, img = $('viewerImg');
  $('viewerName').textContent = $('viewerName').title = f.name;
  $('viewerMeta').textContent = [...(view.list.length > 1 ? [`${view.at + 1} / ${view.list.length}`] : []), msg.from.nick, fmtTime(msg.ts), fmtSize(f.size)].join(' · ');
  $('vPrev').hidden = view.at === 0;
  $('vNext').hidden = view.at === view.list.length - 1;
  putLeft($('viewerLeft'), view.list[view.at].expires, '24시간만 미리보기 가능 (다운로드하면 계속 볼 수 있음)');
  [...$('viewerStrip').children].forEach((b, i) => { b.classList.toggle('on', i === view.at); b.ariaCurrent = i === view.at ? 'true' : null; if (i === view.at) b.scrollIntoView({ inline: 'center', block: 'nearest' }); });
  img.alt = f.name;
  img.style.visibility = 'hidden';
  img.onload = () => { img.style.visibility = ''; fitPhoto(); };
  img.src = url;
}
function stepPhoto(d) { if (view.list[view.at + d]) { view.at += d; showPhoto(); } }
function fitScale() {
  const img = $('viewerImg'), st = $('viewerStage');
  return Math.min(1, (st.clientWidth - 32) / img.naturalWidth, (st.clientHeight - 32) / img.naturalHeight);
}
function fitPhoto() { setZoom(fitScale(), 0, 0); view.x = view.y = 0; drawPhoto(); }
function drawPhoto() {
  const img = $('viewerImg'), st = $('viewerStage');
  // 사진이 화면 밖으로 사라지지 않게: 화면보다 큰 만큼만 옮길 수 있다
  const mx = Math.max(0, (img.naturalWidth * view.scale - st.clientWidth) / 2 + 16), my = Math.max(0, (img.naturalHeight * view.scale - st.clientHeight) / 2 + 16);
  const canX = img.naturalWidth * view.scale > st.clientWidth, canY = img.naturalHeight * view.scale > st.clientHeight;
  view.x = canX ? Math.min(mx, Math.max(-mx, view.x)) : 0;
  view.y = canY ? Math.min(my, Math.max(-my, view.y)) : 0;
  img.style.transform = `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  st.classList.toggle('canDrag', canX || canY);
  $('vPct').textContent = `${Math.round(view.scale * 100)}%`;
}
// cx, cy: 가운데를 기준으로 한 자리. 그 자리(마우스)가 움직이지 않게 확대한다
function setZoom(scale, cx = 0, cy = 0) {
  if (!$('viewerImg').naturalWidth) return;
  const next = Math.min(VIEW_MAX, Math.max(Math.min(fitScale(), 0.1), scale)), k = next / view.scale;
  view.x = cx - (cx - view.x) * k;
  view.y = cy - (cy - view.y) * k;
  view.scale = next;
  drawPhoto();
}
function toggleActual(cx = 0, cy = 0) {
  const fit = fitScale();
  if (Math.abs(view.scale - fit) > 0.001) fitPhoto(); else setZoom(fit < 1 ? 1 : 2, cx, cy);
}
async function savePhotoAs() {
  const { msg } = view.list[view.at];
  const r = await window.api.saveCopy(msg.file.fileId, msg.file.name);
  if (r?.ok) { view.list[view.at].expires = null; const b = state.fileBoxes.get(msg.id); if (b?.photo?.expires) await renderFile(msg, b, false); showPreviewLeft(); }
  if (r) showSaved(r.ok ? `저장했습니다: ${r.name}` : r.message, r.ok, !r.ok); // null = 취소
}
async function copyPhoto(msg = view.list[view.at].msg) {
  let ok = false;
  try {
    const bytes = await window.api.fileBytes(msg.file.fileId);
    const bmp = await createImageBitmap(new Blob([bytes], { type: msg.file.mime })); // 휴대폰 사진의 회전 정보도 반영된다
    const c = el('canvas', { width: bmp.width, height: bmp.height });
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    ok = await window.api.copyImage(new Uint8Array(await png.arrayBuffer()));
  } catch { /* 아래에서 안내 */ }
  showSaved(ok ? '사진을 복사했습니다. 붙여넣을 곳에서 Ctrl+V를 누르세요' : '사진을 복사하지 못했습니다', false, !ok);
}
function initViewer() {
  const st = $('viewerStage');
  const fromCenter = (e) => { const r = st.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
  $('vIn').onclick = () => setZoom(view.scale * 1.25);
  $('vOut').onclick = () => setZoom(view.scale / 1.25);
  $('vPct').onclick = () => toggleActual();
  $('vClose').onclick = closeViewer;
  $('vPrev').onclick = () => stepPhoto(-1);
  $('vNext').onclick = () => stepPhoto(1);
  $('vSave').onclick = () => savePhotos([view.list[view.at].msg]);
  $('vSaveAs').onclick = savePhotoAs;
  $('vCopy').onclick = () => copyPhoto();
  $('btnShowSaved').onclick = () => window.api.showSaved();
  st.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(view.scale * Math.exp(-Math.max(-150, Math.min(150, e.deltaY)) * 0.0018), ...fromCenter(e)); }, { passive: false });
  $('viewerImg').ondblclick = (e) => toggleActual(...fromCenter(e));
  let drag = null;
  st.onpointerdown = (e) => { if (e.button === 0) { drag = { x: e.clientX - view.x, y: e.clientY - view.y, sx: e.clientX, sy: e.clientY, out: e.target === st, moved: false }; st.setPointerCapture(e.pointerId); } };
  st.onpointermove = (e) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
    if (drag.moved) { view.x = e.clientX - drag.x; view.y = e.clientY - drag.y; drawPhoto(); }
  };
  st.onpointerup = () => { const d = drag; drag = null; if (d?.out && !d.moved) closeViewer(); }; // 사진 바깥을 누르면 닫기
  st.onpointercancel = () => { drag = null; };
  window.addEventListener('resize', () => { if (!$('viewer').hidden) fitPhoto(); });
  // 미리보기가 떠 있는 동안에는 여기서만 키를 처리한다
  document.addEventListener('keydown', (e) => {
    if ($('viewer').hidden) return;
    if (e.ctrlKey || e.metaKey) { // 한글 입력 상태에서도 되도록 글자가 아니라 자판 위치로 본다
      if (e.code === 'KeyC') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) copyPhoto(); }
      return;
    }
    const run = { Escape: closeViewer, ArrowLeft: () => stepPhoto(-1), ArrowRight: () => stepPhoto(1), '+': () => setZoom(view.scale * 1.25), '=': () => setZoom(view.scale * 1.25), '-': () => setZoom(view.scale / 1.25), 0: () => toggleActual() }[e.key];
    e.stopPropagation();
    if (run) { e.preventDefault(); run(); }
  }, true);
}

// ---------------- 파일: 서버에 잠깐 보관(작은 파일) ----------------
const storedValid = (f) => !!f?.stored && f.stored.expires > Date.now();
const fmtExpiry = (t) => { const d = new Date(t); return `${d.getMonth() + 1}월 ${d.getDate()}일 0시`; };
const unwrap = (r) => { if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code }); return r.value; };
const auth = () => ({ server: localStorage.getItem('sb.url'), token: localStorage.getItem('sb.token') });

// 카드에 붙는 한 줄: 올리는 중 / 보관됨(언제까지) / 보관 못 함
function storeTag(msg) {
  const up = state.uploads.get(msg.id);
  if (up?.error) return el('div', { className: 'storeTag bad', title: up.error }, icon('cloud', 13), '서버에 보관 안 됨 · 이 PC가 켜져 있어야 받음');
  if (up) return el('div', { className: 'storeTag' }, icon('cloud', 13), `서버에 보관 중 ${Math.floor((up.sent / Math.max(up.total, 1)) * 100)}%`);
  if (storedValid(msg.file)) return el('div', { className: 'storeTag ok', title: '서버에 보관됨: 보낸 사람이 꺼져 있어도 이때까지 받을 수 있습니다' }, icon('cloud', 13), `${fmtExpiry(msg.file.stored.expires)}까지 보관`);
  return null;
}
function refreshFileBox(msgId) {
  const box = state.fileBoxes.get(msgId), msg = state.fileMsgs.get(msgId);
  if (!box || !msg || !box.isConnected || state.fetching.has(msgId) || [...state.incoming.values()].some((t) => t.msg.id === msgId)) return;
  renderFile(msg, box, false);
}
function setStored(msgId, stored) {
  const msg = state.fileMsgs.get(msgId);
  if (!msg) return;
  msg.file.stored = stored;
  refreshFileBox(msgId);
}

async function uploadStored(msg) {
  const max = state.fileStore?.maxBytes;
  if (!max || msg.file.size > max || storedValid(msg.file) || state.uploads.has(msg.id)) return;
  state.uploads.set(msg.id, { sent: 0, total: msg.file.size });
  refreshFileBox(msg.id);
  try {
    const r = unwrap(await window.api.uploadStored({ ...auth(), msgId: msg.id, fileId: msg.file.fileId }));
    state.uploads.delete(msg.id);
    const known = state.fileMsgs.get(msg.id);
    if (known) known.file.stored = r.stored;
    msg.file.stored = r.stored;
  } catch (e) {
    const why = { full: '서버의 보관 공간이 가득 찼습니다.', too_big: '서버에 보관하기엔 큰 파일입니다.', disabled: '서버가 파일 보관을 쓰지 않습니다.' }[e.code];
    if (e.code === 'exists') state.uploads.delete(msg.id);
    else state.uploads.set(msg.id, { error: `서버에 보관하지 못했습니다${why ? ` — ${why}` : ''}. 이 PC가 켜져 있을 때 받을 수 있습니다.` });
  }
  refreshFileBox(msg.id);
}

// 서버에 보관된 파일 받기. 보관이 끝났으면 false → 보낸 사람 PC에서 받기로 넘어간다
async function downloadStored(msg, box, quiet, cache = quiet) {
  state.fetching.add(msg.id);
  showProgress(box, 0);
  setStatus(box, '서버에서 받는 중…');
  try {
    unwrap(await window.api.fetchStored({ ...auth(), msgId: msg.id, fileId: msg.file.fileId, name: msg.file.name, size: msg.file.size, previewEnds: cache ? previewEnds(msg) : 0 }));
    state.stats.stored++;
    return true;
  } catch (e) {
    if (['not_stored', 'disabled', 'http_404'].includes(e.code)) { msg.file.stored = null; state.fetching.delete(msg.id); return false; }
    state.fetching.delete(msg.id);
    await renderFile(msg, state.fileBoxes.get(msg.id) || box, false);
    if (!quiet) setStatus(state.fileBoxes.get(msg.id) || box, e.message, true);
    return true;
  } finally {
    if (state.fetching.delete(msg.id)) { const b = state.fileBoxes.get(msg.id) || box; await renderFile(msg, b, false); }
  }
}

function keepBottom() {
  const box = $('messages');
  if (box.scrollHeight - box.scrollTop - box.clientHeight < 400) scrollToBottom();
}

// 받는 중 진행 막대(파일 카드 아래쪽). 방을 옮겼다 돌아와 카드가 새로 그려진 경우에도 다시 붙인다
function showProgress(box, pct) {
  let bar = box.querySelector('.bar');
  if (!bar) {
    box.querySelector('.row')?.remove();
    if (!box.querySelector('.status')) box.append(el('div', { className: 'status' }));
    bar = el('div', { className: 'bar', role: 'progressbar', ariaLabel: '받는 중', ariaValueMin: '0', ariaValueMax: '100' }, el('i'));
    box.append(bar);
  }
  bar.ariaValueNow = String(pct);
  bar.firstChild.style.width = `${pct}%`;
}

function setStatus(box, text, bad) {
  if (bad && box.closest('.album.many')) showSaved(text, false, true); // 묶음 칸에는 글을 넣을 자리가 없다
  const s = box.querySelector('.status');
  if (s) { s.textContent = text; s.classList.toggle('bad', !!bad); }
}

// ---------------- 파일: 받기 ----------------
// quiet: 대화창에 보여 주려고 저절로 받는 사진 → 다운로드 폴더가 아니라 안쪽 임시 폴더로
async function download(msg, box, quiet) {
  if (state.fetching.has(msg.id) || [...state.incoming.values()].some((t) => t.msg.id === msg.id)) return;
  // 보낸 사람이 켜져 있으면 그 PC에서 직접(서버 부담 적음), 없으면 서버에 보관된 것을 받는다
  const senderOnline = msg.from.id !== state.me.id && !!state.users.get(msg.from.id)?.online;
  if (storedValid(msg.file) && !senderOnline && await downloadStored(msg, box, quiet)) return;
  showProgress(box, 0);
  setStatus(box, '보낸 사람 PC에 요청하는 중…');
  const handle = await window.api.saveStart(msg.file.name, quiet ? previewEnds(msg) : 0);
  try {
    const { transferId } = await request('file.request', { msgId: msg.id, p2p: !!window.RTCPeerConnection });
    state.incoming.set(transferId, { msg, handle, cache: !!quiet, received: 0, chain: Promise.resolve(), sig: Promise.resolve(), pc: null, direct: false });
  } catch (e) {
    await window.api.saveAbort(handle);
    if (storedValid(msg.file) && await downloadStored(msg, box, quiet)) return; // 보낸 사람 쪽이 안 되면 서버 보관본으로
    await renderFile(msg, state.fileBoxes.get(msg.id) || box, false);
    if (!quiet) setStatus(state.fileBoxes.get(msg.id) || box, e.message, true);
  }
}

function onBinary(buffer) { // 서버 경유로 온 조각
  const transferId = new DataView(buffer).getUint32(0);
  const tr = state.incoming.get(transferId);
  if (!tr) return;
  closePeer(tr); // 서버 경유로 오기 시작했으면 직접 연결 시도는 접는다
  writeChunk(transferId, tr, new Uint8Array(buffer, 4), false);
}

function writeChunk(transferId, tr, chunk, direct) {
  tr.chain = tr.chain.then(async () => {
    await window.api.saveChunk(tr.handle, chunk);
    tr.received += chunk.length;
    const box = state.fileBoxes.get(tr.msg.id);
    const total = Math.max(tr.msg.file.size, 1);
    const pct = Math.min(100, Math.floor((tr.received / total) * 100));
    tr.startedAt ??= Date.now() - 1;
    const speed = tr.received / ((Date.now() - tr.startedAt) / 1000); // 초당 바이트
    const left = speed > 0 ? Math.ceil((total - tr.received) / speed) : 0;
    if (box) {
      showProgress(box, pct);
      setStatus(box, `${pct}% · ${fmtSize(tr.received)} / ${fmtSize(tr.msg.file.size)} · ${fmtSize(Math.round(speed))}/초${left > 1 ? ` · 약 ${left >= 60 ? `${Math.ceil(left / 60)}분` : `${left}초`} 남음` : ''} · ${direct ? '직접 전송' : '서버 경유'}`);
    }
    if (!direct) emit('file.ack', { transferId }); // 받았다고 알려야 다음 조각이 온다
  }).catch(() => { emit('file.cancel', { transferId }); failIncoming(transferId, '파일을 저장하지 못했습니다.'); });
}

function finishIncoming(transferId, direct) {
  const tr = state.incoming.get(transferId);
  if (!tr) return;
  tr.chain.then(async () => {
    if (!state.incoming.delete(transferId)) return;
    await window.api.saveEnd(tr.handle, tr.msg.file.fileId);
    if (direct) emit('file.done', { transferId });
    closePeer(tr);
    state.stats[direct ? 'p2p' : 'relay']++;
    const box = state.fileBoxes.get(tr.msg.id);
    if (box) renderFile(tr.msg, box, false);
  });
}

function closePeer(tr) {
  const pc = tr.pc;
  tr.pc = null;
  try { pc?.close(); } catch { /* 이미 닫힘 */ }
}

// ---------------- 파일: P2P 직접 전송 ----------------
// 서버는 연결 정보(file.signal)만 전달하고, 파일 내용은 두 PC 사이를 직접 오간다.
function onFileSignal({ transferId, data }) {
  const tr = state.incoming.get(transferId);
  if (tr) { tr.sig = tr.sig.then(() => receiverSignal(transferId, tr, data)).catch(() => {}); return; }
  const out = state.outgoing.get(transferId);
  if (out?.pc) out.sig = out.sig.then(() => senderSignal(out, data)).catch(() => {});
}

async function receiverSignal(transferId, tr, data) {
  if (data.fallback) return closePeer(tr); // 보낸 쪽이 서버 경유로 바꿈
  if (data.sdp) {
    const pc = tr.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc.onicecandidate = (e) => { if (e.candidate) emit('file.signal', { transferId, data: { candidate: e.candidate } }); };
    pc.ondatachannel = ({ channel }) => {
      channel.binaryType = 'arraybuffer';
      tr.direct = true;
      channel.onmessage = (e) => (typeof e.data === 'string' ? finishIncoming(transferId, true) : writeChunk(transferId, tr, new Uint8Array(e.data), true));
      channel.onclose = () => { // 다 받기 전에 직접 연결이 끊긴 경우
        if (state.incoming.get(transferId) === tr && tr.pc === pc) tr.chain.then(() => {
          if (state.incoming.get(transferId) !== tr) return;
          emit('file.cancel', { transferId });
          failIncoming(transferId, '직접 연결이 끊어졌습니다. 다시 받아 주세요.');
        });
      };
    };
    await pc.setRemoteDescription(data.sdp);
    await pc.setLocalDescription(await pc.createAnswer());
    emit('file.signal', { transferId, data: { sdp: pc.localDescription } });
  } else if (data.candidate && tr.pc) {
    await tr.pc.addIceCandidate(data.candidate);
  }
}

async function senderSignal(out, data) {
  if (data.sdp) await out.pc.setRemoteDescription(data.sdp);
  else if (data.candidate) await out.pc.addIceCandidate(data.candidate);
}

function abortOutgoing(out) {
  out.failed = true;
  out.onAck?.();
  out.wake?.();
  try { out.pc?.close(); } catch { /* 이미 닫힘 */ }
  out.pc = null;
}

async function sendFileP2P(transferId) {
  const out = state.outgoing.get(transferId);
  if (!out) return;
  let pc, ch;
  const opened = new Promise((resolve) => {
    out.wake = () => resolve(false);
    setTimeout(() => resolve(false), P2P_TIMEOUT);
    try {
      pc = out.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      ch = pc.createDataChannel('file');
      ch.binaryType = 'arraybuffer';
      ch.bufferedAmountLowThreshold = DC_HIGH / 4;
      ch.onopen = () => resolve(true);
      pc.onicecandidate = (e) => { if (e.candidate) emit('file.signal', { transferId, data: { candidate: e.candidate } }); };
      pc.createOffer().then((o) => pc.setLocalDescription(o))
        .then(() => emit('file.signal', { transferId, data: { sdp: pc.localDescription } }))
        .catch(() => resolve(false));
    } catch { resolve(false); }
  });

  if (!(await opened)) {
    if (out.failed) return;
    try { pc?.close(); } catch { /* 이미 닫힘 */ }
    out.pc = null;
    emit('file.signal', { transferId, data: { fallback: true } });
    return sendFile(transferId); // 직접 연결 실패 → 서버 경유
  }

  let closed = false;
  ch.onclose = () => { closed = true; out.wake?.(); };
  ch.onbufferedamountlow = () => out.wake?.();
  try {
    for (let offset = 0; !out.failed && !closed;) {
      const block = await window.api.readFile(out.fileId, offset, CHUNK);
      for (let i = 0; i < block.length && !closed && !out.failed; i += DC_CHUNK) {
        if (ch.bufferedAmount > DC_HIGH) await new Promise((resolve) => { out.wake = resolve; }); // 밀리면 기다린다
        if (closed || out.failed) break;
        ch.send(block.subarray(i, i + DC_CHUNK));
      }
      offset += block.length;
      if (block.length < CHUNK) break;
    }
    if (out.failed) return;
    if (closed) throw new Error('closed');
    ch.send('end');
    ch.onbufferedamountlow = null; // 여기서부터는 연결이 닫힐 때만 깨어난다
    // 받는 쪽이 저장을 마치고 연결을 닫을 때까지 기다린다(최대 1분)
    await new Promise((resolve) => { out.wake = resolve; if (closed) resolve(); setTimeout(resolve, 60_000); });
  } catch {
    emit('file.cancel', { transferId });
  } finally {
    try { pc.close(); } catch { /* 이미 닫힘 */ }
    state.outgoing.delete(transferId);
  }
}

async function failIncoming(transferId, reason) {
  const tr = state.incoming.get(transferId);
  if (!tr) return;
  state.incoming.delete(transferId);
  closePeer(tr);
  await window.api.saveAbort(tr.handle);
  const box = state.fileBoxes.get(tr.msg.id);
  const msg = state.fileMsgs.get(tr.msg.id) || tr.msg;
  if (box && storedValid(msg.file) && await downloadStored(msg, box, false, tr.cache)) return; // 보낸 사람이 중간에 나갔으면 서버 보관본으로
  if (box) { await renderFile(tr.msg, box, false); setStatus(box, reason || '전송에 실패했습니다.', true); }
}

// ---------------- 파일: 보내기(상대가 받기를 눌렀을 때) ----------------
async function onFileOffer({ transferId, fileId }) {
  const local = await window.api.localFile(fileId);
  try {
    if (!local) return await request('file.reject', { transferId });
    state.outgoing.set(transferId, { fileId, failed: false, onAck: null, wake: null, pc: null, sig: Promise.resolve() });
    await request('file.accept', { transferId });
  } catch { state.outgoing.delete(transferId); } // 다른 창이 먼저 맡은 경우
}

async function sendFile(transferId) {
  const out = state.outgoing.get(transferId);
  if (!out) return;
  try {
    for (let offset = 0; !out.failed;) {
      const chunk = await window.api.readFile(out.fileId, offset, CHUNK);
      if (chunk.length === 0) break;
      const frame = new Uint8Array(4 + chunk.length);
      new DataView(frame.buffer).setUint32(0, transferId);
      frame.set(chunk, 4);
      const acked = new Promise((resolve) => { out.onAck = resolve; });
      state.ws.send(frame);
      await acked; // 한 번에 한 조각: 서버 메모리에 쌓이지 않게 한다
      offset += chunk.length;
      if (chunk.length < CHUNK) break;
    }
    if (!out.failed) emit('file.end', { transferId });
  } catch {
    emit('file.cancel', { transferId });
  } finally { state.outgoing.delete(transferId); }
}

// ---------------- 입력 창(모달) ----------------
function ask({ title, fields = [], body = null, okLabel = '확인', onSubmit }) {
  $('modalTitle').textContent = title;
  $('modalError').textContent = '';
  $('modalOk').textContent = okLabel;
  $('modalOk').hidden = !onSubmit;
  const inputs = {};
  $('modalBody').replaceChildren(...fields.map((f) => {
    const input = inputs[f.key] = el('input', { type: f.type || 'text', placeholder: f.placeholder || '', value: f.value || '' });
    return f.type === 'checkbox' ? el('label', { className: 'check' }, input, f.label) : el('label', {}, f.label, input);
  }), ...(body ? [body] : []));
  $('modal').hidden = false;
  Object.values(inputs)[0]?.focus();
  $('modalForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!onSubmit) return;
    const values = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? i.checked : i.value.trim()]));
    try { await onSubmit(values); closeModal(); } catch (err) { if (!err.keepOpen) $('modalError').textContent = err.message; }
  };
}
const closeModal = () => { $('modal').hidden = true; };

function createRoom() {
  ask({
    title: '방 만들기', okLabel: '만들기',
    fields: [{ key: 'name', label: '방 이름', placeholder: '예: 주말 모임' }, { key: 'isPublic', type: 'checkbox', label: '공개 방 (누구나 찾아서 들어올 수 있음)' }],
    onSubmit: async (v) => {
      const { room } = await request('room.create', v);
      state.rooms.set(room.id, room);
      await openView({ type: 'room', id: room.id });
    },
  });
}

async function browseRooms() {
  const list = el('ul', { className: 'pick' });
  ask({ title: '공개 방 찾기', body: list });
  try {
    const { rooms } = await request('room.list');
    if (!rooms.length) list.append(el('li', {}, '아직 공개 방이 없습니다.'));
    for (const r of rooms) {
      list.append(el('li', {}, el('span', {}, `# ${r.name} `, el('small', {}, `${r.members}명`)),
        r.joined ? el('small', {}, '참여 중') : el('button', {
          onclick: async () => {
            try {
              const { room } = await request('room.join', { roomId: r.id });
              state.rooms.set(room.id, room);
              closeModal();
              await openView({ type: 'room', id: room.id });
            } catch (e) { $('modalError').textContent = e.message; }
          },
        }, '들어가기')));
    }
  } catch (e) { $('modalError').textContent = e.message; }
}

function inviteUser() {
  const room = state.rooms.get(state.current.id);
  ask({
    title: `'${room.name}' 방에 초대`, okLabel: '초대',
    fields: [{ key: 'nick', label: '초대할 사람의 닉네임' }],
    onSubmit: (v) => request('room.invite', { roomId: room.id, nick: v.nick }),
  });
}

function leaveRoom() {
  const room = state.rooms.get(state.current.id);
  ask({
    title: `'${room.name}' 방에서 나갈까요?`, okLabel: '나가기',
    body: el('p', {}, '마지막 사람이 나가면 방과 대화 기록이 삭제됩니다.'),
    onSubmit: () => request('room.leave', { roomId: room.id }),
  });
}

// ---------------- 화면 이벤트 ----------------
function wire() {
  $('loginForm').onsubmit = (e) => { e.preventDefault(); doLogin('login'); };
  $('btnRegister').onclick = () => { if ($('loginForm').reportValidity()) doLogin('register'); };
  $('btnLogout').onclick = () => ask({
    title: '로그아웃할까요?', okLabel: '로그아웃',
    body: el('p', {}, '다시 로그인할 때까지 메시지와 알림을 받지 못합니다. 닉네임과 비밀번호를 기억하고 있는지 확인해 주세요.'),
    onSubmit: () => logout(),
  });
  $('btnCreate').onclick = createRoom;
  $('btnBrowse').onclick = browseRooms;
  $('btnInvite').onclick = inviteUser;
  $('btnLeave').onclick = leaveRoom;
  $('btnReplyCancel').onclick = () => setReply(null);
  $('btnNoticeClear').onclick = clearNotices;
  // 1:1 대화: 본 창 ↔ 새 창
  $('btnPopout').onclick = async () => { const v = state.current; if (v?.type !== 'dm') return; await window.api.openDm(v.id, v.nick); closeDmView(); };
  $('btnCloseDm').onclick = closeDmView;
  $('btnPopin').onclick = () => { const v = state.current; if (v?.type === 'dm') window.api.dmToMain(v.id, v.nick); };
  // 검색
  $('btnSearch').onclick = () => ($('searchPanel').hidden ? openSearch() : closeSearch());
  $('btnSearchClose').onclick = closeSearch;
  $('searchInput').oninput = scheduleSearch;
  $('searchForm').onsubmit = (e) => { e.preventDefault(); runSearch(); };
  for (const r of document.querySelectorAll('#searchForm input[name="scope"]')) r.onchange = runSearch;
  $('btnJumpLatest').onclick = () => openView(state.current);
  $('messages').addEventListener('scroll', showBottomButton);
  new ResizeObserver(showBottomButton).observe($('messages'));
  $('btnBottom').onclick = () => { $('messages').scrollTo({ top: $('messages').scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); Editor.focus(); };
  $('messages').addEventListener('scroll', () => { const b = $('messages'); if (!state.atLatest && b.scrollHeight - b.scrollTop - b.clientHeight < 80) loadNewer(); });
  // 화면 설정 · 도움말
  $('btnPrefs').onclick = openPrefs;
  $('btnHelp').onclick = () => openHelp();
  $('btnLoginHelp').onclick = () => openHelp('h-offline');
  initViewer();
  setInterval(tickPreviews, 5000);
  $('btnForgot').onclick = forgotPassword;
  window.api.onUploadProgress(({ msgId, sent, total }) => {
    const up = state.uploads.get(msgId);
    if (!up || up.error) return;
    up.sent = sent; up.total = total;
    const t = state.fileBoxes.get(msgId)?.querySelector('.storeTag');
    if (t) t.lastChild.textContent = `서버에 보관 중 ${Math.floor((sent / Math.max(total, 1)) * 100)}%`;
  });
  window.api.onFetchProgress(({ msgId, received, total }) => {
    const box = state.fileBoxes.get(msgId);
    if (!box || !state.fetching.has(msgId)) return;
    const pct = Math.min(100, Math.floor((received / Math.max(total, 1)) * 100));
    showProgress(box, pct);
    setStatus(box, `${pct}% · ${fmtSize(received)} / ${fmtSize(total)} · 서버에서 받기`);
  });
  $('btnBannerHelp').onclick = () => openHelp('h-offline');
  $('btnHelpClose').onclick = closeHelp;
  $('help').onclick = (e) => { if (e.target === $('help')) closeHelp(); };
  wirePrefs();
  // 서버 연결
  $('btnRetry').onclick = () => { stopRetrying(); reconnect(); };
  window.addEventListener('online', () => { if (state.loggedIn && !connected()) { stopRetrying(); reconnect(); } });
  window.addEventListener('offline', () => { if (state.loggedIn && !connected()) showConnProblem(); });
  $('fUrl').addEventListener('input', stopLoginRetry); // 주소를 고치기 시작하면 자동 재시도를 멈춘다
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('li[role="button"]')) { e.preventDefault(); e.target.click(); return; }
    if (e.key === 'Escape') {
      if (!$('help').hidden) return closeHelp();
      if (!$('prefs').hidden) return closePrefs();
      if (!$('searchPanel').hidden && !state.pasted.length) return closeSearch();
    }
  });
  $('btnServer').onclick = $('btnBannerServer').onclick = askServer;
  $('btnUpdate').onclick = doUpdate;
  $('btnUpdateLater').onclick = () => { state.updateDismissed = state.update?.version; $('updateBar').hidden = true; }; // 다음에 프로그램을 켜면 다시 안내
  window.api.onUpdateProgress(({ received, total }) => { if (state.update && $('btnUpdate').disabled) $('updateText').textContent = `새 버전 ${state.update.version} 을 서버에서 받는 중… ${total ? Math.floor((received / total) * 100) : 0}% (${fmtSize(received)}${total ? ` / ${fmtSize(total)}` : ''})`; });
  $('btnRename').onclick = () => ask({
    title: '닉네임 변경', okLabel: '변경',
    body: el('p', { className: 'note' }, '지난 메시지와 구성원 목록에도 새 이름으로 보입니다. 로그인할 때도 새 닉네임을 씁니다. (공백과 @ 없이 2~20자)'),
    fields: [{ key: 'nick', label: '새 닉네임', value: state.me.nick }],
    onSubmit: (v) => request('user.rename', { nick: v.nick }),
  });
  // 저장된 로그인이 있으면 비밀번호 없이 (바뀐) 주소로 다시 연결
  $('btnResume').onclick = async () => {
    $('loginError').textContent = '';
    $('loginConn').hidden = true;
    stopLoginRetry();
    try {
      const url = normalizeUrl($('fUrl').value);
      await connect(url);
      const session = await request('login', { token: localStorage.getItem('sb.token') });
      localStorage.setItem('sb.url', url);
      await enter(session);
    } catch (e) {
      state.ws?.close();
      if (e.kind === 'conn') await showLoginConnProblem(normalizeUrlSafe($('fUrl').value));
      else $('loginError').textContent = e.code === 'bad_token' ? '저장된 로그인이 이 서버에서는 통하지 않습니다. 닉네임과 비밀번호로 로그인해 주세요.' : e.message;
    }
  };
  // 주 창에서 서버 주소를 바꾸면 1:1 창도 새 주소로 다시 붙는다
  window.addEventListener('storage', (e) => { if (e.key === 'sb.url' && DM_MODE) state.ws?.close(); });
  $('btnPasteSend').onclick = sendPasted;
  $('btnPasteCancel').onclick = () => { clearPasted(); Editor.focus(); };
  document.addEventListener('paste', (e) => {
    const images = Editor.imagesIn(e);
    if (!images.length || !state.current || !$('modal').hidden) return;
    e.preventDefault();
    addPasted(images);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.pasted.length) { clearPasted(); Editor.focus(); } });
  // 화면 밝기(시스템 설정 따르기 / 밝게 / 어둡게): 화면 설정 창에서 고른다
  $('pTheme').onchange = async () => { $('pTheme').value = await window.api.setTheme($('pTheme').value); };
  if (!DM_MODE) window.api.onGoto((target) => {
    if (target.dm) return openDm({ id: target.dm, nick: target.nick }, { inMain: true }); // 1:1 알림을 눌렀거나 1:1 창을 본 창으로 합침
    const n = state.notices.find((x) => x.id === target.noticeId);
    if (n) gotoNotice(n);
  });
  $('modalCancel').onclick = closeModal;
  $('btnCapture').onclick = captureToPaste;
  initShortcuts();
  $('btnAttach').onclick = async () => sendFiles(await window.api.pickFiles());
  $('composer').onsubmit = (e) => { e.preventDefault(); sendText(); };
  Editor.init({
    onSend: sendText,
    notify: (text) => showSaved(text, false),
    // '@' 를 쳤을 때 보여 줄 사람: 지금 방의 구성원(나 제외). 1:1 대화에서는 띄우지 않는다
    getMembers: () => (state.current?.type === 'room' ? (state.rooms.get(state.current.id)?.members || []).filter((m) => m.id !== state.me.id) : []),
    memberRow: (m) => [avatar(m, 24), el('span', { className: 'name' }, m.nick), el('span', { className: `dot ${m.online ? 'on' : ''}`, title: m.online ? '접속 중' : '자리 비움' })],
  });

  // 파일을 끌어다 놓아 보내기
  const main = document.querySelector('main');
  main.ondragover = (e) => { e.preventDefault(); if (state.current) main.classList.add('dragging'); };
  main.ondragleave = () => main.classList.remove('dragging');
  main.ondrop = async (e) => {
    e.preventDefault();
    main.classList.remove('dragging');
    if (!state.current) return;
    sendFiles(await Promise.all([...e.dataTransfer.files].map((f) => window.api.registerDropped(f))));
  };
}

async function start() {
  state.app = await window.api.appInfo();
  state.prefs = loadPrefs();
  applyPrefs();
  wire();
  if (DM_MODE) document.body.classList.add('dm');
  const url = localStorage.getItem('sb.url');
  const token = localStorage.getItem('sb.token');
  $('fUrl').value = url || 'ws://localhost:7070';
  $('fNick').value = localStorage.getItem('sb.nick') || '';
  if (url && token) {
    try {
      await connect(url);
      return await enter(await request('login', { token }));
    } catch (e) {
      state.ws?.close();
      if (DM_MODE) return window.close();
      if (e.code === 'suspended') $('loginError').textContent = KICKED.suspended;
      else if (e.code !== 'bad_token') { await showLoginConnProblem(url); $('btnResume').hidden = false; scheduleLoginRetry(); }
    }
  }
  $('login').hidden = false;
}

start();
