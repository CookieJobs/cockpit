# 桌面应用化 Step 0–2 — PWA + 单端口 + Tauri 壳（零成本）

> 日期：2026-11-30
> 关联：[2026-11-29 候选池](./2026-11-29-candidate-pool-agent-capture.md) · [体检报告](../reviews/2026-11-27-dogfood-review.md)
> 性质：交付形态变更（部署方式 + 桌面壳），**不改业务逻辑**

## 一句话

从「要开两个终端、开浏览器、记住地址」变成「程序坞点开就用，`⌘⇧Space` 说一句就记下」。
**全程零成本**：未签名、无 Apple 开发者账号、无付费依赖。

## 为什么值得做（先把伪需求剔掉）

体检报告里最硬的一条是：真库 45 天没被打开。去掉"功能不够"这个解释后，剩下的候选原因是**启动摩擦**。

| 桌面壳解锁的能力 | 浏览器能做吗 | 判断 |
|---|---|---|
| 全局热键随手记（`⌘⇧Space` → 一句话 → 候选池） | ❌ | ⭐ 直接对应"无痛采集" |
| 托盘徽章「待认领 N」 | ❌（只能开着 tab） | ⭐ 把兑现节奏变成可见钩子 |
| 开机自启 + 免终端 | ❌ | ⭐ 现在要两条 dev server，注定不会被日常使用 |
| 原生窗口 / 独立 Dock 图标 | 弱 | 中 |
| ~~MCP 常驻~~ | — | **伪需求**：MCP 是 stdio，agent 自己 spawn `python -m app.mcp_server`，不需要 app 常驻 |
| ~~多设备访问~~ | — | 不做（本地优先） |

结论：壳的价值全部集中在「**采集**」和「**节奏**」，不在「看」。所以不做 Electron 重写，只包一层。

## Step 0：单端口应用模式 + PWA

### 新增

- `scripts/build-web.sh`：静态导出（`output: 'export'` → `web/out`）
- `make app`：`COCKPIT_ENV=production` 起后端，FastAPI 直接服务 `web/out`（同源、无 CORS、单端口）
- `make build-web`：重新导出前端
- `web/public/manifest.webmanifest` + 5 个尺寸图标（1024/512/192/180/32）+ `layout.tsx` 元数据
  → Chrome/Edge「安装页面为应用」即可得到独立窗口 + Dock 图标 + 启动器；Safari「添加到程序坞」同理
- `web/app/quick/page.tsx`：随手记页面（单 textarea + `⌘↵` 提交 → 候选池，不做项目选择）

### 顺带修掉一个**长期存在但没人发现**的构建事故

`next build` 一直是坏的：`app/report/page.tsx` 里 `useSearchParams()` 没有包在 `<Suspense>` 里，
静态导出直接报错退出 —— **这就是为什么 `web/out` 停留在 7 月**、为什么"生产模式"从来没被真正验证过：
所有人都在跑 dev server，构建失败没人看得见。

修法：把 `ReportPage` 拆成「Suspense 壳 + `ReportWorkspace` 内部实现」。

> 教训：只跑 dev 不跑生产构建的产品，等于没有发布路径。Step 3（分发）之前必须把这条补上。

### 另一个坑：`NEXT_PUBLIC_API_BASE` 会被 `env.local` 污染

Next 的 `.env.local` 优先级高于 `.env.production`，本地那份 `NEXT_PUBLIC_API_BASE=http://localhost:7842`
会被 inline 进 bundle。桌面壳跑在 **7852**，如果不清空这个变量，前端会去连 7842（别人的后端）→ 白屏。

`scripts/build-web.sh` 里显式 `NEXT_PUBLIC_API_BASE= npm run build`，让 `lib/api.ts` 走相对路径、同源 fetch。

## Step 1+2：Tauri 2 壳（`desktop/`）

壳只做四件事，业务全部留在 FastAPI + 静态前端：

1. **启动前确认后端**：`GET /api/health`（1s 超时）；没起就用 `scripts/desktop-backend.sh 7852` 拉起单端口生产模式
   （日志写到 `.workbuddy/desktop-backend.log`），轮询到就绪再 `show()` 主窗口（避免白屏）。
2. **托盘**：打开 Cockpit / 待认领 N（30s 轮询 `/api/candidates?status=pending`）/ 随手记 / 退出。
3. **全局热键** `CmdOrCtrl+Shift+Space`：toggle「随手记」小窗（560×320，alwaysOnTop，失焦自动隐藏，关闭只 hide）。
4. **退出清理**：只 kill 自己拉起的后端；启动时 health 已通（别人在跑）就绝不 kill。

配置：`desktop/src-tauri/backend.json` 写 `repo_root` / 脚本 / 端口；打包时作为 Resource 带走，
源码运行时回落到 `src-tauri/backend.json`。

### 为什么不上 Electron / 不重写

- Next 已经是 `output: 'export'` 静态产物，壳只需要一个 WebView 指向 `127.0.0.1:7852`
- Tauri 2 用系统 WebView，产物约 10MB 级；Electron 要 150MB+
- 业务零改动：桌面壳和 Web 版共用同一套后端 + 同一份 `~/.cockpit/cockpit.db`

## 钱的问题（明确说）

| 项 | 成本 |
|---|---|
| Rust / Xcode CLT / npm / Tauri CLI | **0**（本机已具备） |
| 签名 / 公证 | 需要 Apple Developer（$99/年） |
| 本地构建的 `.app` | **能直接跑** —— 自己 build 的文件没有 `com.apple.quarantine` 属性，Gatekeeper 不拦 |

**Step 3（分发/签名）本次不做**：目标只是自己这台机器日常用。若要装到公司电脑或发给别人，
再评估签名 + MDM 政策（这一步可能不是钱的问题，是 IT 政策的问题）。

## 2026-12-01 增补：图标重做 + 后端自愈 + 托盘模板图

### 1. 图标重做（v2）

旧图标是"仪表盘 + 指针"，小尺寸糊成一团、配色发灰。新版：

- **Dock / App 图标**：深色渐变底 + 青绿渐变的开口圆环（像 "C"）+ 右上方一颗发光点
  —— 表达"时间线上被记录下来的那一刻"，同时呼应 Cockpit 的"仪表"语义
- **菜单栏托盘图标**：**纯黑 + alpha 的模板图**（`icon_as_template(true)`）。
  旧版直接复用彩色 App 图标，在浅色菜单栏下就是一个黑块，很不原生；模板图会随明暗自动反色
- 尺寸：1024 / 512 / 192 / 180 / 32 全套，`npx tauri icon` 生成 `.icns`
- 构建后发现一个坑：Tauri 默认不带 PNG 解码，`Image::from_bytes` 不可用 → Cargo.toml 需要
  `features = ["tray-icon", "image-png"]`

### 2. 后端掉线自愈（真实 bug）

复现路径：壳启动时 7852 上已有后端（上一个实例没退干净 / 用户自己 `make app` 起的）→ 壳"借用"它、
不 spawn 也不负责 kill → **那个进程随后退出，壳就永久指向死端口**（窗口白屏、托盘数字不动）。

修法：`start_pending_poller` 每 30s 发现后端不可达时调用 `recover_backend()`
——若自己没有活着的子进程就重新拉起，等 health 通过后把 main / quick 两个窗口重新导航过去。
实测：10:16 机器唤醒后自动把死掉的后端重新拉起，页面恢复正常。

### 3. 验证（2026-12-01）

| 项 | 结果 |
|---|---|
| 双击（`open`，等价 Dock 点击）冷启动 | **2 秒**后端就绪，页面 200 |
| 退出 App | 后端子进程随之退出，7852 立即释放（`PPID` 确认父子关系） |
| 菜单栏图标 | 单色 "C" 环，浅色菜单栏下与系统图标一致 |
| Dock 图标 | 青绿圆环 + 光点，不再是黑块 |
| 图标一致性 | `web/public` 与 `web/out` 哈希一致（静态产物已刷新） |

## 验证

| 项 | 结果 |
|---|---|
| 静态导出 | `make build-web` 成功，`web/out` 1.9MB，含 `/quick` `/candidates` `/integrations` `/cv` |
| 单端口 | `127.0.0.1:7842` → `/` `/quick` `/candidates` `/report` `/manifest.webmanifest` 全部 200 |
| PWA 元数据 | HTML 里有 `<link rel="manifest">` + apple-touch-icon |
| 随手记 | 浏览器实测：输入 → 提交 → `/api/candidates` 多一条 pending（`source=manual`） |
| 桌面壳构建 | `desktop/src-tauri/target/release/bundle/macos/Cockpit.app` — **11MB**，arm64，ad-hoc 签名；首次编译 37s（依赖 fetch 约 10 分钟） |
| 桌面壳实跑 | 启动 → spawn 后端（pid 记录）→ 托盘就绪 → 热键注册 → 轮询 health → show 主窗口；`/api/health` 200 |
| 退出清理 | `⌘Q` → `RunEvent::Exit` → kill 自己拉起的后端 → **7852 立即释放**；外部已有后端时**不 kill**（实测保留） |
| 随手记小窗 | 560×320 alwaysOnTop、失焦自动隐藏、关闭只 hide（自检日志验证 toggle 与失焦行为） |
| 安装 | `make install-desktop` → `~/Applications/Cockpit.app`（Launchpad 可见） |
| 回归 | 后端 522 passed / 1 skipped；`tsc --noEmit` 通过 |

## 不做 / 遗留

- ❌ 签名公证、dmg 分发、自动更新（Step 3，需付费 + IT 政策）
- ❌ 重写前端为桌面专用 UI（同一份 PWA 页面在壳里跑）
- ❌ 把 Python 后端打成单文件 sidecar（现在壳依赖仓库里的 `.venv`；真正分发才需要 pyinstaller）
- 遗留：`make app` 与桌面壳端口不同（7842 / 7852），两者可同时开、共用同一个 DB；如果做分发，
  应该统一成一个端口并加"已在运行就唤醒已有实例"
- 已知限制（写进 `desktop/README.md`）：
  - **首次从 Dock 启动会弹 macOS「访问文稿文件夹」授权**（因为仓库在 `~/Documents`，后端要 exec 里面的脚本）→ 点「允许」即可；不想授权就从终端启动 App
  - 真实 `⌘⇧Space` 的自动化按键注入需要 Accessibility 权限（未申请），但热键**注册成功**、回调逻辑已自检
  - `identifier` 用了 `local.cockpit.app`，Tauri 提示以 `.app` 结尾不规范（仅提示，运行正常）