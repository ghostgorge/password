// 对真实的 Have I Been Pwned 接口做一次核对（需要外网）
import assert from 'node:assert/strict';
import { breachCount, generateChars, DEFAULT_CHARS, ready } from '../packages/core/src/index.ts';

await ready();
assert(await breachCount('password') > 1_000_000);
assert.equal(await breachCount(generateChars(DEFAULT_CHARS).value), 0);
console.log('✓ 泄露检测：常见密码能查出，随机密码查不到');
