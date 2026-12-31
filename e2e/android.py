"""安卓模拟器上的完整流程：新建保险库 → 录入虚拟指纹 → 指纹解锁 → 在别的应用里自动填充。"""
import re, subprocess, sys, time
import xml.etree.ElementTree as ET

PKG = 'app.yuepu.android'
OUT = 'apps/android/android/app/build/outputs/apk'
MASTER = 'pingguoTaiyang7429he'
last = []

def adb(*a, check=False):
    return subprocess.run(['adb', *a], capture_output=True, text=True, check=check, timeout=120).stdout
def sh(c): return adb('shell', c)

def nodes():
    global last
    sh('uiautomator dump /sdcard/ui.xml')
    raw = sh('cat /sdcard/ui.xml')
    try: last = [n.attrib for n in ET.fromstring(raw[raw.index('<?xml'):]).iter('node')]
    except (ValueError, ET.ParseError): return []
    return last
def label(n): return (n.get('text') or n.get('content-desc') or '').strip()
def center(n):
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', n['bounds']))
    return (x1 + x2) // 2, (y1 + y2) // 2, y2
def find(pred, wait=30, why=''):
    end = time.time() + wait
    while time.time() < end:
        for n in nodes():
            if pred(n) and center(n)[2] > 0: return n
        time.sleep(0.5)
    raise SystemExit(f'✗ 等不到：{why}\n当前界面：{[label(n) for n in last if label(n)]}')
def text(t, cls='', wait=30): return find(lambda n: t in label(n) and cls in n.get('class', ''), wait, t)
def exact(t, cls='', wait=30): return find(lambda n: label(n) == t and cls in n.get('class', ''), wait, t)
def tap(n):
    x, y, _ = center(n); sh(f'input tap {x} {y}'); time.sleep(0.8)
def scroll_to(t, cls=''):
    """滚到完整出现在屏幕中间为止，避免点到被底部导航盖住的位置"""
    for _ in range(14):
        for n in nodes():
            x1, y1, x2, y2 = map(int, re.findall(r'\d+', n['bounds']))
            if t in label(n) and cls in n.get('class', '') and y2 - y1 > 30 and y1 > 200 and y2 < 2150: return n
        sh('input swipe 540 1500 540 900 400'); time.sleep(0.8)
    raise SystemExit(f'✗ 滚动后仍找不到：{t}\n当前界面：{[label(n) for n in last if label(n)]}')
def field(name):
    """标签文字后面紧跟着的那个输入框"""
    prev = ''
    for n in nodes():
        if n.get('class') == 'android.widget.EditText':
            if prev == name or n.get('hint') == name: return n
        elif label(n): prev = label(n)
    return None
def edit(name, value):
    for _ in range(12):
        n = field(name)
        if n and n.get('focused') == 'true': break
        if n: tap(n)
        else: time.sleep(0.8)
    else: raise SystemExit(f'✗ 输入框没有获得焦点：{name}\n当前界面：{[label(n) for n in last if label(n)]}')
    sh(f"input text '{value}'"); time.sleep(0.6)
    got = len((field(name) or {}).get('text', ''))
    if got != len(value): raise SystemExit(f'✗ “{name}”应有 {len(value)} 个字，实际 {got}')
def finger(title):
    """等系统的指纹框真的弹出来再按，按空的话框会一直留在那里"""
    exact(title); time.sleep(1); touch()
    end = time.time() + 15
    while time.time() < end:
        ns = nodes()
        if ns and not any(label(n) == title for n in ns): return
        touch()
    raise SystemExit(f'✗ 指纹框没有关闭：{title}')
def touch():
    adb('emu', 'finger', 'touch', '1'); time.sleep(0.4); adb('emu', 'finger', 'remove'); time.sleep(0.8)
def ok(s): print('✓', s, flush=True)

def prints():
    """系统里已录入的指纹数；传感器还没就绪时返回 None"""
    m = re.search(r'"count":\s*(\d+)', sh('dumpsys fingerprint'))
    return int(m[1]) if m else None
def enroll():
    end = time.time() + 60
    while prints() is None and time.time() < end: time.sleep(2)
    print('指纹传感器：', '就绪' if prints() is not None else '60 秒内没有就绪', flush=True)
    sh('locksettings set-pin 1111')
    for attempt in range(3):
        sh('am start -a android.settings.FINGERPRINT_ENROLL')
        for _ in range(45):
            time.sleep(1)
            ns = nodes()
            pin = next((n for n in ns if n.get('class') == 'android.widget.EditText'), None)
            done = next((n for n in ns if label(n).lower() in ('done', '完成')), None)
            go = next((n for n in ns if label(n).lower() in ('more', 'i agree', 'agree', 'next', 'start', 'continue') and n.get('clickable') == 'true'), None)
            if done: tap(done); break
            if pin: tap(pin); sh('input text 1111'); sh('input keyevent 66')
            elif go: tap(go)
            else: touch()
        seen = [label(n) for n in last if label(n)][:12]
        sh('input keyevent 3')
        if prints(): return
        print(f'! 第 {attempt + 1} 次没有录入指纹，当时界面：{seen}', flush=True)
    raise SystemExit('✗ 模拟器录不进指纹，后面的步骤无法测试\n' + sh('dumpsys fingerprint')[:1500] + sh('dumpsys biometric')[:1500])

adb('install', '-r', f'{OUT}/release/app-release.apk', check=True)
adb('install', '-r', f'{OUT}/androidTest/debug/app-debug-androidTest.apk', check=True)
adb('logcat', '-c')
sh('settings put secure show_ime_with_hard_keyboard 0')
enroll()
try:
    sh(f'am start -W -n {PKG}/.MainActivity')
    tap(text('新建保险库', wait=90)); ok('界面已渲染')
    edit('主密码', MASTER); edit('再输一遍', MASTER)
    tap(scroll_to('新建', 'Button'))
    text('YPK-', wait=60); ok('新建保险库（Argon2 在手机内核里运行正常）')
    tap(scroll_to('我已经收好了', 'CheckBox')); tap(scroll_to('进入钥谱', 'Button'))

    tap(exact('添加', 'Button')); tap(exact('账号', 'Button'))
    edit('名称', 'demo'); edit('用户名', 'zhang'); edit('密码', 'fillme-12345')
    tap(exact('保存', 'Button')); text('zhang'); ok('保存账号')

    tap(exact('设置'))
    box = lambda t: scroll_to(t, 'CheckBox')
    b = box('指纹解锁')
    assert b.get('enabled') == 'true', f'指纹解锁不可用：{label(b)}'
    tap(b); finger('开启指纹解锁'); time.sleep(1)
    assert box('指纹解锁').get('checked') == 'true', '指纹解锁没有开启'
    ok('原生桥接可用，指纹解锁已开启')
    sh(f'settings put secure autofill_service {PKG}/{PKG}.YuepuAutofillService')
    tap(box('自动填充')); time.sleep(3)
    sh(f'am start -W -n {PKG}/.MainActivity'); time.sleep(1)
    assert box('自动填充').get('checked') == 'true', '自动填充没有开启'

    for _ in range(6): sh('input swipe 540 900 540 1700 200')
    tap(exact('锁定', 'Button')); finger('解锁钥谱')
    exact('锁定', 'Button', wait=20); ok('锁定后用指纹解锁成功')

    sh(f'am force-stop {PKG}')
    sh(f'am start -W -n {PKG}.test/{PKG}.FakeLoginActivity'); time.sleep(2)
    user = find(lambda n: label(n) == 'account' or n.get('hint') == 'account', why='假登录页')
    tap(user)
    tap(exact('用钥谱填充')); text('取消', wait=20)  # 指纹框的标题和填充项同名，靠“取消”按钮辨认
    time.sleep(1); touch()
    tap(text('demo', wait=20))
    tap(text('确认填充', 'Button')); time.sleep(2)
    got = [label(n) for n in nodes() if n['class'] == 'android.widget.EditText']
    assert got == ['zhang', 'fillme-12345'], f'填充结果不对：{got}'
    ok('在别的应用里：验证指纹、确认应用、填入用户名和密码')
except (SystemExit, AssertionError, Exception) as e:
    print(e if isinstance(e, SystemExit) else f'✗ {e!r}', '\n界面：', [label(n) for n in last if label(n)][:40])
    print(adb('logcat', '-d', '-t', '400', 'AndroidRuntime:E', 'chromium:W', 'Capacitor:W', 'AutofillManagerService:W', 'AutofillSession:W', 'BiometricService:W', 'keystore2:W', '*:S')[-6000:])
    sys.exit(1)
