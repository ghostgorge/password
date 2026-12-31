// 只声明用到的几个接口
declare const chrome: {
  storage: { session: { get(k: string): Promise<Record<string, unknown>>; set(v: Record<string, unknown>): Promise<void>; remove(k: string): Promise<void> } };
  alarms: { create(name: string, o: { delayInMinutes: number }): Promise<void>; clear(name: string): Promise<boolean>; onAlarm: { addListener(f: (a: { name: string }) => void): void } };
  tabs: { query(q: object): Promise<{ id?: number; url?: string }[]>; create(o: { url: string }): Promise<unknown> };
  scripting: { executeScript<A extends unknown[], R>(o: { target: { tabId: number; allFrames?: boolean }; func: (...a: A) => R; args: A }): Promise<{ result?: R }[]> };
};
