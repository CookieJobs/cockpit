# Cockpit 桌面壳（Tauri 2）

把 Cockpit 包成一个**能从程序坞（Dock）启动的 macOS 应用**，提供：

- **托盘常驻**：打开 Cockpit / 待认领 N / 随手记 / 退出
- **全局热键** `⌘⇧Space`：随手记小窗显示/隐藏
- **随手记小窗**（`/quick`）：560×320、置顶、失焦自动收起、关闭只隐藏
- **零业务重写**：壳只负责「拉起后端 + 开窗口」，业务仍是原来的 FastAPI + Next 静态产物，单端口 `http://127.0.0.1:7852` 同源提供 API 与页面

壳本身只做四件事：确认/拉起后端、托盘、全局热键、窗口生命周期。**不包含任何业务逻辑**。

---

## 目录结构

```
desktop/
├── package.json              # 只有 @tauri-apps/cli + scripts
├── ui-fallback/              # 启动时的本地占位页（等待后端/报错用，避免白屏）
└── src-tauri/
    ├── Cargo.toml
    ├── build.rs
    ├── tauri.conf.json       # 窗口 / 安全策略 / bundle 配置
    ├── capabilities/default.json
    ├── backend.json          # repo_root / script / port（本机绝对路径）
    ├── Info.plist            # NSDocumentsFolderUsageDescription（首次授权弹窗文案）
    ├── icons/                # npx tauri icon 生成
    └── src/main.rs           # 后端引导、托盘、热键、窗口逻辑
```

## 环境要求

- macOS（本项目在 macOS 27 / arm64 上验证）
- Rust + Xcode Command Line Tools（`xcode-select --install`）
- Node.js ≥ 18 / npm
- 仓库自己的 Python venv（`<repo_root>/.venv/bin/python`），供 `scripts/desktop-backend.sh` 使用
- `web/out` 静态产物已构建（`scripts/desktop-backend.sh` 用它做单端口生产模式）

---

## 构建

```bash
cd desktop

# 1. 安装 Tauri CLI（唯一 npm 依赖）
npm install

# 2. 生成 App 图标（已有 web/public/icon-1024.png 时）
npx tauri icon ../web/public/icon-1024.png

# 3. 正式构建（release + .app bundle）
npx tauri build
```

产物：

```
desktop/src-tauri/target/release/bundle/macos/Cockpit.app
```

调试构建（编译更快，产物在 `target/debug/`）：

```bash
npx tauri build --debug
# => desktop/src-tauri/target/debug/bundle/macos/Cockpit.app
```

> 只构建 App（`bundle.targets = ["app"]`），**不打包 dmg**。原因见「未签名」一节。

---

## 运行

```bash
# 直接启动
open desktop/src-tauri/target/release/bundle/macos/Cockpit.app

# 或从终端前台运行，能直接看到壳的日志（推荐排错时用）
desktop/src-tauri/target/release/bundle/macos/Cockpit.app/Contents/MacOS/cockpit-desktop
```

启动流程：

1. 先 `GET http://127.0.0.1:7852/api/health`（1s 超时）
2. 若没起来，用 bash 执行 `<repo_root>/scripts/desktop-backend.sh 7852`，日志重定向到
   `<repo_root>/.workbuddy/desktop-backend.log`
3. 每 500ms 轮询 health，最多 30s；成功后才 `show()` 主窗口（避免白屏）
4. 失败：主窗口显示错误页 + 系统通知，日志在同上的 `.workbuddy/desktop-backend.log`

> 第一次启动需要 2–5 秒（uvicorn 冷启动 + 静态挂载）。之后后端已在跑时会秒开。

## 行为说明

| 操作 | 行为 |
|---|---|
| 关闭主窗口 | 隐藏，进程留在托盘（不退出） |
| 点击 Dock 图标 / 托盘「打开 Cockpit」 | 恢复并聚焦主窗口 |
| 托盘「待认领 N」 | 禁用项，每 30s 轮询 `GET /api/candidates?status=pending` 更新 N |
| 托盘「随手记」/ `⌘⇧Space` | 显示/聚焦随手记小窗；再按一次隐藏 |
| 随手记小窗失焦 / 关闭 | 隐藏（不销毁） |
| 托盘「退出」 / `⌘Q` | 退出 App；**只 kill 自己拉起的后端进程** |

> 如果启动时 health 已经通（例如你手动开过 `scripts/desktop-backend.sh`），壳**绝不会** kill 这个进程。

## 放到 Dock / 开机自启

**放 Dock**：把 `Cockpit.app` 拖进 `/Applications`（或任意固定位置），再从 Finder 拖到 Dock；
也可以 `open -a Cockpit` 之后在 Dock 图标上右键 →「选项」→「在程序坞中保留」。

> 注意：直接运行 `target/release/.../Cockpit.app` 也能用，但 `target/` 在 `npx tauri build` 时可能被清理，
> 想长期用请先复制到 `/Applications/Cockpit.app`。

**开机自启**（系统原生，推荐）：

1. 系统设置 → 通用 → 登录项（Login Items）→ `+` → 选择 `Cockpit.app`；
2. 或用命令：

```bash
osascript -e 'tell application "System Events" to make login item at end with properties {path:"/Applications/Cockpit.app", hidden:false}'
```

取消自启：登录项里删除，或
`osascript -e 'tell application "System Events" to delete login item "Cockpit"'`。

## macOS 权限（首次启动很重要）

仓库在 `~/Documents/cockpit`，而 **macOS 的 Documents 文件夹受 TCC 保护**。壳需要读仓库里的
`scripts/desktop-backend.sh`、`.venv`、`web/out`，所以：

- **首次从程序坞 / 双击启动**会弹窗：
  「Cockpit」想要访问「文稿」文件夹中的文件 → 点 **允许**。之后不会再弹。
- 如果误点拒绝 / 没看到弹窗，去：
  **系统设置 → 隐私与安全性 → 文件与文件夹 → 勾选 Cockpit**，
  或 **隐私与安全性 → 完全磁盘访问权限 → + Cockpit.app**（本地自用可接受）。
- 从**终端**直接运行 `.app/Contents/MacOS/cockpit-desktop` 时，权限归给终端，
  一般不会弹窗——**排错时推荐这样启动**。
- 若首次自启发生在锁屏状态（登录项），授权弹窗要等解锁后才能点，后端会 30 秒超时报错；
  解锁后重新打开 App 即可（权限已记住）。

> 已通过 `src-tauri/Info.plist` 提供 `NSDocumentsFolderUsageDescription`，弹窗正文会解释用途。

## 未签名（重要）

**本 App 未签名、未公证（notarized）**，仅限**本机自用**：

- 本地构建的 `.app` 没有 quarantine 属性，直接双击/`open` 即可运行；
- 换机器、分发给别人、或放上网盘下载，会被 Gatekeeper 拦截，需要 **Step 3：Developer ID 签名 + 公证**，本次不做；
- 所以 `bundle.targets` 只构建 `app`，不构建 dmg（dmg 分发场景才需要签名配置）。

## 配置：`backend.json`

`src-tauri/backend.json`（源码）：

```json
{
  "repo_root": "/Users/liujin/Documents/cockpit",
  "script": "scripts/desktop-backend.sh",
  "port": 7852
}
```

- `repo_root`：**本机绝对路径**（不追求可移植；换机器/换目录要改这里或重新生成/重新构建）
- `script`：相对 `repo_root` 的后端启动脚本
- `port`：单端口生产模式的端口。改端口后 Rust 会把两个窗口导航到新端口（`tauri.conf.json` 的初始 URL 只是占位），
  无需改其它地方；`⌘⇧Space` 小窗同样跟随。

打包后还有一份运行时可改的副本：

```
Cockpit.app/Contents/Resources/backend.json
```

读取优先级：`Resources/backend.json` → `src-tauri/backend.json` → 编译期内嵌默认值。
所以「临时换端口」可以直接改 `Contents/Resources/backend.json` 然后重启 App；
「换仓库路径」建议改源码里的 `backend.json` 并重新 `npx tauri build`（避免忘掉签名前的一致性）。

## 日志与排错

- 后端日志：`<repo_root>/.workbuddy/desktop-backend.log`（壳每次拉起都会追加一段 `===== launching backend =====`）
- 手动确认后端：`bash scripts/desktop-backend.sh 7852`，另开终端
  `curl -i http://127.0.0.1:7852/api/health`（期望 200）
- 端口被占：`lsof -nP -iTCP:7852 -sTCP:LISTEN`
- 热键无效：`⌘⇧Space` 可能被其它 App 占用，壳会在日志里打 WARN 并保留托盘入口；换热键改
  `src-tauri/src/main.rs` 的 `HOTKEY` 常量后重新构建
- 白屏/404：先确认 `web/out` 是最新静态产物且 `COCKPIT_ENV=production` 能服务 `/`、`/quick`、`/candidates`
- 清理残留后端：`lsof -nP -iTCP:7852 -sTCP:LISTEN -t | xargs kill`（退出 App 正常会自己清理）
- GUI 自检（**仅 debug 构建**，用来在无人值守环境验证窗口逻辑）：

  ```bash
  # 切一次随手记窗口 -> 主窗口拿焦点（触发失焦收起）-> 可选直接退出
  COCKPIT_DESKTOP_SELFTEST=1     desktop/src-tauri/target/debug/bundle/macos/Cockpit.app/Contents/MacOS/cockpit-desktop
  # 末尾自检结果也会追加到 /tmp/cockpit-desktop-selftest.log
  ```

## 卸载

1. 托盘「退出」或 `⌘Q` 退出 App（会 kill 自己拉起的 7852 后端）
2. 删除 `Cockpit.app`（及 Dock / 登录项里的条目）
3. 可选：删除构建产物 `desktop/src-tauri/target/`、`desktop/node_modules/`
4. 数据都在仓库原有位置（`~/.cockpit/cockpit.db`、`web/out`、`.workbuddy/`），删 App 不影响数据

## 已知限制 / 未做

- 未签名、未公证（见上）
- 不做单实例锁：重复打开两个 Cockpit.app 会共享同一个 7852 后端，但会有两个托盘图标
- 开机自启需手动添加到「登录项」（未内置 LaunchAgent）
- 不做 App 内自动更新
- CSP 设为 `null`：窗口加载本地 `http://127.0.0.1:7852` 的页面，后端只监听 127.0.0.1；
  页面不使用 Tauri IPC（capabilities 只给 `core:default`），远程页面拿不到能力