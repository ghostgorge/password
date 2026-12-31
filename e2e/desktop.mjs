// 桌面端冒烟（Linux）：需要 webkit2gtk-driver。用法：xvfb-run node e2e/desktop.mjs <可执行文件> [截图]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bin = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'yuepu-desk-'));
const env = { ...process.env, HOME: dir, XDG_RUNTIME_DIR: dir, XDG_DATA_HOME: join(dir, 'data'), TAURI_WEBVIEW_AUTOMATION: 'true', LIBGL_ALWAYS_SOFTWARE: '1' };
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'apps/server/src/main.ts'], { env: { ...env, YUEPU_DATA: dir, YUEPU_INVITE: 'inv', PORT: '18788', HOST: '127.0.0.1' }, stdio: 'ignore' });
const driver = spawn('WebKitWebDriver', ['--port=14444'], { env, stdio: 'ignore' });
const wd = async (method, path, body) => {
  const r = await fetch(`http://127.0.0.1:14444${path}`, { method, body: body && JSON.stringify(body) });
  const { value } = await r.json();
  if (value?.error) throw new Error(`${value.error}: ${value.message}`);
  return value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let s;
const js = (script, ...args) => wd('POST', `/session/${s}/execute/async`, { script: `const done = arguments[arguments.length - 1]; (async (...a) => { ${script} })(...arguments).then(done, (e) => done('ERR ' + e));`, args });
const start = async () => {
  for (let i = 0; ; i++) {
    try { s = (await wd('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin } } } })).sessionId; break; } catch (e) { if (i > 20) throw e; await sleep(300); }
  }
};
// 页面内的小工具：等元素、点按钮、填表
const H = `
  const until = async (f) => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('超时：' + f + document.body.innerText.slice(0, 300)); };
  const click = async (t) => (await until(() => [...document.querySelectorAll('button,a,label')].reverse().find((b) => b.innerText.trim().startsWith(t) && !b.disabled))).click();
  const fill = async (sel, v) => { const e = await until(() => document.querySelector(sel)); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })); };
`;
try {
  await start();
  const key = await js(`${H}
    await click('新建保险库'); await fill('#new-password', 'pingguo-Taiyang-7429'); await fill('#new-password-2', 'pingguo-Taiyang-7429'); await fill('#device-name', '桌面'); await click('新建');
    const k = (await until(() => document.querySelector('.keycard code'))).innerText;
    await click('我已经收好了'); await click('进入钥谱'); await click('添加手机号'); await fill('#e-user', '13800008000'); await click('保存'); await until(() => document.body.innerText.includes('已保存')); return k;`);
  assert.match(key, /^YPK-/);
  console.log('✓ 新建保险库并保存条目');
  const clip = await js(`${H} (await until(() => document.querySelector('.facts [aria-label="复制"]'))).click(); await new Promise((r) => setTimeout(r, 500)); return window.__TAURI__.clipboardManager.readText();`);
  assert.equal(clip, '13800008000');
  console.log('✓ 系统剪贴板可用');
  const sync = await js(`${H} await click('设置'); await fill('#sync-url', 'http://127.0.0.1:18788'); await fill('#sync-invite', 'inv'); await click('开启同步'); await until(() => document.querySelector('.devices li')); return document.querySelector('.devices').innerText;`);
  assert.match(sync, /桌面/);
  console.log('✓ 连上同步服务器');
  const denied = await js(`try { await window.__TAURI__.core.invoke('plugin:opener|open_url', { url: 'file:///etc/passwd' }); return 'allowed'; } catch (e) { return String(e); }`);
  assert.match(denied, /not allowed/);
  console.log('✓ 页面不能直接调用打开程序等系统能力');
  if (process.argv[3]) writeFileSync(process.argv[3], Buffer.from(await wd('GET', `/session/${s}/screenshot`), 'base64'));
  await wd('DELETE', `/session/${s}`);
  await sleep(1000);
  await start();
  const again = await js(`${H} await fill('#unlock-password', 'pingguo-Taiyang-7429'); await click('解锁'); await click('账号'); await until(() => document.querySelector('.rows b')); return document.querySelector('.rows').textContent;`);
  assert.match(again, /我的手机号/);
  console.log('✓ 重启后用主密码解锁，数据还在');
  await wd('DELETE', `/session/${s}`);
} catch (e) { console.error('✗', e); process.exitCode = 1; } finally { driver.kill(); server.kill(); }
