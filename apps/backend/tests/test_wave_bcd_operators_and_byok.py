"""Regression & security tests for EVI-X 2.0 Wave B (48-stage heavy operators & single-operator)
and Wave C (Stateless Sovereign BYOK SSRF guard & key non-leakage).
"""
from __future__ import annotations

import math
import random
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from application.services.byok_bridge import validate_byok_config
from application.services.heavy_empirical_bridge import (
    run_heavy_empirical_pack,
    run_single_heavy_operator,
)
from evix_api.app import create_app
from infrastructure.settings import Settings
from shared.errors import ApiError


def _synthetic_wuhan_like_csv(n: int = 160) -> str:
    rng = random.Random(2026)
    lines = [
        "受访者编号,学历层次,城市片区,是否领取技能补贴,是否推荐就业,技能可迁移性,社会尊严感知,社保与权益保障,晋升路径透明,周均工时,薪酬回报公平,总体职业满意度,作答时长秒"
    ]
    edus = ["本科", "高职大专", "研究生"]
    areas = ["光谷片区", "武昌片区", "汉口片区"]
    for i in range(n):
        treat = 1 if rng.random() < 0.48 else 0
        x1 = max(1, min(5, round(rng.gauss(3.2 + 0.45 * treat, 0.9))))
        x2 = max(1, min(5, round(rng.gauss(2.9 + 0.35 * x1 * 0.25 + 0.3 * treat, 0.85))))
        x3 = max(1, min(5, round(rng.gauss(3.1 + 0.3 * treat, 0.9))))
        x4 = max(1, min(5, round(rng.gauss(3.0 + 0.25 * x1 * 0.2, 0.9))))
        x5 = round(rng.gauss(46.0 - 2.0 * treat, 6.5), 1)
        x6 = max(1, min(5, round(rng.gauss(3.0 + 0.35 * treat, 0.9))))
        y_raw = 0.8 + 0.36 * x1 + 0.28 * x2 + 0.22 * x3 + 0.14 * x4 + 0.15 * x6 + 0.32 * treat + rng.gauss(0, 0.45)
        y = max(1, min(5, round(y_raw)))
        rec = 1 if (y_raw + rng.gauss(0, 0.3)) >= 3.3 else 0
        dur = rng.randint(95, 420)
        lines.append(
            f"R{i+1:04d},{edus[i % 3]},{areas[i % 3]},{treat},{rec},{x1},{x2},{x3},{x4},{x5},{x6},{y},{dur}"
        )
    return "\n".join(lines)


def _local_test_app():
    settings = Settings(
        mode="local_test",
        database_url="postgresql+psycopg://evix:evix@127.0.0.1:55432/evix",
        allowed_origins=["http://127.0.0.1:3180"],
        invited_emails=["researcher@example.test"],
        auth_secret="a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        keyring={"v1": "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0"},
        active_key_id="v1",
        mail_mode="fixture",
        provider_mode="fixture",
    )
    engine = create_engine("sqlite+pysqlite:///:memory:")
    return create_app(settings=settings, engine=engine)


def test_wave_b_champion_pack_runs_expanded_48_stage_models_and_plots():
    csv_txt = _synthetic_wuhan_like_csv(160)
    pack = run_heavy_empirical_pack(
        csv_text=csv_txt,
        topic="武汉市大学生新蓝领职业满意度实证调查",
        effort_level="champion",
    )
    assert pack["schema"] == "HeavyEmpiricalPack/v1"
    methods = {r["method"] for r in pack["heavyResults"]}
    assert "fornell-larcker" in methods
    assert "aipw-evalue" in methods
    assert "fourway-decomp" in methods
    assert "uplift-qini" in methods
    assert len(pack["heavyResults"]) >= 11
    assert len(pack["illustrations"]) >= 9


def test_wave_b_single_operator_endpoint_and_csrf():
    app = _local_test_app()
    csv_txt = _synthetic_wuhan_like_csv(120)
    with TestClient(app, raise_server_exceptions=False) as client:
        # Cross-site rejected
        r403 = client.post(
            "/api/reports/run-single-operator",
            json={"csvText": csv_txt, "operatorId": "fornell-larcker"},
            headers={"sec-fetch-site": "cross-site"},
        )
        assert r403.status_code == 403

        # Valid single-operator run returns 1 result + 1 PNG illustration
        r200 = client.post(
            "/api/reports/run-single-operator",
            json={"csvText": csv_txt, "operatorId": "fornell-larcker"},
        )
        assert r200.status_code == 200
        body = r200.json()
        assert body["schema"] == "HeavyEmpiricalPack/v1"
        assert len(body["heavyResults"]) == 1
        assert body["heavyResults"][0]["method"] == "fornell-larcker"
        assert len(body["illustrations"]) == 1
        assert body["illustrations"][0]["mime"] == "image/png"

        # Unknown operator rejected cleanly with 400
        r400 = client.post(
            "/api/reports/run-single-operator",
            json={"csvText": csv_txt, "operatorId": "drop_table_hack"},
        )
        assert r400.status_code == 400


@pytest.mark.parametrize(
    "bad_cfg",
    [
        {"provider": "openai", "baseUrl": "http://169.254.169.254/latest/meta-data", "model": "gpt-4o", "apiKey": "sk-1234567890"},
        {"provider": "openai", "baseUrl": "http://192.168.1.10:8000/v1", "model": "gpt-4o", "apiKey": "sk-1234567890"},
        {"provider": "openai", "baseUrl": "http://10.0.0.5:8000/v1", "model": "gpt-4o", "apiKey": "sk-1234567890"},
        {"provider": "openai", "baseUrl": "file:///etc/passwd", "model": "gpt-4o", "apiKey": "sk-1234567890"},
        {"provider": "deepseek", "baseUrl": "https://evil.attacker.invalid/v1", "model": "deepseek-chat", "apiKey": "sk-1234567890"},
        {"provider": "deepseek", "baseUrl": "https://user:pass@api.deepseek.com/v1", "model": "deepseek-chat", "apiKey": "sk-1234567890"},
        {"provider": "ollama", "baseUrl": "http://127.0.0.1:22/v1", "model": "qwen2.5:14b", "apiKey": ""},
        {"provider": "ollama", "baseUrl": "http://127.0.0.1:11434/v1/../admin", "model": "qwen2.5:14b", "apiKey": ""},
        {"provider": "deepseek", "baseUrl": "https://api.deepseek.com/v1", "model": "deepseek-chat", "apiKey": "short"},
    ],
)
def test_wave_c_byok_ssrf_and_key_guard_rejects_unsafe_configs(bad_cfg):
    with pytest.raises(ApiError) as exc_info:
        validate_byok_config(bad_cfg)
    assert exc_info.value.status == 422


def test_wave_c_byok_allows_official_cloud_and_local_ollama_only():
    cloud = validate_byok_config(
        {
            "provider": "deepseek",
            "baseUrl": "https://api.deepseek.com/v1",
            "model": "deepseek-chat",
            "apiKey": "sk-test-valid-secret-key-0001",
        }
    )
    assert cloud["baseUrl"] == "https://api.deepseek.com/v1"

    gem = validate_byok_config(
        {
            "provider": "gemini",
            "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
            "model": "gemini-2.5-pro",
            "apiKey": "AIzaSySyntheticValidKey00001",
        }
    )
    assert gem["provider"] == "gemini"

    local = validate_byok_config(
        {
            "provider": "ollama",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "model": "qwen2.5:14b",
            "apiKey": "",
        }
    )
    assert local["baseUrl"] == "http://127.0.0.1:11434/v1"


def test_wave_c_byok_routes_reject_ssrf_and_never_leak_key():
    app = _local_test_app()
    secret = "sk-ultra-secret-canary-token-999999"
    with TestClient(app, raise_server_exceptions=False) as client:
        for path in ("/api/reports/byok-ping", "/api/reports/byok-selection", "/api/reports/byok-author"):
            res = client.post(
                path,
                json={
                    "byok": {
                        "provider": "openai",
                        "baseUrl": "http://169.254.169.254/latest/meta-data",
                        "model": "gpt-4o",
                        "apiKey": secret,
                    },
                    "action": "deai",
                    "selectedText": "测试段落文本",
                    "topic": "测试课题",
                    "sections": [{"id": "s1", "title": "一、引言", "body": "内容"}],
                },
            )
            assert res.status_code == 422
            assert secret not in res.text
