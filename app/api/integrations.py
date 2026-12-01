"""Cockpit 接入中心 API (v0.5a.1 立, 2026-08-02; D1 修复 2026-11-29).

让用户**一键**把 cockpit MCP server 注册到 Claude Code / Codex / Cursor / Trae / Cline /
Continue / WorkBuddy 等 agent / IDE. 不用手改 JSON / TOML 找路径.

D1 修复背景 (2026-11-29):
  - **写错路径导致 0/6 接入**: 旧版 claude_code 写 `~/.claude/mcp.json`, 但 Claude Code
    真实的用户级 MCP 配置是 `~/.claude.json` (顶层 `mcpServers`)。该文件根本不存在,
    所以"一键接入 Claude Code"从未生效 (本机 `~/.claude.json` 里已有 radar/pencil,
    旧代码却往一个不存在的路径写)。
  - **缺 Codex**: 本机 `~/.codex/config.toml` 存在, 是 TOML, 需要 `[mcp_servers.cockpit]` 表。
    TOML 必须**文本级合并** (只替换/追加这一段), 不能重新序列化整份文件 —— 否则用户的
    `[projects.*]` / `model` 等会被弄丢或格式被打乱。
  - **裸 "python" 起不来**: 公司电脑上 `python` 往往没有 mcp/sqlalchemy 依赖。改用
    `sys.executable` 绝对路径, 保证 agent 拉起的就是当前这份 venv 解释器。
  - **没有可用性验证**: 新增 POST /check, 真起一次 stdio 握手, 确认工具真暴露了。

设计:
  - 5 个端点: supported / install / uninstall / status / check
  - 不破坏现有 config (读 + 改 mcpServers.cockpit 段 / [mcp_servers.cockpit] 表, 其他内容保留)
  - 跨平台路径 (darwin/linux/win32)
  - WorkBuddy 不写 config, 返对话命令让用户复制
"""
import json
import logging
import os
import platform
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

try:  # Python 3.11+ 才有 tomllib (只读); 写入走下面的最小文本实现, 不引新依赖
    import tomllib
except ImportError:  # pragma: no cover - requires-python >= 3.11
    tomllib = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/integrations", tags=["integrations"])


# ============================================================================
# Agent metadata: 每个 agent 的 config 路径 / 配置方式
# ============================================================================

def _expand(path_template: str) -> str:
    """展开 ~ / 环境变量 (用于 config path)."""
    return os.path.expanduser(os.path.expandvars(path_template))


def _detect_cockpit_path() -> str:
    """cockpit 安装路径: 环境变量 → cwd 兜底."""
    return os.environ.get("COCKPIT_INSTALL_PATH") or os.getcwd()


def _atomic_write_text(path: Path, text: str) -> None:
    """原子写文本: 临时文件 + rename, 防半写状态 (config 被 agent 读到一半)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=path.parent, prefix=".cockpit-mcp-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def _build_cockpit_mcp_config(cockpit_path: str | None = None) -> dict[str, Any]:
    """生成 cockpit MCP server 段 (写入各 agent mcpServers.cockpit / [mcp_servers.cockpit]).

    ⚠️ 命令必须用 `sys.executable` 的**绝对路径** (D1 修复):
    旧版写裸 "python" —— 公司电脑上 PATH 里的 python 很可能没装 mcp/sqlalchemy,
    agent 一拉起就 ModuleNotFoundError, 用户只会看到"接入了但用不了"。
    用当前正在跑 cockpit 的这个解释器, 才能保证 mcp + app.core.storage 一定可 import。
    """
    path = cockpit_path or _detect_cockpit_path()
    return {
        "command": sys.executable or "python",
        "args": ["-m", "app.mcp_server"],
        "cwd": path,
    }


# ============================================================================
# TOML 最小读写实现 (给 Codex 用; 不引 tomli_w 之类的新依赖)
#
# 为什么必须"文本级合并": Codex 的 ~/.codex/config.toml 里有用户自己的
# [projects.*] trust_level、model、notify 等内容。重新 json→toml 序列化会丢注释、
# 改格式、甚至丢内容。这里只定位/替换 [mcp_servers.cockpit] 这一个表段,
# 其余字节原样保留。
# ============================================================================

# 匹配 [mcp_servers.cockpit] / [mcp_servers."cockpit"] / [mcp_servers.'cockpit'] (允许行尾注释)
_TOML_COCKPIT_HEADER_RE = re.compile(
    r"""^\s*\[\s*mcp_servers\s*\.\s*(?:cockpit|"cockpit"|'cockpit')\s*\]\s*(?:#.*)?$"""
)
# 任意表头 ([[...]] 数组表也算) —— 用来判断 cockpit 段的结束位置
_TOML_ANY_HEADER_RE = re.compile(r"^\s*\[\[?.+\]\]?\s*(?:#.*)?$")


def _toml_quote(value: str) -> str:
    """把字符串序列化成 TOML 基础字符串 (路径里可能有空格/反斜杠)."""
    escaped = (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


def _toml_build_cockpit_section(command: str, args: list[str], cwd: str) -> str:
    """生成 cockpit 段文本 (结尾带换行)."""
    args_toml = "[" + ", ".join(_toml_quote(a) for a in args) + "]"
    return (
        "[mcp_servers.cockpit]\n"
        f"command = {_toml_quote(command)}\n"
        f"args = {args_toml}\n"
        f"cwd = {_toml_quote(cwd)}\n"
    )


def _toml_extract_cockpit_section(text: str) -> str | None:
    """从整份 TOML 文本里截出 [mcp_servers.cockpit] 这一段 (含表头, 到下一个表头前)."""
    lines = text.splitlines(keepends=True)
    start: int | None = None
    for i, line in enumerate(lines):
        if _TOML_COCKPIT_HEADER_RE.match(line):
            start = i
            break
    if start is None:
        return None
    end = start + 1
    while end < len(lines) and not _TOML_ANY_HEADER_RE.match(lines[end]):
        end += 1
    return "".join(lines[start:end])


def _toml_replace_or_append_section(text: str, section: str) -> str:
    """替换已存在的 cockpit 段; 不存在则追加到文件末尾. 其余内容一字不动."""
    lines = text.splitlines(keepends=True)
    start: int | None = None
    for i, line in enumerate(lines):
        if _TOML_COCKPIT_HEADER_RE.match(line):
            start = i
            break

    if start is None:
        if not text:
            return section
        if not text.endswith("\n"):
            text += "\n"
        # 空一行再追加, 提升可读性 (TOML 不要求, 但人看 config 时要能分清段落)
        if not text.endswith("\n\n"):
            text += "\n"
        return text + section

    end = start + 1
    while end < len(lines) and not _TOML_ANY_HEADER_RE.match(lines[end]):
        end += 1
    return "".join(lines[:start]) + section + "".join(lines[end:])


def _toml_remove_section(text: str) -> tuple[str, bool]:
    """删掉 cockpit 段; 返 (新文本, 是否真的删了)."""
    lines = text.splitlines(keepends=True)
    start: int | None = None
    for i, line in enumerate(lines):
        if _TOML_COCKPIT_HEADER_RE.match(line):
            start = i
            break
    if start is None:
        return text, False

    end = start + 1
    while end < len(lines) and not _TOML_ANY_HEADER_RE.match(lines[end]):
        end += 1
    remainder = "".join(lines[:start]) + "".join(lines[end:])
    # 删完清掉尾部多余空行, 避免文件末尾留一串空白
    if not remainder.strip():
        return "", True
    return remainder.rstrip("\n") + "\n", True


def _toml_read_cockpit_segment(config_path: Path) -> dict[str, Any] | None:
    """读 TOML 里 [mcp_servers.cockpit] 表 (不存在/解析失败返 None)."""
    if tomllib is None:  # pragma: no cover
        return None
    if not config_path.exists():
        return None
    try:
        text = config_path.read_text(encoding="utf-8")
    except OSError:
        return None
    block = _toml_extract_cockpit_section(text)
    if block is None:
        return None
    try:
        data = tomllib.loads(block)
    except Exception:  # noqa: BLE001 - 用户手写的段可能不合法, 自检降级即可
        return None
    servers = data.get("mcp_servers")
    if not isinstance(servers, dict):
        return None
    segment = servers.get("cockpit")
    return segment if isinstance(segment, dict) else None


# Agent 注册表
# type: "json" = 写 JSON config 文件
# type: "toml" = 写 TOML config 文件 (Codex), 只合并 [mcp_servers.cockpit] 段
# type: "command" = 不写 config, 返 install_command 让用户复制
AGENTS: list[dict[str, Any]] = [
    {
        "id": "claude_code",
        "name": "Claude Code",
        "type": "json",
        "scope": "user",  # user-level (全机器)
        # D1 修复: Claude Code 的用户级 MCP 配置是 ~/.claude.json 顶层 mcpServers,
        # 不是 ~/.claude/mcp.json (后者根本不存在 —— 这就是"0/6 接入"的根因)。
        "config_paths": {
            "Darwin": "~/.claude.json",
            "Linux": "~/.claude.json",
            "Windows": "%USERPROFILE%\\.claude.json",
        },
        "note": "Anthropic 官方 CLI. 用户级配置在 ~/.claude.json (顶层 mcpServers), 影响所有项目.",
        "docs_url": "https://docs.anthropic.com/en/docs/claude-code/mcp",
        "post_install": "重启 Claude Code 即可生效 (命令行 / IDE 客户端都算).",
    },
    {
        # D1 新增: Codex CLI 用户级配置是 TOML, 写 [mcp_servers.cockpit] 表
        "id": "codex",
        "name": "Codex (OpenAI CLI)",
        "type": "toml",
        "scope": "user",
        "config_paths": {
            "Darwin": "~/.codex/config.toml",
            "Linux": "~/.codex/config.toml",
            "Windows": "%USERPROFILE%\\.codex\\config.toml",
        },
        "note": "OpenAI Codex CLI. 用户级 TOML 配置 (~/.codex/config.toml), 只写 [mcp_servers.cockpit] 表, 你已有的 [projects.*] / model 等一字不动.",
        "docs_url": "https://github.com/openai/codex",
        "post_install": "重启 Codex 后生效 (Codex 启动时读取 ~/.codex/config.toml).",
    },
    {
        "id": "cursor",
        "name": "Cursor",
        "type": "json",
        "scope": "user",
        "config_paths": {
            "Darwin": "~/.cursor/mcp.json",
            "Linux": "~/.cursor/mcp.json",
            "Windows": "%USERPROFILE%\\.cursor\\mcp.json",
        },
        "note": "Cursor 全局配置. 项目级也可以在 .cursor/mcp.json.",
        "docs_url": "https://docs.cursor.com/context/model-context-protocol",
        "post_install": "Cursor → Settings → MCP → Refresh, 看到 'cockpit' 即可.",
    },
    {
        "id": "trae",
        "name": "Trae (项目级)",
        "type": "json",
        "scope": "project",  # ⚠️ Trae 只支持项目级
        "config_paths": {
            "Darwin": ".trae/mcp.json",
            "Linux": ".trae/mcp.json",
            "Windows": ".trae\\mcp.json",
        },
        "note": "Trae 只支持项目级 (无 user-level). 必须在 cockpit 项目根目录跑.",
        "docs_url": "https://docs.trae.cn/",
        "post_install": "Trae 自动检测, 重启 AI 侧栏或重启 IDE.",
    },
    {
        "id": "cline",
        "name": "Cline (VSCode)",
        "type": "json",
        "scope": "user",
        "config_paths": {
            "Darwin": "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
            "Linux": "~/.config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
            "Windows": "%APPDATA%\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json",
        },
        "note": "VSCode 插件 Cline. 路径长, 是手改最容易出错的.",
        "post_install": "VSCode → Cline 面板 → 应该自动出现 cockpit 工具.",
    },
    {
        "id": "continue",
        "name": "Continue (VSCode / JetBrains)",
        "type": "json",
        "scope": "user",
        "config_paths": {
            "Darwin": "~/.continue/config.json",
            "Linux": "~/.continue/config.json",
            "Windows": "%USERPROFILE%\\.continue\\config.json",
        },
        "note": "Continue Dev (开源). config 跟 mcpServers 略不同, 自动适配.",
        "post_install": "VSCode → Continue 面板 → 模型下拉 → 工具 → 应该看到 cockpit.",
    },
    {
        "id": "workbuddy",
        "name": "WorkBuddy",
        "type": "command",  # ⚠️ WorkBuddy 不写 JSON, 走对话命令
        "install_command": "workbuddy mcp install cockpit",  # 用户在 WorkBuddy 对话框输入
        "manual_command": (
            "在 WorkBuddy 对话框输入：\n\n"
            "  workbuddy mcp install cockpit\n\n"
            "然后填入:\n"
            "  command: python\n"
            "  args: -m app.mcp_server\n"
            "  cwd: <cockpit 安装路径>"
        ),
        "note": "WorkBuddy 不写 JSON, 走对话命令安装 (WorkBuddy 体验最好的部分).",
        "docs_url": "https://www.codebuddy.cn/work/",
        "post_install": "WorkBuddy 对话说 '列 cockpit 项目' 测试.",
    },
]


# ============================================================================
# 端点 1: GET /api/integrations/supported — 列出所有支持的 agent
# ============================================================================

# 写 config 文件的类型 (json / toml); command 类型走对话命令
_CONFIG_FILE_TYPES = ("json", "toml")


def _config_path_for(agent: dict[str, Any]) -> Path | None:
    """当前 OS 下该 agent 的 config 绝对路径 (不支持/command 类型返 None)."""
    if agent["type"] not in _CONFIG_FILE_TYPES:
        return None
    template = agent.get("config_paths", {}).get(platform.system())
    return Path(_expand(template)) if template else None


@router.get("/supported")
async def list_supported_agents() -> dict[str, Any]:
    """列出支持的 agent + 当前 OS + 各 agent 配置路径 + 已接入状态."""
    os_name = platform.system()
    cockpit_path = _detect_cockpit_path()
    results = []
    for agent in AGENTS:
        item = {
            "id": agent["id"],
            "name": agent["name"],
            "type": agent["type"],
            "scope": agent.get("scope"),
            "note": agent["note"],
            "docs_url": agent.get("docs_url"),
            "post_install": agent["post_install"],
        }
        if agent["type"] in _CONFIG_FILE_TYPES:
            # 跨平台 config 路径
            item["config_paths"] = {
                k: _expand(v) for k, v in agent["config_paths"].items()
            }
            # 当前 OS 的实际路径
            config_path = _config_path_for(agent)
            if config_path is not None:
                item["current_os_path"] = str(config_path)
                item["is_installed"] = _is_agent_installed(agent, cockpit_path)
            else:
                item["current_os_path"] = None
                item["is_installed"] = False
        else:  # command 类型
            item["install_command"] = agent["install_command"]
            item["manual_command"] = agent["manual_command"]
            # WorkBuddy 不写 config, "已接入" 不能用文件判断
            # 留个 stub 让前端能显示状态 (未来可加 WorkBuddy 端点检查)
            item["is_installed"] = False
        results.append(item)
    return {
        "cockpit_path": cockpit_path,
        "current_os": os_name,
        "agents": results,
    }


def _read_cockpit_segment(
    config_path: Path | None, config_type: str
) -> dict[str, Any] | None:
    """读配置里 cockpit 段 (json: mcpServers.cockpit; toml: [mcp_servers.cockpit]).

    只判断"这一段在不在", 不校验 cwd —— /check 的 registered 语义就是"配置里确实有
    cockpit 这一段". 返回 None 表示不存在 / 文件不存在 / 解析失败.
    """
    if config_path is None or not config_path.exists():
        return None
    if config_type == "toml":
        return _toml_read_cockpit_segment(config_path)
    try:
        cfg = json.loads(config_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    if not isinstance(cfg, dict):
        return None
    servers = cfg.get("mcpServers")
    if not isinstance(servers, dict):
        return None
    server = servers.get("cockpit")
    return server if isinstance(server, dict) else None


def _paths_match(config_cwd: Any, cockpit_path: str) -> bool:
    """对比配置里的 cwd 和当前 cockpit 路径 (兼容绝对/相对 + 尾斜杠)."""
    if not isinstance(config_cwd, str) or not config_cwd.strip():
        return False
    if not cockpit_path:
        return False
    try:
        return Path(config_cwd).expanduser().resolve() == Path(cockpit_path).expanduser().resolve()
    except OSError:  # pragma: no cover - resolve 对非法路径可能抛
        return config_cwd.rstrip("/\\") == cockpit_path.rstrip("/\\")


def _is_agent_installed(agent: dict[str, Any], cockpit_path: str) -> bool:
    """读该 agent 的 config, 检查 cockpit 段的 cwd 是否匹配当前 cockpit 路径."""
    segment = _read_cockpit_segment(_config_path_for(agent), agent["type"])
    if not segment:
        return False
    return _paths_match(segment.get("cwd"), cockpit_path)


def _is_already_installed(config_path: str, cockpit_path: str) -> bool:
    """读 JSON config, 检查 mcpServers.cockpit.cwd 是否匹配当前 cockpit 路径 (旧接口保留)."""
    segment = _read_cockpit_segment(Path(config_path), "json")
    if not segment:
        return False
    return _paths_match(segment.get("cwd"), cockpit_path)


# ============================================================================
# 端点 2: POST /api/integrations/install — 写 config
# ============================================================================

class InstallRequest(BaseModel):
    agent_id: str = Field(..., description="agent id (e.g. claude_code)")
    cockpit_path: str | None = Field(None, description="cockpit 安装路径 (默认自动检测)")


@router.post("/install")
async def install_agent(req: InstallRequest) -> dict[str, Any]:
    """把 cockpit MCP server 写到指定 agent 的 config 文件.

    关键设计:
      - 读现有 config → 不覆盖其他 server / 其他配置内容
      - json: 只改 mcpServers.cockpit 段
      - toml: 只替换/追加 [mcp_servers.cockpit] 表段 (文本级合并, 不重新序列化)
      - 用临时文件 + rename 防半写状态
      - 自动创建父目录
    """
    agent = _find_agent(req.agent_id)
    config_type = agent["type"]
    if config_type not in _CONFIG_FILE_TYPES:
        raise HTTPException(400, f"agent {req.agent_id} 不写 config 文件, 请用 'install_command'")

    config_path = _config_path_for(agent)
    if config_path is None:
        raise HTTPException(400, f"OS {platform.system()} 不支持 agent {req.agent_id}")

    cockpit_path = req.cockpit_path or _detect_cockpit_path()
    cockpit_segment = _build_cockpit_mcp_config(cockpit_path)
    config_path.parent.mkdir(parents=True, exist_ok=True)

    if config_type == "toml":
        # ---- TOML (Codex): 文本级合并, 用户已有内容一字不动 ----
        existing_text = ""
        if config_path.exists():
            try:
                existing_text = config_path.read_text(encoding="utf-8")
            except OSError:
                existing_text = ""
        was_already = _toml_extract_cockpit_section(existing_text) is not None
        section = _toml_build_cockpit_section(
            cockpit_segment["command"],
            cockpit_segment["args"],
            cockpit_segment["cwd"],
        )
        new_text = _toml_replace_or_append_section(existing_text, section)
        _atomic_write_text(config_path, new_text)
    else:
        # ---- JSON (Claude Code / Cursor / ...): 保留顶层其它 key + 其它 server ----
        existing: dict[str, Any] = {}
        if config_path.exists():
            try:
                existing = json.loads(config_path.read_text(encoding="utf-8"))
                if not isinstance(existing, dict):
                    existing = {}
            except (json.JSONDecodeError, OSError):
                logger.warning(f"config {config_path} 解析失败, 当空对象处理")
                existing = {}

        servers = existing.setdefault("mcpServers", {})
        if not isinstance(servers, dict):  # 用户手改坏了也不能丢, 覆盖成对象
            servers = {}
            existing["mcpServers"] = servers
        was_already = "cockpit" in servers
        servers["cockpit"] = cockpit_segment
        _atomic_write_text(config_path, json.dumps(existing, ensure_ascii=False, indent=2))

    logger.info(f"cockpit MCP installed to {agent['id']} at {config_path}")
    return {
        "success": True,
        "agent_id": req.agent_id,
        "config_path": str(config_path),
        "was_already_installed": was_already,
        "post_install": agent["post_install"],
    }


# ============================================================================
# 端点 3: POST /api/integrations/uninstall — 删 config 段
# ============================================================================

class UninstallRequest(BaseModel):
    agent_id: str


@router.post("/uninstall")
async def uninstall_agent(req: UninstallRequest) -> dict[str, Any]:
    """从 agent config 删 cockpit 段 (其他 server / 配置保留)."""
    agent = _find_agent(req.agent_id)
    config_type = agent["type"]
    if config_type not in _CONFIG_FILE_TYPES:
        raise HTTPException(400, f"agent {req.agent_id} 不写 config 文件")

    config_path = _config_path_for(agent)
    if config_path is None:
        raise HTTPException(400, f"OS {platform.system()} 不支持 agent {req.agent_id}")

    if not config_path.exists():
        return {
            "success": True,
            "agent_id": req.agent_id,
            "removed": False,
            "note": "config 文件不存在, 跳过",
        }

    if config_type == "toml":
        # ---- TOML: 只删 [mcp_servers.cockpit] 段, 其它内容原样保留 ----
        try:
            text = config_path.read_text(encoding="utf-8")
        except OSError as exc:
            raise HTTPException(500, f"config 读取失败: {config_path}") from exc
        new_text, removed = _toml_remove_section(text)
        if not removed:
            return {
                "success": True,
                "agent_id": req.agent_id,
                "removed": False,
                "note": "cockpit 不在 [mcp_servers] 中, 跳过",
            }
        _atomic_write_text(config_path, new_text)
        return {
            "success": True,
            "agent_id": req.agent_id,
            "removed": True,
            "config_path": str(config_path),
        }

    try:
        cfg = json.loads(config_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        raise HTTPException(500, f"config 解析失败: {config_path}") from exc

    servers = cfg.get("mcpServers", {})
    if not isinstance(servers, dict) or "cockpit" not in servers:
        return {
            "success": True,
            "agent_id": req.agent_id,
            "removed": False,
            "note": "cockpit 不在 mcpServers 中, 跳过",
        }

    del servers["cockpit"]
    # 如果 mcpServers 空, 删整段
    if not servers:
        cfg.pop("mcpServers", None)

    _atomic_write_text(config_path, json.dumps(cfg, ensure_ascii=False, indent=2))

    return {
        "success": True,
        "agent_id": req.agent_id,
        "removed": True,
        "config_path": str(config_path),
    }


# ============================================================================
# 端点 4: GET /api/integrations/status — 检查 cockpit 在哪些 agent 已接入
# ============================================================================

@router.get("/status")
async def integration_status() -> dict[str, Any]:
    """快速查 cockpit 当前已接入哪些 agent (前端 nav 显示用)."""
    os_name = platform.system()
    cockpit_path = _detect_cockpit_path()
    installed = []
    not_installed = []
    for agent in AGENTS:
        item = {
            "id": agent["id"],
            "name": agent["name"],
            "type": agent["type"],
        }
        if agent["type"] in _CONFIG_FILE_TYPES:
            config_path = _config_path_for(agent)
            if config_path is not None:
                is_inst = _is_agent_installed(agent, cockpit_path)
                item["config_path"] = str(config_path)
                item["is_installed"] = is_inst
                (installed if is_inst else not_installed).append(item)
            else:
                item["is_installed"] = False
                not_installed.append(item)
        else:
            # command 类型无法自动检测, 暂未接入
            item["is_installed"] = False
            not_installed.append(item)
    return {
        "cockpit_path": cockpit_path,
        "current_os": os_name,
        "installed_count": len(installed),
        "total_count": len(AGENTS),
        "installed": installed,
        "not_installed": not_installed,
    }


# ============================================================================
# 端点 5: POST /api/integrations/check — 真可用性自检 (D1 新增)
#
# 为什么需要: 旧版只有"文件里有没有这段"的静态判断 —— 路径写错/解释器缺依赖
# 都会显示"已接入", 用户进了 Claude Code 才发现没工具。这里做 3 层真检查:
#   1) registered     配置里确实有 cockpit 段
#   2) interpreter_ok 该解释器能 import mcp + app.core.storage
#   3) server_ok      真起一次 stdio 握手 (initialize + tools/list), 拿回工具名
# 全程有超时, 任何失败都返结构化 detail, 绝不 500。
# ============================================================================

_CHECK_IMPORT_TIMEOUT_SEC = 6.0
_CHECK_HANDSHAKE_TIMEOUT_SEC = 8.0  # 需求: stdio 握手全程 8 秒
_CHECK_PROTOCOL_VERSION = "2024-11-05"


class CheckRequest(BaseModel):
    agent_id: str = Field(..., description="agent id (e.g. claude_code / codex)")


def _check_interpreter(interpreter: str, cockpit_path: str) -> tuple[bool, str]:
    """检查解释器能否 import mcp + app.core.storage (带超时, 不抛异常)."""
    if not cockpit_path or not Path(cockpit_path).is_dir():
        return False, f"cockpit 路径不存在 (无法作为 cwd): {cockpit_path!r}"
    try:
        # interpreter 来自本地 config / sys.executable, 不是外部输入
        proc = subprocess.run(  # noqa: S603
            [interpreter, "-c", "import mcp, app.core.storage"],
            cwd=cockpit_path,
            capture_output=True,
            text=True,
            timeout=_CHECK_IMPORT_TIMEOUT_SEC,
        )
    except FileNotFoundError:
        return False, f"找不到解释器: {interpreter}"
    except subprocess.TimeoutExpired:
        return False, f"解释器 import 检查超时 (>{_CHECK_IMPORT_TIMEOUT_SEC}s)"
    except OSError as exc:
        return False, f"解释器启动失败: {exc}"
    if proc.returncode == 0:
        return True, "import mcp, app.core.storage 成功"
    stderr = (proc.stderr or proc.stdout or "").strip()
    tail = " / ".join(stderr.splitlines()[-3:]) if stderr else f"exit {proc.returncode}"
    return False, f"解释器缺少依赖或 import 失败: {tail[:400]}"


def _pump_stream(stream: Any, sink: list[str], lock: threading.Lock) -> None:
    """后台线程逐行读取子进程 stdout/stderr (避免 pipe 写满死锁)."""
    try:
        for line in stream:
            with lock:
                sink.append(line)
    except (ValueError, OSError):
        pass


def _mcp_stdio_handshake(
    interpreter: str, args: list[str], cockpit_path: str
) -> tuple[bool, list[str], str]:
    """真做一次 MCP stdio 握手: initialize → notifications/initialized → tools/list.

    返回 (server_ok, tools, detail). 任何异常/超时都降级成 (False, [], 原因),
    由调用方塞进 detail 返回给前端 —— 自检失败不是 500, 是一直正常返回的"体检报告"。
    """
    if not cockpit_path or not Path(cockpit_path).is_dir():
        return False, [], f"cockpit 路径不存在 (无法作为 cwd): {cockpit_path!r}"
    stdin = stdout = stderr = None
    proc: subprocess.Popen[str] | None = None
    try:
        # interpreter/args 来自本地 config / 推荐默认值, 不是外部输入
        proc = subprocess.Popen(  # noqa: S603
            [interpreter, *args],
            cwd=cockpit_path,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
    except FileNotFoundError:
        return False, [], f"找不到解释器: {interpreter}"
    except OSError as exc:
        return False, [], f"MCP server 启动失败: {exc}"

    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
    stdin, stdout, stderr = proc.stdin, proc.stdout, proc.stderr

    out_lines: list[str] = []
    err_lines: list[str] = []
    lock = threading.Lock()
    threading.Thread(target=_pump_stream, args=(stdout, out_lines, lock), daemon=True).start()
    threading.Thread(target=_pump_stream, args=(stderr, err_lines, lock), daemon=True).start()

    # 3 条 JSON-RPC: 握手 + initialized 通知 + 列工具
    requests = [
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": _CHECK_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "cockpit-integration-check", "version": "1.0"},
            },
        },
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
    ]
    try:
        for msg in requests:
            stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
            stdin.flush()
    except (BrokenPipeError, OSError) as exc:
        _cleanup_handshake_proc(proc)
        return False, [], f"stdin 写入失败 (server 退出了?): {exc}"

    parsed: dict[Any, dict[str, Any]] = {}
    cursor = 0
    deadline = time.monotonic() + _CHECK_HANDSHAKE_TIMEOUT_SEC
    try:
        while time.monotonic() < deadline:
            with lock:
                new_lines = out_lines[cursor:]
                cursor = len(out_lines)
            for raw in new_lines:
                # stdout 里可能混日志行 —— 逐行解析, 跳过非 JSON
                try:
                    msg = json.loads(raw)
                except (json.JSONDecodeError, ValueError):
                    continue
                if isinstance(msg, dict) and "id" in msg:
                    parsed[msg["id"]] = msg
            if 1 in parsed and 2 in parsed:
                break
            time.sleep(0.05)

        if 1 not in parsed:
            stderr_tail = _tail_text(err_lines)
            detail = "stdio 握手超时: 未收到 initialize 响应"
            if stderr_tail:
                detail += f" (server stderr: {stderr_tail})"
            return False, [], detail

        init_msg = parsed[1]
        if "error" in init_msg:
            return False, [], f"initialize 返回错误: {str(init_msg['error'])[:400]}"

        if 2 not in parsed:
            stderr_tail = _tail_text(err_lines)
            detail = "已收到 initialize, 但 tools/list 无响应"
            if stderr_tail:
                detail += f" (server stderr: {stderr_tail})"
            return False, [], detail

        tools_msg = parsed[2]
        if "error" in tools_msg:
            return False, [], f"tools/list 返回错误: {str(tools_msg['error'])[:400]}"
        result = tools_msg.get("result")
        raw_tools = result.get("tools") if isinstance(result, dict) else result
        tools: list[str] = []
        if isinstance(raw_tools, list):
            for tool in raw_tools:
                if isinstance(tool, dict) and isinstance(tool.get("name"), str):
                    tools.append(tool["name"])
        if not tools:
            return False, [], "stdio 握手成功, 但 tools/list 返回 0 个工具 (server 可能没注册工具)"
        return True, tools, f"stdio 握手成功, {len(tools)} 个工具可用"
    finally:
        _cleanup_handshake_proc(proc)


def _tail_text(lines: list[str], max_lines: int = 3, max_len: int = 400) -> str:
    text = " ".join(line.strip() for line in lines[-max_lines:] if line.strip())
    return text[:max_len]


def _cleanup_handshake_proc(proc: subprocess.Popen[str]) -> None:
    """收尾: 关 stdin → 等 1s → 不行 kill. 绝不让子进程泄漏."""
    try:
        if proc.stdin is not None:
            proc.stdin.close()
    except (ValueError, OSError):
        pass
    try:
        proc.wait(timeout=1)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
            proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):  # pragma: no cover
            pass


@router.post("/check")
def check_integration(req: CheckRequest) -> dict[str, Any]:
    """真自检: 配置存在? 已注册? 解释器 OK? stdio 握手能列出工具?

    ⚠️ 故意用同步 def (不是 async def): 这里会同步跑 subprocess (import 检查 +
    stdio 握手, 最长 ~14s), FastAPI 会把同步端点丢到线程池, 不会阻塞事件循环。
    若写成 async def, 自检期间整个后端都会卡住。

    响应结构固定 (前端 IntegrationCheckResult 依赖):
      {agent_id, config_path, config_exists, registered, interpreter,
       interpreter_ok, server_ok, tools, detail}
    失败一律走 detail, 不抛 500。
    """
    agent = _find_agent(req.agent_id)
    config_type = agent["type"]
    config_path = _config_path_for(agent)

    result: dict[str, Any] = {
        "agent_id": req.agent_id,
        "config_path": str(config_path) if config_path else None,
        "config_exists": bool(config_path and config_path.exists()),
        "registered": False,
        "interpreter": sys.executable or "python",
        "interpreter_ok": False,
        "server_ok": False,
        "tools": [],
        "detail": "",
    }

    try:
        segment = _read_cockpit_segment(config_path, config_type)
        result["registered"] = segment is not None

        # 优先检查配置里实际写的解释器/参数/cwd —— 自检要验的是"用户真会跑的那个",
        # 而不是新版代码"本来想写"的那个 (否则老配置写裸 python 也显示健康)。
        if isinstance(segment, dict):
            raw_command = segment.get("command")
            if isinstance(raw_command, str) and raw_command.strip():
                result["interpreter"] = raw_command
            raw_args = segment.get("args")
            if isinstance(raw_args, list) and all(isinstance(a, str) for a in raw_args):
                run_args = raw_args
            else:
                run_args = ["-m", "app.mcp_server"]
            raw_cwd = segment.get("cwd")
            run_cwd = raw_cwd if isinstance(raw_cwd, str) and raw_cwd.strip() else _detect_cockpit_path()
        else:
            # 没装: 用推荐配置做"假如装好了能不能用"的预检, 帮用户提前发现依赖问题
            recommended = _build_cockpit_mcp_config(_detect_cockpit_path())
            run_args = recommended["args"]
            run_cwd = recommended["cwd"]

        interpreter_ok, interpreter_detail = _check_interpreter(result["interpreter"], run_cwd)
        result["interpreter_ok"] = interpreter_ok

        if interpreter_ok:
            server_ok, tools, server_detail = _mcp_stdio_handshake(
                result["interpreter"], run_args, run_cwd
            )
            result["server_ok"] = server_ok
            result["tools"] = tools
        else:
            server_detail = "解释器不可用, 跳过 stdio 握手"

        # detail: 把"发生了什么 / 该怎么办"拼成一句人话
        hints: list[str] = []
        if config_type == "command":
            hints.append("该 agent 不写配置文件 (走对话命令安装), 已直接检查推荐解释器与 stdio 握手")
        elif not result["config_exists"]:
            hints.append(f"配置文件不存在: {result['config_path']} —— 先点「一键安装」")
        elif not result["registered"]:
            hints.append("配置文件存在, 但里面没有 cockpit 段 —— 点「一键安装」写入")
        else:
            hints.append(f"已注册到 {result['config_path']}")

        hints.append(interpreter_detail)  # 解释器检查结论 (含失败原因)
        hints.append(server_detail)

        if result["server_ok"] and result["registered"]:
            hints.append("接入可用")
        elif result["server_ok"] and config_type != "command":
            hints.append("解释器/握手正常, 但配置还没注册, 工具不会出现在 agent 里")

        result["detail"] = "；".join(hints)
        return result
    except Exception as exc:  # noqa: BLE001 - 自检绝不能 500, 降级成结构化 detail
        logger.exception("integration check failed for %s", req.agent_id)
        result["detail"] = f"自检异常 (已降级返回): {exc}"
        return result


# ============================================================================
# 工具
# ============================================================================

def _find_agent(agent_id: str) -> dict[str, Any]:
    for a in AGENTS:
        if a["id"] == agent_id:
            return a
    raise HTTPException(404, f"Unknown agent: {agent_id}")
