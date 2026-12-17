"""Wave A/C/D backend tests: stateless XeLaTeX compile-pdf, 650KB Jury Court, Defense Arena, and Policy Brief."""
from __future__ import annotations

import base64
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from evix_api.app import create_app
from infrastructure.settings import Settings


def _local_settings(compiler: str | None = None) -> Settings:
    payload = {
        "mode": "local_test",
        "database_url": "postgresql+psycopg://evix:evix@127.0.0.1:55432/evix",
        "allowed_origins": ["http://127.0.0.1:3180"],
        "invited_emails": ["researcher@example.test"],
        "auth_secret": "a1b2c3d4e5f60718293a4b5c6d7e8f90" * 2,
        "keyring": {"v1": "0f1e2d3c4b5a69788796a5b4c3d2e1f0" * 2},
        "mail_mode": "fixture",
        "provider_mode": "fixture",
    }
    if compiler:
        payload["latex_compiler"] = compiler
    return Settings(**payload)


def _sample_report() -> dict:
    return {
        "title": "破界向新，技安长路——城市青年新蓝领就业意愿实证研究",
        "subtitle": "基于 368 份有效样本的多模型交叉验证与稳健性复核",
        "report": [
            {
                "id": "section-abstract",
                "title": "摘要",
                "body": (
                    "本文基于 368 份有效样本，检验技能可迁移性与社会尊严感知对总体职业满意度的统计净关联。"
                    "Harman 单因子首因子占比 69.8%（提示同源偏差风险）。多元回归调整 R² = 0.782。"
                    "关键词：新蓝领；就业意愿；稳健性检验"
                ),
            },
            {
                "id": "section-drivers",
                "title": "四、核心驱动机理与深度实证建模",
                "body": "值得注意的是，技能可迁移性显著导致满意度提升（β = 0.50，p < .001）。",
            },
            {
                "id": "section-action",
                "title": "六、四要素靶向对策与研究边界",
                "body": "建议由人社部门联合重点企业实施 60 天灰度试点并设立预算熔断止损线。",
            },
        ],
        "slides": [
            {"id": "s1", "title": "封面与核心痛点", "body": "368 份实测样本", "notes": "开场 30 秒破题"},
            {"id": "s2", "title": "四阶质控与信效度", "body": "有效率 95.8%", "notes": "说明质控门槛"},
        ],
        "quality": {
            "version": 1,
            "results": [
                {
                    "id": "py-model-pk",
                    "title": "5 折交叉验证多模型预测效能对比",
                    "method": "model-pk",
                    "n": 368,
                    "metrics": [{"label": "最优模型 ROC-AUC", "value": 0.919}],
                },
                {
                    "id": "py-oster-bounds",
                    "title": "Oster 遗漏变量敏感性边界",
                    "method": "oster-bounds",
                    "n": 368,
                    "metrics": [{"label": "Oster |δ*| 临界值", "value": 0.67}],
                },
                {
                    "id": "py-psm-balance",
                    "title": "PSM 倾向得分平衡检验",
                    "method": "psm-balance",
                    "n": 200,
                    "metrics": [{"label": "匹配后最大 |SMD|", "value": 0.187}],
                },
            ],
            "findings": [
                {
                    "id": "f1",
                    "title": "技能可迁移性位居首要净预测杠杆",
                    "interpretation": "标准化偏回归系数 β = 0.50，5 折交叉验证 ROC-AUC 达 0.919。",
                }
            ],
        },
    }


def test_stateless_compile_pdf_security_and_real_xelatex_compilation():
    xelatex_exe = Path(r"C:\Program Files\MiKTeX\miktex\bin\x64\xelatex.exe")
    compiler = str(xelatex_exe) if xelatex_exe.is_file() else None
    app = create_app(settings=_local_settings(compiler), engine=create_engine("sqlite:///:memory:"))
    client = TestClient(app)

    payload = {
        "title": "实证调研报告测试",
        "subtitle": "副标题测试",
        "body": "\\section{一、研究背景}\n有效样本 n = 368，核心指标稳健。\\par\n",
        "options": {
            "part": "main",
            "includeCover": True,
            "includeToc": False,
            "firstLineChars": 2,
            "numberPages": True,
        },
    }

    # CSRF blocked
    blocked = client.post("/api/reports/compile-pdf", json=payload, headers={"sec-fetch-site": "cross-site"})
    assert blocked.status_code == 403

    # Unsafe TeX macro blocked
    unsafe = client.post(
        "/api/reports/compile-pdf",
        json={**payload, "body": "\\write18{calc}\n"},
    )
    assert unsafe.status_code == 200
    assert unsafe.json()["status"] == "error"
    assert unsafe.json()["pdfBase64"] is None

    # Legitimate compile
    res = client.post("/api/reports/compile-pdf", json=payload)
    assert res.status_code == 200
    body = res.json()
    if compiler:
        assert body["status"] == "compiled"
        raw_pdf = base64.b64decode(body["pdfBase64"])
        assert raw_pdf[:5] == b"%PDF-"
        assert len(raw_pdf) > 2000
    else:
        assert body["status"] in ("compiled", "unavailable")


def test_jury_court_defense_arena_and_policy_brief_endpoints():
    app = create_app(settings=_local_settings(), engine=create_engine("sqlite:///:memory:"))
    client = TestClient(app)
    rep = _sample_report()

    # 1. Jury Court Audit
    jc = client.post("/api/reports/jury-court-audit", json={"report": rep, "estimatedPages": 38})
    assert jc.status_code == 200
    jc_data = jc.json()
    assert jc_data["schema"] == "JuryCourtAudit/v1"
    assert 0 <= jc_data["overallScore"] <= 100
    assert len(jc_data["radarDimensions"]) >= 4
    assert isinstance(jc_data["issues"], list)

    # 2. Defense Arena targets real empirical vulnerabilities (Harman 69.8%, Oster 0.67, PSM 0.187)
    da = client.post("/api/reports/defense-arena", json={"report": rep, "totalSeconds": 480})
    assert da.status_code == 200
    da_data = da.json()
    assert da_data["schema"] == "DefenseArenaPack/v1"
    ids = {q["id"] for q in da_data["killerQuestions"]}
    assert "vuln-harman-cmb" in ids
    assert "vuln-oster-delta" in ids
    assert "vuln-psm-smd" in ids
    assert len(da_data["roadshowCues"]) == 2

    # 3. Executive Policy Brief
    pb = client.post("/api/reports/policy-brief", json={"report": rep})
    assert pb.status_code == 200
    pb_data = pb.json()
    assert pb_data["schema"] == "ExecutivePolicyBrief/v1"
    assert len(pb_data["markdown"]) >= 180
    assert pb_data["modelsBacked"] == 3
