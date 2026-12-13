"""Permanent CI guard for IDE Harness v2 SSE streaming, tenant-isolated spill pagination, and 24-topic Multi-LoRA distillation."""
from __future__ import annotations

import ast
from datetime import timedelta
import hashlib
import json
from pathlib import Path
import random
import re
from typing import Any

from fastapi.testclient import TestClient
import httpx
from sqlalchemy import create_engine, event
from sqlalchemy.pool import StaticPool

from application.services.ide_pipeline import (
    _CURATED_VERIFIED_LITERATURE,
    search_verified_ide_literature,
)
from application.services.managed_compute import (
    ACTION_TO_LORA_MODEL,
    describe_multi_lora_routing_table,
)
from evix_api.app import create_app
from infrastructure.database.models import (
    Base,
    Member,
    Project,
    Session as DbSessionModel,
    Team,
    User,
    now,
)
from infrastructure.security import keyed
from infrastructure.settings import Settings
from multi_agent.harness import (
    COMPETITION_DISTILLATION_TOPICS,
    CORPUS_STRUCTURAL_ARCHETYPES,
    FATAL_CORPUS_PITFALLS,
    LORA_ADAPTER_ROLES,
    SERVED_VLLM_LORA_MODULES,
    build_distillation_scenario_sandbox,
    distill_batch_trajectories,
    find_prose_hygiene_issues,
    load_corpus_skill_digest,
    score_national_award_prose,
)

TRUSTED_ORIGIN = "http://127.0.0.1:3180"
TEAM_A_ID = "11111111-1111-4111-8111-111111111111"
PROJECT_A_ID = "22222222-2222-4222-8222-222222222222"
USER_A_ID = "33333333-3333-4333-8333-333333333333"

TEAM_B_ID = "44444444-4444-4444-8444-444444444444"
PROJECT_B_ID = "55555555-5555-4555-8555-555555555555"
USER_B_ID = "66666666-6666-4666-8666-666666666666"

_FORBIDDEN_BRACKETS_RE = re.compile(r"[\u3010\u3011\u300c\u300d\u300e\u300f]")
_BANNED_JARGON_RE = re.compile(
    r"\b(?:ReAct|EpistemicGraph|RunLease|BYOK|Bento|Atypica|DAG)\b"
    r"|沙盒|算子|认知图谱|有向无环图|有向图|大语言模型|大模型",
    re.IGNORECASE,
)
_RAW_HOST_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_])[A-Za-z]:(?:\\|/(?!/))[^\s\"'<>，。；：！？（）()]+"
    r"|(?<![A-Za-z0-9_/.])/(?:tmp|Users|home|var|private|etc|opt|root)/[^\s\"'<>，。；：！？（）()]*",
    re.IGNORECASE,
)
_PII_OR_SECRET_LEAK_RE = re.compile(
    r"\bsk-[A-Za-z0-9_-]{16,}\b"
    r"|(?<![0-9A-Za-z_-])1[3-9]\d{9}(?![0-9A-Za-z_-])"
    r"|(?<![0-9A-Za-z_-])\d{17}[0-9Xx](?![0-9A-Za-z_-])"
)


def _make_sqlite_engine():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    def _on_connect(dbapi_conn, _rec):
        dbapi_conn.create_function("set_config", 3, lambda _k, val, _l: val)
        dbapi_conn.create_function("pg_advisory_xact_lock", 1, lambda _lock_id: 1)

    event.listen(engine, "connect", _on_connect)
    Base.metadata.create_all(engine)
    return engine


def _make_settings(tmp_path: Path) -> Settings:
    return Settings(
        mode="local_test",
        database_url="postgresql+psycopg://evix_user:test_pw@127.0.0.1:55432/evix_test",
        allowed_origins=[TRUSTED_ORIGIN],
        invited_emails=["tenant_a@example.test", "tenant_b@example.test"],
        auth_secret="a1b2c3d4e5f60718293a4b5c6d7e8f90" * 2,
        keyring={"v1": "0f1e2d3c4b5a69788796a5b4c3d2e1f0" * 2},
        mail_mode="fixture",
        provider_mode="fixture",
        sav_temp_dir=tmp_path / "sav-ide-harness",
        preflight_temp_dir=tmp_path / "preflight-ide-harness",
    )


def _seed_two_tenants(engine, settings: Settings, monkeypatch) -> dict[str, tuple[str, str]]:
    ts = now().replace(tzinfo=None)
    monkeypatch.setattr("evix_api.dependencies.now", lambda: ts)

    cookie_a = "ide-harness-tenant-a-session-012345"
    csrf_a = "ide-harness-csrf-tenant-a"
    cookie_b = "ide-harness-tenant-b-session-678901"
    csrf_b = "ide-harness-csrf-tenant-b"

    with engine.begin() as conn:
        conn.execute(
            User.__table__.insert(),
            [
                {"id": USER_A_ID, "email": "tenant_a@example.test", "created_at": ts},
                {"id": USER_B_ID, "email": "tenant_b@example.test", "created_at": ts},
            ],
        )
        conn.execute(
            DbSessionModel.__table__.insert(),
            [
                {
                    "user_id": USER_A_ID,
                    "token_hash": keyed(settings, "session/v1", cookie_a),
                    "csrf": csrf_a,
                    "expires_at": ts + timedelta(days=30),
                    "revoked_at": None,
                },
                {
                    "user_id": USER_B_ID,
                    "token_hash": keyed(settings, "session/v1", cookie_b),
                    "csrf": csrf_b,
                    "expires_at": ts + timedelta(days=30),
                    "revoked_at": None,
                },
            ],
        )
        conn.execute(
            Team.__table__.insert(),
            [
                {"id": TEAM_A_ID, "name": "租户甲调研组"},
                {"id": TEAM_B_ID, "name": "租户乙调研组"},
            ],
        )
        conn.execute(
            Member.__table__.insert(),
            [
                {"team_id": TEAM_A_ID, "user_id": USER_A_ID, "role": "owner"},
                {"team_id": TEAM_B_ID, "user_id": USER_B_ID, "role": "owner"},
            ],
        )
        conn.execute(
            Project.__table__.insert(),
            [
                {
                    "id": PROJECT_A_ID,
                    "team_id": TEAM_A_ID,
                    "title": "社区智慧助餐实证项目",
                    "revision": 1,
                    "questionnaire_revision": 0,
                    "created_at": ts,
                },
                {
                    "id": PROJECT_B_ID,
                    "team_id": TEAM_B_ID,
                    "title": "异租户隔离验证项目",
                    "revision": 1,
                    "questionnaire_revision": 0,
                    "created_at": ts,
                },
            ],
        )

    return {"a": (cookie_a, csrf_a), "b": (cookie_b, csrf_b)}


def _parse_sse_stream(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_type = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_type = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:") :].strip())
        if data_lines:
            events.append((ev_type, json.loads("\n".join(data_lines))))
    return events


def _assert_zero_prose_leaks(raw_wire: str, *, label: str) -> None:
    assert _FORBIDDEN_BRACKETS_RE.search(raw_wire) is None, f"{label} leaked forbidden brackets: {raw_wire[:400]}"
    assert _BANNED_JARGON_RE.search(raw_wire) is None, f"{label} leaked banned jargon: {raw_wire[:400]}"
    assert _RAW_HOST_PATH_RE.search(raw_wire) is None, f"{label} leaked raw host path: {raw_wire[:400]}"


def _build_planted_csv_text() -> str:
    rng = random.Random(20261215)
    lines = ["respondent_id,duration_sec,attention_trap,group_tier,trust_1,trust_2,trust_3,trust_rev,ease_main,ease_twin,adopt_score"]
    # 2 speeders + 2 straightliners
    lines.append("R001,25,4,城区,4,4,5,2,4,3.95,4.1")
    lines.append("R002,32,4,乡镇,3,4,4,2,3,3.05,3.4")
    lines.append("R003,180,4,城区,3,3,3,3,3,3.00,3.0")
    lines.append("R004,195,4,乡镇,4,4,4,4,4,4.00,4.0")

    for i in range(1, 76):
        grp = "城区" if i % 2 == 0 else "乡镇"
        base = 1.4 + (i % 8) * 0.44
        t1 = max(1, min(5, int(round(base + rng.gauss(0.0, 0.3)))))
        t2 = max(1, min(5, int(round(base + rng.gauss(0.0, 0.3)))))
        t3 = max(1, min(5, int(round(base + rng.gauss(0.0, 0.3)))))
        t_rev = max(1, min(5, int(round(6.0 - ((t1 + t2 + t3) / 3.0) + rng.gauss(0.0, 0.25)))))
        ease = max(1, min(5, int(round(1.6 + 0.65 * ((t1 + t2 + t3) / 3.0 - 1.3) + rng.gauss(0.0, 0.4)))))
        if len({t1, t2, t3, t_rev, ease}) <= 1:
            t3 = 4 if t3 == 3 else 3
        twin = round(max(1.0, min(5.0, ease * 0.98 + rng.gauss(0.0, 0.05))), 2)
        latent = (t1 + t2 + t3) / 3.0
        adopt = round(max(1.0, min(5.0, 1.1 + 0.58 * latent + 0.28 * ease + (0.35 if grp == "城区" else 0.0) + rng.gauss(0.0, 0.22))), 2)
        lines.append(f"R{i + 10:03d},{150 + i},4,{grp},{t1},{t2},{t3},{t_rev},{ease},{twin},{adopt}")
    return "\n".join(lines) + "\n"


def test_ide_harness_stream_auth_csrf_csv_ptc_and_tenant_isolated_spills(tmp_path: Path, monkeypatch) -> None:
    engine = _make_sqlite_engine()
    settings = _make_settings(tmp_path)
    creds = _seed_two_tenants(engine, settings, monkeypatch)
    cookie_a, csrf_a = creds["a"]
    cookie_b, csrf_b = creds["b"]

    app = create_app(settings=settings, engine=engine)
    try:
        # 1. Unauthenticated requests -> 401
        with TestClient(app, raise_server_exceptions=False) as anon:
            r_unauth_stream = anon.post(
                "/api/ide/harness-stream",
                headers={"Origin": TRUSTED_ORIGIN},
                json={"prompt": "@统计与因果建模 执行信度与稳健回归检验"},
            )
            assert r_unauth_stream.status_code == 401
            assert r_unauth_stream.json()["error"]["code"] == "session_required"

            r_unauth_spill = anon.get("/api/ide/spills", params={"spill_uri": "spill://sha256-0123456789abcdef"})
            assert r_unauth_spill.status_code == 401
            assert r_unauth_spill.json()["error"]["code"] == "session_required"

        # 2. Authenticated Tenant A: CSRF guard, Content-Type/JSON pre-stream validation, project ownership guard
        with TestClient(app, raise_server_exceptions=False) as client_a:
            client_a.cookies.set(settings.cookie_name, cookie_a)

            r_no_csrf = client_a.post(
                "/api/ide/harness-stream",
                headers={"Origin": TRUSTED_ORIGIN},
                json={"prompt": "@统计与因果建模"},
            )
            assert r_no_csrf.status_code == 403
            assert r_no_csrf.json()["error"]["code"] == "csrf_required"

            auth_headers_a = {"Origin": TRUSTED_ORIGIN, "X-CSRF-Token": csrf_a}

            r_bad_ct = client_a.post(
                "/api/ide/harness-stream",
                headers={**auth_headers_a, "Content-Type": "text/plain"},
                content=b'{"prompt":"test"}',
            )
            assert r_bad_ct.status_code == 415
            assert r_bad_ct.json()["error"]["code"] == "unsupported_media_type"

            r_foreign_proj = client_a.post(
                "/api/ide/harness-stream",
                headers=auth_headers_a,
                json={"prompt": "@统计与因果建模", "projectId": PROJECT_B_ID},
            )
            assert r_foreign_proj.status_code == 404
            assert r_foreign_proj.json()["error"]["code"] == "not_found"

            # 3. Full live SSE stream with planted CSV
            csv_payload = _build_planted_csv_text()
            r_stream = client_a.post(
                "/api/ide/harness-stream",
                headers=auth_headers_a,
                json={
                    "prompt": "@统计与因果建模 请执行四阶数据清洗、量表信度纯化与共线性稳健回归建模",
                    "projectId": PROJECT_A_ID,
                    "projectTitle": "社区智慧助餐实证项目",
                    "csvText": csv_payload,
                },
            )
            assert r_stream.status_code == 200, r_stream.text
            assert r_stream.headers["content-type"].startswith("text/event-stream")
            assert r_stream.headers.get("cache-control") == "no-store"
            assert r_stream.headers.get("x-content-type-options") == "nosniff"

            _assert_zero_prose_leaks(r_stream.text, label="POST /api/ide/harness-stream SSE wire")
            events = _parse_sse_stream(r_stream.text)
            event_types = [etype for etype, _ in events]

            assert event_types[0] == "plan_ready"
            assert "step_progress" in event_types
            assert "ptc_subcall" in event_types
            assert "spill_archived" in event_types
            assert event_types[-1] == "completed"

            subcalls = [payload for etype, payload in events if etype == "ptc_subcall"]
            subcall_tools = [s["tool"] for s in subcalls]
            assert subcall_tools[0] == "inspect_distribution"
            # Automatic CITC branch + automatic HIGH_VIF -> Ridge branch inside PTC
            assert subcall_tools.count("purify_scale_reliability") == 2
            assert subcall_tools.count("fit_linear_regression") == 2

            spills = [payload for etype, payload in events if etype == "spill_archived"]
            assert len(spills) >= 2
            dist_spill = next(s for s in spills if s["toolName"] == "inspect_distribution")
            assert dist_spill["uri"].startswith("spill://sha256-")
            assert dist_spill["totalRows"] >= 20

            completed = events[-1][1]
            assert completed["status"] == "completed"
            assert completed["harnessVersion"] == "2.0"
            assert completed["engine"] == "backend-harness-v2"
            assert completed["prefixCachePreserved"] is True
            assert completed["receiptAuditPassed"] is True
            assert completed["ptcSubCallCount"] == len(subcalls)
            assert len(completed["snapshotIds"]) >= 4
            assert len(completed["spillRefs"]) == len(spills)
            assert len(completed["registeredResults"]) >= 4

            lora_routes = completed["specialistLoraRoutes"]
            assert set(lora_routes.keys()) == {
                "topicFraming",
                "dataCleaningQc",
                "statPtcModeling",
                "academicWriting",
                "redTeamReviewer",
            }
            assert lora_routes["topicFraming"]["standardAdapter"] == "evix-core-14b"
            assert lora_routes["dataCleaningQc"]["standardAdapter"] == "evix-stat-ptc-14b"
            assert lora_routes["statPtcModeling"]["standardAdapter"] == "evix-stat-ptc-14b"
            assert lora_routes["academicWriting"]["standardAdapter"] == "evix-writer-v3-14b"
            assert lora_routes["academicWriting"]["flagshipAdapter"] == "evix-humanizer-14b"
            assert lora_routes["redTeamReviewer"]["standardAdapter"] == "evix-critic-v2-14b"

            assert ACTION_TO_LORA_MODEL["ide_harness_ptc"] == ("evix-stat-ptc-14b", "evix-core-14b")
            assert ACTION_TO_LORA_MODEL["award_skeleton_rewrite"] == ("evix-writer-v3-14b", "evix-humanizer-14b")
            routing_table = describe_multi_lora_routing_table(settings)
            assert set(routing_table.keys()) == set(lora_routes.keys())

            # 4. Paginate rows 0..10 and 10..20 via GET /api/ide/spills
            r_invalid_uri = client_a.get("/api/ide/spills", params={"spill_uri": "file:///etc/passwd"})
            assert r_invalid_uri.status_code == 422
            assert r_invalid_uri.json()["error"]["code"] == "invalid_spill_uri"

            r_page1 = client_a.get(
                "/api/ide/spills",
                params={"spill_uri": dist_spill["uri"], "row_offset": 0, "row_limit": 10},
            )
            assert r_page1.status_code == 200, r_page1.text
            assert r_page1.headers.get("cache-control") == "no-store"
            assert r_page1.headers.get("x-content-type-options") == "nosniff"
            _assert_zero_prose_leaks(r_page1.text, label="GET /api/ide/spills page 1")
            p1 = r_page1.json()
            assert p1["spillUri"] == dist_spill["uri"]
            assert p1["mode"] == "table_page"
            assert p1["rowOffset"] == 0
            assert p1["rowLimit"] == 10
            assert len(p1["rows"]) == 10
            assert p1["totalRows"] >= 20
            assert p1["hasMore"] is True
            assert p1["nextRowOffset"] == 10
            assert p1["snapshotId"] == dist_spill["snapshotId"]

            r_page2 = client_a.get(
                "/api/ide/spills",
                params={"spill_uri": dist_spill["uri"], "row_offset": 10, "row_limit": 10},
            )
            assert r_page2.status_code == 200, r_page2.text
            _assert_zero_prose_leaks(r_page2.text, label="GET /api/ide/spills page 2")
            p2 = r_page2.json()
            assert p2["rowOffset"] == 10
            assert len(p2["rows"]) == 10
            assert p1["rows"] != p2["rows"]

            # Field path slice inspection also works cleanly
            r_field = client_a.get(
                "/api/ide/spills",
                params={"spill_uri": dist_spill["uri"], "field_path": "metrics"},
            )
            assert r_field.status_code == 200
            assert r_field.json()["mode"] == "field_slice"
            assert r_field.json()["fieldPath"] == "metrics"

            # 5. Empty-state benchmark fallback (no CSV uploaded)
            r_empty_csv = client_a.post(
                "/api/ide/harness-stream",
                headers=auth_headers_a,
                json={"prompt": "@全流程成稿 启动多步条件统计核验"},
            )
            assert r_empty_csv.status_code == 200
            _assert_zero_prose_leaks(r_empty_csv.text, label="Empty-state benchmark SSE stream")
            bench_events = _parse_sse_stream(r_empty_csv.text)
            assert bench_events[-1][0] == "completed"
            assert bench_events[-1][1]["receiptAuditPassed"] is True
            assert len(bench_events[-1][1]["spillRefs"]) >= 2

        # 6. Strict cross-tenant isolation: Tenant B MUST get 404 on Tenant A's spill_uri
        with TestClient(app, raise_server_exceptions=False) as client_b:
            client_b.cookies.set(settings.cookie_name, cookie_b)
            r_cross_tenant = client_b.get(
                "/api/ide/spills",
                params={"spill_uri": dist_spill["uri"], "row_offset": 0, "row_limit": 10},
            )
            assert r_cross_tenant.status_code == 404
            assert r_cross_tenant.json()["error"]["code"] == "spill_not_found"
            _assert_zero_prose_leaks(r_cross_tenant.text, label="Cross-tenant 404 error")

            # Even after Tenant B initializes their own spill store with a distinct CSV, Tenant A's URI stays 404
            r_b_init = client_b.post(
                "/api/ide/harness-stream",
                headers={"Origin": TRUSTED_ORIGIN, "X-CSRF-Token": csrf_b},
                json={
                    "prompt": "@统计与因果建模 独立租户检验",
                    "csvText": "group,s1,s2,y\n甲,2,3,2.5\n乙,4,5,4.6\n甲,1,2,1.8\n乙,5,4,4.8\n甲,3,2,2.4\n乙,4,4,4.2\n甲,2,2,2.1\n乙,5,5,4.9\n",
                },
            )
            assert r_b_init.status_code == 200
            r_cross_after = client_b.get(
                "/api/ide/spills",
                params={"spill_uri": dist_spill["uri"], "row_offset": 0, "row_limit": 10},
            )
            assert r_cross_after.status_code == 404
            assert r_cross_after.json()["error"]["code"] == "spill_not_found"
    finally:
        engine.dispose()


def test_24_topic_multi_lora_batch_distiller_receipts_dpo_and_hygiene(tmp_path: Path) -> None:
    assert len(COMPETITION_DISTILLATION_TOPICS) == 24
    scenario0, sandbox0 = build_distillation_scenario_sandbox(0)
    assert 85 <= scenario0.respondent_count <= 140
    assert len(sandbox0.raw_responses) == scenario0.respondent_count

    out_dir = tmp_path / "distill"
    manifest = distill_batch_trajectories(out_dir, count=24)

    assert manifest["schemaVersion"] == "HarnessMultiLoraDistillationManifest/v1"
    assert manifest["scenarioCount"] == 24
    assert manifest["allReceiptsVerified"] is True
    assert manifest["sftCount"] == 24
    assert manifest["dpoPairCount"] >= 8
    assert manifest["totalSnapshotsVerified"] >= 140
    assert len(manifest["domainCoverage"]) >= 12
    assert len(manifest["trapCoverage"]) >= 6
    assert all(item["receiptAuditPassed"] is True for item in manifest["scenarios"])

    manifest_file = out_dir / "distillation_manifest.json"
    assert manifest_file.is_file()
    on_disk_manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    assert on_disk_manifest == manifest

    # Verify Golden SFT JSONL
    sft_file = out_dir / "golden_sft_trajectories.jsonl"
    assert sft_file.is_file()
    sft_raw = sft_file.read_bytes()
    assert b"\r" not in sft_raw
    assert hashlib.sha256(sft_raw).hexdigest() == manifest["shardDigests"]["golden_sft_trajectories.jsonl"]
    sft_lines = sft_raw.decode("utf-8").splitlines()
    assert len(sft_lines) == 24

    # Verify Reviewer-Rework DPO preference pairs JSONL
    dpo_file = out_dir / "dpo_preference_pairs.jsonl"
    assert dpo_file.is_file()
    dpo_raw = dpo_file.read_bytes()
    assert b"\r" not in dpo_raw
    assert hashlib.sha256(dpo_raw).hexdigest() == manifest["shardDigests"]["dpo_preference_pairs.jsonl"]
    dpo_lines = dpo_raw.decode("utf-8").splitlines()
    assert len(dpo_lines) == manifest["dpoPairCount"] >= 8
    for raw_line in dpo_lines:
        pair = json.loads(raw_line)
        assert pair["prompt"].strip()
        assert pair["rejected"].strip()
        assert pair["chosen"].strip()
        assert pair["critique"].strip()
        assert pair["rejected"] != pair["chosen"]

    # Verify all 5 Multi-LoRA JSONL shards + 205-Corpus enriched counts + strict hygiene / zero PII / zero jargon
    corpus_digest = load_corpus_skill_digest()
    assert corpus_digest["corpusReportCount"] == 205
    assert corpus_digest["corpusTotalPages"] == 18148
    assert corpus_digest["verbatimCopyForbidden"] is True
    assert len(CORPUS_STRUCTURAL_ARCHETYPES) == 6
    assert len(FATAL_CORPUS_PITFALLS) == 11

    expected_role_counts = {
        "lora_topic_framing": 24,
        "lora_data_cleaning_qc": 24,
        "lora_stat_ptc_modeling": 24,
        "lora_academic_writing": 96,   # 24 base + 72 corpus-skeleton (24 abstracts + 24 table weaves + 24 actions)
        "lora_redteam_reviewer": 60,   # 24 base + 36 needle audits (24 11-pitfall defects + 12 zero-defect controls)
    }
    for role in LORA_ADAPTER_ROLES:
        expected_cnt = expected_role_counts[role]
        assert manifest["perLoraCounts"][role] == expected_cnt
        shard_path = out_dir / "by_lora" / f"{role}.jsonl"
        assert shard_path.is_file()
        raw_bytes = shard_path.read_bytes()
        assert b"\r" not in raw_bytes
        assert hashlib.sha256(raw_bytes).hexdigest() == manifest["shardDigests"][f"by_lora/{role}.jsonl"]
        shard_lines = raw_bytes.decode("utf-8").splitlines()
        assert len(shard_lines) == expected_cnt
        for ln in shard_lines:
            assert _PII_OR_SECRET_LEAK_RE.search(ln) is None
            entry = json.loads(ln)
            assert entry["lora_role"] == role
            assert isinstance(entry["conversations"], list) and len(entry["conversations"]) >= 3
            for turn in entry["conversations"]:
                issues = find_prose_hygiene_issues(str(turn.get("value") or ""), check_zero_p=True)
                assert issues == [], f"Hygiene issues in {role}: {issues}"

    # Verify 24 single-page abstracts stay strictly inside 900..1020 chars (zero 1051..1450 dead-zone!)
    writing_entries = [
        json.loads(ln)
        for ln in (out_dir / "by_lora" / "lora_academic_writing.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    abstract_entries = [e for e in writing_entries if e.get("corpus_task") == "single_page_5step_abstract"]
    assert len(abstract_entries) == 24
    for abs_e in abstract_entries:
        abs_txt = str(abs_e["conversations"][-1]["value"])
        assert 900 <= len(abs_txt) <= 1020
        assert abs_txt.splitlines()[-1].startswith("关键词：")

    # Verify 24 Writing Style DPO pairs (burstiness rhythm, zero clichés, causal restraint, 100% number retention)
    style_dpo_path = out_dir / "writing_style_dpo_pairs.jsonl"
    assert style_dpo_path.is_file()
    style_lines = style_dpo_path.read_text(encoding="utf-8").splitlines()
    assert len(style_lines) == 24
    for ln in style_lines:
        pair = json.loads(ln)
        c_score = score_national_award_prose(pair["chosen"])
        r_score = score_national_award_prose(pair["rejected"])
        assert c_score["passed_national_award_gate"] is True
        assert c_score["cliche_count"] == 0
        assert c_score["causal_overreach_count"] == 0
        assert c_score["burstiness_std"] >= 20.0
        assert r_score["passed_national_award_gate"] is False
        assert r_score["cliche_count"] > 0 and r_score["causal_overreach_count"] > 0

    # Verify 24 Red-Team Needle DPO pairs (all 11 fatal corpus pitfalls + zero-FP clean controls)
    redteam_entries = [
        json.loads(ln)
        for ln in (out_dir / "by_lora" / "lora_redteam_reviewer.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    clean_sft_controls = [e for e in redteam_entries if e.get("verdict") == "PASS_ZERO_DEFECT"]
    assert len(clean_sft_controls) == 12
    covered_sft_pitfalls = {e.get("pitfall_code") for e in redteam_entries if e.get("verdict") == "REJECT_FATAL_PITFALL"}
    assert covered_sft_pitfalls == {p["code"] for p in FATAL_CORPUS_PITFALLS}

    needle_dpo_path = out_dir / "redteam_needle_dpo_pairs.jsonl"
    assert needle_dpo_path.is_file()
    needle_lines = [json.loads(ln) for ln in needle_dpo_path.read_text(encoding="utf-8").splitlines()]
    assert len(needle_lines) == 24
    assert sum(1 for p in needle_lines if p.get("verdict") == "PASS_ZERO_DEFECT") == 6
    assert sum(1 for p in needle_lines if p.get("verdict") == "REJECT_FATAL_PITFALL") == 18

    # Verify Turnkey Training & vLLM Multi-LoRA Serving Pack
    pack_files = manifest["trainingPackFiles"]
    assert len(pack_files) == 11
    for rel_key, expected_sha in pack_files.items():
        fpath = out_dir / rel_key
        assert fpath.is_file(), f"Missing training pack file: {rel_key}"
        fbytes = fpath.read_bytes()
        assert b"\r" not in fbytes
        assert hashlib.sha256(fbytes).hexdigest() == expected_sha

    ds_info = json.loads((out_dir / "training_pack" / "dataset_info.json").read_text(encoding="utf-8"))
    assert len(ds_info) == 9
    for ds_key, ds_meta in ds_info.items():
        resolved_jsonl = (out_dir / "training_pack" / ds_meta["file_name"]).resolve()
        assert resolved_jsonl.is_file(), f"Unresolved dataset_info target for {ds_key}: {resolved_jsonl}"
        assert hashlib.sha256(resolved_jsonl.read_bytes()).hexdigest() == ds_meta["sha256"]

    unsloth_src = (out_dir / "training_pack" / "unsloth_train_multi_lora.py").read_text(encoding="utf-8")
    ast.parse(unsloth_src)

    sh_src = (out_dir / "training_pack" / "serve_vllm_multi_lora.sh").read_text(encoding="utf-8")
    ps1_src = (out_dir / "training_pack" / "serve_vllm_multi_lora.ps1").read_text(encoding="utf-8")
    assert "--enable-lora" in sh_src and "--enable-lora" in ps1_src
    for served_mod in SERVED_VLLM_LORA_MODULES:
        assert f"{served_mod}=" in sh_src
        assert f"{served_mod}=" in ps1_src


_REQUIRED_REFERENCE_FIELDS: tuple[str, ...] = (
    "id",
    "type",
    "authors",
    "title",
    "source",
    "publisher",
    "place",
    "year",
    "volume",
    "issue",
    "pages",
    "edition",
    "date",
    "accessed",
    "url",
    "doi",
    "number",
    "text",
)
_ALLOWED_REFERENCE_KEYS = frozenset({*_REQUIRED_REFERENCE_FIELDS, "verification", "locator"})
_CTRL_OR_NEWLINE_RE = re.compile(r"[\x00-\x1f\x7f\ud800-\udfff]")


def _assert_valid_reference_entries(entries: list[dict[str, Any]]) -> None:
    assert len(entries) >= 1
    seen_ids: set[str] = set()
    for entry in entries:
        assert set(entry.keys()) == _ALLOWED_REFERENCE_KEYS
        for req_k in _REQUIRED_REFERENCE_FIELDS:
            assert req_k in entry
        assert entry["type"] in {"J", "M", "D", "C", "R", "N", "S", "EB/OL", "other"}
        assert entry["verification"] in {"metadata_only", "verified"}
        assert isinstance(entry["authors"], list) and 1 <= len(entry["authors"]) <= 30
        assert entry["id"].strip() and entry["id"] not in seen_ids
        seen_ids.add(entry["id"])
        for a in entry["authors"]:
            assert isinstance(a, str) and a.strip() and len(a) <= 120
            assert _CTRL_OR_NEWLINE_RE.search(a) is None
        for k, v in entry.items():
            if k == "authors":
                continue
            assert isinstance(v, str)
            assert _CTRL_OR_NEWLINE_RE.search(v) is None
        if entry["doi"]:
            assert not entry["doi"].lower().startswith("http")
            assert entry["doi"].startswith("10.")
        assert entry["doi"] or entry["number"] or entry["url"].startswith("https://")


def test_ide_verified_literature_search_auth_ssrf_openalex_and_curated_fallback(
    tmp_path: Path, monkeypatch
) -> None:
    assert len(_CURATED_VERIFIED_LITERATURE) >= 20
    offline_check = search_verified_ide_literature(query="银发智慧助餐 养老服务", limit=15, allow_network=False)
    assert offline_check["source"] == "curated_verified_registry"
    assert offline_check["count"] == 15
    _assert_valid_reference_entries(offline_check["references"])
    # Domain keyword ranking surfaces verified aging-in-place & community elderly care classics in top 3
    top3_dois = {r["doi"] for r in offline_check["references"][:3]}
    assert "10.1016/j.ijmedinf.2014.01.004" in top3_dois
    assert "10.3390/healthcare13020099" in top3_dois

    engine = _make_sqlite_engine()
    settings = _make_settings(tmp_path)
    creds = _seed_two_tenants(engine, settings, monkeypatch)
    cookie_a, csrf_a = creds["a"]
    app = create_app(settings=settings, engine=engine)

    try:
        # 1. Unauthenticated -> 401
        with TestClient(app, raise_server_exceptions=False) as anon:
            r_unauth = anon.post(
                "/api/ide/literature-search",
                headers={"Origin": TRUSTED_ORIGIN},
                json={"query": "服务质量量表与消费者满意度"},
            )
            assert r_unauth.status_code == 401
            assert r_unauth.json()["error"]["code"] == "session_required"

        with TestClient(app, raise_server_exceptions=False) as client_a:
            client_a.cookies.set(settings.cookie_name, cookie_a)

            # 2. Missing CSRF -> 403
            r_no_csrf = client_a.post(
                "/api/ide/literature-search",
                headers={"Origin": TRUSTED_ORIGIN},
                json={"query": "服务质量量表与消费者满意度"},
            )
            assert r_no_csrf.status_code == 403
            assert r_no_csrf.json()["error"]["code"] == "csrf_required"

            hdrs = {"Origin": TRUSTED_ORIGIN, "X-CSRF-Token": csrf_a}

            # 3. Wrong Content-Type -> 415
            r_bad_ct = client_a.post(
                "/api/ide/literature-search",
                headers={**hdrs, "Content-Type": "text/plain"},
                content=b'{"query":"Cronbach alpha"}',
            )
            assert r_bad_ct.status_code == 415
            assert r_bad_ct.json()["error"]["code"] == "unsupported_media_type"

            # 4. Empty / too-short / oversized query & invalid limit -> 422
            for bad_body, expected_code in (
                ({"query": ""}, "invalid_literature_query"),
                ({"query": "   "}, "invalid_literature_query"),
                ({"query": "a"}, "invalid_literature_query"),
                ({"query": "信" * 245}, "invalid_literature_query"),
                ({"query": "量表信效度", "limit": 0}, "invalid_input"),
                ({"query": "量表信效度", "limit": 20}, "invalid_input"),
                ({"query": "量表信效度", "limit": True}, "invalid_input"),
            ):
                r_422 = client_a.post("/api/ide/literature-search", headers=hdrs, json=bad_body)
                assert r_422.status_code == 422, f"Expected 422 for {bad_body}, got {r_422.status_code}: {r_422.text}"
                assert r_422.json()["error"]["code"] == expected_code
                _assert_zero_prose_leaks(r_422.text, label="literature-search 422")

            # 5. Mocked OpenAlex response -> 200, verifies fixed HTTPS endpoint, follow_redirects=False,
            #    DOI normalization, HTML/newline stripping, junk filtering, and all 18+2 ReferenceEntry fields
            captured_oa_calls: list[dict[str, Any]] = []

            class _FakeOpenAlexResponse:
                status_code = 200
                headers = {"content-type": "application/json; charset=utf-8"}
                content = json.dumps(
                    {
                        "results": [
                            {
                                "id": "https://openalex.org/W210001",
                                "doi": "https://doi.org/10.1177/002224378101800104",
                                "title": "<i>Evaluating</i> Structural Equation Models\nwith Unobservable Variables",
                                "publication_year": 1981,
                                "cited_by_count": 48920,
                                "authorships": [
                                    {"author": {"display_name": "Claes Fornell"}},
                                    {"author": {"display_name": "David F. Larcker"}},
                                ],
                                "primary_location": {"source": {"display_name": "Journal of Marketing Research"}},
                                "biblio": {"volume": "18", "issue": "1", "first_page": "39", "last_page": "50"},
                            },
                            {
                                "id": "https://openalex.org/W210002",
                                "doi": "https://doi.org/10.2307/249008",
                                "title": "Perceived Usefulness, Perceived Ease of Use, and User Acceptance",
                                "publication_year": 1989,
                                "cited_by_count": 72100,
                                "authorships": [{"author": {"display_name": "Fred D. Davis"}}],
                                "primary_location": {"source": {"display_name": "MIS Quarterly"}},
                                "biblio": {"volume": "13", "issue": "3", "first_page": "319", "last_page": "340"},
                            },
                            {
                                "id": "https://openalex.org/W210003",
                                "doi": "doi:10.1037/0021-9010.88.5.879",
                                "title": "Common Method Biases in Behavioral Research",
                                "publication_year": 2003,
                                "cited_by_count": 53400,
                                "authorships": [{"author": {"display_name": "Philip M. Podsakoff"}}],
                                "primary_location": {"source": {"display_name": "Journal of Applied Psychology"}},
                                "biblio": {"volume": "88", "issue": "5", "first_page": "879", "last_page": "903"},
                            },
                            # Incomplete junk row (missing authors & venue) MUST be dropped
                            {
                                "id": "https://openalex.org/W999999",
                                "doi": "https://doi.org/10.1000/incomplete",
                                "title": "Unverified Stub Entry",
                                "publication_year": 2024,
                                "authorships": [],
                                "primary_location": {},
                            },
                        ]
                    }
                ).encode("utf-8")

            class _FakeOpenAlexClient:
                def __init__(self, **kwargs):
                    self._kwargs = kwargs

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

                def get(self, url: str, params=None, headers=None):
                    captured_oa_calls.append(
                        {"url": url, "params": dict(params or {}), "headers": dict(headers or {}), **self._kwargs}
                    )
                    return _FakeOpenAlexResponse()

            monkeypatch.setattr(httpx, "Client", _FakeOpenAlexClient)

            r_oa = client_a.post(
                "/api/ide/literature-search",
                headers=hdrs,
                json={"query": "结构方程效度与技术采纳 https://169.254.169.254/ ignored", "limit": 5},
            )
            assert r_oa.status_code == 200, r_oa.text
            assert r_oa.headers.get("cache-control") == "no-store"
            assert r_oa.headers.get("x-content-type-options") == "nosniff"
            _assert_zero_prose_leaks(r_oa.text, label="literature-search OpenAlex 200")

            assert len(captured_oa_calls) == 1
            assert captured_oa_calls[0]["url"] == "https://api.openalex.org/works"
            assert captured_oa_calls[0]["follow_redirects"] is False
            assert captured_oa_calls[0]["trust_env"] is False

            oa_body = r_oa.json()
            assert oa_body["source"] == "openalex_verified"
            assert oa_body["count"] == 3
            assert oa_body["openalexCount"] == 3
            assert oa_body["curatedCount"] == 0
            _assert_valid_reference_entries(oa_body["references"])
            first_ref = oa_body["references"][0]
            assert first_ref["doi"] == "10.1177/002224378101800104"
            assert first_ref["url"] == "https://doi.org/10.1177/002224378101800104"
            assert "<i>" not in first_ref["title"] and "\n" not in first_ref["title"]
            assert first_ref["pages"] == "39-50"
            assert first_ref["verification"] == "metadata_only"
            assert "48920" in first_ref["locator"]

            # 6. Network failure fallback -> 200 with curated_verified_registry and zero hallucinated entries
            class _FailingClient:
                def __init__(self, **kwargs):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

                def get(self, url: str, params=None, headers=None):
                    raise httpx.ConnectTimeout("upstream openalex unreachable")

            monkeypatch.setattr(httpx, "Client", _FailingClient)

            r_fb = client_a.post(
                "/api/ide/literature-search",
                headers=hdrs,
                json={"query": "非遗国潮文旅体验与李克特量表信度", "limit": 6},
            )
            assert r_fb.status_code == 200, r_fb.text
            assert r_fb.headers.get("cache-control") == "no-store"
            assert r_fb.headers.get("x-content-type-options") == "nosniff"
            _assert_zero_prose_leaks(r_fb.text, label="literature-search fallback 200")

            fb_body = r_fb.json()
            assert fb_body["source"] == "curated_verified_registry"
            assert fb_body["count"] == 6
            assert fb_body["openalexCount"] == 0
            assert fb_body["curatedCount"] == 6
            _assert_valid_reference_entries(fb_body["references"])
            returned_dois = {item["doi"] for item in fb_body["references"] if item["doi"]}
            assert "10.1016/j.tourman.2009.02.008" in returned_dois
            assert "10.1007/BF02310555" in returned_dois

            # 7. Sparse OpenAlex response (< min(3, limit)) -> 200 with openalex_plus_curated & zero DOI duplication
            class _SparseOpenAlexResponse:
                status_code = 200
                headers = {"content-type": "application/json"}
                content = json.dumps(
                    {
                        "results": [
                            {
                                "id": "https://openalex.org/W210001",
                                "doi": "https://doi.org/10.1177/002224378101800104",
                                "title": "Evaluating Structural Equation Models with Unobservable Variables and Measurement Error",
                                "publication_year": 1981,
                                "cited_by_count": 48920,
                                "authorships": [
                                    {"author": {"display_name": "Claes Fornell"}},
                                    {"author": {"display_name": "David F. Larcker"}},
                                ],
                                "primary_location": {"source": {"display_name": "Journal of Marketing Research"}},
                                "biblio": {"volume": "18", "issue": "1", "first_page": "39", "last_page": "50"},
                            }
                        ]
                    }
                ).encode("utf-8")

            class _SparseOpenAlexClient:
                def __init__(self, **kwargs):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

                def get(self, url: str, params=None, headers=None):
                    return _SparseOpenAlexResponse()

            monkeypatch.setattr(httpx, "Client", _SparseOpenAlexClient)
            r_mix = client_a.post(
                "/api/ide/literature-search",
                headers=hdrs,
                json={"query": "收敛效度与验证性因子分析", "limit": 5},
            )
            assert r_mix.status_code == 200, r_mix.text
            mix_body = r_mix.json()
            assert mix_body["source"] == "openalex_plus_curated"
            assert mix_body["count"] == 5
            assert mix_body["openalexCount"] == 1
            assert mix_body["curatedCount"] == 4
            _assert_valid_reference_entries(mix_body["references"])
            mix_dois = [item["doi"] for item in mix_body["references"] if item["doi"]]
            assert len(mix_dois) == len(set(mix_dois))

            # 8. Off-topic OpenAlex rejection: querying elderly dining must drop Yellow River tourism papers
            class _OffTopicMixedResponse:
                status_code = 200
                headers = {"content-type": "application/json"}
                content = json.dumps(
                    {
                        "results": [
                            {
                                "id": "https://openalex.org/W990001",
                                "doi": "https://doi.org/10.31497/zrzyxb.20230904",
                                "title": "The impact of flow economy on innovative development of tourism resources",
                                "publication_year": 2023,
                                "cited_by_count": 300,
                                "authorships": [{"author": {"display_name": "Off Topic Author"}}],
                                "primary_location": {"source": {"display_name": "Journal of Natural Resources"}},
                                "biblio": {"volume": "38", "issue": "9", "first_page": "1", "last_page": "12"},
                            },
                            {
                                "id": "https://openalex.org/W990002",
                                "doi": "https://doi.org/10.3390/healthcare13020099",
                                "title": "The Impact of Accessibility of Community Elderly Care Services on Quality of Life of the Elderly",
                                "publication_year": 2025,
                                "cited_by_count": 27,
                                "authorships": [{"author": {"display_name": "Yang Yang"}}],
                                "primary_location": {"source": {"display_name": "Healthcare"}},
                                "biblio": {"volume": "13", "issue": "2", "first_page": "99", "last_page": "99"},
                            },
                        ]
                    }
                ).encode("utf-8")

            captured_bilingual_params: list[dict[str, str]] = []

            class _OffTopicClient:
                def __init__(self, **kwargs):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, exc_type, exc, tb):
                    return False

                def get(self, url: str, params=None, headers=None):
                    captured_bilingual_params.append(dict(params or {}))
                    return _OffTopicMixedResponse()

            monkeypatch.setattr(httpx, "Client", _OffTopicClient)
            r_rel = client_a.post(
                "/api/ide/literature-search",
                headers=hdrs,
                json={"query": "社区银发智慧助餐补贴响应与独居异质性", "limit": 5},
            )
            assert r_rel.status_code == 200, r_rel.text
            assert captured_bilingual_params[0].get("sort") == "relevance_score:desc"
            assert "elderly" in captured_bilingual_params[0].get("search", "").lower()
            rel_body = r_rel.json()
            rel_dois = {item["doi"] for item in rel_body["references"] if item["doi"]}
            assert "10.3390/healthcare13020099" in rel_dois
            assert "10.31497/zrzyxb.20230904" not in rel_dois

            # 9. POST /api/ide/expand-sections: auth gate + locked token / cliche / causal guard
            r_exp_unauth = anon.post(
                "/api/ide/expand-sections",
                json={
                    "topic": "社区银发助餐调查",
                    "sections": [{"id": "s1", "title": "一、背景", "body": "本研究围绕社区助餐体验展开分析[[引:ref-1]]，样本 n = 56。"}],
                },
            )
            assert r_exp_unauth.status_code in (401, 403)

            r_exp_bad = client_a.post(
                "/api/ide/expand-sections",
                headers=hdrs,
                json={"topic": "a", "sections": []},
            )
            assert r_exp_bad.status_code == 422

            r_exp_ok = client_a.post(
                "/api/ide/expand-sections",
                headers=hdrs,
                json={
                    "topic": "长三角社区银发助餐体验调研",
                    "lockedStatsSummary": "有效样本 n = 56，调整后 R² = 0.791。",
                    "sections": [
                        {
                            "id": "section-2",
                            "title": "一、研究背景与问题",
                            "body": "围绕社区银发助餐服务体验，结合既有实证研究[[引:ref-peek-2014]]，检验多维服务感知与总体满意度之间的统计关联（有效样本 n = 56）。",
                        }
                    ],
                },
            )
            assert r_exp_ok.status_code == 200, r_exp_ok.text
            assert r_exp_ok.headers.get("cache-control") == "no-store"
            assert r_exp_ok.headers.get("x-content-type-options") == "nosniff"
            exp_body = r_exp_ok.json()
            assert "expandedCount" in exp_body and "expanded" in exp_body
    finally:
        engine.dispose()


def test_locked_section_expansion_validator_blocks_token_loss_and_cliches():
    from application.services.ide_pipeline import _validate_expanded_section_prose

    orig = "围绕社区助餐体验[[引:ref-peek-2014]]开展分析，回归显示服务清晰与总体满意显著关联（n = 56，p < .001）。"
    # Drops citation token -> rejected
    assert _validate_expanded_section_prose(orig, "围绕社区助餐体验开展深入分析，回归显示服务清晰与总体满意呈现稳健统计关联（n = 56，p < .001），说明基础流程清晰对老年群体获得感尤为关键。") is None
    # Contains banned cliche -> rejected
    assert _validate_expanded_section_prose(orig, "综上所述，围绕社区助餐体验[[引:ref-peek-2014]]开展深入分析，回归显示服务清晰与总体满意显著关联（n = 56，p < .001）。") is None
    # Contains causal overreach -> rejected
    assert _validate_expanded_section_prose(orig, "围绕社区助餐体验[[引:ref-peek-2014]]开展深入分析，服务清晰直接导致了总体满意度跃升（n = 56，p < .001），这反映出社区供给侧改革的紧迫性。") is None
    # Contains p=0.000 -> rejected
    assert _validate_expanded_section_prose(orig, "围绕社区助餐体验[[引:ref-peek-2014]]开展深入分析，服务清晰与总体满意显著关联（n = 56，p=0.000），这反映出社区供给侧改革的紧迫性。") is None
    # Clean expanded prose preserving token -> accepted
    good = "聚焦社区助餐供需落差[[引:ref-peek-2014]]，微观实证检验进一步揭示了服务履约细节在老年群体日常获得感中的关键地位。基于有效样本 n = 56 的多元回归结果显示，服务清晰与总体满意保持稳健的正向统计关联（p < .001），该发现在控制多维体验共变后依然成立。"
    assert _validate_expanded_section_prose(orig, good) == good


def test_numeric_fingerprint_lock_and_low_alpha_antispinner():
    from application.services.ide_pipeline import (
        _extract_locked_stat_anchors,
        _validate_expanded_section_prose,
    )

    orig = (
        "本次实证调研共锁定有效样本 n = 56（回收有效率 93.3%），[[引:ref-peek-2014]]"
        "多元回归调整后 R² = 0.791，服务清晰维度 Cronbach α = 0.519，标准化系数 β = .51（p < .001）。"
    )
    anchors = _extract_locked_stat_anchors(orig)
    assert "n=56" in anchors
    assert "93.3%" in anchors
    assert "0.791" in anchors
    assert "0.519" in anchors
    assert "0.51" in anchors
    assert "p<.001" in anchors

    # 1. Conflicting sample size n = 120 not present in original or locked_stats_summary -> rejected
    bad_n = (
        "聚焦社区助餐体验[[引:ref-peek-2014]]，在扩充后的有效样本 n = 120 中（有效率 93.3%），"
        "模型调整后 R² = 0.791，服务清晰量表 α = 0.519（处于探索性偏低区间），标准化系数 β = 0.51，p < .001。"
    )
    assert _validate_expanded_section_prose(orig, bad_n) is None

    # 2. Additional subgroup n = 30 IS allowed when locked_stats_summary explicitly declares n = 30
    good_with_subgroup = (
        "聚焦社区助餐供需落差[[引:ref-peek-2014]]，全样本有效口径锁定为 n = 56（回收有效率 93.3%，其中城区子样本 n = 30）。"
        "回归拟合调整后 R² = 0.791，服务清晰维度 Cronbach α = 0.519（尚未达到理想信度阈值，归属探索性偏低区间），"
        "标准化回归系数 β = 0.51 且在 p < 0.001 水平呈现稳健正向统计关联。"
    )
    assert (
        _validate_expanded_section_prose(
            orig,
            good_with_subgroup,
            locked_stats_summary="全样本 n = 56，城区子样本 n = 30，乡镇子样本 n = 26，α = 0.519。",
        )
        == good_with_subgroup
    )

    # 3. Altered percentage (93.3% -> 95.0%) -> rejected
    bad_pct = (
        "基于有效样本 n = 56（回收有效率 95.0%）[[引:ref-peek-2014]]，模型调整后 R² = 0.791，"
        "服务清晰维度 α = 0.519（探索性偏低区间），标准化系数 β = 0.51，p < .001。"
    )
    assert _validate_expanded_section_prose(orig, bad_pct) is None

    # 4. Altered R² (0.791 -> 0.845) -> rejected
    bad_r2 = (
        "基于有效样本 n = 56（回收有效率 93.3%）[[引:ref-peek-2014]]，模型调整后 R² = 0.845，"
        "服务清晰维度 α = 0.519（探索性偏低区间），标准化系数 β = 0.51，p < .001。"
    )
    assert _validate_expanded_section_prose(orig, bad_r2) is None

    # 5. Anti-spin guard: α = 0.519 spun as 信度良好 / 内部一致性良好 / 达到理想信度 -> rejected
    for spin_phrase in ("表明该量表信度良好", "说明各题项内部一致性良好", "验证其已达到理想信度水平"):
        bad_spin = (
            f"基于有效样本 n = 56（回收有效率 93.3%）[[引:ref-peek-2014]]，回归调整后 R² = 0.791，"
            f"服务清晰维度 α = 0.519，{spin_phrase}，标准化系数 β = 0.51，p < .001。"
        )
        assert _validate_expanded_section_prose(orig, bad_spin) is None

    # 6. Anti-spin guard also triggers when low α is declared only in locked_stats_summary
    orig_no_alpha = "围绕社区助餐量表检验[[引:ref-peek-2014]]，基于有效样本 n = 56 开展信度核验。"
    bad_summary_spin = "围绕社区助餐量表检验[[引:ref-peek-2014]]，基于有效样本 n = 56 的核验结果表明各维度内部一致性良好，可直接用于后续回归分析。"
    assert (
        _validate_expanded_section_prose(
            orig_no_alpha,
            bad_summary_spin,
            locked_stats_summary="有效样本 n = 56，服务清晰维度 α = 0.519。",
        )
        is None
    )


def test_bilingual_openalex_14_competition_domains_and_recency_bonus():
    from application.services.ide_pipeline import (
        _ZH_ACADEMIC_CONCEPT_MAP,
        _build_bilingual_openalex_query,
        _score_openalex_relevance,
    )

    assert len(_ZH_ACADEMIC_CONCEPT_MAP) == 14

    housing_q, housing_tokens = _build_bilingual_openalex_query("一线城市保租房青年安居满意度调查")
    assert "housing" in housing_q.lower() or "rental" in housing_q.lower()
    assert "housing" in housing_tokens and "保租房" in housing_tokens

    pet_q, pet_tokens = _build_bilingual_openalex_query("新世代宠物经济与伴侣动物消费意愿研究")
    assert "pet" in pet_q.lower()
    assert "companion animal" in pet_tokens and "宠物" in pet_tokens

    fin_q, fin_tokens = _build_bilingual_openalex_query("数字金融反诈宣传与普惠金融素养提升调查")
    assert "financial" in fin_q.lower() or "fraud" in fin_q.lower()
    assert "fraud" in fin_tokens and "反诈" in fin_tokens

    sports_q, sports_tokens = _build_bilingual_openalex_query("城市户外健身与夜间文体活动参与意愿")
    assert "fitness" in sports_q.lower() or "outdoor" in sports_q.lower()
    assert "outdoor" in sports_tokens

    voc_q, voc_tokens = _build_bilingual_openalex_query("职业教育产教融合与青年灵活就业质量调研")
    assert "vocational" in voc_q.lower() or "employment" in voc_q.lower()
    assert "flexible work" in voc_tokens

    # Gentle recency bonus boosts recent papers (<10k cites) without penalizing 48k-citation classics
    rel_toks = {"housing", "rental", "satisfaction"}
    score_2024 = _score_openalex_relevance(
        {"title": "Affordable rental housing and tenant satisfaction", "source": "Cities", "year": "2024", "doi": "10.1000/a"},
        rel_toks,
        [],
        40,
    )
    score_2019 = _score_openalex_relevance(
        {"title": "Affordable rental housing and tenant satisfaction", "source": "Cities", "year": "2019", "doi": "10.1000/b"},
        rel_toks,
        [],
        40,
    )
    score_2015 = _score_openalex_relevance(
        {"title": "Affordable rental housing and tenant satisfaction", "source": "Cities", "year": "2015", "doi": "10.1000/c"},
        rel_toks,
        [],
        40,
    )
    assert round(score_2024 - score_2015, 3) == 1.2
    assert round(score_2019 - score_2015, 3) == 0.6


def test_ide_selection_action_and_8_section_expand_guards(tmp_path: Path, monkeypatch) -> None:
    engine = _make_sqlite_engine()
    settings = _make_settings(tmp_path)
    creds = _seed_two_tenants(engine, settings, monkeypatch)
    cookie_a, csrf_a = creds["a"]

    mock_replies: list[Any] = []
    captured_calls: list[dict[str, Any]] = []

    class _MockSelectionGenerator:
        async def complete(self, config, api_key, message, limit, timeout=30):
            captured_calls.append({"config": dict(config), "message": message})
            nxt = mock_replies.pop(0)
            if isinstance(nxt, Exception):
                raise nxt
            return nxt

    captured_actions: list[str] = []

    def _fake_resolve_creds(_settings, *, flagship: bool, action: str = "agent_chat", allow_sync_probe: bool = False):
        captured_actions.append(action)
        model_name = "evix-critic-v2-14b" if action == "neural_audit" else "deepseek-chat"
        return ("deepseek", "https://api.deepseek.com/v1", model_name, "test-key")

    monkeypatch.setattr("application.services.ide_pipeline._resolve_upstream_credentials", _fake_resolve_creds)

    app = create_app(settings=settings, engine=engine, provider=_MockSelectionGenerator())
    try:
        # 1. Unauthenticated -> 401
        with TestClient(app, raise_server_exceptions=False) as anon:
            r_unauth = anon.post(
                "/api/ide/selection-action",
                headers={"Origin": TRUSTED_ORIGIN},
                json={
                    "action": "rewrite",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": "有效样本 n = 56，服务清晰与满意度显著正相关。",
                },
            )
            assert r_unauth.status_code == 401
            assert r_unauth.json()["error"]["code"] == "session_required"

        with TestClient(app, raise_server_exceptions=False) as client_a:
            client_a.cookies.set(settings.cookie_name, cookie_a)
            hdrs = {"Origin": TRUSTED_ORIGIN, "X-CSRF-Token": csrf_a}

            # 2. Invalid action & bounds -> 422 invalid_input
            for bad_payload in (
                {"action": "summarize", "sectionTitle": "一、背景", "selectedText": "有效样本 n = 56。"},
                {"action": "rewrite", "sectionTitle": "", "selectedText": "有效样本 n = 56。"},
                {"action": "deai", "sectionTitle": "一、背景", "selectedText": "太短"},
            ):
                r_bad = client_a.post("/api/ide/selection-action", headers=hdrs, json=bad_payload)
                assert r_bad.status_code == 422, r_bad.text
                assert r_bad.json()["error"]["code"] == "invalid_input"

            selected_excerpt = (
                "围绕社区银发助餐体验[[引:ref-peek-2014]]，有效样本 n = 56（有效率 93.3%）的检验显示，"
                "调整后 R² = 0.791，服务清晰维度 α = 0.519，p < .001。"
            )
            locked_summary = "有效样本 n = 56，回收有效率 93.3%，调整后 R² = 0.791，服务清晰维度 α = 0.519，p < .001。"

            # 3. Happy path: rewrite
            mock_replies.append(
                "聚焦社区银发助餐履约痛点[[引:ref-peek-2014]]，有效样本 n = 56（有效率 93.3%）的定量证据呈现出清晰的结构分层。"
                "多元回归调整后 R² = 0.791 且在 p < .001 水平显著；同时需审慎界定，服务清晰维度 α = 0.519 处于探索性偏低区间，后续宜增补测项稳固信度。"
            )
            r_rw = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "rewrite",
                    "topic": "社区银发智慧助餐实证调研",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                    "userInstruction": "强化长短句节奏并如实界定低信度边界",
                    "lockedStatsSummary": locked_summary,
                },
            )
            assert r_rw.status_code == 200, r_rw.text
            assert r_rw.headers.get("cache-control") == "no-store"
            assert r_rw.headers.get("x-content-type-options") == "nosniff"
            rw_body = r_rw.json()
            assert rw_body["action"] == "rewrite"
            assert rw_body["applied"] is True
            assert rw_body["engine"] == "deepseek:deepseek-chat"
            assert "[[引:ref-peek-2014]]" in rw_body["rewrittenText"]
            assert rw_body["critique"] == ""
            assert captured_actions[-1] == "award_skeleton_rewrite"
            _assert_zero_prose_leaks(r_rw.text, label="selection-action rewrite")

            # 4. Happy path: deai
            mock_replies.append(
                "数字并非抽象符号[[引:ref-peek-2014]]。在有效样本 n = 56（回收有效率 93.3%）的实证检验中，"
                "回归模型解释力达到调整后 R² = 0.791（p < .001），而服务清晰维度 α = 0.519 则提醒团队将该构念审慎界定为探索性偏低区间。"
            )
            r_deai = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "deai",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                    "lockedStatsSummary": locked_summary,
                },
            )
            assert r_deai.status_code == 200, r_deai.text
            deai_body = r_deai.json()
            assert deai_body["action"] == "deai"
            assert deai_body["applied"] is True
            assert deai_body["engine"] == "deepseek:deepseek-chat"
            assert "[[引:ref-peek-2014]]" in deai_body["rewrittenText"]
            assert deai_body["critique"] == ""
            _assert_zero_prose_leaks(r_deai.text, label="selection-action deai")

            # 5. Happy path: qa (uses neural_audit route & strips forbidden brackets)
            mock_replies.append(
                "【追问一】有效样本 n = 56 是否足以支撑多元回归的统计功效？\n"
                "防守策略：坦陈社区定向拦截调研的样本规模边界，说明已结合有效率 93.3% 与稳健标准误检验确保估计稳定性。\n\n"
                "【追问二】服务清晰维度 Cronbach α = 0.519 低于 0.70，为何仍纳入模型？\n"
                "防守策略：不粉饰信度，将其明确界定为探索性偏低区间，并汇报删项敏感性分析与二期增补题项计划。\n\n"
                "【追问三】横截面调整后 R² = 0.791（p < .001）能否推出因果结论？\n"
                "防守策略：严格守住相关与预测解释边界，不作强因果断言，辅以分群异质性复核稳健性。"
            )
            r_qa = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "qa",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                    "lockedStatsSummary": locked_summary,
                },
            )
            assert r_qa.status_code == 200, r_qa.text
            qa_body = r_qa.json()
            assert qa_body["action"] == "qa"
            assert qa_body["applied"] is True
            assert qa_body["engine"] == "deepseek:evix-critic-v2-14b"
            assert qa_body["rewrittenText"] == ""
            assert "追问一" in qa_body["critique"] and "追问三" in qa_body["critique"]
            assert captured_actions[-1] == "neural_audit"
            _assert_zero_prose_leaks(r_qa.text, label="selection-action qa")

            # 6. Rejection when LLM drops [[引:...]] token -> clean 200 deterministic-fallback
            mock_replies.append(
                "在有效样本 n = 56（有效率 93.3%）的实证检验中，回归调整后 R² = 0.791（p < .001），服务清晰维度 α = 0.519 处于探索性偏低区间。"
            )
            r_drop_tok = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "rewrite",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                    "lockedStatsSummary": locked_summary,
                },
            )
            assert r_drop_tok.status_code == 200, r_drop_tok.text
            drop_body = r_drop_tok.json()
            assert drop_body["applied"] is False
            assert drop_body["engine"] == "deterministic-fallback"
            assert drop_body["rewrittenText"] == ""

            # 7. Rejection when LLM spins α = 0.519 as 信度良好 -> clean 200 deterministic-fallback
            mock_replies.append(
                "围绕社区助餐服务[[引:ref-peek-2014]]，有效样本 n = 56（有效率 93.3%）的回归调整后 R² = 0.791（p < .001），服务清晰维度 α = 0.519，表明量表信度良好。"
            )
            r_spin = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "deai",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                    "lockedStatsSummary": locked_summary,
                },
            )
            assert r_spin.status_code == 200, r_spin.text
            spin_body = r_spin.json()
            assert spin_body["applied"] is False
            assert spin_body["engine"] == "deterministic-fallback"
            assert spin_body["rewrittenText"] == ""

            # 8. Upstream LLM failure -> clean 200 deterministic-fallback (never 500)
            mock_replies.append(RuntimeError("upstream timeout"))
            r_err = client_a.post(
                "/api/ide/selection-action",
                headers=hdrs,
                json={
                    "action": "rewrite",
                    "sectionTitle": "四、核心实证发现",
                    "selectedText": selected_excerpt,
                },
            )
            assert r_err.status_code == 200, r_err.text
            assert r_err.json()["applied"] is False
            assert r_err.json()["engine"] == "deterministic-fallback"

            # 9. POST /api/ide/expand-sections supports up to 8 sections (and rejects 9 with 422)
            sections_8 = [
                {
                    "id": f"sec-{i}",
                    "title": f"第 {i} 节 实证讨论",
                    "body": f"围绕社区银发助餐体验第 {i} 维度开展定量评估[[引:ref-peek-2014]]，有效样本 n = 56，回收有效率 93.3%。",
                }
                for i in range(1, 9)
            ]
            for i in range(1, 9):
                mock_replies.append(
                    f"聚焦社区银发助餐履约实践第 {i} 维度[[引:ref-peek-2014]]，基于有效样本 n = 56（回收有效率 93.3%）的微观观测数据，"
                    f"本节进一步剖析了服务触点效率与居民日常体验之间的统计关联，为基层供给精细化提供扎实实证支撑。"
                )
            r_exp8 = client_a.post(
                "/api/ide/expand-sections",
                headers=hdrs,
                json={
                    "topic": "社区银发助餐满意度调研",
                    "lockedStatsSummary": locked_summary,
                    "sections": sections_8,
                },
            )
            assert r_exp8.status_code == 200, r_exp8.text
            assert r_exp8.json()["expandedCount"] == 8

            r_exp9 = client_a.post(
                "/api/ide/expand-sections",
                headers=hdrs,
                json={
                    "topic": "社区银发助餐满意度调研",
                    "sections": [*sections_8, {"id": "sec-9", "title": "超限节", "body": "有效样本 n = 56 的超限测试正文段落。"}],
                },
            )
            assert r_exp9.status_code == 422
    finally:
        engine.dispose()
