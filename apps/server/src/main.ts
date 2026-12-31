import { mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { inviteCode, openDb } from './db.ts';

const dataDir = resolve(process.env.YUEPU_DATA ?? 'data');
const webRoot = resolve(process.env.YUEPU_WEB ?? join(import.meta.dirname, '../../web/dist'));
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '0.0.0.0';

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const db = openDb(join(dataDir, 'yuepu.db'));
const invite = inviteCode(db);
const app = createApp({ db, invite, webRoot: existsSync(webRoot) ? webRoot : undefined, trustProxy: process.env.TRUST_PROXY === '1' });

app.listen(port, host, () => {
  console.log(`钥谱同步服务已启动：http://${host}:${port}`);
  console.log(`邀请码（首次开启同步时填写）：${invite}`);
  if (!existsSync(webRoot)) console.log('没有找到网页端文件，只提供同步接口。先运行 npm run build 可一并提供网页端。');
});

const stop = () => app.close(() => { db.close(); process.exit(0); });
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
