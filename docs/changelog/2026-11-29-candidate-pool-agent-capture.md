# 候选池 + Agent 读手 + 周报导入 — 把「记录」从账本变成见证

> 日期：2026-11-29
> 关联：[2026-11-28 体检报告](../reviews/2026-11-27-dogfood-review.md) · [对话优先 Spec](../superpowers/specs/2026-11-28-conversation-first-recall-design.md)
> 性质：产品结构变更（数据模型 + 采集通道 + 确认链路）

## 一句话

> 之前 cockpit 是**账本**（你记得说，它记得住）；现在开始变成**见证**（agent 帮你读、帮你提，你只需要点头）。

## 起因（三段证据，全部来自 2026-11-28 的 dogfooding）

1. 真库 `achievements = 0`，最后写入 45 天前 —— 核心资产从没被用起来。
2. 用真库副本实测：**对话沉淀出来的成就 100% 卡在 `needs_data`**，因为 `confirmed` 只能在创建弹窗那一瞬间给；`resolve` 端点没有任何 UI/工具调用 → 成就库只进不出。
3. 用户把一条 `ready` 的成就改得更像简历（加"主导"）→ `ownership_violation` 判成"存在无来源事实" → 降级 `needs_data` 且**不可逆**。越好的内容越容易被判死。

维护者补充了两条决定性判断：
- **本地 git 方案否决**：git 数据随时可以让 Codex 重读，产品只是多包一层。（判据：只采集"会蒸发"的东西）
- **工作在公司电脑、公司钉钉里**：所以要靠 agent 当读手 + 周报导入，而不是自己写解析器。

## 变更清单

### 1. 数据模型：成就从「任务的附属品」升级为一等公民

`app/core/storage.py`

| 字段 | 变更 | 为什么 |
|---|---|---|
| `task_id` | NOT NULL → **nullable** | 回填历史工作不该制造"幽灵任务"。实测：说一句"我上半年主导过一个大促活动页"会凭空生成 1 个项目 + 1 个任务。 |
| `project_id` | NOT NULL → nullable | 同上，允许"未归类的成就" |
| `source` | 新增 | `task_completion / mcp / weekly_import / recall / manual` —— 用户要知道这条哪来的 |
| `occurred_on` | 新增 | 工作**发生**的日期 ≠ 落库日期；回填 2024 年的成就不该算进本月周报 |
| `evidence_json` | 新增 | 证据（文件路径 / 周报标签 / 会话），认领时可核对 |
| `cv_confirmed_at` | 新增 | 把"用户确认"从**瞬时参数**变成**可追溯事实** —— 这是解开单向门的关键 |

迁移方式：SQLite 不支持 ALTER COLUMN，故**备份数据库文件 → 重建表 → 复制数据**（沿用 task draft 迁移的备份惯例）。回填规则：`source=task_completion`、`occurred_on=date`、已 `ready` 的行补 `cv_confirmed_at`（否则历史 ready 数据会被误判成"未确认"）。

### 2. 候选池（新表 `achievement_candidates`）

候选与成就库**物理隔离**：永不自动入库、永不进周报/CV/任何正式输出。

- 生命周期：`pending → accepted`（生成成就）/ `discarded`
- 认领（accept）**即确认**：用户点头后写 `cv_confirmed_at`，再走 readiness 判定
- 没单独写 CV 时用 outcome 兜底（不是任务标题兜底）—— 认领了就别再逼用户改一遍

### 3. 确认链路打通（P0-1 / P0-3）

- `POST /api/achievements/{id}/confirm` —— 成就库「确认 CV」按钮的后端
- `DELETE /api/achievements/{id}` —— 删除无任务的成就（不碰 task）
- **`unmet_reasons` 改为读时重算**：以前只在写入那一刻返回、从不落库，用户看到「还差数据」却不知道差什么。现在列表接口直接返回原因（`CV 尚未确认` / `缺少结果描述` / `存在无来源事实` …）
- `answer_follow_ups` 语义修正：补答案 = 输入证据，会**作废**已有确认（`cv_confirmed_at=None`），必须重新确认。同时修正了文件头"自动升级 ready"的错注释。

### 4. ownership 守卫：区分"谁写的 CV"（P0-2）

`_provenance_guardrail(..., trust_ownership)`：

- **LLM 生成**（`polish_cv`）: 严格 —— 模型不许把"参与"升级成"主导"
- **用户手写/用户确认**（编辑成就、认领候选、完成弹窗确认、resolve）: 只拦**无来源的数字/实体**；ownership 视为用户主张

依据 `docs/GOAL.md`：「AI 是军师，人是主公」「不替用户审查自己的简历」。程序可以提醒，但不能替用户否决他自己的经历。

### 5. Agent 读手：MCP 工具 + Skill 协议

MCP（`app/mcp_server.py`）从 5 个工具扩到 12 个，新增：

| 工具 | 作用 |
|---|---|
| `capture_candidate` / `capture_candidates_batch` | agent 把读到的成果放进候选池 |
| `list_candidates` / `accept_candidate` / `discard_candidate` | 候选生命周期 |
| `confirm_achievement` | 确认已有成就的最终 CV |
| `import_weekly_report` | agent 读周报文件后直接导入 |

新增 `skills/cockpit-capture/SKILL.md` + `POST /api/skills/install`：
- Claude Code → `~/.claude/skills/cockpit-capture/SKILL.md`
- Codex → `~/.codex/AGENTS.md` 标记块

**为什么必须配 Skill**：只有 MCP 管道没有协议，agent 不会主动调（接入中心 0/6 就是这个教训）。Skill 规定：何时提议、记成什么形状、**禁止未经用户确认就 accept**。

### 6. 周报导入（`POST /api/imports/weekly`）

用户粘贴公司周报（钉钉/飞书导出）→ LLM 拆成候选 + 一份可复制的周报草稿；LLM 不可用时按行兜底拆。

选它的理由：**公司强制写的周报，边际成本为 0**，而且写的时间点正确（当时的判断还在），离职后又会失去访问权 —— 属于"会蒸发"的高价值数据。

### 7. 质量门可移植（P0-4）

`make project-gate` 之前在维护者自己机器上**直接 crash**：registry 里写死 `.venv312/bin/pytest`（全仓 75 处引用）。

- `app/harness/project_gate.py` 加 `resolve_command()`：`pytest` → `sys.executable -m pytest`
- registry 命令去掉 venv 路径
- `test_cli.py` 用 `sys.executable`
- 主题回归测试不再硬编码 `:3002`（该端口实测被另一个项目占用，测试在**给别人的 app 打分**并报假失败）；改为自动发现 cockpit dev server + `COCKPIT_WEB_URL` 覆盖

结果：`make project-gate` → **passed: true**（8 项能力全过，2 项 future 记为 gap 不算失败）。

### 8. 顺手修掉两个体验断点（体检报告 P1）

- **`确认 CV` 不再点了个寂寞**：CV 还是「完成「标题」」兜底句、但 outcome 有内容时，确认动作会把 outcome 提升为 CV（证据原样提升），而不是让用户卡在同一个原因上。
- **周报「下周计划」不再倾倒 backlog**：真机实测 14 条未完成任务全进周报（含 4 条逾期）。现在按「优先级 → 截止日」只列前 5 项，并附一行「另有 N 项未列出（看板可见）」。

## 前端

- 新增 `/candidates` 候选池页：认领 / 丢弃 / 批量 / 编辑 CV / 手动添加
- 新增「粘贴周报」弹窗：dry-run 先预览 → 确认后落库
- 成就库：`needs_data` 显示具体原因 + 「确认 CV」按钮；无任务的成就用「删除」代替「撤销」
- 导航加「候选」入口

## 验证

| 项 | 结果 |
|---|---|
| 后端测试 | **522 passed / 1 skipped**（新增 18 条：candidates 14 + skills 4 + composer 上限 1，另修既有用例） |
| `make project-gate` | passed: true |
| 前端 `tsc --noEmit` | 通过 |
| MCP stdio 握手 | 12 tools 列出；`capture_candidate` 实写候选、`list_candidates` 读回 |
| 周报导入实测 | 真实格式周报 → 3 条候选，事实零编造，9.5s |
| 确认链路实测 | 兜底 CV → needs_data（说明原因）→ confirm → ready |
| ownership 实测 | 用户加"主导" → 保持 ready；LLM 生成同句仍被拦 |

## 明确不做（写下来防止反复讨论）

- ❌ 本地 git 扫描（可再生数据，产品无增量价值 —— 维护者 2026-11-28 否决）
- ❌ 目录监听 / 文件格式解析 / OCR 常驻（交给 agent 当读手）
- ❌ 钉钉/飞书企业 API（企业权限 + 合规）
- ❌ 候选自动入库（误报会毁掉成就库的信任）

## 遗留 / 下一步

- 候选卡的「项目」归组目前只按名称匹配已有项目，匹配不上留空（不自动建项目）
- 周报导入的 LLM 拆解质量依赖模型，建议用 3–5 份真实周报做一次抽样评估
- `occurred_on` 已落库，但 composer 的时间窗过滤仍按 `date` —— 回填数据进周报的边界需要单独设计（下一步）