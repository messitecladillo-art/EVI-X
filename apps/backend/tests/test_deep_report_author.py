"""Unit and HTTP contract tests for the 5-Pass Deep Report Authoring Engine and HTTP 402 propagation."""
from __future__ import annotations

import asyncio
from datetime import timezone
import json
from pathlib import Path
import secrets
import sqlite3
from typing import Any

import httpx
import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects.sqlite.base import DATETIME as SqDateTime
from sqlalchemy.pool import StaticPool

from application.services.deep_report_author import (
    _interleave_prose_and_exhibits,
    audit_deep_authored_report,
    distill_evidence_brief,
    run_deep_report_authoring,
)
from evix_api.app import create_app
from infrastructure.database.models import Base
from infrastructure.llm import ChatCompletionClient
from infrastructure.settings import Settings
from shared.errors import ProviderFailure

ORIGIN = "http://localhost:3180"


class _AwareSqDateTime(SqDateTime):
    def result_processor(self, dialect: Any, coltype: Any):
        base = super().result_processor(dialect, coltype)

        def _process(value: Any) -> Any:
            parsed = base(value) if base else value
            if parsed is not None and getattr(parsed, "tzinfo", None) is None:
                return parsed.replace(tzinfo=timezone.utc)
            return parsed

        return _process


class _PgCompatCursor(sqlite3.Cursor):
    def execute(self, sql: str, parameters: Any = ()):
        if isinstance(sql, str) and sql.lstrip().upper().startswith("SET LOCAL "):
            return super().execute("SELECT 1")
        return super().execute(sql, parameters)


class _PgCompatConnection(sqlite3.Connection):
    def cursor(self, factory: Any = _PgCompatCursor):
        return super().cursor(factory)


def _build_sqlite_engine():
    engine = create_engine(
        "sqlite://",
        creator=lambda: sqlite3.connect(":memory:", check_same_thread=False, factory=_PgCompatConnection),
        poolclass=StaticPool,
    )
    engine.dialect.colspecs = {**engine.dialect.colspecs, sa.DateTime: _AwareSqDateTime}

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_conn: Any, _record: Any) -> None:
        dbapi_conn.create_function("set_config", 3, lambda _k, val, _local: val)
        dbapi_conn.create_function("pg_advisory_xact_lock", 1, lambda _key: 1)

    Base.metadata.create_all(engine)
    return engine


def _make_settings(tmp_path: Path, *, with_fallback: bool = True) -> Settings:
    return Settings(
        mode="local_test",
        database_url="postgresql+psycopg://unused:synthetic@127.0.0.1:55432/evix_p0_test",
        allowed_origins=[ORIGIN],
        invited_emails=["owner@example.test"],
        auth_secret=secrets.token_hex(32),
        keyring={"v1": secrets.token_hex(32)},
        mail_mode="fixture",
        provider_mode="fixture",
        mailbox_dir=tmp_path / "mailbox",
        sav_temp_dir=tmp_path / "sav",
        preflight_temp_dir=tmp_path / "preflight",
        object_store_dir=tmp_path / "object-store",
        managed_fallback_provider="deepseek" if with_fallback else None,
        managed_fallback_model="deepseek-chat" if with_fallback else None,
        managed_fallback_api_key="sk-test-managed-only-never-real" if with_fallback else None,
    )


class _ScriptedDeepAuthorGenerator:
    """Realistic multi-pass generator exercising blueprint, exhibit interleaving, repair, and golden abstract."""

    def __init__(self, *, inject_defects_once: bool = True, fail_with: ProviderFailure | None = None) -> None:
        self.inject_defects_once = inject_defects_once
        self.fail_with = fail_with
        self.calls: list[str] = []
        self._chapter_attempts: dict[str, int] = {}

    async def complete(self, config: dict[str, Any], key: str, message: str, limit: int, timeout: int = 30, *, temperature: float | None = None) -> str:
        self.calls.append(message[:160])
        if self.fail_with is not None:
            raise self.fail_with

        # Pass 1: Mother Insight JSON Blueprint
        if "请严格输出一个合法 JSON 对象" in message:
            return json.dumps(
                {
                    "awardTitle": "脱下“长衫”还是另辟蹊径？——武汉大学生新蓝领就业动机与职业留任机制实证研究",
                    "subtitle": "基于武汉市486份有效样本与2299条一线访谈文本的多阶实证检验",
                    "motherInsight": "薪资并非决定大学生新蓝领是否留任的第一杠杆，真正左右其职业延续意愿的是技能可迁移性与社会尊严感知的双重兑现。",
                    "namedPersonas": ["务实过渡型新蓝领", "高薪搏杀型手艺人", "体面认同型扎根者"],
                    "chapterSpecs": [
                        {
                            "id": "sec-1",
                            "drivingQuestion": "为何高学历青年在面子顾虑与现实回报之间出现分化？",
                            "keyMetrics": ["n=486", "R²=0.512"],
                            "closingCliffhanger": "仅靠宏观现象难以拆解真实抽样与量表信度边界。",
                        },
                        {
                            "id": "sec-3",
                            "drivingQuestion": "核心驱动变量如何经由职业认同预测长期留任意愿？",
                            "keyMetrics": ["β=0.418", "p < .001", "R²=0.512"],
                            "closingCliffhanger": "总体回归斜率背后是否隐藏着不同亚群的激励反转？",
                        },
                    ],
                    "actionMatrix": [
                        {
                            "stakeholder": "武汉市人社局职业技能鉴定指导中心与龙头技术服务企业",
                            "targetGroup": "务实过渡型新蓝领",
                            "mechanism": "推行分级技师津贴与跨企通认电子技能证照",
                            "kpi": "将试点岗位 12 个月留任率提升 8 至 12 个百分点",
                        }
                    ],
                    "defenseQAs": [
                        {
                            "question": "横截面样本能否支持职业认同的中介效应推断？",
                            "answer": "本研究严格界定为统计意义上的间接关联路径，未宣称严格时间序列因果，并在局限性中列明了纵向追踪方案。",
                        }
                    ],
                },
                ensure_ascii=False,
            )

        # Pass 4: Golden single-page abstract (~945 non-space chars excluding keyword line)
        if "单页黄金摘要" in message or "把前 4 段非空白字数" in message or "使前 4 段非空白字数" in message:
            return (
                "高学历青年步入技术蓝领岗位，究竟是被动妥协，还是理性重构？在高校毕业生规模连年攀升与现代制造业、生活服务业技工短缺并存的格局下，武汉市**大学生新蓝领**群体的择业逻辑与留任机制亟待实证厘清。现有讨论多停留于舆论情绪层面，缺乏将大样本计量检验与一线深度文本互证相结合的系统研究，导致政策引导与企业用工留人之间长期存在供需错位。\n\n"
                "为此，课题组围绕武汉市主城区与光谷、经开区等产业集聚带开展分层随机与配额结合的实地抽样，累计回收原始问卷 550 份，经作答时长阈值拦截、多题项零方差直线作答筛查与指定注意力题过滤后，最终锁定有效问卷 **n = 486** 份（有效回收率 **88.4%**），并同步采集 **2299 条开放式访谈作答**以构建定量与定性交叉互证数据库。纯净感知量表通过抽样适切性、球形检验与共同方法偏差核验，具备稳健统计建模基础。\n\n"
                "综合运用多元线性回归、HC3 稳健标准误敏感性复核、Bootstrap 间接传导路径检验与 K-Means 异质性聚类后，实证结果呈现出鲜明的反直觉图景。薪资水平并非牵引长期留任意愿的首要杠杆。控制性别、毕业院校层次与入行年限等人口学协变量后，**技能可迁移性**与**社会尊严感知**对留任意愿表现出最突出的正向统计预测力（标准化系数 **β = 0.418**，p < .001，模型调整解释度 **R² = 0.512**，全变量最大 VIF 低于警戒线），且**职业认同**在两者之间承担显著的统计间接传导路径。与此同时，总体均值掩盖了剧烈的内部分化，聚类结果清晰识别出**务实过渡型新蓝领**、**高薪搏杀型手艺人**与**体面认同型扎根者**三类亚群；一线访谈原声进一步印证，受访者最核心的心理摩擦并非体能消耗，而是能否凭过硬技艺在亲友及行业网络中获得体面认可与持续成长预期。上述结论严格限定为横截面统计净关联。\n\n"
                "针对上述分层机制，报告拒绝均质补贴，从责任主体、精准受众、制度载体与止损验收四维提出靶向对策。建议**武汉市人社局职业技能鉴定指导中心**联合光谷智能制造、新能源汽车运维及现代服务龙头企业，面向**务实过渡型新蓝领**推行跨企通认的阶梯技能等级与透明津贴制度，同时推动高校就业指导部门强化技术岗位职业晋升路径披露，锚定试点岗位 **12 个月留任率**抬升 8 至 12 个百分点的量化考核线，若连续两季未达预期幅度则及时止损复盘。\n\n"
                "关键词：大学生新蓝领；就业动机；职业认同；留任意愿；混合研究"
            )

        # Pass 3: Surgical repair call
        if "原位外科手术式精修" in message:
            has_ex = "[[EXHIBIT:0]]" in message
            ex_block = "\n\n[[EXHIBIT:0]]\n\n[[EXHIBIT:1]]\n\n" if has_ex else "\n\n"
            return (
                "数据给出了反直觉的答案。表层舆论常把大学生进入蓝领岗位简化为高薪诱惑，但在控制性别、毕业院校层次与入行年限等人口学协变量之后，多元回归模型（有效样本 n = 486）清晰揭示出另一条主线：技能可迁移性与社会尊严感知对长期留任意愿表现出最为稳健的正向统计关联（标准回归系数 β = 0.418，p < .001，方程调整解释度 R² = 0.512）[1]。\n\n"
                "薪资不是唯一答案。即便在收入处于样本前三分位的高薪搏杀型手艺人群体中，若岗位缺乏清晰的技能晋升阶梯与同行认可，其三年内离职倾向依然维持在高位；与之形成鲜明对照的是，体面认同型扎根者虽然起薪并非最高，但因企业提供了系统化的工匠认证与透明的班组晋升通道，其职业延续意愿显著高于务实过渡型新蓝领。"
                f"{ex_block}"
                "开放文本中的一线原声进一步印证了计量发现。一位在光谷智能装备产线担任调试技师的受访者在访谈中直言，脱下长衫最难跨越的并非车间里的体能消耗，而是亲友聚会时能否理直气壮地介绍自己的专业含金量。这一微观自述与定量模型中职业认同发挥显著统计间接传导路径的结果严丝合缝，共同回答了“为何单纯涨薪难以稳住高学历技工”的核心难题。\n\n"
                "总体回归斜率勾勒出了群体均值层面的主导路径。然而，面对务实过渡型新蓝领与高薪搏杀型手艺人截然不同的职业预期，单一的总体系数显然掩盖了亚群内部的结构裂痕，这也正是后续分群画像与文本互证必须拆解的关键命题。"
            )

        # Pass 2: First-pass chapter draft (optionally inject defects on sec-3 to verify Pass 3 repair loop)
        is_exhibit_chapter = "[[EXHIBIT:0]]" in message
        if is_exhibit_chapter and self.inject_defects_once and self._chapter_attempts.get("sec-3", 0) == 0:
            self._chapter_attempts["sec-3"] = 1
            return (
                "由此可见，高薪直接导致了 Cluster_0 的留任提升（p=0.000）[99]。"
                "综上所述，我们需要全方位赋能相关人群。[[EXHIBIT:0]]\n\n[[EXHIBIT:1]]"
            )

        ex_slots = "\n\n[[EXHIBIT:0]]\n\n[[EXHIBIT:1]]\n\n" if is_exhibit_chapter else "\n\n"
        return (
            "高学历青年步入新蓝领赛道，早已不是偶发现象。在本科扩招惯性与产业技术升级交汇的当下，武汉市制造业调试、高端家政与城市即时服务等岗位正悄然吸纳大批高校毕业生，形成极具样本代表性的城市转型切面[1]。\n\n"
            "矛盾藏在表象之下。一方面，用工企业长期受困于懂原理、能上手的复合型技术蓝领短缺，即便开出高于初级白领的月薪仍难留住新人；另一方面，年轻从业者在家庭观念、同辈评价与职业上升预期之间反复拉扯，使得“短期过渡”与“长期深耕”并存，舆论场中的单一叙事显然无法解释 n = 486 份有效样本呈现出的剧烈分化。"
            f"{ex_slots}"
            "为摆脱印象式讨论，课题组将统计建模与田野原声纳入同一分析坐标系，优先核验技能成长空间、社会尊严感知与经济回报在留任决策中的相对权重（基准模型解释度 R² = 0.512，p < .001）。均值只是故事的起点，而非终点。\n\n"
            "在把讨论推进到计量模型之前，首要前提是确认这批一手数据的抽样边界、量表信效度以及清洗留存比例能否支撑后续高阶统计推断。"
        )


def test_distill_evidence_brief_detects_low_alpha_and_registers_ground_truth():
    brief = distill_evidence_brief(
        topic="武汉市大学生新蓝领就业动机与留任机制研究",
        locked_stats_summary="有效样本 n = 486；探索性量表 Cronbach α = 0.642；多元回归 R² = 0.512，β = 0.418，p < .001",
        results=[
            {"id": "ols", "title": "OLS多元回归", "summary": "技能可迁移性 β = 0.418, R² = 0.512, p < .001"},
            {"id": "alpha", "title": "Cronbach α 信度", "summary": "探索维度 Cronbach α = 0.642"},
            {"id": "freq", "title": "基础频数", "summary": "性别分布均衡"},
        ],
        findings=[{"title": "技能优先于起薪", "summary": "β = 0.418 (p < .001)"}],
        references=[{"citation": "张三, 李四. 青年职业流动实证研究[J]. 社会学研究, 2024, 39(2): 45-62."}],
        open_text_quotes=[{"respondent": "受访者#108（光谷产线技师）", "quote": "只要技术能带走，穿工装不丢人。"}],
        sample_info={"validN": 486, "rawN": 550},
    )
    assert brief["hasLowAlpha"] is True
    assert "486" in brief["allowedSampleIntegers"]
    assert "550" in brief["allowedSampleIntegers"]
    assert len(brief["references"]) == 1
    assert len(brief["openTextQuotes"]) == 1
    # OLS pillar should be ranked ahead of generic frequency
    assert brief["primaryPillars"][0]["title"] == "OLS多元回归"


def test_interleave_prose_and_exhibits_preserves_every_block_even_if_marker_missing():
    exhibit_blocks = [
        {"kind": "figure", "caption": "图 4-1 驱动回归森林图", "svg": "<svg/>"},
        {"kind": "table", "caption": "表 4-1 HC3 稳健回归表", "rows": []},
    ]
    blocks = _interleave_prose_and_exhibits(
        "第一段分析正文。\n\n[[EXHIBIT:0]]\n\n第二段收束正文。",
        exhibit_blocks,
    )
    kinds = [b["kind"] for b in blocks]
    assert kinds == ["paragraph", "figure", "paragraph", "table"]
    assert blocks[1]["caption"] == "图 4-1 驱动回归森林图"
    assert blocks[3]["caption"] == "表 4-1 HC3 稳健回归表"


def test_deep_author_5_passes_repairs_defects_and_preserves_exhibits():
    settings = _make_settings(Path("."))
    gen = _ScriptedDeepAuthorGenerator(inject_defects_once=True)
    sections = [
        {"id": "sec-abs", "title": "摘要", "part": "abstract", "body": "旧模板摘要"},
        {"id": "sec-1", "title": "一、绪论与研究问题", "part": "body", "body": "旧草稿"},
        {
            "id": "sec-3",
            "title": "四、核心驱动机理与深度实证建模",
            "part": "body",
            "body": "旧图表草稿",
            "blocks": [
                {"kind": "paragraph", "text": "旧段落"},
                {"kind": "figure", "caption": "图 4-1 核心回归森林图", "evidenceId": "ev-ols"},
                {"kind": "table", "caption": "表 4-1 HC3 稳健回归三线表", "evidenceId": "ev-hc3"},
            ],
        },
    ]

    result = asyncio.run(
        run_deep_report_authoring(
            settings=settings,
            generator=gen,
            topic="武汉市大学生新蓝领就业动机与留任机制研究",
            locked_stats_summary="有效样本 n = 486；多元回归 β = 0.418，R² = 0.512，p < .001",
            sections=sections,
            results=[{"id": "ols", "title": "OLS多元回归", "summary": "β = 0.418, R² = 0.512, p < .001"}],
            references=[{"citation": "张三. 青年技术就业研究[J]. 社会学研究, 2024."}],
            open_text_quotes=[{"respondent": "受访者#108", "quote": "技能可迁移让我更有底气。"}],
            sample_info={"validN": 486},
        )
    )

    assert result["applied"] is True
    assert result["awardTitle"].startswith("脱下“长衫”")
    assert result["namedPersonas"] == ["务实过渡型新蓝领", "高薪搏杀型手艺人", "体面认同型扎根者"]

    sec_map = {s["id"]: s for s in result["sections"]}
    assert "sec-abs" in sec_map
    assert "sec-1" in sec_map
    assert "sec-3" in sec_map

    # Exhibit section MUST preserve both figure and table blocks interleaved with repaired prose
    sec3 = sec_map["sec-3"]
    assert sec3["hasBlocks"] is True
    assert sec3["repairRounds"] >= 1
    exhibit_kinds = [b["kind"] for b in sec3["blocks"] if b["kind"] != "paragraph"]
    assert exhibit_kinds == ["figure", "table"]

    # Audit metrics must be strictly clean after repair
    audit = result["audit"]
    assert audit["clicheTotal"] == 0
    assert audit["causalOverreachCount"] == 0
    assert audit["zeroPCount"] == 0
    assert audit["rawVarCount"] == 0
    assert audit["abstractInGoldenZone"] is True
    assert 850 <= audit["abstractChars"] <= 1050
    assert audit["sentenceStd"] >= 22.0


def test_http_402_maps_to_insufficient_balance_and_surfaces_honestly(monkeypatch: pytest.MonkeyPatch):
    # 1. Verify low-level ChatCompletionClient translates HTTP 402 -> ProviderFailure("insufficient_balance")
    class _Fake402Response:
        status_code = 402
        headers = {"content-type": "application/json"}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_bytes(self):
            yield b'{"error":{"message":"Insufficient Balance"}}'

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def stream(self, *args, **kwargs):
            return _Fake402Response()

    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)
    client = ChatCompletionClient()
    with pytest.raises(ProviderFailure) as exc_info:
        asyncio.run(
            client.complete(
                {"provider": "deepseek", "baseUrl": "https://api.deepseek.com", "model": "deepseek-chat", "maxOutputTokens": 256},
                "sk-test-balance-zero",
                "hello",
                4096,
            )
        )
    assert exc_info.value.code == "insufficient_balance"

    # 2. Verify run_deep_report_authoring propagates errorCode == "insufficient_balance" without swallowing it
    settings = _make_settings(Path("."))
    gen = _ScriptedDeepAuthorGenerator(fail_with=ProviderFailure("insufficient_balance"))
    res = asyncio.run(
        run_deep_report_authoring(
            settings=settings,
            generator=gen,
            topic="武汉市大学生新蓝领研究",
            locked_stats_summary="n = 486",
            sections=[{"id": "sec-1", "title": "一、绪论", "part": "body", "body": "草稿"}],
        )
    )
    assert res["applied"] is False
    assert res["errorCode"] == "insufficient_balance"
    assert "402" in res["reason"] and "余额不足" in res["reason"]


def test_deep_author_http_route_requires_auth_and_returns_authored_payload(tmp_path: Path):
    settings = _make_settings(tmp_path)
    engine = _build_sqlite_engine()
    deliveries: dict[str, tuple[str, str]] = {}

    async def mail(cid: str, email: str, code: str) -> None:
        deliveries[cid] = (email, code)

    app = create_app(
        settings=settings,
        mail=mail,
        engine=engine,
        provider=_ScriptedDeepAuthorGenerator(inject_defects_once=False),
    )
    client = TestClient(app)

    payload = {
        "topic": "武汉市大学生新蓝领就业动机与留任机制研究",
        "lockedStatsSummary": "有效样本 n = 486；多元回归 β = 0.418，R² = 0.512，p < .001",
        "sections": [
            {"id": "sec-abs", "title": "摘要", "part": "abstract", "body": "草稿摘要"},
            {"id": "sec-1", "title": "一、绪论与研究问题", "part": "body", "body": "草稿一"},
        ],
        "references": [{"citation": "张三. 青年职业选择研究[J]. 社会学研究, 2024."}],
    }

    # Unauthenticated call must be rejected (401)
    unauth = client.post("/api/ide/deep-author-report", json=payload, headers={"Origin": ORIGIN})
    assert unauth.status_code == 401

    # Authenticate via code + verify flow
    r1 = client.post("/api/auth/code", headers={"origin": ORIGIN}, json={"email": "owner@example.test"})
    assert r1.status_code == 202
    cid = r1.json()["challengeId"]
    r2 = client.post("/api/auth/verify", headers={"origin": ORIGIN}, json={"challengeId": cid, "code": deliveries[cid][1]})
    assert r2.status_code == 200
    csrf = r2.json()["csrfToken"]

    res = client.post(
        "/api/ide/deep-author-report",
        json=payload,
        headers={"origin": ORIGIN, "x-csrf-token": csrf},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["applied"] is True
    assert body["audit"]["clicheTotal"] == 0
    assert body["audit"]["abstractInGoldenZone"] is True
    assert len(body["sections"]) == 2
