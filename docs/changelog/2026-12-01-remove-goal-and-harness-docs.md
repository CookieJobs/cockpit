# 2026-12-01 — 删除 GOAL.md 与 harness 说明书：产品方向由维护者本人掌握

> 类型：文档收敛 · 无运行时变更
> 影响：`docs/GOAL.md`（删除）· `docs/harness/README.md`（删除）· `docs/harness/achievement-distillation-harness-v1.md`（删除）· `docs/harness/reports/`（删除）· 架构文档改为自包含

## 一句话

**产品长什么样，由维护者决定。** 不需要一份"产品目标档"来给 AI 当裁判，也不需要一份 1303 行的能力说明书来约束实现。

## 维护者的原话

> 这个产品长什么样子应该由我来决定，我每个需求的决定都是深思熟虑的、不应该被反驳的，因为这决定着产品下一步的发展和规划。

## 删了什么

| 文件 | 体积 | 性质 |
|---|---|---|
| `docs/GOAL.md` | 195 行 | 产品目标 + 阶段路线 + 边界 + 不变量（2026-08-02 立） |
| `docs/harness/README.md` | 35 行 | harness 目录说明 |
| `docs/harness/achievement-distillation-harness-v1.md` | 1303 行 | 成就蒸馏能力的评估契约 |
| `docs/harness/reports/*.md`（2 份） | — | Synthetic Dogfooding 基线 + 真实自用记录 |

**删除依据（事实，非判断）**：那 1303 行契约**没有任何代码引用**（`grep -r "achievement-distillation-harness" app/ web/ scripts/` 零命中），它是一个已经实现并稳定下来的能力的设计文档。

## 明确保留了什么

| 保留 | 为什么 |
|---|---|
| `docs/harness/capabilities-v1.yaml`（61 行） | **机器零件**：`app/harness/capabilities.py` 硬编码读它，`make project-gate` 靠它调度 |
| `app/harness/`（1349 行代码） | 检测线本身 |
| `app/tests/harness/`（66 个测试） | 检测线本身 |
| `app/tests/invariants/`（4 个测试） | 不可逆操作 / 不编造数据 / ready-only 输出的可执行断言 |
| `docs/architecture/ai-native-architecture-v1.md` | 已改为**自包含**：不变量由它自己定义，不再引用被删文件 |

**它们跟"产品长什么样"无关**，只回答"改坏了没有"。删文档不删检测线。

## 删除后，产品方向记在哪

1. **维护者的决定本身** —— 最终依据
2. `docs/changelog/` —— 每个功能"为什么加 / 为什么砍 / 推翻链"
3. `AGENTS.md` —— 「做不做：5 个问题」+ 数据/架构约定
4. 代码 —— schema、状态机、边界校验是唯一不会说谎的"产品说明书"

## 给后续 AI 的硬约束

- **不要重建** `docs/GOAL.md`、AI 宪法、能力说明书这类"上位文档"
- **不要提议重建**，也不要因为"找不到产品目标"而反问维护者要走哪条路
- 需要判断某功能该不该做：先看 `AGENTS.md` 的 5 个问题，再看 `docs/changelog/` 有没有相关决策；都没有就问维护者，**一次问清，别反复求证**
- 维护者的产品决定是最终决定；AI 不重新定义产品、不重开已决的辩论。AI 要如实报告的是**技术事实**（能不能做、会不会坏、哪里会断），不是产品意见

## 连带改动

- `docs/architecture/ai-native-architecture-v1.md`：清除 38 处对 GOAL.md 的引用，改为自包含；`0.1 继承自产品目标` → `0.1 系统不变量（本文件定义）`
- `app/tests/test_documentation_alignment.py`：文档断言列表去掉 `docs/GOAL.md`
- `README.md` / `AGENTS.md`：设计文档表、必读表、当前目标段同步
- `docs/superpowers/specs/2026-11-28-conversation-first-recall-design.md`：3 处引用改为内联规则
- 代码注释：`app/core/storage.py`、`web/components/CompleteTaskModal.tsx`、`app/tests/test_api_complete_task.py`

## 与 2026-11-27 那次的关系

11-27 废止 AI 宪法，把边界迁进 GOAL.md；12-01 再进一步，GOAL.md 也删掉。
**这不是反复，是同一判断的延续**：这个项目的产品方向不需要文档层来承载。
11-27 那份记录里所有指向 GOAL.md 的引用现已失效，仅作考古。