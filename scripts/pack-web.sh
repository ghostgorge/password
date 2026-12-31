#!/usr/bin/env bash
# 把网页端和同步服务打成一个解压即用的目录：bash scripts/pack-web.sh <输出目录>（先运行 npm run build）
set -euo pipefail
OUT=$1
mkdir -p "$OUT/apps/server" "$OUT/apps/web"
cp -r apps/server/src apps/server/package.json "$OUT/apps/server/"
cp -r apps/web/dist "$OUT/apps/web/"
cat > "$OUT/start.sh" <<'S'
#!/bin/sh
# 只允许本机访问。放到服务器上时，前面加 HTTPS 反向代理，并设置 TRUST_PROXY=1
cd "$(dirname "$0")" || exit 1
HOST="${HOST:-127.0.0.1}" exec node --disable-warning=ExperimentalWarning apps/server/src/main.ts
S
printf '%s\r\n' '@echo off' 'chcp 65001 >nul' 'cd /d "%~dp0"' \
  'where node >nul 2>nul || (echo 请先安装 Node.js 24：https://nodejs.org & pause & exit /b 1)' \
  'if not defined HOST set HOST=127.0.0.1' 'start "" cmd /c "timeout /t 2 >nul & start http://localhost:8787"' \
  'node --disable-warning=ExperimentalWarning apps/server/src/main.ts' 'pause' > "$OUT/start.bat"
cat > "$OUT/README.txt" <<'S'
钥谱 网页端与同步服务

1. 安装 Node.js 24：https://nodejs.org
2. Windows 双击 start.bat，其他系统运行 sh start.sh
3. 浏览器打开 http://localhost:8787 ，窗口里会显示开启同步用的邀请码

数据在 data 目录，请定期备份。默认只有本机能访问。
要让手机等其他设备同步，需要部署到有 HTTPS 的服务器，见项目 README“部署同步服务器”。
S
