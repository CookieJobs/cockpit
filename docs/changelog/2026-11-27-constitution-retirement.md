# 2026-11-27 — 废止 AI 宪法 v1（`.ai/AI_CTO.md`），边界并入 GOAL.md

> **后续（2026-12-01）**：本文件提到的 `docs/GOAL.md` 也已被删除，见 [2026-12-01 删除 GOAL.md 与 harness 说明书](2026-12-01-remove-goal-and-harness-docs.md)。本文件仅作考古，其中的 GOAL.md 引用不再有效。

> 类型：文档架构收敛 · 无运行时变更
> 影响文件：`.ai/AI_CTO.md`（删除）· `docs/GOAL.md`（+4 节）· `AGENTS.md`（+1 节）· `README.md` · `app/tests/invariants/`（更名）· `docs/harness/capabilities-v1.yaml`

## 一句话

390 行的「AI 宪法」被拆解回它本来就该在的地方：产品边界 → `GOAL.md`，加功能判据 → `AGENTS.md`，可执行的断言 → `app/tests/invariants/`。**没有任何"防漂移"能力被拿掉，只是去掉了重复层。**

## 触发

维护者的原话（2026-11-27）：

> 当时做这个宪法的原因是想让 Agent 能够按照宪法里的描述不断优化和迭代，而不需要人的监督。但是现在我觉得，人的监督还是非常重要的。那么在这种情况下，我觉得这个宪法其实可以去掉。

## 一个必须记录的错位

**宪法从来没有承诺过"Agent 无人监督自主迭代"。**

全文 grep「自主 / 无人 / 自动执行 / 自行决定 / 不需要人」，只有 2 处命中，且方向相反：

- §2.2：「跨工具集成的目的……**不是**"让 agent 自主决策"」
- §5.1：「L4 实现细节选型 → 工程师自主」（只授权实现细节）

反过来有 4 处明确要求人的决策权：§3.3 / §4.4（不可逆必须二次确认）、§5.1（L1/L2 冲突由维护者决策）、§5.6（「AI 是军师，人是主公」）。

所以这次删除**不是在撤掉"自主"，而是在撤掉一层从未生效的文档冗余**。这个错位值得记下来：下次再想"写一份文件让 AI 自主跑"之前，先想清楚那份文件到底是授权书还是边界表。

## 逐条理由（哪些真的重复了）

| 宪法章节 | 已经住在哪 | 判定 |
|---|---|---|
| §1 使命、§2 产品哲学 | `docs/GOAL.md` | 纯重复，GOAL.md 写得更细 |
| §4.6 代码写给未来的自己 | `docs/changelog/`（含推翻链）+ `docs/lessons/` | 已有更好的实现 |
| §4.4 可逆 > 不可逆 | `AGENTS.md` 二次确认段 + 自动化测试 | 已落地 |
| §4.1~4.5 工程哲学 | `AGENTS.md` / lessons / 通用工程常识 | 重复 |
| §5.1 L1~L4 冲突等级、§5.2 优先级排序 | —— | 单人维护用不上，死条款 |
| §6 修订流程（RFC / 冷却期 / 归档） | `docs/ai-cto-rfcs/`、`.ai/archive/` | **两个目录从未存在**，流程一次都没跑过 |
| §4.3.1 宪法测试 C-001~C-010 | `app/tests/constitution/` 实际只有 2 个测试文件 | 计划了 10 条，落地 2 条 |

## 迁移映射（内容没丢，只是搬家）

| 原宪法内容 | 新家 |
|---|---|
| §2.5 不做的事（8 条） | `docs/GOAL.md`「边界：不做什么」 |
| §3.3 谁也不能做（+ §5.4 典型拒绝话术） | `docs/GOAL.md`「谁也不能做」 |
| §3.1 / §4.2~4.7 / §5.6（被架构和 harness 文档引用的不变量） | `docs/GOAL.md`「不可妥协的不变量」 |
| §1.3 北极星指标 + 「永远不优化 DAU」 | `docs/GOAL.md`「北极星指标（草案）」 |
| §5.3 做不做一个功能的 5 个问题（含 §5.5 维护者也守规矩） | `AGENTS.md`「🚦 做不做：5 个问题」 |
| §4.3.1 那 2 个真正在跑的测试 | `app/tests/constitution/` → `app/tests/invariants/`（capability id 同步改 `invariants`） |
| §七 最高原则 | 下沉为各文档自己的表述，不再统一引用 |
| §6 修订流程 | 删除（从未启用） |

## 改了什么

1. `docs/GOAL.md` 新增 4 节：边界 / 谁也不能做 / 不可妥协的不变量 / 北极星指标，并更新「Agent 角色」的表述来源
2. `AGENTS.md` 必读表改指 `docs/GOAL.md`，新增「🚦 做不做：5 个问题」
3. `app/tests/constitution/` → `app/tests/invariants/`（`git mv`，内容仅改 docstring 与测试项目名），`capabilities-v1.yaml` 的 capability id `constitution` → `invariants`
4. `docs/architecture/ai-native-architecture-v1.md`、`docs/harness/achievement-distillation-harness-v1.md`、`docs/harness/README.md` 的引用改指 GOAL.md；术语 `Constitution Test` → `Invariant Test`（ID 前缀 `C-` → `I-`）；prompt 分层里的 `L1: System Constitution` 层名改为 `L1: System Rules`（内容源改为 GOAL.md + AGENTS.md）
5. `README.md` 设计文档表：删掉「宪法」层，产品目标一行并入边界说明
6. `docs/superpowers/{plans,specs}/` 下 6 份文件加「历史文档，宪法已废止」标注（**不追改正文**，保留当时的决策现场）
7. 代码注释同步：`app/core/storage.py`、`app/tests/test_api_complete_task.py`、`web/components/CompleteTaskModal.tsx`

## 明确没动的

- **`docs/changelog/` 里的历史条目不追改** —— 2026-08-23 那条写的"不动宪法 §2.4"是当时的决策现场，改了就失去了"当时怎么想的"
- **`.workbuddy/memory/2026-10-12.md`** —— 那是另一个工具的会话记忆快照，属于历史
- **`docs/reviews/2026-11-27-dogfood-review.md`** —— 同一天的体检报告，保留现场
- **所有运行时行为、API、schema、prompt** —— 本次纯文档/测试目录整理

## 保护住的东西

删文档时最容易连坐删掉的是**可执行断言**。这次特意保留并更名：

- `test_incomplete_completion_never_becomes_ready` —— 空成就**不可能**被标 `ready`（哪怕 API 强传）
- `test_formal_output_uses_ready_assets_only` —— 周报/CV 模板不能吃 `needs_data`
- `test_achievement_api_forbids_direct_status_override` —— API 不能绕过质量门
- `test_project_deletion_requires_explicit_confirmation_protocol` —— 删项目必须有二次确认

这 4 条是宪法里唯一"不是主张，是事实"的部分。它们现在叫"不变量测试"，跑在 `make project-gate` 里。

## 验证

```
pytest app/tests/invariants -q          # 4 passed
grep -r "AI_CTO" --include="*.md" ...   # 仅剩历史文档的"已废止"标注
make project-gate                        # （既有 .venv312 硬编码问题见体检报告，非本次引入）
```

## 回滚

宪法原文在 git 历史里：`git show ee46faa:.ai/AI_CTO.md`。
若将来要恢复，注意当时的迁移已经把这些内容写进了 GOAL.md，恢复等于恢复两份——先读本文件的"逐条理由"再说。