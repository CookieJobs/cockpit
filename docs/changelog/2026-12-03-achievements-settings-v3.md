# 成就库 / 设置 v3 — 资产库要像资产库，设置要像设置

> 日期：2026-12-03
> 触发：v3 首页改造后的第二轮（维护者指定「下一轮啃成就库 + 设置」）
> 上位：`PRODUCT.md` · `DESIGN.md`（v3 视觉契约）

## 一句话

成就库从「按项目展开的收藏夹」变成「能搜索、能按状态切、能一键拿走一句话」的资产库；
设置从「一列长卡片」变成「左锚点 + 分区」的查配置页。

## 成就库

### 改了什么

| 之前 | 现在 |
|---|---|
| 状态过滤服务端请求，切换后「共 N 项」变成本次筛选数，看不到整体规模 | 一次取全量，客户端过滤 + 搜索；页头常驻 `项目数 · 共 N 条 / 可输出 / 还差数据 / 草稿` |
| 没有搜索 | 搜索框（匹配标题 / CV / 结果 / 项目） |
| 视图与状态是两排文字按钮，语义混在一起 | 两段 segmented control：左「按项目 / 按时间」，右「全部 / 还差数据 / 草稿 / 可输出」，各带计数 |
| 项目卡用 `glass`，日期组再套一层，形成卡中卡 | 项目 = 一条 48px 分组头 + 日期小节；行是一条成果，不再嵌套卡片 |
| 项目状态计数用 emoji（✅/⏳/📊） | Lucide 图标（CheckCircle2 / AlertCircle / Circle）+ `title` 文案（见下「测试契约变更」） |
| 每条成就只能编辑/撤销，不能"用" | 新增「复制成就陈述」按钮 —— 成就库的日常用法就是拿走这句话 |
| 结果与 CV 常是同一句，重复两行 | `outcome !== cv` 时才显示「结果 · 」行 |
| 空状态引导"完成第一个任务" | 引导到候选池认领（主链路入口） |

### 保留的契约

项目级聚合、项目内按日期二级分组、折叠状态 localStorage（`cockpit_achievements_collapsed_projects`）、
`updateAchievement` / `undoAchievement` / `/achievements/follow-up`、needs_data 的「确认 CV」唯一通道、
空状态文案「还没有成就」——全部保留，`test_achievements_hierarchy_invariants.py` 12 项通过。

### 测试契约变更（唯一一处）

`test_project_card_shows_status_counts` 原来断言源码里出现 emoji（`✅/⏳/📊`）。
v3 的 `DESIGN.md` 规定 **emoji 不承担 UI 语义**，计数改用 Lucide 图标 + `title`。
测试同步改为断言 `CheckCircle2 / Circle / AlertCircle` 与三个 `title` 文案 ——
**契约意图（三态计数可见、可区分）不变，只是表达方式从字符变成组件**。

## 设置

### 改了什么

| 之前 | 现在 |
|---|---|
| 单列 `max-w-2xl`，`.env`/数据说明/接入混在一起 | 桌面 `md:grid-cols-[148px_1fr]`：左侧粘性锚点（模型 / 数据与备份 / 本地接入），右侧分区 |
| 每个分区都是 `glass` 卡 + 大写 eyebrow 标题 | 实色面板 + 正常字号标题（13px/600），eyebrow 全删 |
| 后端健康状态占一张卡片 | 压缩成一行状态（圆点 + 文案） |
| 5 个后端选择是 2 列大卡（名字 + 描述） | 紧凑 segmented 控件（名字），描述放按钮下方一行；「拿 key」跟随当前后端 |
| `.env` 默认配置常驻一整个卡片 | 折叠进 `<details>`「只读 · 仅作排障参考」 |
| 输入框 `rounded px-2.5 py-1.5 text-sm`，占位符类名写错（`placeholder-fg-muted` 不是合法 Tailwind，实际未生效） | 统一 `h-8 rounded-md text-[13px]`，`placeholder:text-fg-muted` 修正 |
| 按钮高度/圆角不一致 | 统一 `h-8 rounded-md text-[12.5px]` |
| 数据说明是一段 `<p>` | `<dl>` 两列（目录 / 数据库 / 配置 / 导出包） |

功能零改动：导出 / 预览 / 确认导入 / 创建备份、测试连接 / 保存 / 清除配置、数据恢复冲突提示全部保留。
`/integrations` 入口保留（`test_product_subtraction_ui_invariants` 依赖）。

## 验证

| 项 | 结果 |
|---|---|
| 后端测试 | **522 passed / 1 skipped** |
| `tsc --noEmit` | 通过 |
| 静态导出 | 成功 |
| 真机截图 | 成就库（含 ready/needs_data/pending 三态 + 两个项目）· 设置（模型/数据/接入）逐页核对 |
| 数据 | 视觉验证用的 4 条临时成就已删除；Agent 写入的真实候选保留 |

## 不做 / 遗留

- 成就库「按时间」视图沿用旧卡片组件（视觉已随 token 收敛，未重写结构）
- 设置的「自定义后端」展开项（Base URL 提示文案较长）未重排
- 移动端两页未做真机验证（设置页的左侧锚点在 <768px 隐藏，退化为单列）