.PHONY: help setup dev web all app build-web desktop install-desktop stop clean seed-demo harness project-gate synthetic-dogfood

# Python interpreter inside the project venv.
# Prefer .venv312 (matches docs/harness conventions, e.g. capability gates) and fall
# back to .venv (what `make setup` creates by default). If neither exists, recipes
# below will surface a clear "no such file" error rather than silently using `python`.
VENV_PY := $(shell if [ -x .venv312/bin/python ]; then echo .venv312/bin/python; else echo .venv/bin/python; fi)

# 默认 target：显示用法
help:
	@echo "Cockpit 启动快捷方式："
	@echo ""
	@echo "  make setup      首次环境准备（venv + pip + npm install + .env）"
	@echo "  make dev        启动后端（http://localhost:7842）"
	@echo "  make web        启动前端（http://localhost:3000）"
	@echo "  make all        一个终端起后端+前端（颜色区分输出）"
	@echo "  make app        单端口应用模式（后端直接服务 web/out，打开 http://127.0.0.1:7842）"
	@echo "  make build-web  重新导出静态前端（做 app / 部署前跑）"
	@echo "  make desktop    构建桌面壳 .app（托盘 + 全局热键 + 随手记）"
	@echo "  make install-desktop  构建并安装到 ~/Applications"
	@echo "  make stop       停掉所有 dev 进程"
	@echo "  make clean      清 Python 缓存"
	@echo "  make seed-demo  播种演示数据（清空项目/任务/成就后重置）"
	@echo "  make harness    运行 Achievement Distillation Harness 离线回归"
	@echo "  make project-gate 运行项目级本地质量门"
	@echo "  make synthetic-dogfood 运行隔离的多 Persona 模拟试用"
	@echo ""
	@echo "日常：'make dev'（终端 1）+ 'make web'（终端 2）"
	@echo "嫌开两个终端麻烦：'make all'"

setup:
	@./scripts/setup.sh

dev:
	@$(VENV_PY) -m uvicorn app.main:app --reload --port 7842

web:
	@cd web && npm run dev

# 单端口应用模式 (2026-11-30 Step 0): 不用跑两条 dev server，也不需要 next run。
# 生产模式让 FastAPI 直接服务 web/out（同源、无 CORS、可当 PWA 装到程序坞）。
app:
	@COCKPIT_ENV=production $(VENV_PY) -m uvicorn app.main:app --host 127.0.0.1 --port 7842

build-web:
	@./scripts/build-web.sh

# 桌面壳 (Step 2): 构建 .app 到 desktop/src-tauri/target/release/bundle/macos/
desktop:
	@cd desktop && npm install && npx tauri build

# 把构建好的 .app 拷到 ~/Applications（Launchpad 可见，可拖到 Dock / 登录项）
install-desktop: desktop
	@mkdir -p "$$HOME/Applications"
	@rm -rf "$$HOME/Applications/Cockpit.app"
	@cp -R desktop/src-tauri/target/release/bundle/macos/Cockpit.app "$$HOME/Applications/Cockpit.app"
	@echo "==> 已安装: $$HOME/Applications/Cockpit.app（Launchpad 可见；拖到 Dock 或加登录项即可）"

all:
	@./scripts/dev-all.sh

stop:
	-@pkill -f 'uvicorn.*app.main' 2>/dev/null && echo "==> 后端已停"
	-@pkill -f 'next.*dev' 2>/dev/null && echo "==> 前端已停"
	@echo "==> 完成"

clean:
	@find . -type d -name __pycache__ -not -path './.venv/*' -not -path './web/.next/*' -exec rm -rf {} + 2>/dev/null || true
	@rm -rf .pytest_cache
	@echo "==> 缓存已清"

# 播种演示数据（2026-07-20 立）— 体现新做的 6 项特性
# 会清空当前 cockpit.db 里的项目/任务/成就/聊天, 保留 LLM 设置
# 加 --force 跳过确认, --dry-run 只打印不写
seed-demo:
	@$(VENV_PY) scripts/seed_demo.py $(filter-out $@,$(MAKECMDGOALS))
	@echo "==> 演示数据就绪"

harness:
	@$(VENV_PY) app/scripts/run_achievement_harness.py --fake-fixture

project-gate:
	@$(VENV_PY) app/scripts/run_project_gate.py

synthetic-dogfood:
	@$(VENV_PY) app/scripts/run_synthetic_dogfooding.py
