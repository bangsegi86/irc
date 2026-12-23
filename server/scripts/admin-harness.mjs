// 점검용: 서버를 켜고, 표준 입력으로 받은 관리 명령(JSON 한 줄)을 실행해 결과를 한 줄로 돌려준다.
// 클라이언트 점검(client/test/smoke-admin.js)이 관리자 화면 대신 이걸로 관리 기능을 누른다.
import readline from 'node:readline';
import { startServer } from '../src/server.js';

const files = process.env.FILE_DIR ? { dir: process.env.FILE_DIR, maxMB: Number(process.env.FILE_MB) || 10, days: 2 } : {};
let offset = 0; // {cmd:'clock', offset}: 서버 시계를 옮겨 '예전에 보낸 메시지'를 만든다
const server = startServer({ port: Number(process.env.PORT || 7192), host: '127.0.0.1', log: { enabled: false }, files, clock: () => Date.now() + offset });
const byNick = (nick) => server.admin.users().find((u) => u.nick === nick);
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let out;
  try {
    const c = JSON.parse(line);
    const a = server.admin;
    if (c.cmd === 'requests') out = a.requests();
    else if (c.cmd === 'reset') out = a.resetPassword(byNick(c.nick).id);
    else if (c.cmd === 'suspend') out = a.setSuspended(byNick(c.nick).id, c.on);
    else if (c.cmd === 'logout') out = a.logout(byNick(c.nick).id);
    else if (c.cmd === 'deleteRoom') out = a.deleteRoom(a.rooms().find((r) => r.name === c.name).id);
    else if (c.cmd === 'clock') offset = c.offset;
    else throw new Error('unknown');
    out = { ok: true, result: out ?? null };
  } catch (e) { out = { ok: false, error: e.message }; }
  process.stdout.write(JSON.stringify(out) + '\n');
});
process.stdout.write('{"ready":true}\n');
