"""周报导入 API (2026-11-29 立)。

用户从钉钉/飞书导出周报 → 粘贴 → 拆成候选成就 + 一份规范化周报草稿。

为什么这条路径值得单独做：
- 公司强制写周报，边际成本为 0（用户已经写过一遍）
- 写的时间点对（当时的判断还在），而且离职后会失去访问权
- 它是唯一能覆盖「沟通/会议/钉钉文档」这些 agent 看不见的工作的入口

所以这里不做"解析文档格式"，只吃纯文本：粘贴即可。
"""
import json
import logging
import re
from datetime import date
from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.core import storage
from app.core.models import CandidateCreate
from app.llm.base import text_message
from app.llm.router import get_verified_client

logger = logging.getLogger(__name__)

router = APIRouter()

WEEKLY_IMPORT_SYSTEM = """你是周报解析器。用户会给你一份已经写好的工作周报（可能是钉钉/飞书导出、也可能是手打的）。

你的任务：把周报里**已经写明的工作成果**拆成若干条「成就候选」。

【严格规则】
- 只抽取周报里**明确写了**的事实。没写的数字、范围、影响一律不许补。
- 不要评价，不要总结成一段话，不要加"本周"之类的套话。
- 每条候选是一个可独立放进简历的成果，不要把一个项目的多件事拆得过碎（3-8 条为宜）。
- title：不超过 30 字的中文短语，说明做了什么。
- outcome：周报里的原始事实（可轻微整理，保留所有数字与专有名词）。
- cv：1 句简历级陈述，动词开头，不超过 80 字，只能使用周报里出现过的数字。
- project_hint：周报里提到的项目/业务名；没有就留空字符串。
- occurred_on：如果周报里有明确日期（如 11/24）就填 YYYY-MM-DD，否则 null。

【输出格式】只输出一个 JSON 对象，第一个字符必须是 {：
{"items":[{"title":"...","outcome":"...","cv":"...","project_hint":"...","occurred_on":null}]}
"""


class WeeklyImportRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=200_000, description="周报原文（纯文本）")
    label: Optional[str] = Field(default=None, max_length=100, description="来源标签，如「11月第4周钉钉周报」")
    occurred_on: Optional[date] = Field(default=None, description="默认发生日期（条目没写日期时使用）")
    dry_run: bool = Field(default=False, description="true 时只解析返回，不写候选池")


class ParsedItem(BaseModel):
    title: str
    outcome: str = ""
    cv: str = ""
    project_hint: str = ""
    occurred_on: Optional[date] = None


class WeeklyImportResponse(BaseModel):
    used_llm: bool
    items: list[ParsedItem]
    candidates: list[dict] = Field(default_factory=list)
    created_count: int = 0
    report_markdown: str = ""
    warning: Optional[str] = None


def _extract_json_object(raw: str) -> Optional[dict]:
    """从 LLM 输出里找第一个平衡的 JSON 对象（兼容前后废话 / ```json 包装）。"""
    if not raw:
        return None
    text = re.sub(r"```(?:json)?", "", raw).strip()
    start = text.find("{")
    if start < 0:
        return None
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start : index + 1])
                except json.JSONDecodeError:
                    return None
    return None


def _fallback_parse(text: str, default_date: Optional[date]) -> list[ParsedItem]:
    """LLM 不可用时的兜底：按行拆，跳过明显是标题/表头的行。

    宁可粗糙也不要"导入失败"——用户至少能拿到一堆可编辑的候选。
    """
    items: list[ParsedItem] = []
    for raw_line in text.splitlines():
        line = raw_line.strip().lstrip("#>-*•·　 ").strip()
        if len(line) < 6:
            continue
        if line.endswith(("：", ":")) and len(line) <= 12:
            continue
        title = line[:30]
        items.append(
            ParsedItem(
                title=title,
                outcome=line,
                cv=line[:80],
                project_hint="",
                occurred_on=default_date,
            )
        )
        if len(items) >= 30:
            break
    return items


async def _llm_parse(text: str, default_date: Optional[date]) -> tuple[Optional[list[ParsedItem]], Optional[str]]:
    client = await get_verified_client()
    if client is None:
        return None, "llm_unavailable"
    try:
        response = await client.chat(
            messages=[
                text_message(
                    "user",
                    "周报原文如下（请只抽取其中已写明的事实）：\n\n" + text[:60_000],
                )
            ],
            system=WEEKLY_IMPORT_SYSTEM,
            tools=None,
        )
    except Exception as error:  # pragma: no cover - 网络/供应商异常走兜底
        logger.warning("weekly import: LLM 调用失败: %s", error)
        return None, type(error).__name__

    if response.stop_reason == "error" or not response.text:
        return None, response.error or "llm_error"

    payload = _extract_json_object(response.text)
    if not payload or not isinstance(payload.get("items"), list):
        return None, "parse_failed"

    items: list[ParsedItem] = []
    for entry in payload["items"][:30]:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "").strip()
        if not title:
            continue
        occurred_on = entry.get("occurred_on")
        parsed_date = default_date
        if isinstance(occurred_on, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", occurred_on):
            try:
                parsed_date = date.fromisoformat(occurred_on)
            except ValueError:
                parsed_date = default_date
        items.append(
            ParsedItem(
                title=title[:100],
                outcome=str(entry.get("outcome") or "").strip()[:4000],
                cv=str(entry.get("cv") or "").strip()[:2000],
                project_hint=str(entry.get("project_hint") or "").strip()[:200],
                occurred_on=parsed_date,
            )
        )
    if not items:
        return None, "empty_items"
    return items, None


def _render_report(label: Optional[str], items: list[ParsedItem]) -> str:
    """把解析结果渲染成一份可复制的周报草稿（本地拼装，不再过一次模型）。"""
    lines = [f"## 周报（{label or '本周'}）", ""]
    grouped: dict[str, list[ParsedItem]] = {}
    for item in items:
        grouped.setdefault(item.project_hint or "工作成果", []).append(item)
    for project, entries in grouped.items():
        lines.append(f"### {project}")
        for entry in entries:
            lines.append(f"- {entry.cv or entry.outcome or entry.title}")
        lines.append("")
    return "\n".join(lines).strip() + "\n"


@router.post("/weekly", response_model=WeeklyImportResponse)
async def import_weekly(req: WeeklyImportRequest):
    """导入一份周报 → 候选成就（+ 周报草稿）。"""
    items, warning = await _llm_parse(req.text, req.occurred_on)
    used_llm = items is not None
    if items is None:
        items = _fallback_parse(req.text, req.occurred_on)
        if not items:
            return WeeklyImportResponse(
                used_llm=False,
                items=[],
                created_count=0,
                report_markdown="",
                warning="没解析出任何条目，试试把周报正文（每条一行）粘进来",
            )

    created: list[dict] = []
    if not req.dry_run:
        for item in items:
            candidate = await storage.capture_candidate(
                CandidateCreate(
                    title=item.title,
                    outcome=item.outcome,
                    cv=item.cv,
                    project_hint=item.project_hint or None,
                    occurred_on=item.occurred_on,
                    source="weekly_import",
                    evidence={
                        "type": "weekly_report",
                        "label": req.label or "周报导入",
                        "excerpt": (item.outcome or item.title)[:300],
                    },
                )
            )
            created.append(candidate.model_dump(mode="json"))

    return WeeklyImportResponse(
        used_llm=used_llm,
        items=items,
        candidates=created,
        created_count=len(created),
        report_markdown=_render_report(req.label, items),
        warning=warning if not used_llm else None,
    )