// 浏览器插件：真实 Chromium 加载插件，配对、解锁、填充。先构建网页端和插件
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { fillPage } from '../apps/extension/src/fill.ts';
import { MemoryStorage, Vault, newItem } from '../packages/core/src/index.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = mkdtempSync(join(tmpdir(), 'yuepu-ext-'));
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'apps/server/src/main.ts'], { env: { ...process.env, YUEPU_DATA: dir, YUEPU_INVITE: 'inv', PORT: '18789', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('已启动') && r()));
const site = createServer((_q, s) => { s.setHeader('Content-Type', 'text/html'); s.end('<form><input name="q" placeholder="search"><input name="account"><input type="password" id="p"></form>'); }).listen(18790);
const ext = resolve('apps/extension/dist');
let ctx;
try {
  const v = await Vault.create(new MemoryStorage(), 'pw-master', '电脑', { ops: 1, memKiB: 8192 });
  const add = (title, url, password, patch = {}) => v.save(newItem('login', { title, username: `${title}-user`, urls: [url], ...patch }), { fields: { password }, history: [] });
  await add('甲站', 'http://a.example.test:18790', 'pass-A');
  await add('乙站', 'http://other.test', 'pass-B');
  await add('甲站重要', 'http://a.example.test', 'pass-IMP', { level: 'important' });
  await v.enableSync('http://127.0.0.1:18789', 'inv');

  ctx = await chromium.launchPersistentContext(join(dir, 'chrome'), { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP *.test 127.0.0.1'] });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  const page = ctx.pages()[0];
  await page.goto('http://a.example.test:18790/');
  const run = (...a) => page.evaluate(`(${fillPage})(...${JSON.stringify(a)})`);
  assert.equal(await run('u', 'p', ['evil.test']), 'wrong-site');
  assert.equal(await run('u', 'p', ['ample.test']), 'wrong-site');
  assert.equal(await page.locator('#p').inputValue(), '');
  assert.equal(await run('zhang', 'pass-A', ['example.test']), 'ok');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input')].map((e) => e.value)), ['', 'zhang', 'pass-A']);
  console.log('✓ 填充：认准用户名和密码框，不碰搜索框，网址不符不填');
  // 弹窗只能由真人点击工具栏打开，测试里改成独立标签页，并让“当前标签页”指向登录页
  const openPopup = async () => {
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript(() => { const q = chrome.tabs.query.bind(chrome.tabs); chrome.tabs.query = async () => [{ ...(await q({})).find((t) => t.index === 0), url: 'http://a.example.test:18790/' }]; });
    await p.goto(`chrome-extension://${id}/popup.html`);
    return Object.assign(p, { errs });
  };
  let pop = await openPopup();
  await pop.getByLabel('配对码').fill((await v.createPairing()).text);
  await pop.getByLabel('主密码').fill('wrong');
  await pop.getByRole('button', { name: '连接' }).click();
  await pop.getByText('主密码不对').waitFor();
  await pop.getByLabel('主密码').fill('pw-master');
  await pop.getByRole('button', { name: '连接' }).click();
  await pop.getByText('example.test 的账号').waitFor();
  assert.deepEqual(await pop.locator('.hits b').allInnerTexts(), ['甲站', '甲站重要']);
  console.log('✓ 配对成功，只列出当前网站的账号');
  if (process.argv[2]) await pop.screenshot({ path: process.argv[2], clip: { x: 0, y: 0, width: 380, height: 420 } });
  await pop.close();
  pop = await openPopup();
  await pop.getByText('example.test 的账号').waitFor();
  console.log('✓ 关掉再打开仍是解锁状态');
  await pop.getByLabel('搜索').fill('乙站');
  await pop.getByText('找到 1 个').waitFor();
  assert.equal(await pop.getByRole('button', { name: '填充' }).count(), 0);
  console.log('✓ 别的网站的账号不提供填充');
  await pop.getByRole('button', { name: '锁定' }).click();
  await pop.getByText('解锁钥谱').waitFor();
  await pop.close();
  pop = await openPopup();
  await pop.getByText('解锁钥谱').waitFor();
  assert.deepEqual(pop.errs, []);
  console.log('✓ 锁定后需要重新输入主密码');
} catch (e) { console.error('✗', e); process.exitCode = 1; } finally { await ctx?.close(); site.close(); server.kill(); }
