# Cockpit

> Local-first personal agent that captures what you do, turns completed work into reusable achievements, and helps you write weekly reports and 述职 materials — powered by your own LLM API key, with your data staying on your own machine.

> 你的个人项目驾驶舱——不替你干活，替你记住你干过什么、要干什么。

Cockpit 是一个给互联网产品/运营/技术人员的"工作流记忆外挂"。用对话式 agent 帮你记录任务、完成时沉淀成就，季度述职前不再抓瞎。

> 📦 GitHub: [CookieJobs/cockpit](https://github.com/CookieJobs/cockpit)

## 设计文档

Cockpit 走"设计驱动"路线，AI 相关决策落在两层：架构定接口契约，capabilities 定发布门。

| 层级 | 文件 | 性质 |
|---|---|---|
| 🏗️ **AI 架构** | [`docs/architecture/ai-native-architecture-v1.md`](./docs/architecture/ai-native-architecture-v1.md) | AI 子系统的操作系统层 — 抽象层、接口契约、不变量 |
| 🛡️ **项目级 Harness** | [`docs/harness/capabilities-v1.yaml`](./docs/harness/capabilities-v1.yaml) | 已实现能力与本地 release gate 的注册表 |

发布前运行：`make project-gate`。它不会把未来能力当失败，但会阻止已承诺能力的依赖缺失或测试失败。涉及 LLM provider / model / prompt 变更时，另运行 `.venv312/bin/python app/scripts/run_achievement_harness.py --suite current_baseline --semantic-judge --gate`。

## 核心特性

- **完成即沉淀** — 任务做完不是消失了，而是沉淀成成就资产，越用越值钱
- **本地优先** — 默认数据存本机 SQLite，隐私可控
- **AI 主动执行** — 自然语言直接建项目/任务，agent 自己拆解、自己动手，不等用户说"创建"
- **多 LLM 后端** — 支持 Anthropic Claude / DeepSeek / MiniMax / 自定义 OpenAI 兼容端点
- **多端配置** — 运行时通过 Web UI 配 API key，不用改 .env
- **中文场景深耕** — 中文 prompt / 中文工具描述 / 飞书/钉钉生态适配
- **单人独立工具** — 专注"个人项目管理"，不抢团队协作

## 当前核心闭环

完成任务会保留原任务并写入 append-only 成就资产。成就有 `pending`、`needs_data`、`ready` 三态；只有 `ready` 会进入 `/report` 的周报、月度总结、述职和 CV 正式输出。没有配置 LLM 也可本地生成这些输出。

### 候选池：Agent 当读手，你只负责点头（2026-11-29 立）

工作痕迹会蒸发（离职后失去云文档、IM 翻不出来、临时笔记会被忘）。所以 cockpit 不再只等你主动说：

1. 在 **Codex / Claude Code** 里说一句「读一下这个目录，记到 cockpit」，agent 通过 MCP 把成果放进**候选池**；
2. 或者把公司周报（钉钉/飞书导出）粘贴进「候选池 → 粘贴周报」，一次拆成多条候选；
3. 你在 `/candidates` 里**认领**（或丢弃）——认领后才进入成就库，才会出现在周报/CV。

候选池与成就库**物理隔离**：候选永不自动入库、永不进任何正式输出。

接入方式：`/integrations` → Skill 协议（装一次，agent 才知道什么时候记）+ MCP 一键安装 →「自检」确认 12 个工具可用。

成就状态现在可推进：`needs_data` 的成就在成就库点「确认 CV」即可进入正式输出，页面会直接告诉你还差什么。

### 当成桌面应用跑（2026-11-30 Step 0–2）

三种用法，从轻到重，都不花钱：

**① 单端口应用模式（推荐日常用）**

```bash
make app          # 后端直接服务 web/out，打开 http://127.0.0.1:7842
```

不需要 `make web`，也没有 CORS/端口问题。改了前端要重新导出时跑 `make build-web`。

**② 装成 PWA（macOS，零成本，支持独立窗口 + 程序坞）**

用 Chrome / Edge 打开 `http://127.0.0.1:7842` → 地址栏右侧「安装页面为应用」→ 之后从 Launchpad 直接打开，独立窗口、无地址栏。
开机自启：系统设置 → 通用 → 登录项 → 加 `Cockpit`。

**③ 原生壳（托盘 + 全局热键 + 随手记小窗）**

```bash
make desktop      # 产物: desktop/src-tauri/target/release/bundle/macos/Cockpit.app
```

- 启动时自动拉起本地后端（端口 7852，`scripts/desktop-backend.sh`），退出时关闭
- 托盘图标：待认领数量 / 打开应用 / 随手记 / 退出
- 全局热键 `⌘⇧Space` → 弹出「随手记」小窗，写一句回车即进候选池
- **未签名**：仅本机自用可跑；换机器/分发给别人需要 Apple 开发者签名公证（每年 $99，本期不做）

> ⚠️ 桌面壳和 `make app` 用的是同一个 `~/.cockpit/cockpit.db`，可以同时开着（SQLite 多进程读写没问题），只是会看到两份 UI。

### 数据与备份

设置页的“数据与备份”可导出 `cockpit-career-memory` ZIP，并可先预览本地文件的行数和 ID 冲突后再明确确认导入。导出包含项目、任务、成就、对话、追踪和反馈，但不包含 API Key、环境变量或其他 `settings`；导入前会创建可恢复的数据库备份，且不会合并或覆盖冲突 ID。

## 状态

✅ **v0.2 MVP** — 核心功能完成，可日常使用：

- [x] 项目 / 任务 / 成就 CRUD
- [x] FastAPI 后端 + Next.js 15 前端
- [x] SQLAlchemy 2.0 async + aiosqlite
- [x] LLM 集成 + function calling（14 工具）
- [x] Markdown tool call fallback（弱模型兼容）
- [x] 多 session 聊天历史持久化
- [x] 5 个 LLM 后端（Anthropic / DeepSeek / MiniMax / OpenAI / Custom）
- [x] Web UI 配 LLM（DB 优先，.env fallback）
- [x] 任务 inline 编辑（priority / due / description）
- [x] 项目删除 + task 删除

## 项目结构

```
cockpit/
├── app/                    # FastAPI 后端
│   ├── core/               # 业务核心（数据模型 + 存储 + 排序）
│   │   ├── models.py
│   │   ├── storage.py
│   │   ├── focus.py
│   │   └── chat.py         # LLM dispatch + 关键词 fallback
│   ├── api/                # API 路由
│   │   ├── projects.py
│   │   ├── tasks.py
│   │   ├── achievements.py
│   │   ├── chat.py
│   │   ├── chat_sessions.py
│   │   ├── llm.py
│   │   └── llm_settings.py
│   ├── llm/                # LLM 集成
│   │   ├── base.py         # LLMClient 抽象
│   │   ├── anthropic.py
│   │   ├── openai.py       # OpenAI 兼容（DeepSeek / MiniMax / Ollama-removed）
│   │   ├── router.py       # DB-priority config
│   │   ├── tools.py        # 14 个 function-calling 工具
│   │   └── chat_engine.py  # 多轮 tool-calling + markdown fallback
│   └── tests/              # 单元测试（66 tests）
├── web/                    # Next.js 15 前端
│   ├── app/                # App Router
│   ├── components/         # MainBoard / ChatWindow / Markdown
│   └── lib/api.ts          # API client
├── scripts/                # 启动辅助脚本
│   ├── setup.sh            # make setup 背后的幂等环境准备
│   └── dev-all.sh          # make all 背后的一终端双服务脚本
├── docs/
│   ├── PRD.md              # 产品需求文档
│   └── ...
├── Makefile                # make setup / dev / web / all / stop
├── pyproject.toml
├── README.md
└── LICENSE
```

## 快速开始

### 环境要求

- **Python 3.11+** — macOS 自带是 3.9，需要装新版
  - macOS 推荐: `brew install python@3.12`
  - Linux / 想要多版本管理: `brew install pyenv && pyenv install 3.12`
- **Node.js 18+**（前端）— macOS 推荐 `brew install node`
- macOS / Linux
- **国内网络** 建议设代理（npm/pip/brew 拉国外源会撞墙，几 KB/s）:
  ```bash
  export HTTPS_PROXY=http://127.0.0.1:7890
  export HTTP_PROXY=http://127.0.0.1:7890
  # 端口换成你自己的代理（macOS 系统设置 → 网络 → 代理 里看）
  ```
- 没有 Homebrew？装一下: `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`

> venv 名字提示: `make setup` 默认建在 `.venv`，但如果你的环境对 `.venv` 路径有特殊权限（比如某些 IDE/沙箱），
> 会落到 `.venv312` 之类的非标名字 — 不影响跑，启动命令相应换成 `.venv312/bin/uvicorn` 即可。

### 一键启动（推荐）

```bash
cd cockpit
make setup   # 首次：venv + pip + npm install + .env（幂等，跑过就跳过）
```

`make setup` 跑完后，挑一个日常用法：

**选项 A：两个终端分开**（前后端日志独立显示，看日志更清楚）

```bash
make dev   # 终端 1：后端 http://localhost:7842
make web   # 终端 2：前端 http://localhost:3000
```

**选项 B：一个终端搞定**（颜色区分后端/前端输出，任一挂掉自动关另一个）

```bash
make all
```

打开 <http://localhost:3000>，右上角 ⚙ 设置 → 选 LLM 后端 → 填 key → 测试 → 保存。配置存在本地 db，重启不丢。

### 常用命令

```bash
make          # 查看所有命令
make stop     # 停掉所有 dev 进程
make clean    # 清 Python 缓存
```

### 手动启动（备选）

不想用 Makefile 也可以手动：

```bash
# 后端
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env
# 编辑 .env 至少填一个 LLM API key（也可跳过，去 Web UI 配）
uvicorn app.main:app --reload --port 7842

# 前端（另一个终端）
cd web
npm install
cp .env.example .env.local   # ⚠️ 这一步必做：不建前端会打错端口（404）
npm run dev
# 访问 http://localhost:3000
```

### 测试

```bash
# 后端测试（66 tests）
pytest app/tests/ -v

# 前端类型检查
cd web && npx tsc --noEmit
```

## LLM 后端

5 个后端，全部支持自定义 API key + base URL：

| 后端 | 适用 | 备注 |
|---|---|---|
| Anthropic | Claude Sonnet / Opus | 工具调用最稳 |
| DeepSeek | deepseek-v4-flash / v4-pro | 国产，便宜，1M 上下文 |
| MiniMax | MiniMax-M3 | 国产，1M 上下文 / Coding & Agent 强 |
| OpenAI | GPT-4o / 月之暗面 / 其他 | OpenAI 兼容 |
| Custom | 自定义 | 完全自定义 base URL + model |

UI 配 LLM：右上角 ⚙ 设置 → 选后端 → 填 key → 测试 → 保存。配置存在本地 db，重启不丢。

> 推理模型的内部推理不会作为产品输出、聊天内容或持久化内容暴露；后端在模型响应入口清洗，前端仅保留历史数据的防御性兼容处理。

## 数据存储

- SQLite 数据库：`~/.cockpit/cockpit.db`（macOS/Linux）
- LLM 配置：DB `settings` 表（key-value）
- 项目 / 任务 / 成就：DB `projects` / `tasks` / `achievements` 表
- 聊天历史：DB `chat_sessions` / `chat_messages` 表

完全本地，无云同步，隐私可控。

## 开发

```bash
# 推荐：Makefile 启服务（见上文"一键启动"）
make dev    # 后端
make web    # 前端
make all    # 一终端起两边

# 测试
pytest app/tests/            # 后端
cd web && npx tsc --noEmit   # 前端类型
make clean                   # 清 Python 缓存
```

改 Python 代码不生效时，先 `make clean` 或 `rm -rf app/llm/__pycache__` 再重启 uvicorn。

## 文档

- 📄 [产品需求文档 (PRD)](./docs/PRD.md)
- 🏗️ [AI Native 架构](./docs/architecture/ai-native-architecture-v1.md)
- 📚 [Changelog — 决策史与推翻链](./docs/changelog/README.md)
- 🐛 [Lessons — 踩过的坑](./docs/lessons/README.md)

## 相关项目

- 🛠️ [task-cockpit](https://github.com/CookieJobs/task-cockpit) — 同名 skill 仓库，给 Claude Code / Cursor 等 agent 用，与本产品形态不同、用户不同，独立维护

## 许可证

MIT
