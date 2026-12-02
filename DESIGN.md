# Design

> v3 · 2026-12-02 · 从「黑底玻璃 + 霓虹绿」收敛为「黑底实色面板 + 克制的翡翠绿 + 金色资产」。
> 保留 v2 的单深色主题决定；推翻 v2 的玻璃拟态默认与霓虹当装饰。

## Theme

单一深色主题，无浅色模式（沿用 v2 决定：维护成本 vs 实际使用占比）。

场景句：晚上 9 点，一个人坐在家里桌前，把这一周的活整理成能发给老板的周报。屏幕不需要亮，需要**安静、清楚、有分量**。

## Color

策略：**Restrained** —— 中性深灰承载 90% 表面，仅一个动作色 + 一个资产色。

| 角色 | Token | 值 (sRGB) | 用途 |
|---|---|---|---|
| 画布 | `--color-bg` | `#0B0C0D` | 页面底 |
| 面板 | `--color-bg-secondary` | `#121417` | 卡片/分区（实色，不用玻璃） |
| 面板浮起 | `--color-bg-tertiary` | `#1A1D21` | 输入框/hover/选中行 |
| 描边 | `--color-border` | `#262A2F` | 1px 分隔（实线，不用半透明白） |
| 描边 hover | `--color-border-hover` | `#3A4048` | 交互态 |
| 主文字 | `--color-fg` | `#ECEEF1` | 标题/正文 |
| 次文字 | `--color-fg-secondary` | `#A7ADB6` | 说明/次要信息（对 #121417 = 7.3:1） |
| 弱文字 | `--color-fg-muted` | `#7C838C` | 提示（对 #0B0C0D ≈ 4.6:1，仅用于非关键信息） |
| **动作色** | `--color-accent` | `#2FD08A` | 主按钮、当前选中、待确认计数；**不用于装饰** |
| 动作色 hover | `--color-accent-hover` | `#4ADDA0` | |
| **资产色** | `--color-asset` | `#E2B457` | 成就/资产相关的数字与图标（金色，弱化亮度） |
| 成功 | `--color-success` | `#3FCB8E` | 已确认/可用 |
| 警告 | `--color-warning` | `#E5A64B` | 还差数据（needs_data）|
| 危险 | `--color-danger` | `#E4685F` | 删除/失败（降低饱和度，不用纯红） |
| 信息 | `--color-info` | `#6FA8DC` | 中性提示 |

规则：
- 动作色只出现在：主按钮、当前 tab、待确认数量徽标、focus 环。
- 资产色只出现在：成果条数、连续周数、成就库相关图标。
- 不使用发光（`box-shadow` 彩色 glow）、不渐变文字、不用半透明白边。

## Typography

- 一个无衬线家族（系统栈：`-apple-system, "SF Pro Text", "Segoe UI", system-ui, sans-serif`），靠字重与字号建立层级。
- 固定 rem 阶梯（product register，不用 clamp 流体字号）：
  `11 / 12 / 13 / 14 / 16 / 20 / 26 / 32`
- 标题 600，正文 400，数字用 `font-variant-numeric: tabular-nums`。
- 连字符与引号遵循中文排版：正文行宽 ≤ 72ch；周报正文 ≤ 68ch。
- 编号/标签等小字最小 11px，颜色不得使用 muted 以外的更弱色。

## Layout

- 应用外壳：顶栏（56px）+ 内容区（最大 1120px，居中，左右 24px）。
- 首页为**纵向流水线**：待确认 → 本周成果 → 出周报，单列，区块间 32px。
- 列表优先用行（row）而不是卡片；一行只承载一件事。
- 桌面 ≥1024px 两栏（主内容 + 右栏上下文）仅在需要时使用；首页保持单列。
- 响应式靠结构（换行/折叠），不靠字号缩放。

## Components

| 组件 | 规格 |
|---|---|
| 面板 | `bg-bg-secondary` + `1px solid border` + `radius 12px`；**不叠加阴影** |
| 主按钮 | 实色 `accent` + 深色文字 `#062018`，高 32–36px，radius 8px |
| 次按钮 | 透明底 + 1px 描边，hover 提亮描边 |
| 行（Row） | 高 44–52px，hover `bg-tertiary`，左侧状态点 + 标题 + 右侧元信息 |
| 状态标记 | 圆点 + 文字（`待确认` / `还差数据` / `可输出`），不只靠颜色 |
| 输入 | `bg-tertiary` + 1px 描边，focus 时描边变 accent 且不发光 |
| 空状态 | 一句引导 + 一个主操作，不用插图 |
| 加载 | 骨架行（不用居中 spinner） |

## Motion

- 过渡 150–200ms，`cubic-bezier(0.2, 0.7, 0.2, 1)`。
- 仅用于状态变化（认领后行离开、进度环填充、面板展开）。
- 无页面入场动画；`prefers-reduced-motion: reduce` 时全部降为瞬时。

## Iconography

- Lucide，16/14px，线性，1.6px stroke；不填充。
- 状态用 dot（6px）+ 文案，不用彩色整块底色。