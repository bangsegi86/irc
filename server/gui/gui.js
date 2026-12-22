// 사랑방 서버 화면: 현황 · 기록 · 설정
'use strict';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
const two = (n) => String(n).padStart(2, '0');
const clock = (ts) => { const d = new Date(ts); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
function duration(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}초`;
  if (sec < 3600) return `${Math.floor(sec / 60)}분 ${sec % 60}초`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 ${Math.floor((sec % 3600) / 60)}분`;
  return `${Math.floor(sec / 86400)}일 ${Math.floor((sec % 86400) / 3600)}시간`;
}
const size = (n) => { n = Number(n); return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`; };

// ---------------- 기록을 사람이 읽기 쉬운 말로 ----------------
const CATS = [
  { id: 'all', label: '전체' }, { id: 'problem', label: '문제' }, { id: 'conn', label: '접속' }, { id: 'login', label: '로그인·가입' },
  { id: 'room', label: '방·초대' }, { id: 'msg', label: '메시지·호출' }, { id: 'file', label: '파일' }, { id: 'server', label: '서버' },
];
const KIND_CAT = {
  '접속 시도': 'conn', '접속 종료': 'conn',
  '가입': 'login', '닉네임 변경': 'login', '비밀번호 변경': 'login', '비밀번호 재설정 요청': 'login',
  '관리자: 비밀번호 초기화': 'server', '관리자: 계정 정지': 'server', '관리자: 정지 해제': 'server', '관리자: 강제 로그아웃': 'server', '관리자: 방 삭제': 'server', '로그인 성공': 'login', '로그인 실패': 'login', '가입 실패': 'login',
  '방 생성': 'room', '방 입장': 'room', '방 나감': 'room', '초대': 'room', '초대 수락': 'room', '초대 거절': 'room',
  '메시지': 'msg', '1:1 메시지': 'msg', '호출': 'msg', '대화 검색': 'msg',
  '파일 요청': 'file', '파일 서버 보관': 'file', '파일 서버에서 받기': 'file', '보관 파일 삭제': 'file', '파일 전송 시작': 'file', '파일 전송 완료': 'file', '파일 전송 취소': 'file', '파일 원본 없음': 'file',
  '서버 시작': 'server', '서버 중지': 'server', '서버 시작 실패': 'server', '요청 실패': 'server',
  '업데이트 등록': 'server', '업데이트 해제': 'server', '업데이트 받기': 'file',
};
const PROBLEMS = new Set(['로그인 실패', '가입 실패', '요청 실패', '파일 전송 취소', '파일 원본 없음', '서버 시작 실패']);
const REASONS = {
  bad_login: '닉네임 또는 비밀번호가 틀림', bad_token: '저장된 로그인이 만료됨(다른 서버 데이터이거나 초기화됨)', bad_server_password: '서버 접속 암호가 틀림',
  disabled: '파일 보관 꺼짐', not_stored: '보관 기간 끝남', too_big: '보관하기엔 큰 파일', full: '보관 공간 가득 참', exists: '이미 보관됨', expired: '보관 기한 지남', bad_size: '크기가 다름', aborted: '올리다 끊김', disk: '디스크 저장 실패',
  suspended: '정지된 계정', bad_password_current: '지금 비밀번호가 틀림', same_password: '같은 비밀번호로 바꾸려 함',
  nick_taken: '이미 있는 닉네임', same_nick: '지금 닉네임과 같음', bad_nick: '닉네임 형식이 맞지 않음', bad_password: '비밀번호가 너무 짧음', auth: '로그인하지 않고 요청함',
  not_member: '그 방의 구성원이 아님', no_room: '없는 방', private_room: '비공개 방(초대 필요)', name_taken: '같은 이름의 방이 있음', bad_name: '방 이름 형식이 맞지 않음',
  no_user: '없는 사용자', already_member: '이미 방에 있는 사용자', no_invite: '없는 초대', self: '자기 자신을 대상으로 함',
  empty: '빈 메시지', too_long: '메시지가 너무 김', bad_reply: '답글 대상이 없음', bad_file: '파일 정보가 잘못됨', bad_rich: '서식 정보가 잘못됨',
  no_file: '파일 메시지가 아님', forbidden: '받을 권한이 없음', sender_offline: '보낸 사람이 접속 중이 아님', no_transfer: '이미 끝난 전송', unknown: '알 수 없는 요청', internal: '서버 내부 오류',
  EADDRINUSE: '포트를 다른 프로그램이 사용 중',
};
const reason = (code) => (REASONS[code] ? `${REASONS[code]}` : String(code || '알 수 없음'));
const REQUESTS = { 'password.change': '비밀번호 변경', '업데이트 받기': '업데이트 받기', 'user.rename': '닉네임 변경', 'room.join': '방 입장', 'room.create': '방 만들기', 'room.leave': '방 나가기', 'room.invite': '초대', 'room.list': '방 목록 보기', 'msg.send': '메시지 보내기', history: '지난 대화 보기', call: '호출', 'file.request': '파일 받기', 'file.accept': '파일 보내기', 'invite.accept': '초대 수락', 'users.list': '사용자 목록 보기', 'notice.clear': '알림 지우기' };

// 한 건을 문장으로. [본문, 덧붙임(흐리게)]
function describe(kind, f) {
  switch (kind) {
    case '접속 시도': return ['서버에 연결했습니다', '아직 로그인 전'];
    case '접속 종료': return ['연결을 끊었습니다', f.접속시간 ? `머문 시간 ${duration(parseInt(f.접속시간, 10))}` : ''];
    case '가입': return ['새로 가입했습니다', ''];
    case '비밀번호 변경': return ['비밀번호를 바꿨습니다', f.방식 || ''];
    case '비밀번호 재설정 요청': return ['비밀번호 재설정을 요청했습니다', '사용자 탭에서 처리'];
    case '관리자: 비밀번호 초기화': return [`관리자가 ${f.닉네임} 님의 비밀번호를 초기화했습니다`, '임시 비밀번호 발급'];
    case '관리자: 계정 정지': return [`관리자가 ${f.닉네임} 님의 계정을 정지했습니다`, ''];
    case '관리자: 정지 해제': return [`관리자가 ${f.닉네임} 님의 정지를 풀었습니다`, ''];
    case '관리자: 강제 로그아웃': return [`관리자가 ${f.닉네임} 님을 로그아웃시켰습니다`, ''];
    case '관리자: 방 삭제': return [`관리자가 방 ${f.방} 을 삭제했습니다`, f.구성원 != null ? `구성원 ${f.구성원}명` : ''];
    case '닉네임 변경': return [`닉네임을 '${f.이전}' 에서 '${f.닉네임}' (으)로 바꿨습니다`, ''];
    case '로그인 성공': return ['로그인했습니다', [f.방식, f.버전 && `프로그램 ${f.버전}`].filter(Boolean).join(' · ')];
    case '로그인 실패': return [`로그인 실패 — ${reason(f.사유)}`, ''];
    case '가입 실패': return [`가입 실패 — ${reason(f.사유)}`, ''];
    case '방 생성': return [`방 '${f.방}' 을 만들었습니다`, f.공개 === '예' ? '공개 방' : '비공개 방'];
    case '방 입장': return [`방 '${f.방}' 에 들어갔습니다`, ''];
    case '방 나감': return [`방 ${f.방} 에서 나갔습니다`, ''];
    case '초대': return [`${f.대상} 님을 방 '${f.방}' 에 초대했습니다`, ''];
    case '초대 수락': return [`초대를 받아 방 '${f.방}' 에 들어갔습니다`, ''];
    case '초대 거절': return ['초대를 거절했습니다', ''];
    case '메시지': return [`방 '${f.방}' 에 메시지를 보냈습니다`, [f.파일크기 != null ? `파일 ${size(f.파일크기)}` : `${f.글자수}자`, f.서식 && '서식 있음', f.답글 && '답글', f.번호 && `#${f.번호}`].filter(Boolean).join(' · ')];
    case '1:1 메시지': return [`${f.상대} 님에게 1:1 메시지를 보냈습니다`, [f.파일크기 != null ? `파일 ${size(f.파일크기)}` : `${f.글자수}자`, f.서식 && '서식 있음', f.답글 && '답글', f.번호 && `#${f.번호}`].filter(Boolean).join(' · ')];
    case '대화 검색': return [`대화를 검색했습니다`, [f.범위, f.결과 != null && `${f.결과}건`].filter(Boolean).join(' · ')];
    case '호출': return [`${f.대상} 님을 호출했습니다`, [f.방 && `방 '${f.방}'`, f.상대접속 === '예' ? '상대 접속 중' : '상대 자리 비움(다음 접속 때 전달)'].filter(Boolean).join(' · ')];
    case '파일 서버 보관': return ['파일을 서버에 보관했습니다', [size(f.크기), f.보관기한 && `${f.보관기한}까지`, f.메시지번호 && `메시지 #${f.메시지번호}`].filter(Boolean).join(' · ')];
    case '파일 서버에서 받기': return ['서버에 보관된 파일을 받았습니다', [size(f.크기), f.메시지번호 && `메시지 #${f.메시지번호}`].filter(Boolean).join(' · ')];
    case '보관 파일 삭제': return [`보관 파일 ${f.개수}개를 지웠습니다`, f.사유 || ''];
    case '파일 요청': return ['파일 받기를 요청했습니다', [f.크기 != null && size(f.크기), f.전송번호 && `전송 ${f.전송번호}`, f.메시지번호 && `메시지 #${f.메시지번호}`].filter(Boolean).join(' · ')];
    case '파일 전송 시작': return ['파일을 보내기 시작했습니다', [f.방식, f.전송번호 && `전송 ${f.전송번호}`].filter(Boolean).join(' · ')];
    case '파일 전송 완료': return ['파일 전송이 끝났습니다', [f.방식, f.전송번호 && `전송 ${f.전송번호}`].filter(Boolean).join(' · ')];
    case '파일 전송 취소': return ['파일 전송이 취소되었습니다', f.전송번호 ? `전송 ${f.전송번호}` : ''];
    case '파일 원본 없음': return ['보낸 사람 PC에 원본 파일이 없어 전송하지 못했습니다', f.전송번호 ? `전송 ${f.전송번호}` : ''];
    case '요청 실패': return [`${REQUESTS[f.요청] || f.요청} 실패 — ${reason(f.사유)}`, f.요청 || ''];
    case '서버 시작': return [`서버를 시작했습니다`, [f.포트 && `포트 ${f.포트}`, f.참고].filter(Boolean).join(' · ')];
    case '서버 중지': return ['서버를 중지했습니다', ''];
    case '업데이트 등록': return [`클라이언트 새 버전 ${f.버전} 을 배포하기 시작했습니다`, [f.크기 != null && size(f.크기), f.참고].filter(Boolean).join(' · ')];
    case '업데이트 해제': return ['클라이언트 새 버전 배포를 멈췄습니다', ''];
    case '업데이트 받기': return [`새 버전 ${f.버전} 설치 파일을 내려받았습니다`, f.크기 != null ? size(f.크기) : ''];
    case '서버 시작 실패': return [`서버를 시작하지 못했습니다 — ${reason(f.사유)}`, f.포트 ? `포트 ${f.포트}` : ''];
    default: return [kind, Object.entries(f).filter(([k]) => k !== 'ip' && k !== '닉네임').map(([k, v]) => `${k} ${v}`).join(' · ')];
  }
}

const catOf = (e) => KIND_CAT[e.kind] || 'server';
const isProblem = (e) => PROBLEMS.has(e.kind);
const plain = (e) => { const [a, b] = describe(e.kind, e.fields); return `${dayKey(e.ts)} ${clock(e.ts)}  ${e.kind}  ${e.fields.닉네임 || '-'}  ${e.fields.ip || '-'}  ${a}${b ? ` (${b})` : ''}`; };

// ---------------- 상태 ----------------
const ui = { state: null, view: 'home', live: [], shown: [], cat: 'all', query: '', date: 'live', lastTs: 0 };
const GAP_MS = 10 * 60 * 1000;
const MAX_ROWS = 3000;

function row(e, onPick) {
  const [what, extra] = describe(e.kind, e.fields);
  const nick = e.fields.닉네임, ip = e.fields.ip;
  const pick = (value) => (onPick ? el('button', { type: 'button', title: `'${value}' 만 보기`, onclick: () => onPick(value) }, value) : el('span', {}, value));
  const who = nick ? pick(nick) : el('span', {}, '–'); who.classList.add('who');
  const ipNode = ip ? pick(ip) : el('span', {}, '–'); ipNode.classList.add('ip');
  return el('div', { className: `logRow cat-${catOf(e)} ${isProblem(e) ? 'problem' : ''}`, title: new Date(e.ts).toLocaleString('ko-KR') },
    el('span', { className: 'time' }, clock(e.ts)), el('span', { className: 'kind' }, e.kind), who, ipNode,
    el('span', { className: 'what' }, what, extra ? el('small', {}, extra) : null));
}

const matches = (e) => {
  if (ui.cat === 'problem' ? !isProblem(e) : ui.cat !== 'all' && catOf(e) !== ui.cat) return false;
  if (!ui.query) return true;
  const hay = `${e.kind} ${Object.values(e.fields).join(' ')} ${describe(e.kind, e.fields).join(' ')}`.toLowerCase();
  return ui.query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
};

function renderCats() {
  const source = ui.shown;
  const counts = Object.fromEntries(CATS.map((c) => [c.id, 0]));
  for (const e of source) { counts.all++; counts[catOf(e)]++; if (isProblem(e)) counts.problem++; }
  $('cats').replaceChildren(...CATS.map((c) => el('button', { type: 'button', role: 'tab', className: `${ui.cat === c.id ? 'on' : ''} ${c.id === 'problem' && counts.problem ? 'problem' : ''}`, ariaSelected: String(ui.cat === c.id), onclick: () => { ui.cat = c.id; renderLog(); } },
    c.label, el('b', {}, String(counts[c.id])))));
  const liveProblems = ui.live.filter(isProblem).length;
  $('navProblems').hidden = !liveProblems;
  $('navProblems').textContent = String(liveProblems);
}

function appendRow(list, e) {
  if (ui.lastTs && e.ts - ui.lastTs >= GAP_MS) list.append(el('div', { className: 'logGap' }, `— ${duration((e.ts - ui.lastTs) / 1000)} 동안 기록 없음 —`));
  ui.lastTs = e.ts;
  list.append(row(e, (value) => { $('logSearch').value = ui.query = value; renderLog(); }));
}

function renderLog() {
  renderCats();
  const list = $('logList');
  const items = ui.shown.filter(matches).slice(-MAX_ROWS);
  ui.lastTs = 0;
  list.replaceChildren();
  if (!items.length) list.append(el('div', { className: 'logEmpty' }, ui.shown.length ? '조건에 맞는 기록이 없습니다.' : '아직 기록이 없습니다.'));
  for (const e of items) appendRow(list, e);
  $('logCount').textContent = `${ui.date === 'live' ? '오늘(실시간)' : ui.date} · 전체 ${ui.shown.length}건 중 ${items.length}건 표시${ui.query || ui.cat !== 'all' ? ' (걸러 보는 중)' : ''}`;
  if ($('logFollow').checked) list.scrollTop = list.scrollHeight;
}

function onLiveEntry(e) {
  ui.live.push(e);
  if (ui.live.length > MAX_ROWS) ui.live.shift();
  if (isProblem(e)) renderProblems();
  if (ui.date !== 'live') return renderCats();
  renderCats();
  if (!matches(e)) return;
  const list = $('logList');
  list.querySelector('.logEmpty')?.remove();
  appendRow(list, e);
  while (list.childElementCount > MAX_ROWS + 200) list.firstElementChild.remove();
  if ($('logFollow').checked) list.scrollTop = list.scrollHeight;
  $('logCount').textContent = `오늘(실시간) · 전체 ${ui.shown.length}건`;
}

async function loadDates() {
  const dates = await window.srv.logDates();
  const today = dayKey(Date.now());
  const keep = $('logDate').value || 'live';
  $('logDate').replaceChildren(el('option', { value: 'live' }, '오늘 (실시간)'), ...dates.filter((d) => d !== today).map((d) => el('option', { value: d }, d)));
  $('logDate').value = [...$('logDate').options].some((o) => o.value === keep) ? keep : 'live';
}

async function pickDate(value) {
  ui.date = value;
  ui.shown = value === 'live' ? ui.live : await window.srv.readLog(value);
  $('logFollow').disabled = value !== 'live';
  renderLog();
}

function renderProblems() {
  const items = ui.live.filter(isProblem).slice(-5).reverse();
  $('recentProblems').replaceChildren(...(items.length ? items.map((e) => row(e)) : [el('div', { className: 'logEmpty' }, '오늘 기록된 문제가 없습니다.')]));
}

// ---------------- 업데이트(배포) ----------------
// 버전 비교: a 가 b 보다 낮으면 음수
function cmpVersion(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
const isOutdated = (version) => !!ui.state?.clientUpdate && (!version || cmpVersion(version, ui.state.clientUpdate.version) < 0);
function versionCell(version) {
  const cell = el('td', {}, version || '알 수 없음');
  if (ui.state?.clientUpdate) cell.append(el('span', { className: `tag ${isOutdated(version) ? '' : 'ok'}` }, isOutdated(version) ? '구버전' : '최신'));
  return cell;
}
function renderUpdate() {
  const u = ui.state?.clientUpdate;
  $('updCurrent').replaceChildren(...(u ? [el('div', {}, '지금 배포 중: ', el('b', {}, `버전 ${u.version}`)), el('small', {}, `${u.name} · ${size(u.size)} · ${new Date(u.at).toLocaleString('ko-KR')} 등록`)]
    : [el('span', { className: 'hint' }, '등록된 설치 파일이 없습니다. 접속자에게 업데이트 안내가 가지 않습니다.')]));
  $('btnUpdClear').hidden = !u;
  $('btnUpdPick').textContent = u ? '다른 설치 파일로 바꾸기…' : '설치 파일 등록…';
}
let picked = null;

// ---------------- 사용자·방 관리 ----------------
const when = (ts) => (ts ? new Date(ts).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
const plainMsg = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// 위험한 버튼은 한 번 더 눌러야 실행(창을 띄우지 않는 확인)
function confirmButton(label, confirmLabel, action, cls = '') {
  const b = el('button', { type: 'button', className: cls }, label);
  let armed = null;
  b.onclick = async () => {
    if (!armed) { b.textContent = confirmLabel; b.classList.add('danger'); armed = setTimeout(() => { armed = null; b.textContent = label; b.classList.toggle('danger', cls.includes('danger')); }, 4000); return; }
    clearTimeout(armed); armed = null; b.disabled = true;
    try { await action(); } catch (e) { alertLine(plainMsg(e)); } finally { b.disabled = false; renderUsers(); }
  };
  return b;
}
function alertLine(text) { $('tempBox').hidden = false; $('tempPw').textContent = ''; $('btnTempCopy').hidden = true; $('tempNote').textContent = text; }
function showTemp({ nick, temp }) {
  $('tempBox').hidden = false;
  $('btnTempCopy').hidden = false;
  $('tempPw').textContent = temp;
  $('tempNote').textContent = `${nick} 님에게 이 임시 비밀번호를 알려 주세요. 로그인하면 새 비밀번호를 정하게 됩니다. (기록에는 남지 않습니다)`;
  $('tempBox').scrollIntoView({ block: 'nearest' });
}

async function renderUsers() {
  const running = !!ui.state?.running;
  $('usersOff').hidden = running;
  if (!running) { for (const id of ['reqList']) $(id).replaceChildren(); $('userTable').tBodies[0].replaceChildren(); $('roomTable').tBodies[0].replaceChildren(); return; }
  let users, reqs, rooms;
  try { [users, reqs, rooms] = await Promise.all([window.srv.adminUsers(), window.srv.adminRequests(), window.srv.adminRooms()]); } catch { return; }
  const reset = async (id) => showTemp(await window.srv.adminResetPassword(id));
  $('reqList').replaceChildren(...(reqs.length ? reqs.map((r) => el('div', { className: 'reqItem' },
    el('div', {}, el('b', {}, r.nick), el('small', {}, `  ${when(r.created)} 요청 · ${r.ip || ''}`)), el('span', { className: 'grow' }),
    el('button', { type: 'button', className: 'primary', onclick: async () => { try { await reset(r.userId); } catch (e) { alertLine(plainMsg(e)); } renderUsers(); } }, '임시 비밀번호 만들기'),
    el('button', { type: 'button', className: 'ghost', onclick: async () => { await window.srv.adminDismiss(r.id); renderUsers(); } }, '무시')))
    : [el('p', { className: 'hint' }, '들어온 요청이 없습니다. 비밀번호를 잊은 사람이 로그인 화면에서 "비밀번호를 잊으셨나요?"를 누르면 여기에 나타납니다.')]));
  const term = $('userSearch').value.trim().toLowerCase();
  const shown = users.filter((u) => !term || u.nick.toLowerCase().includes(term));
  $('userCount').textContent = `${users.length}명`;
  $('userTable').tBodies[0].replaceChildren(...(shown.length ? shown.map((u) => el('tr', {},
    el('td', {}, el('b', {}, u.nick)),
    el('td', {}, u.online ? el('span', { className: 'stTag on' }, '접속 중') : el('span', { className: 'stTag' }, '꺼짐'),
      u.suspended ? el('span', { className: 'stTag bad' }, '정지') : null, u.mustChange ? el('span', { className: 'stTag warn' }, '임시 비밀번호') : null,
      u.resetRequested ? el('span', { className: 'stTag warn' }, '재설정 요청') : null),
    el('td', {}, u.online ? '지금' : when(u.lastSeen)), el('td', {}, when(u.created)), el('td', {}, String(u.rooms)),
    el('td', { className: 'right' }, el('div', { className: 'acts' },
      confirmButton('비밀번호 초기화', '정말 초기화?', () => reset(u.id)),
      u.suspended ? confirmButton('정지 해제', '정말 해제?', () => window.srv.adminSuspend(u.id, false)) : confirmButton('정지', '정말 정지?', () => window.srv.adminSuspend(u.id, true), 'danger'),
      u.online ? confirmButton('로그아웃', '정말 로그아웃?', () => window.srv.adminLogout(u.id)) : null))))
    : [el('tr', {}, el('td', { className: 'empty', colSpan: 6 }, users.length ? '찾는 사용자가 없습니다.' : '가입한 사람이 없습니다.'))]));
  $('roomCount').textContent = `${rooms.length}개`;
  $('roomTable').tBodies[0].replaceChildren(...(rooms.length ? rooms.map((r) => el('tr', {},
    el('td', {}, el('b', {}, r.name)), el('td', {}, r.isPublic ? '공개' : '비공개'), el('td', {}, r.owner || '–'),
    el('td', {}, `${r.members}명`), el('td', {}, `${r.messages.toLocaleString('ko-KR')}건`), el('td', {}, when(r.last)),
    el('td', { className: 'right' }, el('div', { className: 'acts' }, confirmButton('방 삭제', '대화도 모두 지움?', () => window.srv.adminDeleteRoom(r.id), 'danger')))))
    : [el('tr', {}, el('td', { className: 'empty', colSpan: 7 }, '만들어진 방이 없습니다.'))]));
}

// ---------------- 현황 ----------------
function renderState(s) {
  ui.state = s;
  const on = s.running, err = !!s.error;
  for (const dot of [$('statusDot'), document.querySelector('#navStatus .dot')]) dot.className = `dot ${dot.id === 'statusDot' ? 'big' : ''} ${on ? 'on' : err ? 'err' : ''}`;
  $('statusTitle').textContent = on ? '서버 실행 중' : err ? '서버를 시작하지 못했습니다' : '서버 중지됨';
  $('navStatusText').textContent = on ? `실행 중 · 포트 ${s.port}` : '중지됨';
  $('btnToggle').textContent = on ? '서버 중지' : '서버 시작';
  $('btnToggle').className = `primary ${on ? 'stop' : ''}`;
  $('errorBox').hidden = !err;
  $('errorBox').textContent = s.error || '';
  $('version').textContent = `버전 ${s.version}`;
  $('addresses').replaceChildren(...(on && s.addresses.length ? s.addresses.map((ip) => {
    const text = `${ip}:${s.port}`;
    const btn = el('button', { type: 'button', onclick: () => { window.srv.copy(text); btn.textContent = '복사됨'; setTimeout(() => { btn.textContent = '복사'; }, 1200); } }, '복사');
    return el('div', { className: 'addr' }, el('b', {}, text), btn);
  }) : [el('p', { className: 'hint' }, on ? '네트워크 주소를 찾지 못했습니다. 이 PC가 공유기에 연결되어 있는지 확인해 주세요.' : '서버를 시작하면 주소가 표시됩니다.')]));
  $('localAddr').textContent = `localhost:${s.port ?? s.settings.port}`;
  $('logOff').hidden = s.settings.log;
  $('dataPath').textContent = s.dataDir;
  renderUpdate();
  if (ui.view === 'users') renderUsers();
  tick();
}

async function tick() {
  const s = ui.state;
  if (!s) return;
  $('statusSub').textContent = s.running ? `포트 ${s.port} · 켠 지 ${duration((Date.now() - s.uptimeFrom) / 1000)} · 기록 ${s.settings.log ? '켜짐' : '꺼짐'}` : s.error ? '아래 안내를 확인해 주세요.' : "'서버 시작'을 누르면 참여자가 접속할 수 있습니다.";
  const st = s.running ? await window.srv.getStatus() : null;
  $('stOnline').textContent = st ? `${new Set(st.connections.map((c) => c.nick)).size}명` : '–';
  $('stUsers').textContent = st ? `${st.users}명` : '–';
  $('stRooms').textContent = st ? `${st.rooms}개` : '–';
  $('stMessages').textContent = st ? `${st.messages.toLocaleString('ko-KR')}건` : '–';
  $('stStored').textContent = st?.stored ? `${st.stored.n}개 · ${size(st.stored.bytes) || '0B'}` : '–';
  const body = $('connTable').tBodies[0];
  const conns = st ? [...st.connections].sort((a, b) => a.nick.localeCompare(b.nick, 'ko') || a.since - b.since) : [];
  body.replaceChildren(...(conns.length ? conns.map((c) => el('tr', {}, el('td', {}, el('b', {}, c.nick)), el('td', { className: 'mono' }, c.ip), versionCell(c.version), el('td', {}, duration((Date.now() - c.since) / 1000))))
    : [el('tr', {}, el('td', { className: 'empty', colSpan: 4 }, s.running ? '지금 접속한 사람이 없습니다.' : '서버가 꺼져 있습니다.'))]));
  $('navRequests').hidden = !st?.resetRequests;
  $('navRequests').textContent = String(st?.resetRequests || '');
  const outdated = conns.filter((c) => isOutdated(c.version));
  $('navOutdated').hidden = !outdated.length;
  $('navOutdated').textContent = String(new Set(outdated.map((c) => c.nick)).size);
  $('verTable').tBodies[0].replaceChildren(...(conns.length ? conns.map((c) => el('tr', {}, el('td', {}, el('b', {}, c.nick)), el('td', { className: 'mono' }, c.version || '알 수 없음'),
    el('td', {}, !s.clientUpdate ? '–' : isOutdated(c.version) ? `구버전 — ${s.clientUpdate.version} 안내가 표시됩니다` : '최신')))
    : [el('tr', {}, el('td', { className: 'empty', colSpan: 3 }, s.running ? '지금 접속한 사람이 없습니다.' : '서버가 꺼져 있습니다.'))]));
}

// ---------------- 설정 ----------------
function fillSettings(v) {
  $('sPort').value = v.port; $('sPassword').value = v.serverPassword; $('sLog').checked = v.log; $('sLogDays').value = v.logDays;
  $('sFileStore').checked = v.fileStore; $('sFileMB').value = v.fileStoreMB; $('sFileDays').value = v.fileStoreDays; $('sFileTotal').value = v.fileStoreTotalMB; fileNote();
  $('sRetention').value = v.retentionDays; $('sAutoStart').checked = v.autoStart; $('sLaunch').checked = v.launchAtLogin; $('sTheme').value = v.theme;
}
const readSettings = () => ({
  port: Number($('sPort').value), serverPassword: $('sPassword').value.trim(), log: $('sLog').checked, logDays: Number($('sLogDays').value),
  fileStore: $('sFileStore').checked, fileStoreMB: Number($('sFileMB').value), fileStoreDays: Number($('sFileDays').value), fileStoreTotalMB: Number($('sFileTotal').value),
  retentionDays: Number($('sRetention').value), autoStart: $('sAutoStart').checked, launchAtLogin: $('sLaunch').checked, theme: $('sTheme').value,
});

// 보관 기한을 예로 보여 준다: 오늘 보낸 파일이 언제 지워지는지
function fileNote() {
  const on = $('sFileStore').checked;
  for (const id of ['sFileMB', 'sFileDays', 'sFileTotal']) $(id).disabled = !on;
  const days = Math.max(1, Number($('sFileDays').value) || 1);
  const today = new Date(), d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + days);
  $('sFileNote').textContent = on ? `예) 오늘(${today.getMonth() + 1}월 ${today.getDate()}일) 보낸 ${$('sFileMB').value}MB 이하 파일은 ${d.getMonth() + 1}월 ${d.getDate()}일 0시에 지워집니다. 보관 파일이 모두 ${$('sFileTotal').value}MB를 넘으면 새 파일은 보관하지 않습니다.` : '꺼 두면 파일은 보낸 사람 PC가 켜져 있을 때만 받을 수 있습니다.';
}

function show(view) {
  ui.view = view;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.view === view);
  for (const v of ['home', 'log', 'users', 'update', 'settings']) $(`view-${v}`).hidden = v !== view;
  if (view === 'users') renderUsers();
  if (view === 'log') { loadDates(); renderLog(); }
  if (view === 'settings') { fillSettings(ui.state.settings); $('settingsMsg').textContent = ''; }
}

async function init() {
  for (const t of document.querySelectorAll('.tab')) t.onclick = () => show(t.dataset.view);
  $('btnToggle').onclick = async () => { $('btnToggle').disabled = true; try { renderState(await (ui.state.running ? window.srv.stop() : window.srv.start())); } finally { $('btnToggle').disabled = false; } };
  $('btnSeeProblems').onclick = () => { ui.cat = 'problem'; $('logDate').value = 'live'; ui.date = 'live'; ui.shown = ui.live; show('log'); };
  $('logSearch').oninput = () => { ui.query = $('logSearch').value.trim(); renderLog(); };
  $('logDate').onchange = () => pickDate($('logDate').value);
  $('logFollow').onchange = () => { if ($('logFollow').checked) $('logList').scrollTop = $('logList').scrollHeight; };
  $('btnLogCopy').onclick = () => {
    const lines = ui.shown.filter(matches).slice(-MAX_ROWS).map(plain);
    window.srv.copy(lines.join('\n'));
    $('btnLogCopy').textContent = `${lines.length}건 복사됨`;
    setTimeout(() => { $('btnLogCopy').textContent = '보이는 기록 복사'; }, 1500);
  };
  $('btnLogFolder').onclick = $('btnOpenLogs').onclick = () => window.srv.openLogs();
  $('btnOpenData').onclick = () => window.srv.openData();
  $('userSearch').oninput = renderUsers;
  for (const id of ['sFileStore', 'sFileMB', 'sFileDays', 'sFileTotal']) $(id).addEventListener('input', fileNote);
  $('btnTempCopy').onclick = () => { window.srv.copy($('tempPw').textContent); $('btnTempCopy').textContent = '복사됨'; setTimeout(() => { $('btnTempCopy').textContent = '복사'; }, 1200); };
  $('btnTempClose').onclick = () => { $('tempBox').hidden = true; };
  window.srv.onAdmin(() => { tick(); if (ui.view === 'users') renderUsers(); });
  const showPicked = (p) => { picked = p; $('updForm').hidden = !p; if (p) { $('updFile').textContent = `${p.name} (${size(p.size)})`; $('updVersion').value = p.version; $('updMsg').textContent = ''; } };
  $('btnUpdPick').onclick = async () => showPicked(await window.srv.pickUpdate());
  $('btnUpdCancel').onclick = () => showPicked(null);
  $('btnUpdClear').onclick = async () => { await window.srv.clearUpdate(); $('updMsg').textContent = '배포를 멈췄습니다. 더 이상 업데이트 안내가 가지 않습니다.'; };
  $('updForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const u = await window.srv.registerUpdate({ path: picked.path, version: $('updVersion').value });
      showPicked(null);
      $('updMsg').textContent = `버전 ${u.version} 배포를 시작했습니다. 접속 중인 사람에게 바로 안내가 가고, 이후 접속하는 사람에게도 안내됩니다.`;
    } catch (err) { $('updMsg').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  };
  $('btnReset').onclick = () => { fillSettings(ui.state.settings); $('settingsMsg').textContent = '저장된 값으로 되돌렸습니다.'; };
  $('settingsForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await window.srv.saveSettings(readSettings());
    renderState(r.state);
    fillSettings(r.state.settings);
    $('settingsMsg').textContent = r.state.error ? `저장했지만 서버를 시작하지 못했습니다: ${r.state.error}` : r.restarted ? '저장했습니다. 바뀐 설정으로 서버를 다시 시작했습니다(접속 중이던 사람은 잠시 끊겼다가 자동으로 다시 붙습니다).' : '저장했습니다.';
  };

  ui.live = await window.srv.recentLog();
  ui.shown = ui.live;
  window.srv.onState(renderState);
  window.srv.onLog(onLiveEntry);
  renderState(await window.srv.getState());
  renderProblems();
  renderCats();
  setInterval(tick, 2000);
}

init();
