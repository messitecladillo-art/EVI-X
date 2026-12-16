"""Tests for the stateless Python Heavy Empirical & Matplotlib Plotting Bridge."""
from __future__ import annotations

import base64
import math
import random

from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from application.services.heavy_empirical_bridge import run_heavy_empirical_pack
from evix_api.app import create_app
from infrastructure.settings import Settings


def _make_survey_csv(n: int = 180, seed: int = 2026) -> str:
    rng = random.Random(seed)
    lines = [
        "样本号,区域层级,是否享受补贴,作答时长,设施可达性,价格公平感,服务信任度,政策知晓度,风险顾虑,推荐意愿,开放意见反馈"
    ]
    regions = ("核心城区", "近郊片区", "县域乡镇")
    for i in range(1, n + 1):
        reg = regions[i % 3]
        treat = 1 if rng.random() < 0.45 else 0
        dur = int(rng.uniform(75, 290))
        acc = max(1, min(5, round(rng.gauss(3.2 + 0.35 * treat, 0.95))))
        fair = max(1, min(5, round(rng.gauss(3.0 + 0.25 * acc * 0.3, 0.95))))
        trust = max(1, min(5, round(rng.gauss(1.2 + 0.52 * acc + 0.22 * fair + 0.2 * treat, 0.65))))
        aware = max(1, min(5, round(rng.gauss(3.1 + 0.4 * treat, 1.0))))
        risk = max(1, min(5, round(rng.gauss(3.4 - 0.28 * trust, 0.95))))
        intent_raw = 0.45 + 0.42 * acc + 0.36 * trust + 0.18 * fair + 0.24 * treat - 0.14 * risk + rng.gauss(0, 0.55)
        intent = max(1, min(5, round(intent_raw)))
        comment = "希望扩大社区夜间站点并公示透明计价标准" if i % 2 == 0 else "补贴核销流程略繁琐建议一键直抵"
        lines.append(f"R{i:04d},{reg},{treat},{dur},{acc},{fair},{trust},{aware},{risk},{intent},{comment}")
    return "\n".join(lines)


def _local_settings() -> Settings:
    return Settings(
        mode="local_test",
        database_url="postgresql+psycopg://evix:evix@127.0.0.1:55432/evix",
        allowed_origins=["http://127.0.0.1:3180"],
        invited_emails=["researcher@example.test"],
        auth_secret="a1b2c3d4e5f60718293a4b5c6d7e8f90" * 2,
        keyring={"v1": "0f1e2d3c4b5a69788796a5b4c3d2e1f0" * 2},
        mail_mode="fixture",
        provider_mode="fixture",
    )


def test_heavy_empirical_bridge_runs_grand_finals_suite_and_renders_valid_pngs():
    csv_text = _make_survey_csv(n=180, seed=42)
    pack = run_heavy_empirical_pack(
        csv_text=csv_text,
        topic="县域新能源社区充电服务满意度与采纳意愿调研",
        effort_level="champion",
        palette=["#1F4E78", "#0F766E", "#B5802A"],
        max_plots=6,
    )
    assert pack["schema"] == "HeavyEmpiricalPack/v1"
    assert pack["engineSummary"]["modelsExecuted"] >= 6
    assert pack["engineSummary"]["plotsRendered"] >= 4

    methods = {r["method"] for r in pack["heavyResults"]}
    assert "model-pk" in methods
    assert "oster-bounds" in methods
    assert "winsorize-robustness" in methods
    assert "mediation-bootstrap" in methods
    assert "latent-profile" in methods
    assert "fdr-multiplicity" in methods

    # Verify prose quality (no clichés, no p = 0.000)
    for r in pack["heavyResults"]:
        assert r["proseParagraph"]
        assert "值得注意的是" not in r["proseParagraph"]
        assert "双刃剑" not in r["proseParagraph"]
        assert "p = 0.000" not in r["proseParagraph"]
        for m in r["metrics"]:
            if m["value"] is not None:
                assert math.isfinite(m["value"])

    # Verify every illustration is a real PNG within SectionIllustration/v1 limits
    assert len(pack["illustrations"]) == pack["engineSummary"]["plotsRendered"]
    for ill in pack["illustrations"]:
        assert ill["schema"] == "SectionIllustration/v1"
        assert ill["mime"] == "image/png"
        assert 320 <= ill["widthPx"] <= 2400
        assert 200 <= ill["heightPx"] <= 1800
        raw = base64.b64decode(ill["data"])
        assert raw[:8] == b"\x89PNG\r\n\x1a\n"
        assert len(raw) <= 650_000


def test_heavy_empirical_http_route_stateless_and_csrf_protected():
    app = create_app(settings=_local_settings(), engine=create_engine("sqlite:///:memory:"))
    client = TestClient(app)
    csv_text = _make_survey_csv(n=120, seed=7)

    # Cross-site CSRF must be rejected
    blocked = client.post(
        "/api/reports/heavy-empirical-pack",
        json={"csvText": csv_text, "effortLevel": "balanced"},
        headers={"sec-fetch-site": "cross-site"},
    )
    assert blocked.status_code == 403

    # Balanced tier returns fast high-signal pack without requiring session cookie
    res = client.post(
        "/api/reports/heavy-empirical-pack",
        json={"csvText": csv_text, "topic": "社区服务满意度调研", "effortLevel": "balanced", "maxPlots": 3},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["schema"] == "HeavyEmpiricalPack/v1"
    assert body["engineSummary"]["modelsExecuted"] >= 3
    assert body["engineSummary"]["plotsRendered"] >= 2
    assert res.headers.get("cache-control") == "no-store"
