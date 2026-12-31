/**
 * 插件弹窗一失焦就会关闭，所以解锁后的密钥放进 storage.session：
 * 它只在内存里、网页读不到、浏览器退出即清空。闲置到点由后台闹钟清除。
 */
const KEY = 'unlocked';

export const remember = async (key: string, minutes: number): Promise<void> => {
  await chrome.storage.session.set({ [KEY]: key });
  await touch(minutes);
};
export const touch = async (minutes: number): Promise<void> => {
  if (minutes) await chrome.alarms.create('lock', { delayInMinutes: minutes });
  else await chrome.alarms.clear('lock');
};
export const recall = async (): Promise<string | null> => ((await chrome.storage.session.get(KEY))[KEY] as string | undefined) ?? null;
export const forget = (): Promise<void> => chrome.storage.session.remove(KEY);
