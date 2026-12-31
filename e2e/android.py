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
def tap(n):
    x, y, _ = center(n); sh(f'input tap {x} {y}'); time.sleep(0.8)
def edit(i, value):
    """第 i 个输入框"""
    box = lambda: [n for n in nodes() if n.get('class') == 'android.widget.EditText']
    end = time.time() + 20
    while len(box()) <= i and time.time() < end: time.sleep(0.5)
    tap([n for n in last if n.get('class') == 'android.widget.EditText'][i])
    sh(f"input text '{value}'"); time.sleep(0.5)
    if 'mInputShown=true' in sh('dumpsys input_method'): sh('input keyevent 111'); time.sleep(0.6)
def touch():
    adb('emu', 'finger', 'touch', '1'); time.sleep(0.4); adb('emu', 'finger', 'remove'); time.sleep(0.8)
def ok(s): print('✓', s, flush=True)

def enroll():
    sh('locksettings set-pin 1111')
    sh('am start -a android.settings.FINGERPRINT_ENROLL')
    for _ in range(45):
        time.sleep(1)
        ns = nodes()
        words = [label(n).lower() for n in ns]
        if any(w in ('done', '完成') for w in words):
            tap(next(n for n in ns if label(n).lower() in ('done', '完成'))); break
        pin = next((n for n in ns if n.get('class') == 'android.widget.EditText'), None)
        go = next((n for n in ns if label(n).lower() in ('more', 'i agree', 'agree', 'next', 'start', 'continue') and n.get('clickable') == 'true'), None)
        if pin: tap(pin); sh('input text 1111'); sh('input keyevent 66')
        elif go: tap(go)
        else: touch()
    sh('input keyevent 3')

adb('install', '-r', f'{OUT}/debug/app-debug.apk', check=True)
adb('install', '-r', f'{OUT}/androidTest/debug/app-debug-androidTest.apk', check=True)
adb('logcat', '-c')
enroll()
try:
    sh(f'am start -W -n {PKG}/.MainActivity')
    tap(text('新建保险库', wait=90)); ok('界面已渲染')
    edit(0, MASTER); edit(1, MASTER)
    sh('input swipe 500 1500 500 700'); time.sleep(1)
    tap(find(lambda n: label(n) == '新建' and n['class'].endswith('Button'), why='新建按钮'))
    text('YPK-', wait=60); ok('新建保险库（Argon2 在手机内核里运行正常）')
    sh('input swipe 500 1700 500 500'); time.sleep(1)
    tap(text('我已经收好了')); tap(text('进入钥谱', 'Button'))

    tap(text('添加', 'Button')); tap(find(lambda n: label(n) == '账号' and n['class'].endswith('Button'), why='账号类型'))
    edit(0, 'demo'); edit(1, 'zhang'); edit(2, 'fillme-12345')
    tap(text('保存', 'Button')); text('zhang'); ok('保存账号')

    tap(text('设置'))
    for _ in range(12):
        if any('指纹解锁' in label(n) for n in nodes()): break
        sh('input swipe 500 1600 500 700'); time.sleep(0.6)
    box = lambda t: find(lambda n: t in label(n) and n['class'].endswith('CheckBox'), why=t)
    tap(box('指纹解锁')); time.sleep(2); touch(); time.sleep(2)
    assert box('指纹解锁').get('checked') == 'true', '指纹解锁没有开启'
    ok('原生桥接可用，指纹解锁已开启')
    sh(f'settings put secure autofill_service {PKG}/{PKG}.YuepuAutofillService')
    tap(box('自动填充')); time.sleep(3)
    sh(f'am start -W -n {PKG}/.MainActivity'); time.sleep(1)
    assert box('自动填充').get('checked') == 'true', '自动填充没有开启'

    tap(text('锁定')); time.sleep(3); touch()
    text('zhang' if not any('多设备同步' in label(n) for n in nodes()) else '多设备同步', wait=20); ok('锁定后用指纹解锁成功')

    sh(f'am force-stop {PKG}')
    sh(f'am start -W -n {PKG}.test/{PKG}.FakeLoginActivity'); time.sleep(2)
    user = find(lambda n: label(n) == 'account' or n.get('hint') == 'account', why='假登录页')
    x, _, bottom = center(user)
    tap(user); time.sleep(3)
    # 下拉项在独立窗口里，界面树看不到，按位置点输入框正下方
    sh(f'input tap {x} {bottom + 70}'); time.sleep(3)
    touch()
    tap(text('demo', wait=20))
    tap(text('确认填充', 'Button')); time.sleep(2)
    got = [label(n) for n in nodes() if n['class'] == 'android.widget.EditText']
    assert got == ['zhang', 'fillme-12345'], f'填充结果不对：{got}'
    ok('在别的应用里：验证指纹、确认应用、填入用户名和密码')
except (SystemExit, AssertionError, Exception) as e:
    print('✗', e, '\n界面：', [label(n) for n in last if label(n)][:40])
    print(adb('logcat', '-d', '-t', '4000', '*:W')[-9000:])
    sys.exit(1)
