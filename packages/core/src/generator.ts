import { randomInt } from './crypto.ts';

export interface CharOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  /** 去掉 0O1lI 这类看不清的字符 */
  avoidAmbiguous: boolean;
}

export const DEFAULT_CHARS: CharOptions = { length: 18, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true };

const pickFrom = (s: string | string[]) => s[randomInt(s.length)];

export function generateChars(o: CharOptions): { value: string; bits: number } {
  let sets = [
    o.upper && 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    o.lower && 'abcdefghijklmnopqrstuvwxyz',
    o.digits && '0123456789',
    o.symbols && '!@#$%^&*-_=+?',
  ].filter((s): s is string => Boolean(s));
  if (!sets.length) throw new Error('至少选择一种字符');
  if (o.avoidAmbiguous) sets = sets.map((s) => s.replace(/[0O1lI]/g, ''));
  const length = Math.max(o.length, sets.length);
  const all = sets.join('');
  // 整串均匀抽取，不满足“每类至少一个”就整串重抽，这样合格密码之间仍然等概率
  for (;;) {
    const value = Array.from({ length }, () => pickFrom(all)).join('');
    if (sets.every((s) => [...value].some((c) => s.includes(c)))) {
      return { value, bits: Math.floor(length * Math.log2(all.length)) };
    }
  }
}

// 拼音音节：中文使用者念得出、记得住，也便于在电视、路由器上手工输入
const SYLLABLES = (
  'ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ca cai can cang cao ce cen ceng cha chai chan ' +
  'chang chao che chen cheng chi chong chou chu chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo ' +
  'da dai dan dang dao de deng di dian diao die ding diu dong dou du duan dui dun duo en er fa fan fang fei fen feng ' +
  'fo fou fu ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo ha hai han hang hao he ' +
  'hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue ' +
  'jun ka kai kan kang kao ke ken keng kong kou ku kua kuai kuan kuang kui kun kuo la lai lan lang lao le lei leng li ' +
  'lian liang liao lie lin ling liu long lou lu luan lun luo ma mai man mang mao mei men meng mi mian miao mie min ' +
  'ming miu mo mou mu na nai nan nang nao nei nen neng ni nian niang niao nie nin ning niu nong nu nuan nuo ou pa pai ' +
  'pan pang pao pei pen peng pi pian piao pie pin ping po pou pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan ' +
  'que qun ran rang rao re ren reng ri rong rou ru ruan rui run ruo sa sai san sang sao se sen seng sha shai shan shang ' +
  'shao she shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ta tai tan ' +
  'tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen weng wo wu xi xia xian ' +
  'xiang xiao xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yong you yu yuan yue yun za zai zan ' +
  'zang zao ze zen zeng zha zhai zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun ' +
  'zhuo zi zong zou zu zuan zui zun zuo'
).split(' ');

export function generatePinyin(words: number): { value: string; bits: number } {
  const n = Math.max(4, words);
  const parts = Array.from({ length: n }, () => pickFrom(SYLLABLES));
  const num = String(randomInt(100)).padStart(2, '0');
  return { value: `${parts.join('-')}-${num}`, bits: Math.floor(n * Math.log2(SYLLABLES.length) + Math.log2(100)) };
}
