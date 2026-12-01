#!/usr/bin/env bash
# 构建静态前端（2026-11-30 立）。
#
# 两个坑，写在这里免得下次踩：
# 1. `NEXT_PUBLIC_API_BASE=` 必须显式清空。Next 的 .env.local 优先级高于
#    .env.production，本地那份 NEXT_PUBLIC_API_BASE=http://localhost:7842 会被
#    inline 进 bundle —— 生产/桌面壳跑在别的端口时，前端会去连 7842（别人的后端）。
#    清空后 lib/api.ts 走相对路径，同源 fetch 自动用当前 origin。
# 2. 不要在 dev server 跑着的时候 build（lesson #16：会污染 .next 导致样式全丢）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/web"
rm -rf .next out
NEXT_PUBLIC_API_BASE= npm run build
echo "==> 静态产物: $ROOT/web/out ($(du -sh "$ROOT/web/out" | cut -f1))"
