"""候选池 / 确认链路 / 用户 ownership / 周报导入 的回归测试 (2026-11-29 立)。

对应 2026-11-28 体检报告发现的两个结构性问题：
1. 确认只有创建那一刻能给 → needs_data 的成就永远进不了周报（"单向门"）
2. 用户把 CV 改得更像简历（加"主导"）反而被 ownership guard 判成无来源事实

这里锁住修复后的行为，防止回退。
"""
from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.core import storage
from app.core.models import (
    CANDIDATE_STATUS_ACCEPTED,
    CANDIDATE_STATUS_DISCARDED,
    CANDIDATE_STATUS_PENDING,
    CandidateCreate,
)
from app.main import app


@pytest.fixture
def client(temp_db) -> TestClient:
    return TestClient(app)


# ===== 候选池：不制造幽灵任务/项目 =====


@pytest.mark.asyncio
async def test_capture_candidate_does_not_create_task_or_project(temp_db):
    """回填历史工作 = 候选，不该凭空生成任务/项目（真库实测过的污染）。"""
    from sqlalchemy import select

    from app.core.storage import ProjectORM, TaskORM, get_session

    candidate = await storage.capture_candidate(
        CandidateCreate(title="大促活动页改版", outcome="活动期日活提升 20%", source="mcp")
    )
    assert candidate.status == CANDIDATE_STATUS_PENDING
    async with get_session() as session:
        assert (await session.execute(select(TaskORM))).scalars().all() == []
        assert (await session.execute(select(ProjectORM))).scalars().all() == []


@pytest.mark.asyncio
async def test_accept_candidate_creates_taskless_achievement_with_source(temp_db):
    candidate = await storage.capture_candidate(
        CandidateCreate(
            title="支付流程接入",
            outcome="接入微信/支付宝双通道，支付成功率 98.6%",
            cv="接入微信/支付宝双通道，支付成功率 98.6%",
            project_hint="支付与对账",
            occurred_on=date(2026, 6, 15),
            source="mcp",
            evidence={"type": "file", "path": "/tmp/pay.md"},
        )
    )
    achievement = await storage.accept_candidate(candidate.id)
    assert achievement is not None
    assert achievement.task_id is None  # 没有幽灵任务
    assert achievement.source == "mcp"
    assert achievement.occurred_on == date(2026, 6, 15)
    assert achievement.cv_confirmed_at is not None
    assert achievement.evidence["path"] == "/tmp/pay.md"
    # 认领=确认，且证据充分 → 直接 ready
    assert achievement.cv_status.value == "ready"

    refreshed = await storage.list_candidates(status=CANDIDATE_STATUS_ACCEPTED)
    assert refreshed and refreshed[0].accepted_achievement_id == achievement.id


@pytest.mark.asyncio
async def test_accept_candidate_with_fallback_cv_says_why(temp_db):
    """CV 还是任务标题兜底 → 进 needs_data，但必须告诉用户差什么。"""
    candidate = await storage.capture_candidate(
        CandidateCreate(title="对账流程建设", outcome="", source="manual")
    )
    achievement = await storage.accept_candidate(candidate.id)
    # outcome 为空 = 用户只登记了标题，按"草稿"处理（不是"已写 CV 但缺数据"）
    assert achievement.cv_status.value == "pending"
    assert any("结果描述为空" in reason for reason in achievement.unmet_reasons)


@pytest.mark.asyncio
async def test_discard_and_delete_candidate_flow(temp_db):
    first = await storage.capture_candidate(CandidateCreate(title="A", outcome="做了 A 这件事"))
    second = await storage.capture_candidate(CandidateCreate(title="B", outcome="做了 B 这件事"))
    assert await storage.discard_candidate(first.id)
    assert (await storage.list_candidates(status=CANDIDATE_STATUS_DISCARDED))[0].id == first.id

    achievement = await storage.accept_candidate(second.id)
    assert await storage.delete_achievement(achievement.id)
    # 删掉成就后，来源候选不应再在待认领里冒出来
    pending_ids = {c.id for c in await storage.list_candidates(status=CANDIDATE_STATUS_PENDING)}
    assert second.id not in pending_ids


# ===== 单向门修复：needs_data 能被确认升级 =====


@pytest.mark.asyncio
async def test_confirm_achievement_upgrades_needs_data_to_ready(temp_db):
    candidate = await storage.capture_candidate(
        CandidateCreate(
            title="分类题重构",
            outcome="分类题改为配置驱动，新题型接入成本从 2 天降到 2 小时",
            cv="将分类题改为配置驱动题库，新题型接入成本由 2 天降至 2 小时",
        )
    )
    draft = await storage.accept_candidate(candidate.id, None)
    assert draft.cv_status.value == "ready"  # 证据充分时认领即 ready

    # 造一条 needs_data：CV 是兜底句
    weak = await storage.capture_candidate(CandidateCreate(title="性能优化", outcome="首屏从 2.1s 降到 0.9s"))
    weak_achievement = await storage.accept_candidate(
        weak.id, None
    )
    # 人为写回兜底 CV，模拟"当时没写清楚"
    async with storage.get_session() as session:
        from sqlalchemy import select

        from app.core.storage import AchievementORM

        row = (
            await session.execute(select(AchievementORM).where(AchievementORM.id == weak_achievement.id))
        ).scalar_one()
        row.cv = "完成「性能优化」"
        row.cv_status = "needs_data"
        row.cv_confirmed_at = None
        await session.flush()

    confirmed = await storage.confirm_achievement_cv(
        weak_achievement.id, "优化首屏加载，从 2.1s 降至 0.9s"
    )
    assert confirmed is not None
    assert confirmed.cv_status.value == "ready"
    assert confirmed.cv_confirmed_at is not None
    assert confirmed.unmet_reasons == []


@pytest.mark.asyncio
async def test_confirm_without_fixing_evidence_still_reports_reason(temp_db):
    """确认不等于放行：证据仍然不足时必须继续 needs_data 并给出原因。"""
    candidate = await storage.capture_candidate(CandidateCreate(title="开会", outcome=""))
    achievement = await storage.accept_candidate(candidate.id)
    confirmed = await storage.confirm_achievement_cv(achievement.id)
    assert confirmed is not None
    # outcome 空 → 仍是草稿，确认 CV 不能凭空造出证据
    assert confirmed.cv_status.value == "pending"
    assert confirmed.unmet_reasons  # 具体原因不能为空


@pytest.mark.asyncio
async def test_confirm_replaces_title_fallback_with_outcome(temp_db):
    """兜底句 + 有 outcome 时，确认动作应该把 outcome 提升为 CV，而不是让用户卡死。"""
    candidate = await storage.capture_candidate(
        CandidateCreate(
            title="发音评测改版",
            outcome="发音评测改版上线，灰度 20%，次日留存从 31% 提升到 38%",
        )
    )
    achievement = await storage.accept_candidate(
        candidate.id, None
    )
    # 人工造出"兜底 CV"状态（模拟历史数据）
    async with storage.get_session() as session:
        from sqlalchemy import select

        from app.core.storage import AchievementORM

        row = (
            await session.execute(select(AchievementORM).where(AchievementORM.id == achievement.id))
        ).scalar_one()
        row.cv = "完成「发音评测改版」"
        row.cv_status = "needs_data"
        row.cv_confirmed_at = None
        await session.flush()

    confirmed = await storage.confirm_achievement_cv(achievement.id)
    assert confirmed is not None
    assert confirmed.cv.startswith("发音评测改版上线")
    assert confirmed.cv_status.value == "ready"


# ===== ownership：用户手写放行，LLM 生成仍严格 =====


@pytest.mark.asyncio
async def test_user_edit_with_ownership_keeps_ready(temp_db):
    """用户把「把 X 迁移了」改成「主导 X 迁移」不该被降级（2026-11-28 实测的 bug）。"""
    from app.core.models import AchievementUpdate

    candidate = await storage.capture_candidate(
        CandidateCreate(
            title="大富翁玩法迁移",
            outcome="把大富翁玩法从旧引擎迁到新渲染管线，涉及 12 个场景，崩溃率从 0.8% 降到 0.1%",
            cv="将大富翁玩法迁移至新渲染管线，覆盖 12 个场景，崩溃率由 0.8% 降至 0.1%",
        )
    )
    achievement = await storage.accept_candidate(candidate.id)
    assert achievement.cv_status.value == "ready"

    updated = await storage.update_achievement_cv(
        achievement.id,
        AchievementUpdate(cv="主导大富翁玩法迁移至新渲染管线，覆盖 12 个场景，崩溃率由 0.8% 降至 0.1%"),
    )
    assert updated is not None
    assert updated.cv_status.value == "ready", f"用户编辑被误降级: {updated.unmet_reasons}"


@pytest.mark.asyncio
async def test_llm_generated_ownership_is_still_blocked(temp_db):
    """反向约束：LLM 生成路径（非用户确认）仍然拦 ownership 越级。"""
    from app.core.storage import _provenance_guardrail

    strict = _provenance_guardrail(
        task_title="大富翁玩法迁移",
        outcome="把大富翁玩法从旧引擎迁到新渲染管线",
        reflection="",
        cv="主导大富翁玩法迁移",
        answers={},
        trust_ownership=False,
    )
    trusted = _provenance_guardrail(
        task_title="大富翁玩法迁移",
        outcome="把大富翁玩法从旧引擎迁到新渲染管线",
        reflection="",
        cv="主导大富翁玩法迁移",
        answers={},
        trust_ownership=True,
    )
    assert strict["ownership_violation"] is True
    assert trusted["ownership_violation"] is False


# ===== API 层 =====


def test_api_candidate_lifecycle(client: TestClient):
    created = client.post(
        "/api/candidates",
        json={
            "title": "画布分类题重构",
            "outcome": "分类题改为配置驱动，新题型接入成本从 2 天降到 2 小时",
            "cv": "将分类题重构为配置驱动题库，新题型接入成本由 2 天降至 2 小时",
            "source": "manual",
        },
    )
    assert created.status_code == 200
    candidate = created.json()
    assert candidate["status"] == "pending"

    listed = client.get("/api/candidates").json()
    assert [c["id"] for c in listed] == [candidate["id"]]

    accepted = client.post(f"/api/candidates/{candidate['id']}/accept", json={})
    assert accepted.status_code == 200
    achievement = accepted.json()
    assert achievement["task_id"] is None
    assert achievement["cv_status"] == "ready"

    # 成就列表要带 unmet_reasons 字段（前端靠它解释"还差什么"）
    listed_achievements = client.get("/api/achievements").json()
    assert listed_achievements[0]["unmet_reasons"] == []
    assert listed_achievements[0]["source"] == "manual"


def test_api_confirm_endpoint_can_upgrade(client: TestClient):
    """复现体检报告里的"单向门"：认领后 needs_data，确认后应该能升级。"""
    created = client.post(
        "/api/candidates",
        json={
            "title": "周报里的裸条目",
            "outcome": "把周报条目整理成可复用的成就陈述，覆盖 11 月 4 周共 12 条",
            "source": "weekly_import",
        },
    ).json()
    # 没给 cv → 用 outcome 兜底但仍是兜底句 → needs_data（说得清差什么）
    achievement = client.post(f"/api/candidates/{created['id']}/accept", json={}).json()
    assert achievement["cv_status"] in {"ready", "needs_data"}

    confirmed = client.post(
        f"/api/achievements/{achievement['id']}/confirm",
        json={"cv": "把 11 月 4 周 12 条周报条目整理成可复用的成就陈述"},
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["cv_status"] == "ready"
    assert confirmed.json()["cv_confirmed_at"] is not None


def test_api_bulk_resolve(client: TestClient):
    ids = [
        client.post("/api/candidates", json={"title": f"条目{i}", "outcome": f"完成第 {i} 件事"}).json()["id"]
        for i in range(3)
    ]
    result = client.post(
        "/api/candidates/bulk", json={"accept": ids[:2], "discard": ids[2:]}
    ).json()
    assert result["accepted_count"] == 2
    assert result["discarded_count"] == 1


# ===== 周报导入（不依赖 LLM 的兜底路径）=====


def test_api_weekly_import_fallback_creates_candidates(client: TestClient, monkeypatch):
    """LLM 不可用时也必须能导入 —— 按行拆，宁可粗糙不给"导入失败"。"""

    async def no_llm() -> None:
        return None

    monkeypatch.setattr("app.api.imports.get_verified_client", no_llm)

    response = client.post(
        "/api/imports/weekly",
        json={
            "text": "本周完成：\n- 画布分类题重构，接入成本从 2 天降到 2 小时\n- 情景口语发音评测上线，次日留存 31%→38%",
            "label": "11月第4周",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["used_llm"] is False
    assert payload["created_count"] >= 2
    assert "周报" in payload["report_markdown"]
    assert {c["source"] for c in payload["candidates"]} == {"weekly_import"}


def test_api_weekly_import_dry_run_writes_nothing(client: TestClient, monkeypatch):
    async def no_llm() -> None:
        return None

    monkeypatch.setattr("app.api.imports.get_verified_client", no_llm)
    response = client.post(
        "/api/imports/weekly",
        json={"text": "- 做完了画布分类题重构\n- 上线了发音评测改版", "dry_run": True},
    )
    assert response.status_code == 200
    assert response.json()["created_count"] == 0
    assert client.get("/api/candidates").json() == []