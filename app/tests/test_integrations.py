"""v0.5a.1 接入中心 API 测试 (2026-08-02 立; D1 修复 2026-11-29 扩展).

覆盖:
  1. GET /api/integrations/supported — 列出 agent + 各自配置路径
  2. GET /api/integrations/status — 列出已接入 / 未接入
  3. POST /api/integrations/install — 写 cockpit 段, 保留其他 server
  4. POST /api/integrations/install — 幂等 (重装返回 was_already_installed)
  5. POST /api/integrations/install — 拒绝 command 类型 (WorkBuddy 应走对话命令)
  6. POST /api/integrations/install — 未知 agent_id 返 404
  7. POST /api/integrations/uninstall — 删 cockpit 段, 保留其他 server
  8. POST /api/integrations/uninstall — config 不存在时 graceful
  9. POST /api/integrations/uninstall — cockpit 不在时 graceful
 10. install + uninstall 端到端 (status 联动)

D1 新增 (2026-11-29):
 11. claude_code 真实配置路径必须是 ~/.claude.json (不是不存在的 ~/.claude/mcp.json)
 12. 合并已有 ~/.claude.json 时保留顶层 key (projects / mcpServers 里其它 server)
 13. Codex TOML: 写 [mcp_servers.cockpit], 保留用户已有 model / [projects.*] / 其它 server
 14. Codex TOML: 重复安装幂等 + 已有 cockpit 段被原地替换 (不重复追加)
 15. Codex TOML: uninstall 只删 cockpit 段
 16. command 用 sys.executable 绝对路径 (裸 python 在公司电脑上缺依赖)
 17. POST /check: 降级路径 (解释器不可用) 返结构化结果, 不 500
 18. POST /check: 未安装 / 已注册 / 工具列表 / detail
 19. POST /check: TOML (Codex) 已注册识别 + monkeypatch 掉真 server 启动

设计: 用 monkeypatch 替换 AGENTS 列表 + 路径, 让测试走临时目录, 不污染用户 home.
/check 的慢路径 (真起 stdio) 用 monkeypatch 替身; 只有"解释器不存在"用真的
subprocess 快速失败来测降级 (秒级, 不起 server)。
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api import integrations
from app.main import app


@pytest.fixture
def client(temp_db) -> TestClient:
    return TestClient(app)


@pytest.fixture
def fake_agents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """把 AGENTS 替换成走 tmp_path 的 3 个测试 agent.

    包含:
      - json_user:    全局级 JSON config (模拟 Claude Code)
      - json_project: 项目级 JSON config (模拟 Trae)
      - command:      command 类型 (模拟 WorkBuddy)
    """
    test_agents: list[dict[str, Any]] = [
        {
            "id": "fake_json_user",
            "name": "Fake JSON User",
            "type": "json",
            "scope": "user",
            "config_paths": {
                "Darwin": str(tmp_path / "json_user.json"),
                "Linux": str(tmp_path / "json_user.json"),
                "Windows": str(tmp_path / "json_user.json"),
            },
            "note": "测试用 json user",
            "docs_url": None,
            "post_install": "重启测试 client",
        },
        {
            "id": "fake_json_project",
            "name": "Fake JSON Project",
            "type": "json",
            "scope": "project",
            "config_paths": {
                "Darwin": str(tmp_path / "json_project.json"),
                "Linux": str(tmp_path / "json_project.json"),
                "Windows": str(tmp_path / "json_project.json"),
            },
            "note": "测试用 json project",
            "docs_url": None,
            "post_install": "重启测试 client",
        },
        {
            "id": "fake_command",
            "name": "Fake Command",
            "type": "command",
            "install_command": "fake command install",
            "manual_command": "在 Fake 对话框输入: fake command install",
            "note": "测试用 command",
            "docs_url": None,
            "post_install": "在 Fake 对话框说 '列 cockpit 项目' 测试",
        },
    ]
    monkeypatch.setattr(integrations, "AGENTS", test_agents)
    return test_agents, tmp_path


# =====================================================================
# 1. supported
# =====================================================================

def test_supported_returns_all_agents(client: TestClient, fake_agents):
    """GET /supported → 返 3 个 agent (我们注入的 3 个) + current_os + cockpit_path."""
    res = client.get("/api/integrations/supported")
    assert res.status_code == 200
    body = res.json()
    assert "cockpit_path" in body
    assert body["current_os"] in ("Darwin", "Linux", "Windows")
    assert len(body["agents"]) == 3

    ids = {a["id"] for a in body["agents"]}
    assert ids == {"fake_json_user", "fake_json_project", "fake_command"}


def test_supported_json_agent_has_config_paths(client: TestClient, fake_agents):
    """json 类型 agent 应该有 current_os_path 字段 (展开后) + config_paths."""
    res = client.get("/api/integrations/supported")
    body = res.json()
    json_user = next(a for a in body["agents"] if a["id"] == "fake_json_user")
    assert json_user["type"] == "json"
    assert json_user["current_os_path"].endswith("json_user.json")
    assert "Darwin" in json_user["config_paths"]


def test_supported_command_agent_has_install_command(client: TestClient, fake_agents):
    """command 类型 agent 应有 install_command 字段, 没有 current_os_path."""
    res = client.get("/api/integrations/supported")
    body = res.json()
    cmd = next(a for a in body["agents"] if a["id"] == "fake_command")
    assert cmd["type"] == "command"
    assert cmd["install_command"] == "fake command install"
    assert cmd.get("current_os_path") is None


def test_supported_not_installed_initially(client: TestClient, fake_agents, tmp_path):
    """全新环境 → 没有任何 agent 接入 (config 文件不存在)."""
    res = client.get("/api/integrations/supported")
    body = res.json()
    for a in body["agents"]:
        assert a["is_installed"] is False, f"{a['id']} 应该是未接入"


# =====================================================================
# 2. status
# =====================================================================

def test_status_empty_initially(client: TestClient, fake_agents):
    """status 在全新环境应该 installed_count=0."""
    res = client.get("/api/integrations/status")
    assert res.status_code == 200
    body = res.json()
    assert body["installed_count"] == 0
    assert body["total_count"] == 3
    assert len(body["installed"]) == 0
    assert len(body["not_installed"]) == 3


# =====================================================================
# 3. install — 写文件 + 保留其他 server
# =====================================================================

def test_install_creates_config_file_with_cockpit_segment(
    client: TestClient, fake_agents, tmp_path
):
    """安装 → config 文件被创建, 包含 mcpServers.cockpit 段, command/args/cwd 正确."""
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user", "cockpit_path": "/test/cockpit"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["success"] is True
    assert body["was_already_installed"] is False

    config_path = Path(body["config_path"])
    assert config_path.exists()
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    assert "mcpServers" in cfg
    assert "cockpit" in cfg["mcpServers"]
    segment = cfg["mcpServers"]["cockpit"]
    # D1 修复: 必须写绝对解释器路径, 不能是裸 "python"
    # (公司电脑上 python 很可能没 mcp/sqlalchemy, server 直接起不来)
    assert segment["command"] == sys.executable
    assert os.path.isabs(segment["command"])
    assert segment["args"] == ["-m", "app.mcp_server"]
    assert segment["cwd"] == "/test/cockpit"


def test_install_preserves_other_servers(
    client: TestClient, fake_agents, tmp_path
):
    """安装 cockpit → 已有的其他 MCP server 全部保留, 不覆盖."""
    config_path = tmp_path / "json_user.json"
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "other_server": {
                        "command": "node",
                        "args": ["server.js"],
                    },
                    "another": {"command": "ruby", "args": ["x.rb"]},
                }
            }
        ),
        encoding="utf-8",
    )
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    assert "cockpit" in cfg["mcpServers"]
    assert cfg["mcpServers"]["other_server"] == {
        "command": "node",
        "args": ["server.js"],
    }
    assert cfg["mcpServers"]["another"] == {"command": "ruby", "args": ["x.rb"]}


def test_install_uses_default_cockpit_path_when_omitted(
    client: TestClient, fake_agents, tmp_path
):
    """不传 cockpit_path → 走 _detect_cockpit_path() 默认值 (cwd)."""
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    cfg = json.loads((tmp_path / "json_user.json").read_text(encoding="utf-8"))
    cwd_in_segment = cfg["mcpServers"]["cockpit"]["cwd"]
    # 默认应该是 os.getcwd(), 不应该是 None / 空
    assert cwd_in_segment
    assert len(cwd_in_segment) > 0


# =====================================================================
# 4. install — 幂等 + 拒绝 command + 404
# =====================================================================

def test_install_is_idempotent(client: TestClient, fake_agents, tmp_path):
    """重装同一 agent → was_already_installed=True, 文件内容不变 (不重复 segment)."""
    client.post("/api/integrations/install", json={"agent_id": "fake_json_user"})
    res2 = client.post("/api/integrations/install", json={"agent_id": "fake_json_user"})
    assert res2.status_code == 200
    assert res2.json()["was_already_installed"] is True
    cfg = json.loads((tmp_path / "json_user.json").read_text(encoding="utf-8"))
    assert len(cfg["mcpServers"]) == 1
    assert "cockpit" in cfg["mcpServers"]


def test_install_rejects_command_type(client: TestClient, fake_agents):
    """WorkBuddy 这种 command 类型应该 400, 引导用户用 install_command."""
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_command"},
    )
    assert res.status_code == 400
    assert "install_command" in res.text or "JSON" in res.text


def test_install_unknown_agent_returns_404(client: TestClient, fake_agents):
    """未知 agent_id → 404."""
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "not_an_agent"},
    )
    assert res.status_code == 404


# =====================================================================
# 5. uninstall
# =====================================================================

def test_uninstall_removes_cockpit_segment_preserves_others(
    client: TestClient, fake_agents, tmp_path
):
    """卸载 → cockpit 段被删, 其他 server 保留."""
    # 先建一个含 cockpit + other_server 的 config
    config_path = tmp_path / "json_user.json"
    config_path.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "cockpit": {
                        "command": "python",
                        "args": ["-m", "app.mcp_server"],
                        "cwd": "/x",
                    },
                    "other": {"command": "node", "args": ["y.js"]},
                }
            }
        ),
        encoding="utf-8",
    )
    res = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["success"] is True
    assert body["removed"] is True
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    assert "cockpit" not in cfg["mcpServers"]
    assert cfg["mcpServers"]["other"] == {"command": "node", "args": ["y.js"]}


def test_uninstall_cleans_empty_mcpservers_key(
    client: TestClient, fake_agents, tmp_path
):
    """卸载后 mcpServers 为空 → 整段删掉 (不留空对象)."""
    config_path = tmp_path / "json_user.json"
    config_path.write_text(
        json.dumps(
            {"mcpServers": {"cockpit": {"command": "python", "args": ["-m", "app.mcp_server"], "cwd": "/x"}}}
        ),
        encoding="utf-8",
    )
    res = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    assert "mcpServers" not in cfg
    assert cfg == {}  # 应该清空 (除了 mcpServers 没其他字段)


def test_uninstall_config_not_exists_is_graceful(
    client: TestClient, fake_agents, tmp_path
):
    """config 文件不存在 → 返 success=True, removed=False, 不报错."""
    res = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["success"] is True
    assert body["removed"] is False


def test_uninstall_cockpit_not_in_config_is_graceful(
    client: TestClient, fake_agents, tmp_path
):
    """config 存在但 cockpit 不在里面 → graceful skip."""
    config_path = tmp_path / "json_user.json"
    config_path.write_text(
        json.dumps({"mcpServers": {"other": {"command": "x", "args": []}}}),
        encoding="utf-8",
    )
    res = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_json_user"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["success"] is True
    assert body["removed"] is False


def test_uninstall_rejects_command_type(client: TestClient, fake_agents):
    """command 类型不通过 uninstall 走 (它本来就没装)."""
    res = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_command"},
    )
    assert res.status_code == 400


# =====================================================================
# 6. 端到端: install → status 变化 → uninstall → status 回到 0
# =====================================================================

def test_install_status_uninstall_e2e(
    client: TestClient, fake_agents, tmp_path
):
    """完整链路: 安装后 status 反映, 卸载后回到 0."""
    # 1. 初始 — 未接入
    s0 = client.get("/api/integrations/status").json()
    assert s0["installed_count"] == 0

    # 2. 安装
    r_install = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user"},
    )
    assert r_install.status_code == 200

    # 3. status 应该反映
    s1 = client.get("/api/integrations/status").json()
    assert s1["installed_count"] == 1
    installed_ids = {a["id"] for a in s1["installed"]}
    assert "fake_json_user" in installed_ids

    # 4. supported.is_installed 也应该 True
    sup = client.get("/api/integrations/supported").json()
    user_agent = next(a for a in sup["agents"] if a["id"] == "fake_json_user")
    assert user_agent["is_installed"] is True

    # 5. 卸载
    r_uninstall = client.post(
        "/api/integrations/uninstall",
        json={"agent_id": "fake_json_user"},
    )
    assert r_uninstall.status_code == 200

    # 6. status 回到 0
    s2 = client.get("/api/integrations/status").json()
    assert s2["installed_count"] == 0


# =====================================================================
# D1 (2026-11-29): Claude Code 真实路径 = ~/.claude.json
#
# 背景: 旧版写 ~/.claude/mcp.json, 该文件不存在 → "一键接入 Claude Code"
# 从未生效 (0/6 接入)。真实用户级配置是 ~/.claude.json 顶层 mcpServers。
# =====================================================================

def test_claude_code_uses_real_dot_claude_json_path():
    """真实 AGENTS 里 claude_code 三个平台路径都必须是 <home>/.claude.json."""
    claude = next(a for a in integrations.AGENTS if a["id"] == "claude_code")
    assert claude["type"] == "json"
    for os_name in ("Darwin", "Linux", "Windows"):
        template = claude["config_paths"][os_name]
        assert template.replace("\\", "/").endswith(".claude.json"), (
            f"{os_name} 路径 {template!r} 不是 Claude Code 真实配置 (~/.claude.json)"
        )
        assert ".claude/mcp.json" not in template.replace("\\", "/")


def test_claude_code_install_preserves_existing_dot_claude_json(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """往已有 ~/.claude.json 里写 cockpit 段: 顶层 key 和其它 server 全保留."""
    # 用 tmp_path 模拟 ~/.claude.json, 内容仿真实文件 (radar / pencil / projects)
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    config_path = fake_home / ".claude.json"
    original = {
        "numStartups": 42,
        "projects": {"/Users/x/cockpit": {"allowedTools": []}},
        "mcpServers": {
            "radar": {"type": "stdio", "command": "radar-mcp", "args": []},
            "pencil": {"command": "/opt/pencil", "args": ["--mcp"]},
        },
    }
    config_path.write_text(json.dumps(original, ensure_ascii=False, indent=2), encoding="utf-8")

    monkeypatch.setenv("HOME", str(fake_home))
    real_agents = integrations.AGENTS
    # 把 claude_code 路径指向 tmp 的假 home (真实路径模板保留断言见上一个测试)
    patched_agents = [
        {
            **a,
            "config_paths": {
                "Darwin": str(config_path),
                "Linux": str(config_path),
                "Windows": str(config_path),
            },
        }
        if a["id"] == "claude_code"
        else a
        for a in real_agents
    ]
    monkeypatch.setattr(integrations, "AGENTS", patched_agents)

    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "claude_code", "cockpit_path": "/Users/x/cockpit"},
    )
    assert res.status_code == 200, res.text

    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    # 顶层其它 key 一字不动
    assert cfg["numStartups"] == 42
    assert cfg["projects"] == original["projects"]
    # 已有 server 保留
    assert cfg["mcpServers"]["radar"] == original["mcpServers"]["radar"]
    assert cfg["mcpServers"]["pencil"] == original["mcpServers"]["pencil"]
    # cockpit 段写入且 command 是绝对解释器
    cockpit = cfg["mcpServers"]["cockpit"]
    assert cockpit["command"] == sys.executable
    assert cockpit["args"] == ["-m", "app.mcp_server"]
    assert cockpit["cwd"] == "/Users/x/cockpit"


def test_install_twice_onto_existing_config_keeps_other_keys(
    client: TestClient, fake_agents, tmp_path: Path
):
    """已存在含其它顶层 key 的 config → 装两次也只是加 cockpit, 不丢 key."""
    config_path = tmp_path / "json_user.json"
    config_path.write_text(
        json.dumps({"theme": "dark", "mcpServers": {"x": {"command": "y"}}}),
        encoding="utf-8",
    )
    for _ in range(2):
        res = client.post(
            "/api/integrations/install",
            json={"agent_id": "fake_json_user", "cockpit_path": "/c"},
        )
        assert res.status_code == 200
    cfg = json.loads(config_path.read_text(encoding="utf-8"))
    assert cfg["theme"] == "dark"
    assert cfg["mcpServers"]["x"] == {"command": "y"}
    assert "cockpit" in cfg["mcpServers"]


# =====================================================================
# D1: Codex TOML 写入 (~/.codex/config.toml)
#
# 原则: 文本级合并, 只替换/追加 [mcp_servers.cockpit] 段。用户已有的
# model / notify / [projects.*] / 其它 [mcp_servers.*] 一个字节都不能动。
# =====================================================================

@pytest.fixture
def fake_toml_agents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """注入一个 toml 类型 agent (模拟 Codex), config 走 tmp_path."""
    config_path = tmp_path / "codex" / "config.toml"
    agents: list[dict[str, Any]] = [
        {
            "id": "fake_toml",
            "name": "Fake TOML",
            "type": "toml",
            "scope": "user",
            "config_paths": {
                "Darwin": str(config_path),
                "Linux": str(config_path),
                "Windows": str(config_path),
            },
            "note": "测试用 toml (模拟 Codex)",
            "docs_url": None,
            "post_install": "重启 Codex 后生效",
        },
        {
            "id": "fake_command",
            "name": "Fake Command",
            "type": "command",
            "install_command": "fake command install",
            "manual_command": "在 Fake 对话框输入: fake command install",
            "note": "测试用 command",
            "docs_url": None,
            "post_install": "在 Fake 对话框说 '列 cockpit 项目' 测试",
        },
    ]
    monkeypatch.setattr(integrations, "AGENTS", agents)
    return agents, config_path


# 用户已有的 Codex config (内容仿真实 ~/.codex/config.toml: model / projects /
# 其它 mcp_servers, 还有注释 —— 文本级合并必须全保住)
_CODEX_EXISTING = """\
# Codex user config
model = "gpt-6.2-sol"
disable_response_storage = true
notify = [ "/opt/notify", "turn-ended" ]

[projects."/Users/x/cockpit"]
trust_level = "trusted"

[mcp_servers.pencil]
command = "/opt/pencil"
args = [ "--mcp" ]
enabled = true
"""


def test_codex_toml_install_preserves_user_content(
    client: TestClient, fake_toml_agents
):
    """TOML 安装后: 用户原有 model / notify / [projects.*] / 其它 server 原样保留."""
    _, config_path = fake_toml_agents
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(_CODEX_EXISTING, encoding="utf-8")

    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["success"] is True
    assert body["was_already_installed"] is False
    assert body["post_install"] == "重启 Codex 后生效"

    text = config_path.read_text(encoding="utf-8")
    import tomllib

    cfg = tomllib.loads(text)  # 整份文件必须是合法 TOML
    assert cfg["model"] == "gpt-6.2-sol"
    assert cfg["notify"] == ["/opt/notify", "turn-ended"]
    assert cfg["projects"]["/Users/x/cockpit"]["trust_level"] == "trusted"
    assert cfg["mcp_servers"]["pencil"] == {
        "command": "/opt/pencil",
        "args": ["--mcp"],
        "enabled": True,
    }
    cockpit = cfg["mcp_servers"]["cockpit"]
    assert cockpit["command"] == sys.executable
    assert os.path.isabs(cockpit["command"])
    assert cockpit["args"] == ["-m", "app.mcp_server"]
    assert cockpit["cwd"] == "/Users/x/cockpit"
    # 注释也不能丢 (重新序列化会丢注释, 文本合并不会)
    assert "# Codex user config" in text
    assert "[mcp_servers.pencil]" in text


def test_codex_toml_install_is_idempotent(
    client: TestClient, fake_toml_agents
):
    """重复安装: 只追加一次 cockpit 段, 第二次后整份文本完全一致."""
    _, config_path = fake_toml_agents
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(_CODEX_EXISTING, encoding="utf-8")

    first = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )
    assert first.status_code == 200
    text_after_first = config_path.read_text(encoding="utf-8")

    second = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )
    assert second.status_code == 200
    assert second.json()["was_already_installed"] is True
    text_after_second = config_path.read_text(encoding="utf-8")

    assert text_after_second == text_after_first
    assert text_after_second.count("[mcp_servers.cockpit]") == 1


def test_codex_toml_install_replaces_existing_cockpit_section_in_place(
    client: TestClient, fake_toml_agents
):
    """已有旧 cockpit 段 (丢在中间) → 原地替换, 前后其它段位置/内容不变."""
    _, config_path = fake_toml_agents
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(
        'model = "x"\n\n'
        "[mcp_servers.cockpit]\n"
        'command = "python"\n'
        'args = ["-m", "app.mcp_server"]\n'
        'cwd = "/old/path"\n\n'
        "[mcp_servers.other]\n"
        'command = "node"\n',
        encoding="utf-8",
    )
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/new/cockpit"},
    )
    assert res.status_code == 200
    text = config_path.read_text(encoding="utf-8")
    import tomllib

    cfg = tomllib.loads(text)
    # 旧的裸 python 被替换成绝对解释器
    assert cfg["mcp_servers"]["cockpit"]["command"] == sys.executable
    assert cfg["mcp_servers"]["cockpit"]["cwd"] == "/new/cockpit"
    # 其它段原样
    assert cfg["model"] == "x"
    assert cfg["mcp_servers"]["other"] == {"command": "node"}
    # 位置: 仍在 model 之后、other 之前
    assert text.index("[mcp_servers.cockpit]") < text.index("[mcp_servers.other]")
    assert text.count("[mcp_servers.cockpit]") == 1


def test_codex_toml_install_creates_file_when_missing(
    client: TestClient, fake_toml_agents
):
    """config.toml 不存在 → 自动创建父目录 + 写 cockpit 段."""
    _, config_path = fake_toml_agents
    assert not config_path.exists()
    res = client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/c"},
    )
    assert res.status_code == 200
    assert config_path.exists()
    import tomllib

    cfg = tomllib.loads(config_path.read_text(encoding="utf-8"))
    assert cfg["mcp_servers"]["cockpit"]["cwd"] == "/c"


def test_codex_toml_uninstall_only_removes_cockpit(
    client: TestClient, fake_toml_agents
):
    """TOML 卸载: 只删 cockpit 段, 用户其它内容保留."""
    _, config_path = fake_toml_agents
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(_CODEX_EXISTING, encoding="utf-8")
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )

    res = client.post("/api/integrations/uninstall", json={"agent_id": "fake_toml"})
    assert res.status_code == 200
    assert res.json()["removed"] is True

    text = config_path.read_text(encoding="utf-8")
    import tomllib

    cfg = tomllib.loads(text)
    assert "cockpit" not in cfg["mcp_servers"]
    assert cfg["mcp_servers"]["pencil"]["command"] == "/opt/pencil"
    assert cfg["model"] == "gpt-6.2-sol"
    assert "[mcp_servers.cockpit]" not in text

    # 再卸一次 graceful
    again = client.post("/api/integrations/uninstall", json={"agent_id": "fake_toml"})
    assert again.status_code == 200
    assert again.json()["removed"] is False


def test_codex_toml_supported_and_status_installed(
    client: TestClient, fake_toml_agents, monkeypatch: pytest.MonkeyPatch
):
    """/supported 与 /status 要正确识别 toml 类型已接入状态 (与 json 一样)."""
    _, config_path = fake_toml_agents
    monkeypatch.setattr(integrations, "_detect_cockpit_path", lambda: "/Users/x/cockpit")
    supported0 = client.get("/api/integrations/supported").json()
    toml_item = next(a for a in supported0["agents"] if a["id"] == "fake_toml")
    assert toml_item["type"] == "toml"
    assert toml_item["current_os_path"] == str(config_path)
    assert toml_item["is_installed"] is False

    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )
    supported1 = client.get("/api/integrations/supported").json()
    toml_item1 = next(a for a in supported1["agents"] if a["id"] == "fake_toml")
    assert toml_item1["is_installed"] is True

    status = client.get("/api/integrations/status").json()
    assert "fake_toml" in {a["id"] for a in status["installed"]}
    item = next(a for a in status["installed"] if a["id"] == "fake_toml")
    assert item["config_path"] == str(config_path)


def test_codex_real_agent_entry_shape():
    """真实 AGENTS 里 codex 条目: toml 类型 + ~/.codex/config.toml 三平台路径."""
    codex = next(a for a in integrations.AGENTS if a["id"] == "codex")
    assert codex["type"] == "toml"
    for os_name in ("Darwin", "Linux", "Windows"):
        template = codex["config_paths"][os_name]
        assert template.replace("\\", "/").endswith(".codex/config.toml")
    assert "重启 Codex 后生效" in codex["post_install"]


def test_build_cockpit_mcp_config_uses_absolute_interpreter():
    """推荐配置的 command 必须是 sys.executable 绝对路径 + 当前 cockpit 目录."""
    segment = integrations._build_cockpit_mcp_config("/some/cockpit")
    assert segment["command"] == sys.executable
    assert os.path.isabs(segment["command"])
    assert segment["args"] == ["-m", "app.mcp_server"]
    assert segment["cwd"] == "/some/cockpit"


# =====================================================================
# D1: POST /api/integrations/check —— 真自检
#
# 慢路径 (真起 stdio server) 一律 monkeypatch, 测试里不起真 server;
# 只有"解释器不存在"用真 subprocess 快速失败验证降级不抛 500。
# =====================================================================

def test_check_returns_structured_result_when_registered_and_healthy(
    client: TestClient, fake_agents, monkeypatch: pytest.MonkeyPatch
):
    """已安装 + 解释器 OK + 握手 OK → 各字段 true / tools 有名字 / detail 正常."""
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user", "cockpit_path": "/test/cockpit"},
    )
    monkeypatch.setattr(
        integrations,
        "_check_interpreter",
        lambda interpreter, cwd: (True, "import mcp, app.core.storage 成功"),
    )
    monkeypatch.setattr(
        integrations,
        "_mcp_stdio_handshake",
        lambda interpreter, args, cwd: (
            True,
            ["list_projects", "list_tasks", "add_task"],
            "stdio 握手成功, 3 个工具可用",
        ),
    )

    res = client.post("/api/integrations/check", json={"agent_id": "fake_json_user"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["agent_id"] == "fake_json_user"
    assert body["config_exists"] is True
    assert body["registered"] is True
    assert body["interpreter"] == sys.executable
    assert body["interpreter_ok"] is True
    assert body["server_ok"] is True
    assert body["tools"] == ["list_projects", "list_tasks", "add_task"]
    assert "3 个工具" in body["detail"]
    assert "接入可用" in body["detail"]


def test_check_not_installed_reports_registered_false(
    client: TestClient, fake_agents, monkeypatch: pytest.MonkeyPatch
):
    """配置不存在 → config_exists/registered false, 但握手仍会执行 (预检), 不报错."""
    monkeypatch.setattr(
        integrations, "_check_interpreter", lambda interpreter, cwd: (True, "ok")
    )
    monkeypatch.setattr(
        integrations,
        "_mcp_stdio_handshake",
        lambda interpreter, args, cwd: (True, ["list_projects"], "ok"),
    )
    res = client.post("/api/integrations/check", json={"agent_id": "fake_json_user"})
    assert res.status_code == 200
    body = res.json()
    assert body["config_path"].endswith("json_user.json")
    assert body["config_exists"] is False
    assert body["registered"] is False
    assert body["server_ok"] is True
    assert "先点「一键安装」" in body["detail"]
    assert "还没注册" in body["detail"]


def test_check_degrades_when_interpreter_unusable(
    client: TestClient, fake_agents, monkeypatch: pytest.MonkeyPatch
):
    """解释器不可用 (import 检查 fail) → interpreter_ok=false, 跳过握手, 仍 200."""
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user", "cockpit_path": "/test/cockpit"},
    )
    monkeypatch.setattr(
        integrations,
        "_check_interpreter",
        lambda interpreter, cwd: (False, "解释器缺少依赖或 import 失败: No module named 'mcp'"),
    )
    # 握手不应该被调用 (解释器都不行, 起了也白起)
    def _boom(*args, **kwargs):  # pragma: no cover - 只断言没被调用
        raise AssertionError("interpreter_ok=false 时不应启动 stdio 握手")

    monkeypatch.setattr(integrations, "_mcp_stdio_handshake", _boom)

    res = client.post("/api/integrations/check", json={"agent_id": "fake_json_user"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["interpreter_ok"] is False
    assert body["server_ok"] is False
    assert body["tools"] == []
    assert "No module named 'mcp'" in body["detail"]
    assert "跳过 stdio 握手" in body["detail"]


def test_check_degrades_for_missing_interpreter_without_500(
    client: TestClient, fake_agents, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """配置里写了一个不存在的解释器 → 真 subprocess 快速失败, 结构化返回不 500.

    这是"公司电脑裸 python 起不来"的回归护栏: 旧代码只有静态 is_installed,
    这种情况会显示已接入。自检必须把它标出来。
    """
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user", "cockpit_path": str(tmp_path)},
    )
    cfg_path = integrations._config_path_for(
        next(a for a in integrations.AGENTS if a["id"] == "fake_json_user")
    )
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg["mcpServers"]["cockpit"]["command"] = "/definitely/not/a/python-binary-xyz"
    cfg_path.write_text(json.dumps(cfg), encoding="utf-8")

    res = client.post("/api/integrations/check", json={"agent_id": "fake_json_user"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["registered"] is True
    assert body["interpreter"] == "/definitely/not/a/python-binary-xyz"
    assert body["interpreter_ok"] is False
    assert body["server_ok"] is False
    assert "找不到解释器" in body["detail"]


def test_check_handshake_failure_is_structured(
    client: TestClient, fake_agents, monkeypatch: pytest.MonkeyPatch
):
    """握手失败 (server 起不来) → server_ok=false + detail 带原因, 仍 200."""
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_json_user", "cockpit_path": "/test/cockpit"},
    )
    monkeypatch.setattr(
        integrations, "_check_interpreter", lambda interpreter, cwd: (True, "ok")
    )
    monkeypatch.setattr(
        integrations,
        "_mcp_stdio_handshake",
        lambda interpreter, args, cwd: (
            False,
            [],
            "stdio 握手超时: 未收到 initialize 响应 (server stderr: ModuleNotFoundError)",
        ),
    )
    res = client.post("/api/integrations/check", json={"agent_id": "fake_json_user"})
    assert res.status_code == 200
    body = res.json()
    assert body["server_ok"] is False
    assert body["tools"] == []
    assert "未收到 initialize" in body["detail"]


def test_check_toml_agent_registered_after_install(
    client: TestClient, fake_toml_agents, monkeypatch: pytest.MonkeyPatch
):
    """Codex (toml) 安装后 /check 应识别 registered=true, 且读的是 toml 里的 command."""
    _, config_path = fake_toml_agents
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(_CODEX_EXISTING, encoding="utf-8")
    client.post(
        "/api/integrations/install",
        json={"agent_id": "fake_toml", "cockpit_path": "/Users/x/cockpit"},
    )

    seen: dict[str, Any] = {}

    def _fake_check_interpreter(interpreter: str, cwd: str) -> tuple[bool, str]:
        seen["interpreter"] = interpreter
        seen["cwd"] = cwd
        return True, "ok"

    monkeypatch.setattr(integrations, "_check_interpreter", _fake_check_interpreter)
    monkeypatch.setattr(
        integrations,
        "_mcp_stdio_handshake",
        lambda interpreter, args, cwd: (True, ["list_projects"], "ok"),
    )

    res = client.post("/api/integrations/check", json={"agent_id": "fake_toml"})
    assert res.status_code == 200
    body = res.json()
    assert body["config_path"] == str(config_path)
    assert body["config_exists"] is True
    assert body["registered"] is True
    assert body["server_ok"] is True
    assert body["tools"] == ["list_projects"]
    # /check 验的是配置里实际写的解释器和 cwd, 不是代码里"本来想写"的
    assert seen["interpreter"] == sys.executable
    assert seen["cwd"] == "/Users/x/cockpit"


def test_check_command_agent_has_null_config_path(
    client: TestClient, fake_agents, monkeypatch: pytest.MonkeyPatch
):
    """command 类型 (WorkBuddy) 不写配置: config_path=null, 但仍跑握手预检."""
    monkeypatch.setattr(
        integrations, "_check_interpreter", lambda interpreter, cwd: (True, "ok")
    )
    monkeypatch.setattr(
        integrations,
        "_mcp_stdio_handshake",
        lambda interpreter, args, cwd: (True, ["list_projects"], "ok"),
    )
    res = client.post("/api/integrations/check", json={"agent_id": "fake_command"})
    assert res.status_code == 200
    body = res.json()
    assert body["config_path"] is None
    assert body["config_exists"] is False
    assert body["registered"] is False
    assert body["server_ok"] is True
    assert body["tools"] == ["list_projects"]


def test_check_unknown_agent_returns_404(client: TestClient, fake_agents):
    """未知 agent_id 仍走 404 (与其它端点一致, 不是 500)."""
    res = client.post("/api/integrations/check", json={"agent_id": "nope"})
    assert res.status_code == 404
