"""Skill 安装 API (2026-11-29 立)。

MCP 只是管道，Skill 才是协议 —— 没有协议，agent 不会主动用那些工具
（接入中心 0/6 就是这个教训）。

这里把仓库里的 `skills/cockpit-capture/SKILL.md` 装到各 agent 真实读取的位置：
- Claude Code: `~/.claude/skills/cockpit-capture/SKILL.md`
- Codex:       `~/.codex/AGENTS.md` 里的一个标记块（Codex 读 AGENTS.md 作为项目/全局指令）
"""
import os
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter()

SKILL_NAME = "cockpit-capture"
_SKILL_FILE = Path(__file__).resolve().parents[2] / "skills" / SKILL_NAME / "SKILL.md"

_MARKER_START = "<!-- cockpit-capture:start -->"
_MARKER_END = "<!-- cockpit-capture:end -->"


def _skill_text() -> str:
    if not _SKILL_FILE.exists():
        raise HTTPException(500, f"内置 Skill 文件缺失: {_SKILL_FILE}")
    return _SKILL_FILE.read_text(encoding="utf-8")


def _skill_body() -> str:
    """去掉 YAML frontmatter —— AGENTS.md 里不需要 frontmatter。"""
    text = _skill_text()
    if text.startswith("---"):
        parts = text.split("---", 2)
        if len(parts) >= 3:
            return parts[2].lstrip("\n")
    return text


def _targets() -> dict[str, dict[str, str]]:
    home = Path(os.path.expanduser("~"))
    return {
        "claude_code": {
            "label": "Claude Code",
            "path": str(home / ".claude" / "skills" / SKILL_NAME / "SKILL.md"),
            "mode": "file",
        },
        "codex": {
            "label": "Codex",
            "path": str(home / ".codex" / "AGENTS.md"),
            "mode": "marker_block",
        },
    }


class SkillInstallRequest(BaseModel):
    target: str = "claude_code"


@router.get("/cockpit-capture")
async def get_skill() -> dict[str, Any]:
    """查看内置 Skill 内容 + 各 agent 的安装状态。"""
    targets = _targets()
    status = []
    for key, meta in targets.items():
        path = Path(meta["path"])
        installed = False
        if path.exists():
            try:
                content = path.read_text(encoding="utf-8")
                installed = _MARKER_START in content if meta["mode"] == "marker_block" else True
            except OSError:
                installed = False
        status.append({"target": key, "label": meta["label"], "path": meta["path"], "installed": installed})
    return {"name": SKILL_NAME, "content": _skill_text(), "targets": status}


@router.post("/install")
async def install_skill(req: SkillInstallRequest) -> dict[str, Any]:
    """把 Skill 写入指定 agent 的读取位置（幂等，保留文件已有内容）。"""
    targets = _targets()
    meta = targets.get(req.target)
    if not meta:
        raise HTTPException(400, f"不支持的 target: {req.target}（可选: {', '.join(targets)}）")

    path = Path(meta["path"])
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if meta["mode"] == "file":
            path.write_text(_skill_text(), encoding="utf-8")
            detail = "Skill 已写入，重启 Claude Code 后可用"
        else:
            existing = path.read_text(encoding="utf-8") if path.exists() else ""
            block = f"{_MARKER_START}\n{_skill_body().strip()}\n{_MARKER_END}\n"
            if _MARKER_START in existing and _MARKER_END in existing:
                start = existing.index(_MARKER_START)
                end = existing.index(_MARKER_END) + len(_MARKER_END)
                updated = existing[:start] + block.rstrip("\n") + existing[end:]
            else:
                separator = "" if not existing or existing.endswith("\n\n") else ("\n" if existing.endswith("\n") else "\n\n")
                updated = existing + separator + block
            path.write_text(updated, encoding="utf-8")
            detail = "已写入 AGENTS.md 标记块，重启 Codex 后生效"
    except OSError as error:
        raise HTTPException(500, f"写入失败: {error}")

    return {"ok": True, "target": req.target, "path": str(path), "detail": detail}