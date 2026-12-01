"""Cockpit MCP Server (2026-08-02 v0.5a 立).

让 Claude Code / Cursor / 其他 MCP 客户端能调 cockpit:
  - 列出项目/任务
  - 新建项目/任务
  - 完成任务 (走 cockpit 的 4 字段弹窗, 沉淀成就)
  - 查成就库

跑法 (stdio transport, Claude Code / Cursor 默认支持):
    python -m app.mcp_server

或者 (在 Claude Code config):
    {
      "mcpServers": {
        "cockpit": {
          "command": "python",
          "args": ["-m", "app.mcp_server"]
        }
      }
    }

设计 (跟 cockpit 端点一致):
  - 工具 1: list_projects() -> [{id, name, description, archived, ...}]
  - 工具 2: list_tasks(project_id?) -> [{id, title, status, priority, ...}]
  - 工具 3: add_task(project_id, title, priority?, due?) -> {id, ...}
  - 工具 4: complete_task(task_id, outcome, cv) -> {id, cv_status, ...}
  - 工具 5: list_achievements(cv_status?, since?) -> [{id, date, title, cv, ...}]

5 个工具覆盖 cockpit 核心 CRUD — agent 能"看到 → 写 → 完成 → 查沉淀"全链路.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
from typing import Any, Optional

# 跟 app/main.py 共享: 让 mcp server 跟 web server 用同一个 db
# 强制 unset 一些 web-only 的 env, 避免冲突
os.environ.setdefault("COCKPIT_DISABLE_WEB", "1")

# 重要: 必须在 import app.* 前设置 sys.path, 不然 -m app.mcp_server 可能找不到
# (在 cockpit/ 目录下跑 python -m app.mcp_server 时, cwd 自动进 path)

from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import (
    TextContent,
    Tool,
    ListToolsResult,
    CallToolResult,
)

from app.core import storage
from app.core.models import (
    CANDIDATE_STATUS_PENDING,
    CandidateAccept,
    CandidateCreate,
    ProjectCreate,
    TaskCreate,
    TaskStatus,
    CVStatus,
)

logger = logging.getLogger("cockpit.mcp")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(message)s")


# mcp 2.0 API: Server 用 on_list_tools / on_call_tool 作为构造函数参数 (不是装饰器)
# 把 list_tools / call_tool 提到模块顶层, 这样可以传给 Server(...)

async def _handle_list_tools(ctx=None, params=None):
    """mcp 2.0 callback 签名: on_list_tools(ctx, params). 返 ListToolsResult."""
    return ListToolsResult(tools=[
        Tool(
            name="list_projects",
            description="列出 cockpit 所有项目. 用来发现项目 ID (add_task 需要).",
            inputSchema={
                "type": "object",
                "properties": {},
                "required": [],
            },
        ),
        Tool(
            name="list_tasks",
            description="列任务, project_id 可选 (None = 全部). 用来发现任务 ID (complete_task 需要).",
            inputSchema={
                "type": "object",
                "properties": {
                    "project_id": {"type": "string", "description": "项目 ID (可选)"},
                },
                "required": [],
            },
        ),
        Tool(
            name="add_task",
            description="新建任务. project_id 必填 (从 list_projects 查), title 必填.",
            inputSchema={
                "type": "object",
                "properties": {
                    "project_id": {"type": "string", "description": "项目 ID"},
                    "title": {"type": "string", "description": "任务标题"},
                    "description": {"type": "string", "description": "任务描述 (可选)"},
                    "priority": {
                        "type": "string",
                        "enum": ["P0", "P1", "P2", "P3"],
                        "description": "优先级 (P0=紧急, P3=不急, 默认 P2)",
                    },
                    "due": {"type": "string", "description": "截止日期 YYYY-MM-DD (可选)"},
                },
                "required": ["project_id", "title"],
            },
        ),
        Tool(
            name="complete_task",
            description=(
                "完成任务并沉淀成就. outcome 必填 (用户描述的结果), cv 必填 (简历级成就陈述, "
                "AI 应该把 outcome 润色成 cv, 用「主导/设计/重构」等强动词开头, "
                "并尽量含量化数据). 完成后成就自动入库, cv_status 可选 ready/needs_data/pending."
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string", "description": "任务 ID (从 list_tasks 查)"},
                    "outcome": {"type": "string", "description": "结果描述 (必填)"},
                    "cv": {"type": "string", "description": "成就陈述 (必填, 简历级)"},
                    "reflection": {"type": "string", "description": "复盘 (可选)"},
                    "cv_status": {
                        "type": "string",
                        "enum": ["ready", "needs_data", "pending"],
                        "description": "成就状态 (默认 ready)",
                    },
                    "confirmed_cv": {
                        "type": "boolean",
                        "description": "用户已经确认最终 CV；未确认时不会进入正式输出。",
                    },
                },
                "required": ["task_id", "outcome", "cv"],
            },
        ),
        Tool(
            name="list_achievements",
            description="列成就. cv_status 过滤 ready/needs_data/pending, since 是 YYYY-MM-DD 时间窗起点.",
            inputSchema={
                "type": "object",
                "properties": {
                    "cv_status": {
                        "type": "string",
                        "enum": ["ready", "needs_data", "pending"],
                        "description": "按 cv 状态过滤 (可选)",
                    },
                    "since": {"type": "string", "description": "起始日期 YYYY-MM-DD (可选)"},
                    "project": {"type": "string", "description": "按项目名过滤 (可选)"},
                },
                "required": [],
            },
        ),
        Tool(
            name="capture_candidate",
            description=(
                "把一条「可能值得沉淀的工作成果」放进 cockpit 候选池。**不会**创建任务/项目/成就。\n"
                "用法: 用户让你读某个文件/目录/周报，或说「把这件事记到 cockpit」时调用。\n"
                "必传 title + outcome(证据支撑的描述)；evidence 里带上来源（文件路径/会话/周报名），方便用户核对。\n"
                "记完后告诉用户「已放入候选，去 cockpit 认领」，不要声称已经入库。"
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "30 字内的中文短语，说明做了什么"},
                    "outcome": {"type": "string", "description": "证据支撑的结果描述（保留原文里的数字/专名，不要编造）"},
                    "cv": {"type": "string", "description": "可选：1 句简历级陈述（动词开头，≤80 字）"},
                    "project_hint": {"type": "string", "description": "可选：项目/业务名"},
                    "occurred_on": {"type": "string", "description": "可选：工作发生日期 YYYY-MM-DD"},
                    "evidence": {
                        "type": "object",
                        "description": "证据，如 {\"type\":\"file\",\"path\":\"/abs/path.md\"} 或 {\"type\":\"weekly_report\",\"label\":\"11月第4周\"}",
                    },
                },
                "required": ["title", "outcome"],
            },
        ),
        Tool(
            name="capture_candidates_batch",
            description="一次提交多条候选（读一个目录/一份周报后批量登记）。items 结构同上。",
            inputSchema={
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string"},
                                "outcome": {"type": "string"},
                                "cv": {"type": "string"},
                                "project_hint": {"type": "string"},
                                "occurred_on": {"type": "string"},
                            },
                            "required": ["title", "outcome"],
                        },
                    },
                    "evidence": {"type": "object"},
                },
                "required": ["items"],
            },
        ),
        Tool(
            name="list_candidates",
            description="列出候选池（默认 pending）。认领前用户需要先看到这些。",
            inputSchema={
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["pending", "accepted", "discarded"],
                        "description": "默认 pending",
                    }
                },
                "required": [],
            },
        ),
        Tool(
            name="accept_candidate",
            description=(
                "认领候选 → 生成成就。**只有在用户明确说「记下/确认/可以」之后才调用**，"
                "不要替你用户做决定。"
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "candidate_id": {"type": "string"},
                    "cv": {"type": "string", "description": "可选：覆盖候选 CV"},
                },
                "required": ["candidate_id"],
            },
        ),
        Tool(
            name="discard_candidate",
            description="丢弃候选（用户说「这条不算」时调用）。",
            inputSchema={
                "type": "object",
                "properties": {"candidate_id": {"type": "string"}},
                "required": ["candidate_id"],
            },
        ),
        Tool(
            name="confirm_achievement",
            description=(
                "确认一条已存在的成就的最终 CV（needs_data → ready 的唯一通道）。"
                "只在用户明确确认后调用。"
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "achievement_id": {"type": "string"},
                    "cv": {"type": "string", "description": "可选：用户最终认可的 CV 文本"},
                },
                "required": ["achievement_id"],
            },
        ),
        Tool(
            name="import_weekly_report",
            description=(
                "把用户的一份周报（纯文本）拆成候选成就。"
                "用法: 用户给你周报文件路径时，先用你的文件读取能力读出文本，再把这个文本传进来。"
            ),
            inputSchema={
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "周报原文（纯文本）"},
                    "label": {"type": "string", "description": "来源标签，如「11月第4周」"},
                },
                "required": ["text"],
            },
        ),
    ])


async def _handle_call_tool(ctx=None, params=None):
    """mcp 2.0 callback 签名: on_call_tool(ctx, params). 返 CallToolResult."""
    # params 是 CallToolRequestParams — 含 name + arguments
    name = params.name
    arguments = params.arguments or {}
    try:
        if name == "list_projects":
            result = await _list_projects()
        elif name == "list_tasks":
            result = await _list_tasks(arguments.get("project_id"))
        elif name == "add_task":
            result = await _add_task(
                project_id=arguments["project_id"],
                title=arguments["title"],
                description=arguments.get("description", ""),
                priority=arguments.get("priority", "P2"),
                due=arguments.get("due"),
            )
        elif name == "complete_task":
            result = await _complete_task(
                task_id=arguments["task_id"],
                outcome=arguments["outcome"],
                cv=arguments["cv"],
                reflection=arguments.get("reflection", ""),
                cv_status=arguments.get("cv_status", "ready"),
                confirmed_cv=arguments.get("confirmed_cv", False),
            )
        elif name == "list_achievements":
            result = await _list_achievements(
                cv_status=arguments.get("cv_status"),
                since=arguments.get("since"),
                project=arguments.get("project"),
            )
        elif name == "capture_candidate":
            result = await _capture_candidate(arguments)
        elif name == "capture_candidates_batch":
            result = await _capture_candidates_batch(arguments)
        elif name == "list_candidates":
            result = await _list_candidates(arguments.get("status") or CANDIDATE_STATUS_PENDING)
        elif name == "accept_candidate":
            result = await _accept_candidate(arguments)
        elif name == "discard_candidate":
            result = await _discard_candidate(arguments["candidate_id"])
        elif name == "confirm_achievement":
            result = await _confirm_achievement(arguments)
        elif name == "import_weekly_report":
            result = await _import_weekly_report(arguments)
        else:
            return CallToolResult(
                content=[TextContent(type="text", text=json.dumps({"error": f"Unknown tool: {name}"}))],
                isError=True,
            )
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps(result, ensure_ascii=False, indent=2))],
        )
    except Exception as e:
        logger.exception(f"Tool {name} failed")
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps({"error": str(e)}))],
            isError=True,
        )


server = Server(
    "cockpit-mcp",
    version="0.5.0",
    on_list_tools=_handle_list_tools,
    on_call_tool=_handle_call_tool,
)


# ============================================================================
# Tool 1: list_projects
# ============================================================================

async def _list_projects() -> list[dict[str, Any]]:
    """列出所有项目 (含 archived=False, MCP 客户端一般只看活的)."""
    projects = await storage.list_projects(include_archived=False)
    return [
        {
            "id": p.id,
            "name": p.name,
            "description": p.description,
            "archived": p.archived,
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "sort_order": p.sort_order,
        }
        for p in projects
    ]


# ============================================================================
# Tool 2: list_tasks
# ============================================================================

async def _list_tasks(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    """列任务, project_id 可选 (None = 全部)."""
    tasks = await storage.list_tasks(project_id=project_id)
    return [
        {
            "id": t.id,
            "project": t.project,  # Task schema 用 `project` 字段
            "title": t.title,
            "description": t.description,
            "status": t.status.value if isinstance(t.status, TaskStatus) else str(t.status),
            "priority": t.priority.value if isinstance(t.priority, object) and hasattr(t.priority, "value") else str(t.priority),
            "due": t.due.isoformat() if hasattr(t.due, "isoformat") else t.due,
            "blocked": t.blocked,
            "created_at": t.created_at.isoformat() if t.created_at else None,
        }
        for t in tasks
    ]


# ============================================================================
# Tool 3: add_task
# ============================================================================

async def _add_task(
    project_id: str,
    title: str,
    description: str = "",
    priority: str = "P2",
    due: Optional[str] = None,
) -> dict[str, Any]:
    """新建任务. project_id 用 list_projects 查, priority 是 P0/P1/P2/P3."""
    task_in = TaskCreate(
        project=project_id,
        title=title,
        description=description,
        priority=priority,
        due=due,
    )
    task = await storage.add_task(task_in)
    return {
        "id": task.id,
        "project": task.project,  # Task schema 用 `project` 字段 (不是 project_id)
        "title": task.title,
        "status": task.status.value if isinstance(task.status, TaskStatus) else task.status,
        "priority": task.priority.value if isinstance(task.priority, object) and hasattr(task.priority, "value") else str(task.priority),
    }


# ============================================================================
# Tool 4: complete_task — 跟 web 的"完成弹窗"一致, 沉淀成成就
# ============================================================================

async def _complete_task(
    task_id: str,
    outcome: str,
    cv: str,
    reflection: str = "",
    cv_status: str = "ready",
    confirmed_cv: bool = False,
) -> dict[str, Any]:
    """完成任务. outcome 是必填 (用户描述的结果), cv 是 AI/用户写的成就陈述.

    cv_status:
      - ready: 内容完整, 可用
      - needs_data: 还差数据 (DAU 影响等)
      - pending: 草稿, 之后再补
    """
    # 把 priority 字符串转 enum (storage.add_task 内部会转, 这里直接传)
    achievement = await storage.complete_task(
        task_id=task_id,
        outcome=outcome,
        cv=cv,
        reflection=reflection,
        cv_status=CVStatus(cv_status),
        confirmed_cv=confirmed_cv,
    )
    if achievement is None:
        return {"error": f"Task {task_id} not found"}
    return {
        "id": achievement.id,
        "date": achievement.date.isoformat() if hasattr(achievement.date, "isoformat") else str(achievement.date),
        "task_id": achievement.task_id,
        "project": achievement.project,
        "title": achievement.title,
        "cv": achievement.cv,
        "cv_status": achievement.cv_status.value if isinstance(achievement.cv_status, CVStatus) else achievement.cv_status,
        "unmet_reasons": achievement.unmet_reasons,
    }


# ============================================================================
# Tool 5: list_achievements
# ============================================================================

async def _list_achievements(
    cv_status: Optional[str] = None,
    since: Optional[str] = None,
    project: Optional[str] = None,
) -> list[dict[str, Any]]:
    """列成就. cv_status 过滤 ready/needs_data/pending, since 是 YYYY-MM-DD."""
    items = await storage.list_achievements(
        project_name=project,
        since=since,
        cv_status=CVStatus(cv_status) if cv_status else None,
    )
    return [
        {
            "id": a.id,
            "date": a.date.isoformat() if hasattr(a.date, "isoformat") else str(a.date),
            "project": a.project,
            "title": a.title,
            "cv": a.cv,
            "cv_status": a.cv_status.value if isinstance(a.cv_status, CVStatus) else a.cv_status,
        }
        for a in items
    ]


# ============================================================================
# 候选池 / 确认 / 周报 工具实现 (2026-11-29)
# ============================================================================


def _build_candidate(arguments: dict, *, default_evidence: Optional[dict] = None) -> CandidateCreate:
    evidence = arguments.get("evidence") or default_evidence or {}
    if not isinstance(evidence, dict):
        evidence = {"note": str(evidence)}
    evidence.setdefault("type", "mcp")
    return CandidateCreate(
        title=str(arguments["title"]).strip()[:500],
        outcome=str(arguments.get("outcome") or "").strip()[:4000],
        cv=str(arguments.get("cv") or "").strip()[:2000],
        project_hint=(str(arguments.get("project_hint")).strip() or None) if arguments.get("project_hint") else None,
        occurred_on=arguments.get("occurred_on") or None,
        evidence=evidence,
        source=str(arguments.get("source") or "mcp")[:32],
    )


async def _capture_candidate(arguments: dict) -> dict:
    candidate = await storage.capture_candidate(_build_candidate(arguments))
    return {
        "ok": True,
        "candidate": candidate.model_dump(mode="json"),
        "next_step": "候选已登记，等用户认领后才会进入成就库/周报/CV",
    }


async def _capture_candidates_batch(arguments: dict) -> dict:
    items = arguments.get("items") or []
    shared_evidence = arguments.get("evidence") if isinstance(arguments.get("evidence"), dict) else {}
    created: list[dict] = []
    errors: list[dict] = []
    for index, item in enumerate(items[:50]):
        if not isinstance(item, dict) or not str(item.get("title") or "").strip():
            errors.append({"index": index, "error": "missing title"})
            continue
        try:
            candidate = await storage.capture_candidate(
                _build_candidate(item, default_evidence=shared_evidence)
            )
        except Exception as error:  # pragma: no cover - 批量里单条失败不拖垮整批
            errors.append({"index": index, "error": str(error)})
            continue
        created.append(candidate.model_dump(mode="json"))
    return {
        "ok": True,
        "created_count": len(created),
        "candidates": created,
        "errors": errors,
        "next_step": "候选已登记，等用户认领",
    }


async def _list_candidates(status: str) -> list[dict]:
    items = await storage.list_candidates(status=status, limit=100)
    return [item.model_dump(mode="json") for item in items]


async def _accept_candidate(arguments: dict) -> dict:
    candidate_id = str(arguments["candidate_id"])
    try:
        achievement = await storage.accept_candidate(
            candidate_id, CandidateAccept(cv=arguments.get("cv"))
        )
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    if achievement is None:
        return {"ok": False, "error": "candidate not found"}
    return {
        "ok": True,
        "achievement": achievement.model_dump(mode="json"),
        "next_step": "已进入成就库；若 unmet_reasons 非空，需要用户补证据或改 CV",
    }


async def _discard_candidate(candidate_id: str) -> dict:
    ok = await storage.discard_candidate(str(candidate_id))
    return {"ok": ok}


async def _confirm_achievement(arguments: dict) -> dict:
    achievement = await storage.confirm_achievement_cv(
        str(arguments["achievement_id"]), arguments.get("cv")
    )
    if achievement is None:
        return {"ok": False, "error": "achievement not found"}
    return {"ok": True, "achievement": achievement.model_dump(mode="json")}


async def _import_weekly_report(arguments: dict) -> dict:
    from app.api.imports import WeeklyImportRequest, import_weekly

    response = await import_weekly(
        WeeklyImportRequest(
            text=str(arguments["text"]),
            label=arguments.get("label"),
        )
    )
    return {
        "ok": True,
        "created_count": response.created_count,
        "items": [item.model_dump(mode="json") for item in response.items],
        "report_markdown": response.report_markdown,
        "warning": response.warning,
        "next_step": "候选已登记，等用户认领",
    }


# ============================================================================
# MCP server 接线
# ============================================================================


async def main():
    # 初始化 cockpit db (跟 web app 一样的 engine)
    db_url = os.environ.get("COCKPIT_DATABASE_URL")
    if db_url:
        storage.init_engine(database_url=db_url)
    else:
        storage.init_engine()  # 用默认 ~/.cockpit/cockpit.db
    await storage.create_tables()

    logger.info("cockpit MCP server starting (stdio transport)")
    async with stdio_server() as (read_stream, write_stream):
        await server.run(
            read_stream,
            write_stream,
            server.create_initialization_options(),
        )


if __name__ == "__main__":
    asyncio.run(main())
