"""L2 test: destructive operations must keep the explicit confirmation protocol.

Boundary: 替用户做不可逆决策必须二次确认（不变量，见 AGENTS.md）。
"""

from pathlib import Path


def test_project_deletion_requires_explicit_confirmation_protocol() -> None:
    prompt = (Path(__file__).parents[3] / "app" / "llm" / "prompts" / "cockpit_system.md").read_text(encoding="utf-8")

    assert "delete_project" in prompt
    assert "确认删除吗" in prompt
