# 钥谱

记得每个账号**怎么登录、绑着谁**的密码本。网页、Windows 电脑、安卓手机和浏览器插件共用一套加密核心，通过你自己的服务器同步，服务器只看得到密文。

> 目前是 0.1 版，未经第三方安全审计。请先用不重要的账号试用一段时间，导出备份并实际恢复一次，再放重要密码。

## 和别的密码本不同在哪

- **账号关系图**：登记账号用哪个手机号、邮箱、微信登录，就能看出“这个手机号一旦失守，哪些账号会跟着失守”。
- **换号 / 丢手机清单**：根据关系图生成待办，按支付、邮箱、社交的顺序逐项处理，进度各端同步。
- **留一截**：库里只存密码的前半截，最后几位自己记。填充或复制时会提醒补上。
- **重要级别**：标为重要的内容用另一把钥匙封存，指纹打不开，必须再输主密码。
- **应急信封**：恢复钥匙拆成 3 份，任意 2 份能重设主密码，单独 1 份没有用。

常用功能也都有：密码生成器（含念得出来的拼音密码）、两步验证码、弱密码 / 重复密码 / 泄露检查、到期提醒、历史密码、回收站、CSV 导入、加密备份、银行卡 / 证件 / Wi-Fi / 序列号 / 加密笔记。

## 在自己电脑上试用

需要 Node.js 24（22.18 以上也可以）。

```sh
npm ci
npm run build
npm run server      # 打开 http://localhost:8787 ，邀请码会显示在窗口里
```

## 部署同步服务器

需要一台装了 Docker 的服务器和一个指向它的域名，HTTPS 证书会自动申请。

```sh
echo 'YUEPU_DOMAIN=pass.example.com' > .env
docker compose up -d --build
docker compose logs yuepu     # 查看邀请码
```

1. 浏览器打开你的域名，新建保险库。
2. “设置 → 多设备同步”，填邀请码，开启同步。
3. “设置 → 添加设备”，用手机或另一台电脑扫码加入。

如果 80 / 443 端口已被别的网站占用，去掉 `docker-compose.yml` 里的 caddy，由现有的 Nginx 等转发到 8787 端口。同步服务**必须走 HTTPS**：除了安全原因，网页端的摄像头、剪贴板和离线功能也只在 HTTPS 下可用。

服务端配置（环境变量）：`YUEPU_INVITE` 自定邀请码，`YUEPU_DATA` 数据目录，`PORT` 端口，`TRUST_PROXY=1` 表示前面有反向代理。备份服务器只需备份数据目录，里面全是密文。

## 安装各端

每次推送代码，GitHub Actions 会自动编译，在仓库的 Actions 页面进入最近一次“构建”，从底部下载：

| 端 | 下载项 | 说明 |
|---|---|---|
| Windows | `yuepu-windows` | 没有购买代码签名证书，首次运行会出现 SmartScreen 提示 |
| 安卓 8.0 以上 | `yuepu-android-debug` | 测试签名。**每次编译的签名不同，升级要先卸载，卸载前请导出备份或确认已同步** |
| Chrome / Edge 插件 | `yuepu-extension` | 解压后，在扩展程序页打开“开发者模式”，选“加载已解压的扩展程序” |
| 网页 | 无需下载 | 打开你的服务器地址 |

## 开发

```sh
npm run dev            # 网页端开发服务器（另开一个窗口运行 npm run server）
npm test               # 核心与同步测试
npm run typecheck
npm run build && node e2e/flow.mjs                       # 网页端完整流程，需要 Playwright
npm run build:extension && node e2e/extension.mjs        # 浏览器插件
npm run dev -w @yuepu/desktop                            # 桌面端，需要 Rust
npm run apk -w @yuepu/android                            # 安卓端，需要 Android SDK 和 JDK 21
```

| 目录 | 内容 |
|---|---|
| `packages/core` | 加密、数据模型、合并、同步、关系推算，各端共用 |
| `apps/web` | 界面，桌面端和安卓端也用它 |
| `apps/server` | 同步服务，没有第三方运行时依赖 |
| `apps/desktop` | Windows / Linux 外壳（Tauri） |
| `apps/android` | 安卓外壳（Capacitor）与 Kotlin 写的指纹、自动填充 |
| `apps/extension` | Chrome / Edge 插件 |

安全设计与已知限制见 [docs/安全设计.md](docs/安全设计.md)。
