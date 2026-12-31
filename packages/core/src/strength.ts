import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import { adjacencyGraphs, dictionary } from '@zxcvbn-ts/language-common';

let checker: ZxcvbnFactory | null = null;

const COMMON_CN = ['woaini', 'woaini1314', '5201314', '1314520', 'qq123456', 'a123456', 'mima', 'mima123', 'nihao', 'nihao123', 'wang', 'zhang', 'wangyi', 'taobao', 'weixin', 'zhifubao', '147258369', 'aini1314'];

/** 0 极弱 … 4 很强。userInputs 传入手机号、用户名等，密码里包含它们会被扣分。 */
export function strengthOf(password: string, userInputs: string[] = []): number {
  if (!password) return 0;
  checker ??= new ZxcvbnFactory({ dictionary: { ...dictionary, cn: COMMON_CN }, graphs: adjacencyGraphs });
  return checker.check(password.slice(0, 128), userInputs.filter(Boolean)).score;
}

export const STRENGTH_LABEL = ['极弱', '弱', '一般', '强', '很强'];
