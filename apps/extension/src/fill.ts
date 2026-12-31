/** 注入到网页里执行，必须自成一体，不能引用外部变量。返回填了哪些框。 */
export function fillPage(username: string, password: string, domains: string[]): 'ok' | 'user-only' | 'none' | 'wrong-site' {
  // 点击到注入之间页面可能已经跳走，所以在页面里再核对一次网址
  const host = location.hostname.toLowerCase();
  if (!domains.some((d) => host === d || host.endsWith(`.${d}`))) return 'wrong-site';
  const usable = (e: HTMLInputElement) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return !e.disabled && !e.readOnly && r.width > 8 && r.height > 8 && s.visibility === 'visible' && Number(s.opacity) > 0.05;
  };
  const put = (e: HTMLInputElement, v: string) => {
    e.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(e, v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll('input')].filter(usable);
  const pw = inputs.find((e) => e.type === 'password' && !/new-password|one-time/.test(e.autocomplete));
  const texts = inputs.filter((e) => ['text', 'email', 'tel', ''].includes(e.type) && (!pw?.form || e.form === pw.form));
  const before = pw ? texts.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : texts;
  const named = before.filter((e) => /user|login|account|mail|phone|mobile|账号|帐号|用户|手机|邮箱/i.test([e.autocomplete, e.name, e.id, e.placeholder, e.getAttribute('aria-label')].join(' ')));
  const user = named[0] ?? (pw ? before.at(-1) : undefined);
  if (user && username) put(user, username);
  if (pw && password) put(pw, password);
  return pw && password ? 'ok' : user && username ? 'user-only' : 'none';
}
