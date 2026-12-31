// 端到端流程：真实服务端 + 真实浏览器。先 npm run build，再 node e2e/flow.mjs [截图目录]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const shots = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'yuepu-e2e-'));
const port = 18787;
const url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'apps/server/src/main.ts'], {
  env: { ...process.env, YUEPU_DATA: dir, YUEPU_INVITE: 'e2e-invite', PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('已启动') && r()));

const MASTER = 'pingguo-Taiyang-7429-he';
const browser = await chromium.launch();
const errors = [];
let step = '';
const ok = (s) => { step = s; console.log(`✓ ${s}`); };
async function open(opts) {
  const ctx = await browser.newContext({ locale: 'zh-CN', acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'], ...opts });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(`[${step}] ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && !/40[13]|INTERNET_DISCONNECTED/.test(m.text()) && errors.push(`[${step}] ${m.text()}`));
  await p.goto(url);
  return p;
}
const shot = async (p, n) => { if (shots) { await p.waitForTimeout(250); await p.screenshot({ path: join(shots, `${n}.png`) }); } };
const btn = (p, name, exact = true) => p.getByRole('button', { name, exact });

try {
  const pc = await open({ viewport: { width: 1280, height: 820 } });
  await pc.getByText('新建保险库').waitFor();
  await shot(pc, '01-welcome');
  await btn(pc, '新建保险库 第一次用钥谱选这个').click();
  await pc.getByLabel('主密码', { exact: true }).fill('123456');
  assert(await btn(pc, '新建').isDisabled());
  await pc.getByLabel('主密码', { exact: true }).fill(MASTER);
  await pc.getByLabel('再输一遍').fill(MASTER);
  await pc.getByLabel('这台设备叫什么').fill('书房电脑');
  await btn(pc, '新建').click();
  const key = await pc.locator('.keycard code').innerText();
  assert.match(key, /^YPK-/);
  await shot(pc, '02-key');
  await pc.getByLabel('我已经收好了').check();
  await btn(pc, '进入钥谱').click();
  ok('新建保险库，弱主密码被拦下，展示设备密钥');

  await btn(pc, '添加手机号').click();
  await pc.getByLabel('名称', { exact: true }).fill('尾号 8000 主号');
  await pc.getByLabel('号码', { exact: true }).fill('13800008000');
  await btn(pc, '保存').click();
  await pc.getByText('已保存').waitFor();

  const add = async (type, title, fn) => {
    await btn(pc, '添加').click();
    await pc.getByRole('dialog').getByRole('button', { name: type, exact: true }).click();
    await pc.getByLabel('名称', { exact: true }).fill(title);
    await fn();
    await btn(pc, '保存').click();
    await pc.getByRole('heading', { name: title, level: 1 }).waitFor();
  };
  const link = async (n, target, role) => {
    await btn(pc, '添加登录方式').click();
    await pc.getByLabel(`关联 ${n}`).selectOption({ label: target });
    if (role) await pc.getByLabel(`方式 ${n}`).selectOption({ label: role });
  };
  await add('账号', 'QQ 邮箱', async () => {
    await pc.getByLabel('用户名').fill('demo@example.com');
    await pc.getByLabel('密码', { exact: true }).fill('qiuTian-2024-lanqiu');
    await pc.getByLabel('类别').selectOption('email');
    await link(1, '尾号 8000 主号（13800008000）');
  });
  await add('账号', '微信', async () => { await pc.getByLabel('类别').selectOption('social'); await link(1, '尾号 8000 主号（13800008000）'); });
  await add('账号', '支付宝', async () => {
    await pc.getByLabel('密码', { exact: true }).fill('zhifu-SECRET-5521');
    await pc.getByLabel('类别').selectOption('payment');
    await pc.getByLabel('重要：', { exact: false }).check();
    await link(1, 'QQ 邮箱（demo@example.com）', '可找回密码');
    await link(2, '尾号 8000 主号（13800008000）', '二次验证');
  });
  await add('账号', '外卖', async () => { await link(1, '微信'); });
  await add('账号', '论坛', async () => {
    await pc.getByLabel('密码', { exact: true }).fill('qiuTian-2024-lanqiu');
    await pc.getByLabel('两步验证密钥').fill('JBSWY3DPEHPK3PXP');
    await link(1, 'QQ 邮箱（demo@example.com）', '可找回密码');
    await pc.getByLabel('网址').fill('https://bbs.example.com');
    await btn(pc, '添加到期日').click();
    await pc.getByLabel('提醒什么').fill('会员续费');
    const d = new Date(Date.now() + 3 * 864e5);
    await pc.getByLabel('到期日').fill(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  });
  await pc.getByText(/^\d{3} \d{3}$/).waitFor();
  await shot(pc, '03-detail');
  ok('添加手机号与账号，验证码正常显示');

  await add('账号', '云笔记', async () => {
    await pc.getByLabel('密码', { exact: true }).fill('abcdefg-XYZ-9Kq7');
    await pc.getByLabel('留一截', { exact: false }).check();
    await pc.getByLabel('给自己的提示').fill('老房子门牌');
    await shot(pc, '04-editor');
  });
  await btn(pc, '显示密码').click();
  assert.equal(await pc.locator('.secret').innerText(), 'abcdefg-XYZ-');
  await btn(pc, '复制密码').click();
  await pc.getByText('还要补上最后 4 位（老房子门牌）').waitFor();
  assert.equal(await pc.evaluate(() => navigator.clipboard.readText()), 'abcdefg-XYZ-');
  ok('留一截：库里和剪贴板里都没有最后 4 位');

  await pc.getByRole('link', { name: '支付宝' }).click();
  assert.equal(await pc.getByText('SECRET').count(), 0);
  await btn(pc, '输入主密码查看').click();
  await pc.getByRole('dialog').getByLabel('主密码').fill('wrong');
  await btn(pc, '确认').click();
  await pc.getByText('主密码不对').waitFor();
  await pc.getByRole('dialog').getByLabel('主密码').fill(MASTER);
  await btn(pc, '确认').click();
  await btn(pc, '显示密码').click();
  assert.equal(await pc.locator('.secret').innerText(), 'zhifu-SECRET-5521');
  ok('重要账号要再输主密码');

  await pc.getByRole('link', { name: '关系', exact: true }).click();
  await pc.getByRole('heading', { name: '“尾号 8000 主号”一旦失守，4 个账号会跟着失守' }).waitFor();
  await shot(pc, '05-relations');
  await btn(pc, '它丢了或被盗了').click();
  await pc.getByText('联系运营商，挂失这个号码', { exact: false }).click();
  await pc.getByText(/完成 1 \/ \d+/).first().waitFor();
  await shot(pc, '06-plan');
  ok('关系图推算正确，丢手机清单可打勾');

  await pc.getByRole('link', { name: '安全', exact: true }).click();
  await pc.getByRole('heading', { name: /重复使用/ }).waitFor();
  await shot(pc, '07-safety');
  await pc.getByRole('link', { name: /到期/ }).click();
  await pc.getByRole('heading', { name: '1 件事快到期了' }).waitFor();
  ok('安全检查找出重复密码，到期提醒生效');

  await pc.getByRole('link', { name: '设置', exact: true }).click();
  await btn(pc, '生成应急信封').click();
  await pc.getByRole('dialog').getByLabel('主密码').fill(MASTER);
  await btn(pc, '确认').click();
  await pc.locator('.share').nth(2).waitFor();
  const shares = await pc.locator('.share code').allInnerTexts();
  await shot(pc, '08-envelope');
  if (shots) { await pc.waitForTimeout(300); await pc.pdf({ path: join(shots, 'envelope.pdf'), format: 'A4' }); }
  pc.on('dialog', (d) => void d.accept());
  await btn(pc, '关闭').click();
  ok('应急信封生成三份碎片');

  await pc.getByLabel('邀请码').fill('bad');
  await btn(pc, '开启同步').click();
  await pc.getByText('邀请码不对').waitFor();
  await pc.getByLabel('邀请码').fill('e2e-invite');
  await btn(pc, '开启同步').click();
  await btn(pc, '添加设备').waitFor();
  await btn(pc, '添加设备').click();
  await pc.locator('img.qr').waitFor();
  const qr = join(dir, 'qr.png');
  writeFileSync(qr, Buffer.from((await pc.locator('img.qr').getAttribute('src')).split(',')[1], 'base64'));
  ok('开启同步，生成配对二维码');

  const phone = await open({ ...devices['Pixel 7'] });
  await shot(phone, '09-phone-welcome');
  await phone.getByText('加入已有的保险库').click();
  await btn(phone, '扫码').click();
  await phone.locator('#qr-image').setInputFiles(qr);
  await phone.getByLabel('主密码').fill(MASTER);
  await phone.getByLabel('这台设备叫什么').fill('我的手机');
  await btn(phone, '加入').click();
  await phone.getByRole('link', { name: '外卖' }).waitFor();
  await shot(phone, '10-phone-list');
  ok('手机识别二维码加入，拿到全部条目');

  const edit = async (p, pw) => {
    await p.getByRole('link', { name: '论坛' }).click();
    await btn(p, '编辑').click();
    await p.getByLabel('密码', { exact: true }).fill(pw);
    await btn(p, '保存').click();
    await p.getByText('已保存').waitFor();
  };
  await btn(pc, '关闭').click();
  await phone.context().setOffline(true);
  await edit(phone, 'phone-side-pass-1');
  await pc.getByRole('link', { name: '账号', exact: true }).click();
  await edit(pc, 'pc-side-pass-22');
  await pc.getByText('已同步').waitFor();
  await pc.waitForTimeout(2000);
  await phone.context().setOffline(false);
  await phone.getByText('在两台设备上都改过').waitFor();
  await shot(phone, '11-phone-conflict');
  assert((await phone.locator('.conflict').innerText()).includes('phone-side-pass-1'));
  await btn(phone, '换成这份').click();
  await phone.locator('.conflict').waitFor({ state: 'detached' });
  await phone.waitForTimeout(2500);
  await pc.reload();
  await pc.getByLabel('主密码').fill(MASTER);
  await btn(pc, '解锁').click();
  await pc.getByRole('link', { name: '论坛' }).click();
  await btn(pc, '显示密码').click();
  await pc.waitForFunction(() => document.querySelector('.secret')?.textContent === 'phone-side-pass-1');
  assert.equal(await pc.locator('.conflict').count(), 0);
  ok('离线冲突：两份都保留，选择后同步到电脑；刷新后需重新解锁');

  await phone.getByRole('link', { name: '关系', exact: true }).click();
  await phone.getByRole('link', { name: /3 个账号连着它/ }).click();
  await phone.waitForTimeout(300);
  await shot(phone, '12-phone-relations');
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '手机上不应横向滚动');

  await pc.getByRole('link', { name: '设置', exact: true }).click();
  const [dl] = await Promise.all([pc.waitForEvent('download'), btn(pc, '导出加密备份').click()]);
  const bak = join(dir, 'b.ypbak');
  await dl.saveAs(bak);
  const text = readFileSync(bak, 'utf8');
  for (const s of ['论坛', '支付宝', 'phone-side', '13800008000']) assert(!text.includes(s));
  await pc.locator('#import-csv').setInputFiles({ name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('name,url,username,password\n京东,https://jd.com,me,abc123\n') });
  await btn(pc, '导入').click();
  await pc.getByText('已导入 1 个账号').waitFor();
  await shot(pc, '13-settings');
  ok('备份文件无明文；CSV 导入成功');

  const rescue = await open({ viewport: { width: 1000, height: 900 }, colorScheme: 'dark' });
  await rescue.getByText('用应急碎片恢复').click();
  await rescue.getByLabel('第 1 份').fill(shares[0]);
  await rescue.getByLabel('第 2 份').fill(shares[2]);
  await rescue.getByText('备份文件', { exact: true }).click();
  await rescue.locator('#recover-file').setInputFiles(bak);
  await rescue.getByLabel('主密码', { exact: true }).fill('quanxin-de-Mima-8866');
  await rescue.getByLabel('再输一遍').fill('quanxin-de-Mima-8866');
  await btn(rescue, '恢复并重设主密码').click();
  await rescue.getByRole('link', { name: '支付宝' }).click();
  await btn(rescue, '输入主密码查看').click();
  await rescue.getByRole('dialog').getByLabel('主密码').fill('quanxin-de-Mima-8866');
  await btn(rescue, '确认').click();
  await btn(rescue, '显示密码').click();
  assert.equal(await rescue.locator('.secret').innerText(), 'zhifu-SECRET-5521');
  await shot(rescue, '14-dark');
  ok('忘记主密码：两份碎片加备份可恢复，含重要内容');

  const second = await pc.context().newPage();
  await second.goto(url);
  await second.getByLabel('主密码').fill(MASTER);
  await btn(second, '解锁').click();
  await second.getByRole('link', { name: '京东' }).waitFor();
  await pc.getByText('已在另一个标签页打开').waitFor();
  const stored = await second.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('yuepu'); q.onsuccess = () => r(q.result); });
    const all = (s) => new Promise((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
    return JSON.stringify([await all('meta'), await all('records'), { ...localStorage }]);
  });
  for (const s of ['论坛', '支付宝', 'SECRET', '13800008000', 'jd.com', MASTER]) assert(!stored.includes(s), `本机存储里出现了明文：${s}`);
  ok('第二个标签页打开时，第一个自动锁定；本机存储无明文');

  assert.deepEqual(errors, []);
  ok('全程没有脚本错误或 CSP 拦截');
} catch (e) {
  console.error(`\n✗ 在“${step}”之后失败\n`, e, errors);
  if (shots) for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: join(shots, `fail-${i}.png`) }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
