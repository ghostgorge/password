#!/usr/bin/env bash
# 安卓冒烟：装上 APK，确认界面真的渲染出来、自动填充服务能被系统选中、进程没有崩溃
set -euo pipefail
PKG=app.yuepu.android
adb install -r apps/android/android/app/build/outputs/apk/debug/app-debug.apk
adb logcat -c
adb shell am start -W -n $PKG/.MainActivity
ok=
for _ in $(seq 40); do
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  if adb shell cat /sdcard/ui.xml 2>/dev/null | grep -q '新建保险库'; then ok=1; break; fi
  sleep 3
done
adb logcat -d -s AndroidRuntime:E chromium:E Capacitor:E | tail -40
[ -n "$ok" ] || { echo '界面没有渲染出来'; adb shell cat /sdcard/ui.xml | head -c 3000; exit 1; }
echo '✓ 界面已渲染'
adb shell settings put secure autofill_service $PKG/$PKG.YuepuAutofillService
sleep 2
adb shell dumpsys autofill | grep -m1 -i "$PKG" || { echo '系统没有接受自动填充服务'; exit 1; }
echo '✓ 自动填充服务可被系统选用'
adb shell pidof $PKG
