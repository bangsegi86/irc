// 사랑방 클라이언트 메인 프로세스: 창·트레이·알림 팝업 관리, 파일 읽기/쓰기
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, screen, clipboard, nativeTheme, session, desktopCapturer } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const APP_VERSION = require('./package.json').version;

// P2P 직접 전송이 같은 공유기 안에서도 잘 연결되도록 내부 IP 숨김(mDNS)을 끈다
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

// 테스트용 두 번째 클라이언트: SARANGBANG_PROFILE 을 주면 로그인 정보·설정을 따로 쓰는 별도 프로그램처럼 뜬다.
// 한 PC에서 계정 두 개로 대화를 시험할 때 쓴다(start-client-2.bat).
const PROFILE = (process.env.SARANGBANG_PROFILE || '').replace(/[^\w-]/g, '').slice(0, 20);
if (PROFILE) app.setPath('userData', path.join(app.getPath('appData'), `${app.getName()}-${PROFILE}`));
const APP_TITLE = PROFILE ? `사랑방 (테스트용 ${PROFILE})` : '사랑방';

let toastMs = 10000;         // 알림 팝업이 떠 있는 시간(화면 설정에서 바꿈, 0 = 직접 닫을 때까지)
const TOAST_MAX = 4;         // 한꺼번에 쌓아 보여 주는 수
const TOAST_SLIDE_MS = 300;  // 올라오고 내려가는 시간

let mainWindow = null;
let tray = null;
const toasts = [];           // 떠 있는 알림 팝업(오래된 것부터)
let quitting = false;
const dmWindows = new Map(); // 상대 ID -> 창
const saves = new Map();     // 저장 중인 파일: 핸들 -> { fh, path }
let nextSave = 1;

// 파일ID -> 내 PC의 경로 (내가 보낸 원본 또는 내가 받은 사본). 서버에는 파일이 없으므로 이 표가 유일한 위치 정보다.
const mapPath = () => path.join(app.getPath('userData'), 'files.json');
let fileMap = {};
function loadFileMap() { try { fileMap = JSON.parse(fs.readFileSync(mapPath(), 'utf8')); } catch { fileMap = {}; } }
function saveFileMap() { fs.writeFileSync(mapPath(), JSON.stringify(fileMap)); }

// 화면 밝기 설정: system(윈도우 설정 따르기) | light | dark. 모든 창(주 창·1:1 창·알림 팝업)에 함께 적용된다
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadTheme() { try { const t = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).theme; return ['system', 'light', 'dark'].includes(t) ? t : 'system'; } catch { return 'system'; } }
function setTheme(theme) {
  const t = ['system', 'light', 'dark'].includes(theme) ? theme : 'system';
  nativeTheme.themeSource = t;
  try { fs.writeFileSync(settingsPath(), JSON.stringify({ theme: t })); } catch { /* 저장 실패는 무시 */ }
  return t;
}

// 붙여넣어 보낸 이미지를 두는 폴더: 찾아서 지우기 쉽도록 프로그램 폴더 아래 data\pasted 에 둔다.
// (소스로 실행하면 client\data\pasted, 설치·포터블 실행 파일이면 실행 파일 옆 data\pasted)
// 그 위치에 쓸 수 없으면(예: Program Files) 사용자 데이터 폴더로 대신한다.
function pastedDir() {
  const base = process.env.SARANGBANG_DATA || path.join(app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname, 'data');
  const dir = path.join(base, 'pasted');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return dir;
  } catch {
    const fallback = path.join(app.getPath('userData'), 'pasted');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const mimeOf = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || 'application/octet-stream';

// 받은 파일 저장 위치: 다운로드\Sarangbang, 같은 이름이 있으면 "이름 (1).확장자"
async function downloadTarget(name) {
  const dir = path.join(app.getPath('downloads'), 'Sarangbang');
  await fsp.mkdir(dir, { recursive: true });
  const safe = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file';
  const ext = path.extname(safe), base = path.basename(safe, ext);
  let target = path.join(dir, safe);
  for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i})${ext}`);
  return target;
}

// 대화창에 보여 주려고 저절로 받은 사진: 다운로드 폴더가 아니라 프로그램 안쪽 임시 폴더에 둔다.
// 미리보기는 보낸 때부터 24시간만. 파일 이름 앞에 지울 시각을 적어 두고, 그 시각이 되면(꺼져 있었으면 다음에 켤 때) 지운다.
const PREVIEW_MS = 24 * 60 * 60 * 1000;
const photoCacheDir = () => path.join(app.getPath('userData'), 'photo-cache');
const isCached = (p) => path.dirname(p) === photoCacheDir();
const cacheExpiry = (p) => { const m = /^(\d{13})-/.exec(path.basename(p)); return m ? Number(m[1]) : null; };
async function photoCacheTarget(name, expires) {
  await fsp.mkdir(photoCacheDir(), { recursive: true });
  const ext = path.extname(path.basename(String(name)));
  return path.join(photoCacheDir(), `${Math.round(expires)}-${randomUUID()}${/^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : ''}`);
}
let previewTimer = null;
async function sweepPreviews() {
  clearTimeout(previewTimer);
  let next = Date.now() + 60 * 60 * 1000;
  for (const n of await fsp.readdir(photoCacheDir()).catch(() => [])) {
    const p = path.join(photoCacheDir(), n);
    // 0.18에서 받은 사진은 이름에 시각이 없으므로 받은 때부터 24시간
    const at = cacheExpiry(p) ?? (await fsp.stat(p).then((st) => st.mtimeMs + PREVIEW_MS, () => 0));
    if (at <= Date.now()) await fsp.unlink(p).catch(() => { next = Date.now() + 60 * 1000; }); // 쓰는 중이면 1분 뒤 다시
    else next = Math.min(next, at);
  }
  clearTimeout(previewTimer);
  previewTimer = setTimeout(sweepPreviews, Math.max(1000, next - Date.now()));
}

// 설치가 중간에 멈춰 옆에 남은 data 폴더(build/installer.nsh 참고)를 제자리로 되돌린다. 같은 이름이 있으면 건드리지 않는다
function restoreKeptData(appDir) {
  const keep = `${appDir}.data-keep`;
  const move = (from, to) => {
    if (!fs.existsSync(to)) return fs.renameSync(from, to);
    if (!fs.statSync(from).isDirectory()) return;
    for (const n of fs.readdirSync(from)) move(path.join(from, n), path.join(to, n));
    if (!fs.readdirSync(from).length) fs.rmdirSync(from);
  };
  try { if (fs.existsSync(keep)) move(keep, path.join(appDir, 'data')); } catch (e) { console.error('보관해 둔 data 폴더를 되돌리지 못했습니다.', e); }
}

async function registerFile(filePath) {
  const st = await fsp.stat(filePath);
  if (!st.isFile()) return null;
  const fileId = randomUUID();
  fileMap[fileId] = filePath;
  saveFileMap();
  const name = path.basename(filePath);
  return { fileId, name, size: st.size, mime: mimeOf(name) };
}

// 아이콘: 하늘색 바탕의 ㅅ(사랑방). 서버 프로그램은 짙은 회색 바탕이라 작업 표시줄·트레이에서 구분된다.
const asset = (name) => path.join(__dirname, 'assets', name);
const appIcon = () => nativeImage.createFromPath(asset('icon.png'));
let alertCount = 0; // 아직 확인하지 않은 호출 수 → 트레이·작업 표시줄에 빨간 점
function refreshBadge() {
  if (tray) {
    tray.setImage(nativeImage.createFromPath(asset(alertCount ? 'tray-alert.png' : 'tray.png')));
    tray.setToolTip(alertCount ? `${APP_TITLE} — 새 호출 ${alertCount}건` : APP_TITLE);
  }
  if (process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setOverlayIcon(alertCount ? nativeImage.createFromPath(asset('overlay-alert.png')) : null, alertCount ? `새 호출 ${alertCount}건` : '');
  }
}

function createWindow(query, opts) {
  const win = new BrowserWindow({
    width: 1100, height: 720, minWidth: 420, minHeight: 400, autoHideMenuBar: true, icon: appIcon(),
    ...opts,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('focus', () => win.flashFrame(false));
  // 따로 연 1:1 창을 보면 그 사람의 알림을 지운다
  win.on('focus', () => { const peer = [...dmWindows].find(([, w]) => w === win)?.[0]; if (peer != null) for (const w of toasts.filter((t) => t.toastTarget?.dm === peer)) w.destroy(); });
  return win;
}

function showMain() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openDm(peerId, nick) {
  const existing = dmWindows.get(peerId);
  if (existing) { existing.show(); existing.focus(); return; }
  const win = createWindow({ dm: String(peerId), nick }, { width: 480, height: 620, title: `${nick} — 1:1 대화` });
  dmWindows.set(peerId, win);
  win.on('closed', () => dmWindows.delete(peerId));
}

const isActive = (win) => !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();

// 화면 우측 하단에서 올라오는 알림 팝업. target: 눌렀을 때 갈 곳
// 여러 개가 오면 위로 쌓인다(최대 TOAST_MAX개, 넘으면 오래된 것부터 닫음). 사라지는 시간은 toast.js 가 잰다(마우스를 올리면 멈춤).
const TOAST_W = 360, TOAST_H = 104, TOAST_STEP = 92;
function layoutToasts() {
  const { workArea } = screen.getPrimaryDisplay();
  toasts.forEach((w, i) => w.setBounds({ x: workArea.x + workArea.width - TOAST_W - 12, y: workArea.y + workArea.height - TOAST_H - i * TOAST_STEP, width: TOAST_W, height: TOAST_H }));
}
function showToast(title, body, target) {
  while (toasts.length >= TOAST_MAX) toasts[0].destroy();
  const win = new BrowserWindow({
    width: TOAST_W, height: TOAST_H,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  toasts.push(win);
  win.on('closed', () => { const i = toasts.indexOf(win); if (i >= 0) toasts.splice(i, 1); layoutToasts(); });
  win.webContents.on('render-process-gone', () => win.destroy());
  win.setAlwaysOnTop(true, 'screen-saver');
  win.toastTarget = target || null;
  layoutToasts();
  win.loadFile(path.join(__dirname, 'renderer', 'toast.html'), { query: { title: String(title), body: String(body || ''), ms: String(toastMs), slide: String(TOAST_SLIDE_MS) } });
  win.once('ready-to-show', () => win.showInactive());
}

// ---------------- 화면 캡처 ----------------
// 모든 모니터를 먼저 찍고, 모니터마다 그 그림을 꽉 채운 창을 띄워 끌어서 고르게 한다.
let capture = null; // { windows: Map(webContents.id -> { win, image }), finish }
async function shootScreens() {
  const out = [];
  for (const d of screen.getAllDisplays()) {
    // 실제 화소 크기로 찍는다(배율 125%·150% 화면에서도 흐려지지 않게)
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(d.id)) || sources[out.length];
    if (src && !src.thumbnail.isEmpty()) out.push({ display: d, image: src.thumbnail });
  }
  return out;
}
async function captureScreen(owner, hide) {
  if (capture) return { ok: false, busy: true };
  capture = { windows: new Map(), finish: null };
  let timer = null;
  try {
    if (hide) { owner.hide(); await new Promise((r) => setTimeout(r, 350)); } // 창이 사라지는 움직임이 끝난 뒤에 찍는다
    const shots = await shootScreens();
    if (!shots.length) return { ok: false, message: '화면을 캡처하지 못했습니다.' };
    const picked = await new Promise((resolve) => {
      capture.finish = resolve;
      timer = setTimeout(() => resolve({ failed: true }), 10_000); // 고르는 창이 안 뜨면 포기(뜨면 해제)
      let waiting = shots.length;
      for (const { display, image } of shots) {
        const win = new BrowserWindow({
          ...display.bounds, frame: false, show: false, resizable: false, movable: false, minimizable: false, maximizable: false, enableLargerThanScreen: true,
          skipTaskbar: true, hasShadow: false, roundedCorners: false, backgroundColor: '#000000', title: '화면 캡처',
          webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
        });
        win.setAlwaysOnTop(true, 'screen-saver');
        capture.windows.set(win.webContents.id, {
          win, image,
          ready: () => {
            win.setBounds(display.bounds); // 모니터마다 배율이 다르면 만들 때의 크기가 어긋날 수 있어 한 번 더 맞춘다
            win.show();
            if (--waiting) return;
            clearTimeout(timer);
            const here = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
            const i = shots.findIndex((s) => s.display.id === here);
            [...capture.windows.values()][Math.max(0, i)].win.focus();
          },
        });
        win.on('closed', () => resolve(null));
        win.webContents.on('render-process-gone', () => resolve({ failed: true }));
        win.loadFile(path.join(__dirname, 'renderer', 'capture.html'));
      }
    });
    if (picked?.failed) return { ok: false, message: '화면을 캡처하지 못했습니다.' };
    if (!picked) return { ok: false, canceled: true };
    const { rect, image } = picked, { width, height } = image.getSize();
    const x = Math.min(width - 1, Math.round(rect.x * width)), y = Math.min(height - 1, Math.round(rect.y * height));
    const png = image.crop({ x, y, width: Math.max(1, Math.min(width - x, Math.round(rect.w * width))), height: Math.max(1, Math.min(height - y, Math.round(rect.h * height))) }).toPNG();
    return { ok: true, png };
  } catch (e) {
    console.error('화면 캡처 실패', e);
    return { ok: false, message: '화면을 캡처하지 못했습니다.' };
  } finally {
    clearTimeout(timer);
    for (const { win } of capture.windows.values()) if (!win.isDestroyed()) win.destroy();
    capture = null;
    if (!owner.isDestroyed()) { owner.show(); owner.focus(); }
  }
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
    tray.setToolTip(APP_TITLE);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '사랑방 열기', click: showMain },
      { label: '붙여넣은 이미지 폴더 열기', click: () => shell.openPath(pastedDir()) },
      { type: 'separator' },
      { label: '종료', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', showMain);
    tray.on('double-click', showMain);
  } catch (e) { console.error('트레이 아이콘을 만들지 못했습니다.', e); }
}

function setup() {
  if (app.isPackaged) restoreKeptData(path.dirname(app.getPath('exe')));
  loadFileMap();
  sweepPreviews();
  nativeTheme.themeSource = loadTheme();
  app.setAppUserModelId('kr.sarangbang.client');
  createTray();
  // 화면 설정의 글꼴 목록(이 PC에 설치된 글꼴)을 묻지 않고 읽을 수 있게 한다(나머지 권한은 기본 그대로)
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, cb) => cb(true));
  mainWindow = createWindow({}, { title: APP_TITLE });
  // 채팅창을 열거나 보면 떠 있던 알림은 필요 없으므로 모두 지운다
  const clearToasts = () => { for (const w of [...toasts]) w.destroy(); };
  mainWindow.on('focus', clearToasts);
  mainWindow.on('show', clearToasts);
  mainWindow.on('page-title-updated', (e) => { if (PROFILE) e.preventDefault(); }); // 어느 창인지 구분되게 제목 유지

  // 창을 닫으면 종료하지 않고 트레이로 들어간다. 완전히 끄려면 트레이 메뉴의 '종료'.
  let hintShown = false;
  mainWindow.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    mainWindow.hide();
    if (!hintShown) { hintShown = true; showToast('사랑방이 트레이에서 실행 중입니다', '호출이 오면 여기에 알려 드립니다. 끄려면 트레이 아이콘을 우클릭해 종료를 누르세요.'); }
  });
  mainWindow.on('closed', () => { mainWindow = null; app.quit(); });

  ipcMain.handle('badge:set', (_e, count) => { alertCount = Math.max(0, Number(count) || 0); refreshBadge(); return alertCount; });
  ipcMain.handle('dm:open', (_e, peerId, nick) => openDm(Number(peerId), String(nick)));

  // 1:1 메시지가 왔을 때: 따로 열린 1:1 창이 있으면 그 창이 받고, 없으면 본 창이 받는다.
  // 받는 창을 지금 보고 있지 않으면 알림 팝업. { window: 따로 열린 창이 있는지 }
  ipcMain.handle('dm:incoming', (_e, peerId, nick, preview, opts = {}) => {
    const win = dmWindows.get(Number(peerId));
    const watching = win ? isActive(win) : !!opts.shownInMain && isActive(mainWindow);
    if (!watching) {
      showToast(`${nick} 님의 1:1 메시지`, preview, { dm: Number(peerId), nick: String(nick) });
      (win || mainWindow)?.flashFrame(true);
    }
    return { window: !!win };
  });
  ipcMain.handle('dm:windowOpen', (_e, peerId) => dmWindows.has(Number(peerId)));
  // 1:1 창의 '본 창으로': 그 창을 닫고 본 창에서 같은 대화를 연다
  ipcMain.handle('dm:toMain', (e, peerId, nick) => {
    showMain();
    mainWindow?.webContents.send('goto', { dm: Number(peerId), nick: String(nick) });
    BrowserWindow.fromWebContents(e.sender)?.close();
  });

  // 서버에 연결되지 않을 때 이유 알아보기: 서버 PC가 응답하는지(TCP), 응답하면 사랑방 서버인지(HTTP)
  ipcMain.handle('net:diagnose', async (_e, url) => {
    let u;
    try { u = new URL(String(url)); } catch { return { kind: 'bad-url' }; }
    const host = u.hostname.replace(/^\[|\]$/g, ''), port = Number(u.port) || 7070;
    const tcp = await new Promise((resolve) => {
      const sock = net.connect({ host, port });
      const done = (r) => { sock.destroy(); resolve(r); };
      sock.setTimeout(4000, () => done('ETIMEDOUT'));
      sock.once('connect', () => done('open'));
      sock.once('error', (err) => done(err.code || 'ERROR'));
    });
    if (tcp === 'open') {
      const body = await new Promise((resolve) => {
        const req = http.get({ host, port, path: '/', timeout: 3000 }, (res) => {
          let d = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { if (d.length < 2000) d += c; });
          res.on('end', () => resolve(d));
        });
        req.on('timeout', () => { req.destroy(); resolve(''); });
        req.on('error', () => resolve(''));
      });
      return { kind: body.includes('사랑방 서버') ? 'ok' : 'other' };
    }
    if (tcp === 'ECONNREFUSED') return { kind: 'refused' };
    if (tcp === 'ENOTFOUND' || tcp === 'EAI_AGAIN') return { kind: 'notfound', code: tcp };
    if (tcp === 'ENETUNREACH' || tcp === 'ENETDOWN') return { kind: 'nonet', code: tcp };
    return { kind: 'unreachable', code: tcp };
  });

  // 대화창 배경 사진: 고른 사진을 프로그램 설정 폴더에 복사해 두고 그 주소를 돌려준다
  ipcMain.handle('bg:pick', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: '대화창 배경 사진 고르기', properties: ['openFile'], filters: [{ name: '사진', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = path.join(app.getPath('userData'), 'backgrounds');
    await fsp.rm(dir, { recursive: true, force: true }); // 예전 배경은 지운다
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, `background-${Date.now()}${path.extname(r.filePaths[0]).toLowerCase()}`);
    await fsp.copyFile(r.filePaths[0], target);
    return pathToFileURL(target).href;
  });

  // opts.onlyIfAway: 주 창을 보고 있지 않을 때(트레이·최소화·다른 프로그램 사용 중)만 팝업
  // opts.noticeId: 팝업을 누르면 해당 알림의 방으로 이동
  ipcMain.handle('notify', (e, title, body, opts = {}) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (opts.onlyIfAway && isActive(mainWindow)) return;
    showToast(title, body, opts.noticeId != null ? { noticeId: opts.noticeId } : null);
    if (sender && sender.isVisible() && !sender.isFocused()) sender.flashFrame(true);
  });

  ipcMain.handle('capture:start', (e, hide) => captureScreen(BrowserWindow.fromWebContents(e.sender), !!hide));
  ipcMain.handle('capture:image', (e) => { const { image } = capture.windows.get(e.sender.id); return { jpeg: image.toJPEG(92), ...image.getSize() }; });
  ipcMain.handle('capture:ready', (e) => { capture?.windows.get(e.sender.id)?.ready(); });
  ipcMain.handle('capture:done', (e, rect) => { const w = capture?.windows.get(e.sender.id); if (w) capture.finish(rect ? { rect, image: w.image } : null); });
  ipcMain.handle('toast:close', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (toasts.includes(w)) w.destroy(); });
  ipcMain.handle('toast:time', (_e, sec) => { const n = Number(sec); toastMs = Number.isFinite(n) && n >= 0 ? Math.min(n, 3600) * 1000 : 10000; });
  ipcMain.handle('toast:sample', () => showToast('알림은 이렇게 보입니다', toastMs ? `${toastMs / 1000}초 동안 떠 있습니다. 마우스를 올려 두면 사라지지 않습니다.` : '✕를 누를 때까지 떠 있습니다.', null));
  ipcMain.handle('toast:click', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const target = win?.toastTarget;
    // 같은 사람의 1:1 알림이 여러 개 떠 있으면 함께 닫는다
    if (target?.dm) for (const w of toasts.filter((x) => x !== win && x.toastTarget?.dm === target.dm)) w.destroy();
    win?.destroy();
    if (target?.dm && dmWindows.has(target.dm)) return openDm(target.dm, target.nick); // 따로 열린 1:1 창이 있으면 그 창으로
    showMain();
    if (target?.noticeId != null || target?.dm) mainWindow?.webContents.send('goto', target);
  });

  ipcMain.handle('file:pick', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    return (await Promise.all(r.filePaths.map(registerFile))).filter(Boolean);
  });
  ipcMain.handle('file:register', (_e, filePath) => registerFile(filePath).catch(() => null));

  // 붙여넣은 이미지(캡처 화면 등)는 파일이 없으므로 이 PC에 저장해 두고 그 파일을 보낸다
  ipcMain.handle('file:savePasted', async (_e, bytes, mime) => {
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }[mime];
    if (!ext || !bytes || bytes.length > 50 * 1024 * 1024) return null;
    const dir = pastedDir();
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const base = `붙여넣은 이미지 ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    let target = path.join(dir, `${base}.${ext}`);
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i}).${ext}`);
    await fsp.writeFile(target, Buffer.from(bytes));
    return registerFile(target);
  });

  ipcMain.handle('file:local', async (_e, fileId) => {
    const p = fileMap[fileId];
    if (!p) return null;
    try {
      const st = await fsp.stat(p);
      const expires = isCached(p) ? cacheExpiry(p) ?? st.mtimeMs + PREVIEW_MS : null; // 미리보기로만 있는 사진이면 지워지는 시각
      return expires && expires <= Date.now() ? null : { path: p, url: pathToFileURL(p).href, expires };
    } catch { return null; }
  });

  ipcMain.handle('file:read', async (_e, fileId, offset, length) => {
    const fh = await fsp.open(fileMap[fileId], 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    } finally { await fh.close(); }
  });

  ipcMain.handle('file:saveStart', async (_e, name, previewEnds) => {
    const target = await (previewEnds ? photoCacheTarget(name, previewEnds) : downloadTarget(name));
    const handle = nextSave++;
    saves.set(handle, { fh: await fsp.open(target, 'wx'), path: target });
    return handle;
  });
  ipcMain.handle('file:saveChunk', async (_e, handle, chunk) => { await saves.get(handle).fh.write(Buffer.from(chunk)); });
  ipcMain.handle('file:saveEnd', async (_e, handle, fileId) => {
    const s = saves.get(handle); saves.delete(handle);
    await s.fh.close();
    fileMap[fileId] = s.path;
    saveFileMap();
    if (isCached(s.path)) sweepPreviews();
    return { path: s.path, url: pathToFileURL(s.path).href };
  });
  // ---- 서버에 잠깐 보관하는 작은 파일: 올리기(보낸 사람) / 받기(받는 사람) ----
  const fileUrl = (server, msgId) => `${String(server).replace(/^ws/i, 'http').replace(/\/+$/, '')}/files/${Number(msgId)}`;
  const reqOf = (u) => (u.startsWith('https:') ? https : http);
  const serverError = (status, text) => {
    let body = {}; try { body = JSON.parse(text); } catch { /* 글자 응답 */ }
    return Object.assign(new Error(body.message || `서버가 거절했습니다(${status}).`), { code: body.error || `http_${status}` });
  };
  // 결과는 { ok, value } 또는 { ok: false, code, message } 로 돌려준다(창으로 넘어가면 오류 코드가 사라지므로)
  const result = (fn) => async (...a) => { try { return { ok: true, value: await fn(...a) }; } catch (err) { return { ok: false, code: err.code || 'error', message: err.message }; } };
  ipcMain.handle('file:upload', result(async (e, { server, token, msgId, fileId }) => {
    const p = fileMap[fileId];
    if (!p) throw Object.assign(new Error('이 PC에 원본 파일이 없습니다.'), { code: 'no_local' });
    const { size } = await fsp.stat(p);
    const url = fileUrl(server, msgId);
    return new Promise((resolve, reject) => {
      const req = reqOf(url).request(url, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-length': size, 'content-type': 'application/octet-stream' } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { text += d; });
        res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(text)) : reject(serverError(res.statusCode, text))));
      });
      req.on('error', (err) => reject(Object.assign(new Error(`서버에 올리지 못했습니다: ${err.message}`), { code: 'net' })));
      let sent = 0, last = 0;
      const src = fs.createReadStream(p);
      src.on('data', (chunk) => {
        sent += chunk.length;
        if (Date.now() - last > 120 || sent === size) { last = Date.now(); if (!e.sender.isDestroyed()) e.sender.send('file:uploadProgress', { msgId, sent, total: size }); }
      });
      src.on('error', (err) => { req.destroy(); reject(Object.assign(new Error(`파일을 읽지 못했습니다: ${err.message}`), { code: 'read' })); });
      src.pipe(req);
    });
  }));
  ipcMain.handle('file:fetchStored', result(async (e, { server, token, msgId, fileId, name, size, previewEnds }) => {
    const url = fileUrl(server, msgId);
    const target = await (previewEnds ? photoCacheTarget(name, previewEnds) : downloadTarget(name));
    return new Promise((resolve, reject) => {
      const req = reqOf(url).get(url, { headers: { authorization: `Bearer ${token}` } }, (res) => {
        if (res.statusCode !== 200) {
          let text = ''; res.setEncoding('utf8');
          res.on('data', (d) => { text += d; });
          res.on('end', () => reject(serverError(res.statusCode, text)));
          return;
        }
        const total = Number(res.headers['content-length']) || size || 0;
        const out = fs.createWriteStream(target, { flags: 'wx' });
        let received = 0, last = 0;
        const fail = (err) => { out.destroy(); fsp.unlink(target).catch(() => {}); reject(Object.assign(new Error(`받다가 끊겼습니다: ${err.message}`), { code: 'net' })); };
        res.on('data', (chunk) => {
          received += chunk.length;
          if (Date.now() - last > 120) { last = Date.now(); if (!e.sender.isDestroyed()) e.sender.send('file:fetchProgress', { msgId, received, total }); }
        });
        res.on('aborted', () => fail(new Error('연결 끊김')));
        res.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          if (total && received !== total) return fail(new Error('크기가 다름'));
          fileMap[fileId] = target;
          saveFileMap();
          if (previewEnds) sweepPreviews();
          resolve({ path: target, url: pathToFileURL(target).href });
        });
        res.pipe(out);
      });
      req.on('error', (err) => reject(Object.assign(new Error(`서버에 연결하지 못했습니다: ${err.message}`), { code: 'net' })));
    });
  }));
  ipcMain.handle('file:saveAbort', async (_e, handle) => {
    const s = saves.get(handle); if (!s) return;
    saves.delete(handle);
    await s.fh.close().catch(() => {});
    await fsp.unlink(s.path).catch(() => {});
  });

  ipcMain.handle('theme:get', () => nativeTheme.themeSource);
  ipcMain.handle('theme:set', (_e, theme) => setTheme(theme));
  // 메시지 속 웹 주소는 기본 브라우저로 연다(http/https 만)
  ipcMain.handle('open:url', (_e, url) => (/^https?:\/\//i.test(String(url)) ? shell.openExternal(String(url)) : null));
  // ---------- 업데이트: 우리 서버에 등록된 새 설치 파일을 내려받아 조용히 설치하고 다시 켠다 ----------
  let downloadedUpdate = null;
  ipcMain.handle('app:info', () => ({ version: APP_VERSION, packaged: app.isPackaged, updated: process.argv.includes('--updated'), platform: process.env.SARANGBANG_PLATFORM || process.platform }));
  ipcMain.handle('update:download', async (e, { url, sha256, name }) => {
    if (!/^https?:\/\//i.test(String(url))) throw new Error('업데이트 주소가 올바르지 않습니다.');
    const dir = path.join(app.getPath('userData'), 'updates');
    await fsp.rm(dir, { recursive: true, force: true }); // 지난 설치 파일은 지운다
    await fsp.mkdir(dir, { recursive: true });
    const safe = path.basename(String(name || 'Sarangbang-Setup.exe')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    const target = path.join(dir, /\.exe$/i.test(safe) ? safe : `${safe}.exe`);
    const res = await fetch(String(url));
    if (!res.ok) throw new Error(res.status === 401 ? '로그인이 만료되어 받을 수 없습니다. 다시 로그인해 주세요.' : res.status === 404 ? '서버에 등록된 업데이트가 없습니다.' : `서버가 업데이트 파일을 주지 않았습니다(${res.status}).`);
    const total = Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    const out = fs.createWriteStream(target);
    let received = 0, lastSent = 0;
    try {
      for await (const chunk of res.body) {
        hash.update(chunk);
        received += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        if (Date.now() - lastSent > 100) { lastSent = Date.now(); if (!e.sender.isDestroyed()) e.sender.send('update:progress', { received, total }); }
      }
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    } catch (err) { out.destroy(); await fsp.rm(target, { force: true }); throw new Error(`내려받다가 끊겼습니다: ${err.message}`); }
    if (sha256 && hash.digest('hex') !== String(sha256).toLowerCase()) { await fsp.rm(target, { force: true }); throw new Error('받은 파일이 서버의 파일과 다릅니다(손상됨). 다시 시도해 주세요.'); }
    downloadedUpdate = target;
    return { path: target, size: received };
  });
  // silent: 설치 창 없이 같은 자리에 덮어 설치하고, 끝나면 새 버전을 켠다. 아니면 설치 창을 띄운다(조용한 설치가 안 됐을 때)
  //   --updated 켜져 있는 프로그램이 닫히기를 기다렸다가 설치 · /S 창 없이 · --force-run 끝나면 실행
  ipcMain.handle('update:run', async (_e, silent = true) => {
    if (!downloadedUpdate || !fs.existsSync(downloadedUpdate)) throw new Error('먼저 업데이트 파일을 받아야 합니다.');
    const args = silent ? ['--updated', '/S', '--force-run'] : ['--updated'];
    if (process.env.SARANGBANG_NO_RUN) return { skipped: true, path: downloadedUpdate, args }; // 자동 점검용
    const child = spawn(downloadedUpdate, args, { detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', (e) => reject(new Error(`설치 프로그램을 실행하지 못했습니다: ${e.message}`))); });
    child.unref();
    quitting = true;
    setTimeout(() => app.quit(), 300); // 이 프로그램은 닫는다(설치가 덮어쓸 수 있게)
    return { skipped: false };
  });

  // 사진 복사: 창이 원본을 읽어 PNG로 바꾼 뒤(어떤 형식이든) 클립보드에 그림으로 넣는다
  ipcMain.handle('file:bytes', async (_e, fileId) => { const p = fileMap[fileId]; return p ? fsp.readFile(p).catch(() => null) : null; });
  ipcMain.handle('clipboard:image', (_e, png) => {
    const img = nativeImage.createFromBuffer(Buffer.from(png));
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text)));
  ipcMain.handle('pasted:openFolder', () => shell.openPath(pastedDir()));
  ipcMain.handle('pasted:dir', () => pastedDir());
  ipcMain.handle('file:open', (_e, fileId) => fileMap[fileId] && shell.openPath(fileMap[fileId]));
  // 사진 다운로드(한 장 또는 여러 장): 다운로드\Sarangbang 에 저장. 이미 저장한 사진은 또 만들지 않는다
  const savedPhotos = new Map(); // fileId -> 저장한 위치
  let lastSaved = null;
  ipcMain.handle('file:savePhotos', async (_e, items) => {
    const out = { saved: 0, already: 0, failed: 0, name: '' };
    for (const { fileId, name } of items) {
      const src = fileMap[fileId];
      let to = savedPhotos.get(fileId);
      if (src && path.dirname(src) === path.join(app.getPath('downloads'), 'Sarangbang')) to = src;
      try {
        if (to && fs.existsSync(to)) out.already++;
        else {
          to = await downloadTarget(name);
          await fsp.copyFile(src, to, fs.constants.COPYFILE_EXCL);
          savedPhotos.set(fileId, to);
          if (isCached(src)) { fileMap[fileId] = to; saveFileMap(); } // 저장했으니 24시간이 지나도 이 파일로 계속 보인다
          out.saved++;
        }
        lastSaved = to;
        out.name = path.basename(to);
      } catch { out.failed++; }
    }
    return out;
  });
  ipcMain.handle('file:showSaved', () => { if (lastSaved) shell.showItemInFolder(lastSaved); });
  // 사진 미리보기의 '다른 위치에 저장': 저장할 곳을 골라 복사한다. 취소하면 null
  ipcMain.handle('file:saveCopy', async (e, fileId, name) => {
    const src = fileMap[fileId];
    if (!src || !fs.existsSync(src)) return { ok: false, message: '이 PC에 사진 파일이 없습니다. 대화창에서 다시 받아 주세요.' };
    const safe = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || '사진';
    const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), { title: '사진 저장', defaultPath: path.join(app.getPath('downloads'), safe) });
    if (r.canceled || !r.filePath) return null;
    try {
      if (path.resolve(r.filePath) !== path.resolve(src)) await fsp.copyFile(src, r.filePath);
      lastSaved = r.filePath;
      if (isCached(src)) { fileMap[fileId] = r.filePath; saveFileMap(); }
      return { ok: true, name: path.basename(r.filePath) };
    } catch (err) { return { ok: false, message: `저장하지 못했습니다: ${err.message}` }; }
  });
  ipcMain.handle('file:show', (_e, fileId) => fileMap[fileId] && shell.showItemInFolder(fileMap[fileId]));
}

// 이미 실행 중이면(트레이에 있으면) 새로 띄우지 않고 기존 창을 보여 준다
if (app.requestSingleInstanceLock()) {
  app.on('second-instance', showMain);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { /* 트레이에서 계속 실행 */ });
  app.whenReady().then(setup);
} else {
  app.quit();
}
