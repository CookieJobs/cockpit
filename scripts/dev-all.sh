#!/usr/bin/env bash
# 一个终端同时跑后端 + 前端，颜色区分输出。
# 任一进程退出 → 另一个也一起关，Ctrl+C 干净退出。
set -euo pipefail

cd "$(dirname "$0")/.."

# 颜色
BLUE='\033[1;34m'    # 后端
GREEN='\033[1;32m'   # 前端
YELLOW='\033[1;33m'  # 系统消息
NC='\033[0m'

# 环境检查
if [ ! -d ".venv" ] || [ ! -d "web/node_modules" ]; then
  echo -e "${YELLOW}==> 首次启动？先跑 make setup${NC}"
  exit 1
fi

# 端口：前端端口的唯一来源是 web/package.json 的 cockpit.devPort（scripts.dev 用同一个值）。
# 这里读一遍用于提示信息 + 占用预检，避免端口改了提示还写着旧端口。
# grep 失败时回落到默认 3010（与 package.json 保持一致）。
WEB_PORT="$(grep -oE '"devPort"[[:space:]]*:[[:space:]]*[0-9]+' web/package.json | grep -oE '[0-9]+' | head -1)"
WEB_PORT="${WEB_PORT:-3010}"
BACKEND_PORT=7842

# 端口占用预检（2026-12-02 立）：
# next dev 显式带 -p 时端口被占不会自动换，直接 EADDRINUSE 退出，
# 而本脚本的策略是"任一进程退出 → 另一个也关" → 用户只看到一句莫名其妙的"前端退出"。
# 所以开跑前先查端口，给出可操作的提示。
check_port_free() {
  local port="$1" label="$2" where="$3"
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo -e "${YELLOW}==> ${label}端口 ${port} 已被占用${NC}"
    echo -e "    占用进程："
    lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -n +2 | awk '{print "      " $1 " (pid " $2 ")"}'
    echo -e "    ${where}"
    echo -e "    先停掉占用进程，或改端口后重跑"
    exit 1
  fi
}
check_port_free "$BACKEND_PORT" "后端" "后端端口定义在 Makefile 的 dev target / .env 的 COCKPIT_PORT"
check_port_free "$WEB_PORT" "前端" "前端端口定义在 web/package.json 的 cockpit.devPort"

# 关闭函数：kill 整个进程组。守卫防重入（多个信号会触发多次 trap）
_CLEANED=0
cleanup() {
  if [ "$_CLEANED" -eq 1 ]; then return; fi
  _CLEANED=1
  echo ""
  echo -e "${YELLOW}==> 关闭 dev 服务...${NC}"
  kill 0 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# 启动后端（蓝色前缀）
# venv 解释器：优先 .venv312，回落 .venv（跟 Makefile 的 VENV_PY 一致）
VENV_PY=".venv/bin/python"
if [ -x ".venv312/bin/python" ]; then VENV_PY=".venv312/bin/python"; fi

"$VENV_PY" -m uvicorn app.main:app --reload --port "$BACKEND_PORT" 2>&1 \
  | sed "s|^|$(printf "${BLUE}[backend]${NC} ")|" &
BACKEND_PID=$!

# 启动前端（绿色前缀）
(cd web && npm run dev 2>&1) \
  | sed "s|^|$(printf "${GREEN}[frontend]${NC} ")|" &
FRONTEND_PID=$!

echo -e "${YELLOW}==> Dev 服务启动中...${NC}"
echo -e "    ${BLUE}后端${NC} http://localhost:${BACKEND_PORT}/docs"
echo -e "    ${GREEN}前端${NC} http://localhost:${WEB_PORT}"
echo -e "    ${YELLOW}Ctrl+C 关闭${NC}"
echo ""

# 等任一进程退出 → 自动 kill 另一个
while kill -0 $BACKEND_PID 2>/dev/null && kill -0 $FRONTEND_PID 2>/dev/null; do
  sleep 1
done

if ! kill -0 $BACKEND_PID 2>/dev/null; then
  echo -e "${YELLOW}==> 后端退出，关闭前端${NC}"
fi
if ! kill -0 $FRONTEND_PID 2>/dev/null; then
  echo -e "${YELLOW}==> 前端退出，关闭后端${NC}"
fi
# trap EXIT 会负责 cleanup
