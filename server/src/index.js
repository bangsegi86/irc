// 사랑방 서버 실행 파일
import { mkdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { startServer } from './server.js';

const port = Number(process.env.PORT) || 7070;
const dbPath = resolve(process.env.DATA_DIR || './data', 'sarangbang.db');
mkdirSync(dirname(dbPath), { recursive: true });

// 기록(로그): LOG=off 로 끌 수 있다. 기본은 켜짐. 메시지 내용은 남기지 않는다.
const logOn = !/^(off|0|false|no)$/i.test(process.env.LOG || 'on');
const logDir = resolve(dirname(dbPath), 'logs');
const logDays = process.env.LOG_DAYS === undefined ? 14 : Number(process.env.LOG_DAYS) || 0;

const server = startServer({
  port,
  dbPath,
  serverPassword: process.env.SERVER_PASSWORD || '',
  retentionDays: Number(process.env.RETENTION_DAYS) || 0,
  log: { enabled: logOn, dir: logDir, days: logDays },
  updatesDir: resolve(dirname(dbPath), 'updates'),
  // 작은 파일 서버 보관: FILE_STORE=off 로 끔. 파일 하나 FILE_STORE_MB(기본 10), 보관 FILE_STORE_DAYS(기본 2일 뒤 0시), 전체 FILE_STORE_TOTAL_MB(기본 2048)
  files: {
    dir: resolve(dirname(dbPath), 'files'),
    enabled: !/^(off|0|false|no)$/i.test(process.env.FILE_STORE || 'on'),
    maxMB: Number(process.env.FILE_STORE_MB) || 10,
    days: Number(process.env.FILE_STORE_DAYS) || 2,
    totalMB: Number(process.env.FILE_STORE_TOTAL_MB) || 2048,
  },
});

server.ready.then(() => {
  console.log('사랑방 서버가 켜졌습니다.');
  console.log(`  데이터 위치 : ${dbPath}`);
  console.log(`  접속 암호   : ${process.env.SERVER_PASSWORD ? '설정됨' : '없음'}`);
  console.log(`  파일 보관   : ${/^(off|0|false|no)$/i.test(process.env.FILE_STORE || 'on') ? '끔' : `${Number(process.env.FILE_STORE_MB) || 10}MB 이하 파일을 ${Number(process.env.FILE_STORE_DAYS) || 2}일 뒤 0시까지`}`);
  console.log(`  기록(로그)  : ${logOn ? `켜짐 → ${logDir} (${logDays > 0 ? `${logDays}일 보관` : '계속 보관'}, 메시지 내용은 남기지 않음)` : '꺼짐 (LOG=on 으로 켤 수 있음)'}`);
  console.log('  클라이언트에 입력할 주소:');
  console.log(`    이 PC에서      ws://localhost:${port}`);
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal) console.log(`    같은 네트워크  ws://${ni.address}:${port}`);
  }
  console.log('끄려면 Ctrl+C 를 누르세요.');
}).catch((e) => {
  console.error(e.code === 'EADDRINUSE' ? `포트 ${port}를 다른 프로그램이 쓰고 있습니다. PORT 값을 바꿔 주세요.` : e);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().then(() => process.exit(0)));
