"""候选池 API (2026-11-29 立)。

候选 = 「可能值得沉淀，但还没被用户确认」的东西。
它和成就库**物理隔离**：不进周报、不进 CV、不进任何正式输出，直到用户认领。

三类来源：
- agent 读手（MCP capture_candidate）— 用户让 Codex/Claude Code 读文件后提交
- 周报导入（/api/imports/weekly）— 粘贴公司周报，一次拆成多条
- 手动（用户在 UI 里手写一条）
"""
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from app.core import storage
from app.core.models import (
    CANDIDATE_STATUS_ACCEPTED,
    CANDIDATE_STATUS_DISCARDED,
    CANDIDATE_STATUS_PENDING,
    CandidateAccept,
    CandidateCreate,
)

router = APIRouter()


@router.get("")
async def list_candidates(
    status: Optional[str] = Query(
        CANDIDATE_STATUS_PENDING,
        description="pending / accepted / discarded；传空字符串表示不过滤",
    ),
    limit: int = Query(200, ge=1, le=500),
):
    """列出候选（默认只看待认领）。"""
    items = await storage.list_candidates(status=status or None, limit=limit)
    return [item.model_dump(mode="json") for item in items]


@router.post("")
async def create_candidate(payload: CandidateCreate):
    """手动/外部提交一条候选。不会创建任务、项目或成就。"""
    candidate = await storage.capture_candidate(payload)
    return candidate.model_dump(mode="json")


@router.post("/{cid}/accept")
async def accept_candidate(cid: str, data: Optional[CandidateAccept] = None):
    """认领候选 → 生成成就。认领动作本身即用户确认。"""
    try:
        achievement = await storage.accept_candidate(cid, data)
    except ValueError as error:
        raise HTTPException(409, str(error))
    if not achievement:
        raise HTTPException(404, "Candidate not found")
    return achievement.model_dump(mode="json")


@router.post("/{cid}/discard")
async def discard_candidate(cid: str):
    """丢弃候选。误报必须能一键消化。"""
    ok = await storage.discard_candidate(cid)
    if not ok:
        raise HTTPException(404, "Candidate not found")
    return {"ok": True, "status": CANDIDATE_STATUS_DISCARDED}


@router.post("/bulk")
async def bulk_resolve(payload: dict):
    """批量处理：{"accept": [ids], "discard": [ids]}。

    认领是逐个独立事务 —— 一条失败不影响其它条目。
    """
    accepted: list[dict] = []
    discarded: list[str] = []
    errors: list[dict] = []
    for cid in payload.get("discard", []) or []:
        if await storage.discard_candidate(str(cid)):
            discarded.append(str(cid))
        else:
            errors.append({"id": str(cid), "error": "not_found"})
    for cid in payload.get("accept", []) or []:
        try:
            achievement = await storage.accept_candidate(str(cid))
        except ValueError as error:
            errors.append({"id": str(cid), "error": str(error)})
            continue
        if achievement:
            accepted.append(achievement.model_dump(mode="json"))
        else:
            errors.append({"id": str(cid), "error": "not_found"})
    return {
        "accepted": accepted,
        "discarded": discarded,
        "errors": errors,
        "accepted_count": len(accepted),
        "discarded_count": len(discarded),
    }