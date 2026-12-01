"""Cockpit数据模型（pydantic v2）。

设计哲学（继承自 task-cockpit skill）：
- 三个核心实体：Project / Task / Achievement
- 字符串 ID（proj_xxx / task_xxx / done_xxx）方便跨平台数据迁移
- Achievement append-only，只 update cv/cvStatus
- cvStatus 状态机：pending → ready（数据补充标记）
- 任务完成后必沉淀为 Achievement

注意：pydantic 2.13 + Python 3.14 下，字段名与类型同名（如 date: date）
会导致 "field name clashing with a type annotation" 错误。规避方案：
用 `Annotated[T, Field(default_factory=...)]` 而非 `T = Field(default_factory=...)`。
"""
import time
import uuid
from datetime import date, datetime
from enum import Enum
from typing import Annotated, Any, List, Optional

from pydantic import BaseModel, ConfigDict, Field


def _today() -> date:
    """返回今天的 date 对象（用于 default_factory）。"""
    return date.today()


def _new_id(prefix: str) -> str:
    """生成 skill 兼容的 ID 格式：{prefix}_{13位时间戳}{6位uuid}。

    与 task-cockpit skill 完全相同的格式，便于跨平台数据迁移。
    """
    return f"{prefix}_{int(time.time() * 1000):013d}{uuid.uuid4().hex[:6]}"


# 类型别名：date 字段（解决 pydantic 2.13 + Python 3.14 字段名/类型同名问题）
DateField = Annotated[date, Field(default_factory=_today)]
DateTimeField = Annotated[datetime, Field(default_factory=datetime.now)]


# ===== Enums =====


class Priority(str, Enum):
    """任务优先级。

    2026-07-22 立: 从「高/中/低」(3 档) 改为 P0/P1/P2/P3 (4 档)。
    语义:
    - P0: 紧急/最高优先级, 必须立刻处理
    - P1: 高优先级, 重要但非紧急
    - P2: 普通优先级, 默认档
    - P3: 低优先级, 不急

    旧数据迁移: storage.init_db() 启动时一次性 UPDATE 把「高/中/低」
    映射成 P0/P2/P3 (P1 是新档, 旧数据没有), idempotent。
    """
    P0 = "P0"
    P1 = "P1"
    P2 = "P2"
    P3 = "P3"


class TaskStatus(str, Enum):
    """任务状态。"""
    NOT_STARTED = "未开始"
    IN_PROGRESS = "进行中"
    COMPLETED = "已完成"


class CVStatus(str, Enum):
    """成就的 CV 状态。

    三态（2026-07-20 立 needs_data 中间态）：
    - pending: 当时只记了大概，待补充
    - needs_data: 已写 cv，但**知道自己还差数据/对比/方法论**（橙色徽章提示）
    - ready: 数据充分、可用
    """
    PENDING = "pending"      # 数据模糊、待补充
    NEEDS_DATA = "needs_data"  # cv 已写但还差关键数据（升级路径中间态）
    READY = "ready"          # 数据充分、可用


# ===== Checklist =====


# 注意：ChecklistItem 在 CockpitModel 之前定义，因此先用一个最小类
# 然后等 CockpitModel 定义后再升级
class _ChecklistItemPending:
    """占位，定义后会被覆盖。"""
    pass


# ===== Base =====


class CockpitModel(BaseModel):
    """Cockpit模型基类。"""
    model_config = ConfigDict(
        str_strip_whitespace=True,
        validate_assignment=True,
        use_enum_values=False,
    )


class ChecklistItem(CockpitModel):
    """任务子项（清单项）。"""
    text: str = Field(..., min_length=1, max_length=500)
    done: bool = False


# ===== LLM Settings（用户在 UI 配）=====


class LLMBackend(str, Enum):
    """LLM 后端类型。

    设计原则：覆盖国内主流云厂商，用户只需输入 API Key 即可使用。
    """
    ANTHROPIC = "anthropic"
    DEEPSEEK = "deepseek"  # DeepSeek 官方 API
    MINIMAX = "minimax"   # MiniMax（默认走 OpenAI 兼容端点）
    OPENAI = "openai"      # OpenAI 官方 / 其他 OpenAI 兼容
    CUSTOM = "custom"


# 各后端的推荐模型预设（按用户基数和实用性排）
LLM_MODEL_PRESETS: dict[str, list[str]] = {
    "anthropic": [
        "claude-sonnet-4-5",
        "claude-opus-4-5",
        "claude-3-5-haiku-20241022",
    ],
    "deepseek": [
        # DeepSeek 官方 OpenAI 兼容 API (https://api.deepseek.com/v1) 用的模型名
        # 注：旧名 deepseek-chat / deepseek-reasoner 在 2026-07-24 停用，请切到 V4
        "deepseek-v4-flash",      # 2026-04 快速模式：284B / 13B 激活 / 1M 上下文
        "deepseek-v4-pro",        # 2026-04 专家模式：1.6T / 49B 激活 / 1M 上下文
    ],
    "minimax": [
        # MiniMax 官方 OpenAI 兼容 API (https://api.minimaxi.com/v1) 用的模型名
        # 见 https://platform.minimaxi.com/
        "MiniMax-M3",     # 2026-06 旗舰：1M 上下文 / Coding & Agent / 原生多模态
        "MiniMax-M2.7",   # 2026-04 开源：自我进化 + 可视化交互
        "MiniMax-M2",     # 2025-10 开源：230B MoE / 编码 & Agent 强
    ],
    "openai": [
        "gpt-4o",
        "gpt-4o-mini",
        "gpt-4-turbo",
        "moonshot-v1-128k",
    ],
    "custom": [],  # 用户自由输入
}


class LLMSettings(CockpitModel):
    """用户在 UI 配的 LLM 配置（运行时）。

    优先级：DB（用户配）> .env（部署配）> 默认
    """
    backend: LLMBackend
    model: str = Field(..., min_length=1)
    api_key: Optional[str] = Field(None, description="API key（明文存储，单人本地工具暂不加密）")
    base_url: Optional[str] = Field(None, description="自定义 endpoint URL")


class LLMSettingsPublic(CockpitModel):
    """LLM 设置（脱敏响应：key 只显示前 4 + 后 4 位）"""
    backend: LLMBackend
    model: str
    api_key_masked: Optional[str] = None
    base_url: Optional[str] = None
    has_key: bool = False
    source: str = "env"  # "db" | "env" | "default"


class LLMSettingsUpdate(CockpitModel):
    """更新 LLM 设置的入参（所有字段可选）。"""
    backend: Optional[LLMBackend] = None
    model: Optional[str] = Field(None, min_length=1)
    api_key: Optional[str] = None
    base_url: Optional[str] = None


def mask_key(key: Optional[str]) -> Optional[str]:
    """脱敏 API key：前 4 + ... + 后 4。"""
    if not key:
        return None
    if len(key) <= 12:
        return key[:2] + "***" + key[-2:]
    return key[:4] + "..." + key[-4:]


# ===== Project =====


class ProjectBase(CockpitModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000, description="项目描述 / 目标")
    # 2026-08-11: 用户手动指定的项目 emoji (从 50 池子里选)。
    # None = 用 hash 兜底 (老项目视觉零变化); "" = 显式清空 (回 hash)。
    # max_length=32 容纳 ZWJ 复合 emoji (如 👨‍👩‍👧‍👦)。
    emoji: Optional[str] = Field(default=None, max_length=32, description="项目 emoji, NULL/空=用 hash 兜底")


class ProjectCreate(ProjectBase):
    """创建项目的入参。"""
    pass


class ProjectUpdate(CockpitModel):
    """更新项目的入参。

    emoji 字段语义:
    - None (不传) = 不改
    - "" (空串) = 显式清空, 回 hash 兜底
    - "🎯" 等非空 = 设置为这个 emoji
    """
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    description: Optional[str] = Field(None, max_length=2000)
    archived: Optional[bool] = None
    emoji: Optional[str] = Field(default=None, max_length=32)


class Project(ProjectBase):
    """项目实体。"""
    id: str = Field(default_factory=lambda: _new_id("proj"))
    created_at: DateField
    archived: bool = Field(default=False)
    # 2026-07-30: 拖动排序字段。间隔 10 存 (0, 10, 20, ...), 给前端留插入空间,
    # 避免每次拖动都更新全部行。冲突时 (相同 sort_order) 走 secondary created_at。
    sort_order: int = Field(default=0, description="拖动排序顺序, ASC")


# ===== Task =====


class TaskBase(CockpitModel):
    title: str = Field(..., min_length=1, max_length=500)
    description: str = Field(default="", max_length=5000, description="任务详情 / 上下文")
    priority: Priority = Field(default=Priority.P2)
    due: Optional[date] = None
    blocked: bool = False
    checklist: List[ChecklistItem] = Field(default_factory=list)


class TaskCreate(TaskBase):
    """创建任务的入参。"""
    project: str = Field(..., description="项目 ID")


class TaskUpdate(CockpitModel):
    """更新任务的入参（部分字段可选）。"""
    title: Optional[str] = Field(None, min_length=1, max_length=500)
    description: Optional[str] = Field(None, max_length=5000)
    priority: Optional[Priority] = None
    status: Optional[TaskStatus] = None
    due: Optional[date] = None
    blocked: Optional[bool] = None
    checklist: Optional[list[str]] = None


class Task(TaskBase):
    """任务实体。"""
    id: str = Field(default_factory=lambda: _new_id("task"))
    project: str = Field(..., description="项目 ID")
    status: TaskStatus = Field(default=TaskStatus.NOT_STARTED)
    created_at: DateField
    completed_at: Optional[date] = None
    # 2026-07-30: 拖动排序字段。间隔 10 存, 跟 Project 同款策略。
    sort_order: int = Field(default=0, description="项目内拖动排序顺序, ASC")


# ===== Achievement =====


class AchievementBase(CockpitModel):
    outcome: str = Field(default="", description="用户描述的结果")
    reflection: str = Field(default="", description="用户复盘")
    cv: str = Field(default="", description="agent 生成的 CV 描述")
    cv_status: CVStatus = Field(default=CVStatus.READY)


class AchievementCreate(AchievementBase):
    """创建成就的入参。"""
    task_id: str


class AchievementUpdate(CockpitModel):
    """更新成就文字；就绪状态只能由完成/补全证据路径推导。"""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    cv: Optional[str] = None


CANDIDATE_STATUS_PENDING = "pending"
CANDIDATE_STATUS_ACCEPTED = "accepted"
CANDIDATE_STATUS_DISCARDED = "discarded"


class Achievement(AchievementBase):
    """成就实体（append-only 记录）。"""
    id: str = Field(default_factory=lambda: _new_id("done"))
    date: DateField
    # 2026-11-29: 可为空 — 历史回填 / 证据驱动的成就没有任务
    task_id: Optional[str] = None
    project_id: Optional[str] = None
    project: str = Field(..., description="项目名称快照")
    title: str = Field(..., description="任务标题快照")
    # 2026-11-29: 来源与时间线
    source: str = Field(default="task_completion", description="task_completion / recall / mcp / weekly_import / manual")
    occurred_on: Optional[date] = Field(default=None, description="工作发生的日期（回填历史时使用）")
    evidence: dict = Field(default_factory=dict, description="证据：文件路径 / 周报片段 / 会话 id")
    cv_confirmed_at: Optional[datetime] = Field(default=None, description="用户确认最终 CV 的时间戳")
    # 2026-08-01: LLM 主动追问 (任务完成时根据任务类型生成, 用户可在 follow-up 页补全)
    # 旧 achievement 默认 [] (后端 ORM 有 default 兜底)
    follow_up_questions: List[str] = Field(default_factory=list)
    # 2026-08-01: 用户对每条追问的答案 (dict[q_idx, answer_str]), 补全后 cv_status 升级 ready
    follow_up_answers: dict = Field(default_factory=dict)
    distillation_trace_id: Optional[str] = None
    # 由 storage readiness 边界实时推导，不作为用户可写状态持久化。
    unmet_reasons: List[str] = Field(default_factory=list)


# ===== Achievement Candidate（2026-11-29 立）=====


class AchievementCandidate(CockpitModel):
    """候选池条目。永不自动入库，只有用户认领(accept)才生成成就。"""
    id: str = Field(default_factory=lambda: _new_id("cand"))
    created_at: DateTimeField
    source: str = Field(default="mcp", description="mcp / weekly_import / manual / recall")
    title: str = Field(..., min_length=1, max_length=500)
    outcome: str = Field(default="", description="证据支撑的结果描述")
    cv: str = Field(default="", description="候选 CV 陈述（可空，认领时可补）")
    project_hint: Optional[str] = Field(default=None, description="项目名提示，认领时用于归组")
    occurred_on: Optional[date] = Field(default=None, description="工作发生日期")
    evidence: dict = Field(default_factory=dict, description="证据来源，认领时可核对")
    status: str = Field(default=CANDIDATE_STATUS_PENDING)
    accepted_achievement_id: Optional[str] = None


class CandidateCreate(CockpitModel):
    """手动/agent 提交候选的入参。"""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(..., min_length=1, max_length=500)
    outcome: str = Field(default="", max_length=4000)
    cv: str = Field(default="", max_length=2000)
    project_hint: Optional[str] = Field(default=None, max_length=200)
    occurred_on: Optional[date] = None
    evidence: dict = Field(default_factory=dict)
    source: str = Field(default="manual", max_length=32)


class CandidateAccept(CockpitModel):
    """认领候选：可选覆盖 cv / project / occurred_on。"""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    cv: Optional[str] = Field(default=None, max_length=2000)
    project: Optional[str] = Field(default=None, max_length=200)
    occurred_on: Optional[date] = None


# ===== Reorder（2026-07-30 立）=====


class ReorderItem(CockpitModel):
    """单条 reorder 记录。"""
    id: str
    sort_order: int


class ProjectReorderRequest(CockpitModel):
    """批量更新项目排序。前端拖完一次性 PATCH, 减少 N 次请求。

    存间隔 10 避免每改一项就更新全部 (前端正常用法):
    - 拖一项到中间 → 只发该项的 sort_order = 邻居中间值
    - 撞间隔极限 (1000 条项目 × 10) 时, 整表 reindex 一次
    """
    items: list[ReorderItem]


class TaskReorderRequest(ProjectReorderRequest):
    """任务 reorder 入参跟项目同 schema, 复用 ReorderItem list。

    注: 任务 reorder 不能跨项目 (任务绑死在 project_id),
    后端会校验所有 task.id 都属于同一个 project_id。
    """
    pass


# ===== Snapshot（用于 dashboard / 问局势）=====


class FocusItem(CockpitModel):
    """今日聚焦条目。"""
    id: str
    project: str
    title: str
    priority: Priority
    due: Optional[date] = None
    blocked: bool


class ProjectSnapshot(CockpitModel):
    """项目快照（活动任务 + 已完成任务）。"""
    id: Optional[str]
    name: str
    description: str = ""
    tasks: list[Task]
    # 2026-08-13: 项目内已完成 task 列表, 看板展开时按 completed_at desc 常驻展示。
    #   `tasks` 保持活动任务语义不变, 已完成走独立字段, 不污染拖拽 / 添加入口。
    done_tasks: list[Task] = []
    # 2026-08-01: 项目内已完成 task 数 (默认 0), 看板"查看已完成 N" 折叠区用
    done_count: int = 0
    # 2026-08-11: 用户手动指定的 emoji (NULL = 用 hash 兜底), 跟 Project.emoji 语义一致。
    # 必须透传, 否则前端看板 emoji 跟用户选的永远对不上 (lesson #10 同款 silent failure)。
    emoji: Optional[str] = None


class Snapshot(CockpitModel):
    """全局快照。"""
    focus: list[FocusItem]
    projects: list[ProjectSnapshot]
    done_today: list[Achievement]
    counts: dict[str, int]
    # 2026-08-01: 全局已完成 task 列表 (跨 project), 主页"已完成 N 项" 折叠区用
    done_tasks: list[Task] = []


# ===== Chat Sessions =====


class ChatSession(CockpitModel):
    """对话 session。

    Session 隔离策略：
    - id 由前端生成（UUID），存 localStorage
    - 跨刷新保留；切换浏览器/隐身模式自动建新 session
    - 后端不区分设备，只按 session_id 存
    """
    id: str
    label: str = Field(default="新对话")
    created_at: datetime
    last_active_at: datetime
    archived: bool = Field(default=False)
    message_count: int = Field(default=0)


class ChatMessage(CockpitModel):
    """单条对话消息。

    存盘用 Anthropic 格式的 content list（支持 tool_use/tool_result blocks），
    LLM 客户端会自己转换。role 取值：
    - "user"：用户输入，或 assistant 调工具后的 tool_result 合并消息
    - "assistant"：LLM 回复（含 tool_use blocks）
    """
    id: str
    session_id: str
    role: str  # "user" | "assistant"
    content: str  # 序列化的 Anthropic content list（JSON 字符串）
    tool_calls: Optional[list[dict[str, Any]]] = Field(
        default=None, description="assistant 消息的工具调用摘要（用于 UI 展示）"
    )
    created_at: datetime
