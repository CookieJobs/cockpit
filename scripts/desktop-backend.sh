#!/usr/bin/env bash
# 桌面壳启动的后端（2026-11-30 立）。
#
# 为什么单独一个脚本：Tauri 壳只负责"窗口 + 托盘 + 热键"，业务后端仍然是这套
# FastAPI。壳启动时调用本脚本拉起单端口生产模式（API + web/out 静态同源），
# 退出时杀掉子进程。这样桌面化不需要重写任何业务代码。
#
# 用法: scripts/desktop-backend.sh [port]
set -euo pipefail

PORT="${1:-7852}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY="$ROOT/.venv/bin/python"

if [ ! -x "$PY" ]; then
  echo "找不到 venv 解释器: $PY" >&2
  exit 1
fi

export COCKPIT_ENV=production        # 让 FastAPI 接管 web/out 静态服务（单端口、同源）
export COCKPIT_PORT="$PORT"
unset COCKPIT_DEV_WEB 2>/dev/null || true

cd "$ROOT"
exec "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT"
