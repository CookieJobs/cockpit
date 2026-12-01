"""Skill 安装 API 测试 (2026-11-29 立)。

MCP 是管道、Skill 是协议：Skill 必须能一键装到 agent 真正读取的位置，
且**不能破坏用户已有的配置文件**（Claude 的 SKILL.md 是新增文件，Codex 是 AGENTS.md 标记块）。
"""
import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client(temp_db) -> TestClient:
    return TestClient(app)


def test_get_skill_returns_frontmatter_content(client: TestClient):
    payload = client.get("/api/skills/cockpit-capture").json()
    assert payload["name"] == "cockpit-capture"
    assert "capture_candidate" in payload["content"]
    assert "候选" in payload["content"]
    targets = {t["target"] for t in payload["targets"]}
    assert {"claude_code", "codex"}.issubset(targets)


def test_install_claude_code_skill_creates_file(client: TestClient, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    response = client.post("/api/skills/install", json={"target": "claude_code"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True

    skill_file = tmp_path / ".claude" / "skills" / "cockpit-capture" / "SKILL.md"
    assert skill_file.exists()
    text = skill_file.read_text(encoding="utf-8")
    assert text.startswith("---")  # 保留 frontmatter，Claude Code 靠它识别 skill
    assert "name: cockpit-capture" in text

    # 幂等：再装一次不报错、内容不变
    again = client.post("/api/skills/install", json={"target": "claude_code"})
    assert again.status_code == 200
    assert skill_file.read_text(encoding="utf-8") == text


def test_install_codex_block_preserves_existing_agents_md(client: TestClient, tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    agents_md = tmp_path / ".codex" / "AGENTS.md"
    agents_md.parent.mkdir(parents=True)
    agents_md.write_text("# 我自己的全局指令\n\n- 别改我的代码风格\n", encoding="utf-8")

    response = client.post("/api/skills/install", json={"target": "codex"})
    assert response.status_code == 200
    text = agents_md.read_text(encoding="utf-8")
    assert "别改我的代码风格" in text  # 用户已有内容必须保留
    assert "<!-- cockpit-capture:start -->" in text
    assert text.count("<!-- cockpit-capture:start -->") == 1

    # 重复安装不能产生第二个块
    client.post("/api/skills/install", json={"target": "codex"})
    assert agents_md.read_text(encoding="utf-8").count("<!-- cockpit-capture:start -->") == 1


def test_install_rejects_unknown_target(client: TestClient):
    response = client.post("/api/skills/install", json={"target": "vim"})
    assert response.status_code == 400