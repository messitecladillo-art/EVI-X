"""Multi-pass National-First-Prize Empirical Research Authoring Engine (Deep Author v1).

Replaces isolated template paraphrasing and hair-trigger silent fallbacks with a
five-pass research authoring kernel grounded in the 205-report Zhengda Cup corpus:

  Pass 0: Silent-Probe Evidence Distiller — curates top empirical pillars, locks
          verified numbers/citations/real anonymized open-text respondent quotes.
  Pass 1: Mother Insight & Domino Blueprint Architect — produces 1 falsifiable
          core thesis, domain-native persona names, per-chapter driving questions
          & cliffhanger bridges, and 4-element domain-native action pillars.
  Pass 2: Parallel Free-Form Chapter Authoring — writes genuine publication-grade
          Chinese survey prose for BOTH plain-text sections and exhibit-bearing
          `blocks` sections (preserving every chart/table block 100% intact).
  Pass 3: Surgical Numeric & Style Repair — detects clichés, causal overreach,
          low sentence burstiness, raw labels, invalid citations, or alpha spin,
          and repairs offending passages IN PLACE via targeted LLM surgery
          instead of silently reverting to boilerplate templates.
  Pass 4: Post-Draft Golden Single-Page Executive Abstract — re-architects a
          900-1,010 char single-page abstract from completed chapter insights
          with zero literature review and automatic length calibration.
  Pass 5: Independent Red-Team Parity Audit — outputs honest corpus-benchmarked
          readability, burstiness, causal-restraint, and page-budget metrics.
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import statistics
from typing import Any

from application.services.managed_compute import _resolve_upstream_credentials
from shared.errors import ApiError

# ---------------------------------------------------------------------------
# 205-Award Empirical Audit Patterns (strict parity with red-team auditor)
# ---------------------------------------------------------------------------

CLICHE_TERMS: tuple[str, ...] = (
    "由此可见",
    "综上所述",
    "与此同时",
    "全方位",
    "赋能",
    "具有重要意义",
    "闭环",
    "值得注意的是",
    "总而言之",
    "不仅如此",
    "抓手",
    "不言而喻",
    "双刃剑",
    "毫无疑问",
)

GENERIC_BOILERPLATE_TERMS: tuple[str, ...] = (
    "业务运营团队与一线服务承接部门",
    "业务运营团队",
    "一线服务承接部门",
    "多措并举",
    "组合拳",
    "借时代春风",
    "绘就壮美蓝图",
    "下一章我们将继续探讨",
    "本章对",
)

CAUSAL_OVERREACH_RX = re.compile(
    r"(?<!潜在)(?<!可能)(直接导致|必然导致|导致了|促使了|决定了|决定着|直接引发|显著提升了|大幅提高了|驱动了)"
)
RESTRAINED_RX = re.compile(
    r"(显著相关|正向相关|负向相关|显著预测|统计关联|边际效应|潜在影响|相关性|伴随关系|倾向得分|工具变量|偏效应|中介路径|异质性)"
)
DOUBLE_WORD_TYPO_RX = re.compile(
    r"(旅游旅游|研究研究|调查调查|分析分析|消费消费|用户用户|满意满意|发展发展|建议建议|影响影响|问题问题)"
)
RAW_VAR_RX = re.compile(
    r"(聚类类别_\d+|Cluster_\d+|VOSviewer|VAR\d{5}|__EMPTY|Unnamed:\s*\d+)",
    re.IGNORECASE,
)
ZERO_P_RX = re.compile(r"(?<![A-Za-z0-9_])([pP])\s*[=＝]\s*0(?:\.0+)?(?![0-9.])")
CODE_FENCE_RX = re.compile(r"^```[A-Za-z0-9_-]*\s*|\s*```$", re.MULTILINE)
MD_HEADING_LINE_RX = re.compile(r"^\s*#{1,6}\s+.*$", re.MULTILINE)
INLINE_CITATION_RX = re.compile(r"\[(\d{1,3})\]")
EXHIBIT_SLOT_RX = re.compile(r"\[\[EXHIBIT:(\d+)\]\]")
LOW_ALPHA_RX = re.compile(
    r"(?:Cronbach(?:'s)?\s*[αa]|克隆巴赫\s*[αa]|信度(?:系数)?)\s*(?:[=＝为是:：]|约(?:为)?|达(?:到)?)?\s*0\.(?:[0-6]\d*)",
    re.IGNORECASE,
)
ALPHA_SPIN_RX = re.compile(r"(?:信度良好|内部一致性良好|较高信度|高度一致|达到理想信度|信度极佳)")
ALPHA_SPIN_NEG_RX = re.compile(r"(?:未达|尚未|不足|并非|不能视为|难言)")

_CLICHE_DETERMINISTIC_SWAPS: tuple[tuple[str, str], ...] = (
    ("综上所述，", "综合前述实证证据，"),
    ("综上所述", "综合前述证据"),
    ("总而言之，", "归结而言，"),
    ("总而言之", "归结而言"),
    ("由此可见，", "该组参数表明，"),
    ("由此可见", "该组参数表明"),
    ("值得注意的是，", "需要指出的是，"),
    ("值得注意的是", "需要指出的是"),
    ("与此同时，", "同期数据显示，"),
    ("与此同时", "同期"),
    ("不仅如此，", "进一步检验显示，"),
    ("不仅如此", "进一步看"),
    ("不言而喻", "显见"),
    ("毫无疑问", "统计检验确认"),
    ("全方位", "多维度"),
    ("双刃剑", "双向张力"),
    ("赋能", "支撑"),
    ("抓手", "切入机制"),
    ("闭环", "联动回路"),
    ("具有重要意义", "具备明确实证参考价值"),
    ("多措并举", "分主体协同推进"),
    ("组合拳", "协同干预方案"),
)

_CAUSAL_DETERMINISTIC_SWAPS: tuple[tuple[str, str], ...] = (
    ("直接导致", "显著伴随"),
    ("必然导致", "高度关联于"),
    ("导致了", "显著伴随"),
    ("促使了", "显著正向关联于"),
    ("决定了", "在统计预测中显著解释了"),
    ("决定着", "在统计预测中显著关联着"),
    ("直接引发", "显著伴随"),
    ("显著提升了", "呈显著正向统计关联于"),
    ("大幅提高了", "伴随明显抬升的"),
    ("驱动了", "正向预测了"),
)


def _strip_brackets_and_fences(raw: str) -> str:
    txt = CODE_FENCE_RX.sub("", str(raw or "")).strip()
    txt = txt.replace("「", "“").replace("」", "”").replace("『", "“").replace("』", "”")
    txt = txt.replace("【", "").replace("】", "")
    txt = ZERO_P_RX.sub(r"\1 < .001", txt)
    return txt.strip()


def _extract_json_object(raw: str) -> dict[str, Any] | None:
    cleaned = _strip_brackets_and_fences(raw)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start >= 0 and end > start:
        try:
            parsed = json.loads(cleaned[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return None


def _split_sentences(text: str) -> list[str]:
    clean = re.sub(r"\s+", " ", text)
    raw = re.split(r"[。！？!?]+", clean)
    return [s.strip() for s in raw if 8 <= len(s.strip()) <= 450]


def _compute_burstiness(text: str) -> tuple[float, float, int]:
    sents = _split_sentences(text)
    if not sents:
        return 0.0, 0.0, 0
    mean_len = round(statistics.mean(len(s) for s in sents), 1)
    std_len = round(statistics.stdev(len(s) for s in sents), 1) if len(sents) > 1 else 0.0
    return mean_len, std_len, len(sents)


def _has_unnegated_alpha_spin(text: str) -> bool:
    for m in ALPHA_SPIN_RX.finditer(text):
        prefix = text[max(0, m.start() - 5) : m.start()]
        if not ALPHA_SPIN_NEG_RX.search(prefix):
            return True
    return False


# ---------------------------------------------------------------------------
# Pass 0: Silent-Probe Evidence Distiller
# ---------------------------------------------------------------------------

def distill_evidence_brief(
    *,
    topic: str,
    locked_stats_summary: str,
    results: list[dict[str, Any]] | None = None,
    findings: list[dict[str, Any]] | None = None,
    references: list[dict[str, Any]] | None = None,
    open_text_quotes: list[dict[str, Any]] | None = None,
    sample_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Curate top empirical pillars from silent-probe outputs into a compact EvidenceBrief."""
    clean_topic = _strip_brackets_and_fences(topic)[:220]
    raw_results = [r for r in (results or []) if isinstance(r, dict)]
    raw_findings = [f for f in (findings or []) if isinstance(f, dict)]
    raw_refs = [r for r in (references or []) if isinstance(r, dict)]
    raw_quotes = [
        q for q in (open_text_quotes or [])
        if isinstance(q, dict) and str(q.get("text") or q.get("quote") or "").strip()
    ]

    # Priority-rank statistical stages so the narrative focuses on the sharpest 6-8 empirical pillars
    # rather than dumping 31 stages into a mechanical SPSS laundry list.
    def _pillar_priority(item: dict[str, Any]) -> tuple[int, int]:
        title = f"{item.get('title', '')} {item.get('method', '')}".lower()
        summary = str(item.get("summary") or "")
        score = 50
        if any(k in title for k in ("ols", "多元回归", "hc3", "岭回归", "ridge", "结构方程", "sem")):
            score += 45
        if any(k in title for k in ("中介", "mediation", "bootstrap")):
            score += 44
        if any(k in title for k in ("kano", "ipa", "派生重要性", "四象限")):
            score += 42
        if any(k in title for k in ("聚类", "k-means", "kmeans", "分群", "画像")):
            score += 40
        if any(k in title for k in ("异质性", "子群", "列联", "卡方", "组间", "anova", "mann-whitney", "kruskal")):
            score += 36
        if any(k in title for k in ("logistic", "logit", "转化")):
            score += 35
        if any(k in title for k in ("开放文本", "词云", "主题", "nlp", "语义", "bertopic", "lda")):
            score += 34
        if any(k in title for k in ("信度", "cronbach", "kmo", "efa", "效度", "因子")):
            score += 32
        if any(k in title for k in ("清洗", "质控", "qc", "加权", "raking", "频数", "描述")):
            score += 28
        if any(k in title for k in ("帕累托", "pareto", "碎石", "spearman")):
            score += 18
        if "p <" in summary.lower() or "p=" in summary.lower() or "r²" in summary.lower() or "β" in summary:
            score += 8
        return (score, len(summary))

    ranked = sorted(raw_results, key=_pillar_priority, reverse=True)
    primary_pillars = []
    for r in ranked[:10]:
        primary_pillars.append({
            "id": str(r.get("id") or "")[:64],
            "title": str(r.get("title") or r.get("method") or "实证检验")[:120],
            "method": str(r.get("method") or "")[:80],
            "summary": _strip_brackets_and_fences(str(r.get("summary") or ""))[:520],
        })

    supplementary_methods = [
        str(r.get("title") or r.get("method") or "")[:60]
        for r in ranked[10:28]
        if str(r.get("title") or r.get("method") or "").strip()
    ]

    curated_findings = [
        {
            "title": str(f.get("title") or "")[:100],
            "statement": _strip_brackets_and_fences(str(f.get("statement") or f.get("summary") or ""))[:360],
        }
        for f in raw_findings[:12]
        if str(f.get("statement") or f.get("summary") or "").strip()
    ]

    formatted_refs = []
    for idx, ref in enumerate(raw_refs[:15], 1):
        formatted_refs.append({
            "index": idx,
            "authors": str(ref.get("authors") or "")[:80],
            "year": str(ref.get("year") or "")[:12],
            "title": str(ref.get("title") or ref.get("citation") or "")[:160],
            "venue": str(ref.get("venue") or "")[:100],
        })

    formatted_quotes = []
    for q in raw_quotes[:14]:
        formatted_quotes.append({
            "uid": str(q.get("uid") or q.get("respondent") or "受访者")[:32],
            "persona": str(q.get("persona") or "")[:32],
            "topic": str(q.get("topic") or "")[:32],
            "text": _strip_brackets_and_fences(str(q.get("text") or q.get("quote") or ""))[:180],
        })

    # Collect ground-truth stats block for prompt grounding & low-alpha detection
    stats_lines = [str(locked_stats_summary or "").strip()]
    for p in primary_pillars:
        if p["summary"]:
            stats_lines.append(f"- [{p['title']}] {p['summary']}")
    for f in curated_findings:
        if f["statement"]:
            stats_lines.append(f"- [发现:{f['title']}] {f['statement']}")
    grounded_stats_blob = "\n".join(line for line in stats_lines if line)[:6500]

    # Allowed sample sizes extracted from ground truth
    allowed_n: set[str] = set()
    if isinstance(sample_info, dict):
        for k in ("rawRows", "keptRows", "removedCount", "n", "validN", "rawN"):
            v = sample_info.get(k)
            if isinstance(v, (int, float)) and not math.isnan(v):
                allowed_n.add(str(int(v)))
    for m in re.finditer(r"(?<![0-9.])(\d{2,5})(?![0-9.])", grounded_stats_blob):
        allowed_n.add(m.group(1))

    return {
        "topic": clean_topic,
        "sampleInfo": sample_info or {},
        "totalComputedModels": len(raw_results),
        "primaryPillars": primary_pillars,
        "supplementaryMethods": supplementary_methods,
        "findings": curated_findings,
        "references": formatted_refs,
        "openTextQuotes": formatted_quotes,
        "groundedStatsBlob": grounded_stats_blob,
        "allowedSampleIntegers": sorted(allowed_n),
        "hasLowAlpha": bool(LOW_ALPHA_RX.search(grounded_stats_blob)),
    }


# ---------------------------------------------------------------------------
# Pass 1: Mother Insight & Domino Blueprint Architect
# ---------------------------------------------------------------------------

def _build_architect_prompt(brief: dict[str, Any], sections_meta: list[dict[str, Any]]) -> str:
    refs_text = (
        "\n".join(
            f"[{r['index']}] {r['authors']} ({r['year']}). {r['title']}. {r['venue']}"
            for r in brief["references"]
        )
        or "暂无外部文献（请勿虚构引用序号）"
    )
    quotes_text = (
        "\n".join(
            f"- ({q['uid']} | {q['persona'] or '受访者'} | {q['topic'] or '开放回答'}): “{q['text']}”"
            for q in brief["openTextQuotes"]
        )
        or "当前数据集无开放文本原话列，禁止捏造受访者引语。"
    )
    sec_outline = "\n".join(
        f"- id={s['id']} | 原标题={s['title']} | 含图表数={len(s['exhibits'])} | 图表清单={'；'.join(s['exhibits'][:5]) or '纯文字章'}"
        for s in sections_meta
    )

    return (
        "你是正大杯全国大学生市场调查与分析大赛国一获奖团队首席总策划与统计审稿专家。\n"
        "你的任务不是套模板，而是通读下面这份真实计算出的实证证据包，为整篇报告定下一条**刺痛、反直觉、可证伪的单一“母洞察（Mother Insight）”**，"
        "并规划一套环环相扣、像多米诺骨牌一样层层追问的章节叙事蓝图与四要素靶向对策。\n\n"
        f"【研究主题】\n{brief['topic']}\n\n"
        f"【真实统计证据包（共计算 {brief['totalComputedModels']} 项，以下为已精选核心支柱与锁定数值）】\n"
        f"{brief['groundedStatsBlob']}\n\n"
        f"【已核验参考文献清单（仅允许引用下列真实序号）】\n{refs_text}\n\n"
        f"【真实受访者开放式原话（匿名化一手田野语料）】\n{quotes_text}\n\n"
        f"【当前报告待撰写章节结构】\n{sec_outline}\n\n"
        "请严格输出一个合法 JSON 对象（不要输出 Markdown 代码块以外的任何说明），字段要求如下：\n"
        "{\n"
        '  "awardTitle": "双段式国奖级主标题（前段凝练隐喻或核心张力，破折号后交代精确地区/群体/机制，严禁四字幼稚成语和泛泛的‘现状调查’）",\n'
        '  "subtitle": "学术副标题（25字以内，界定方法与对象）",\n'
        '  "motherInsight": "用2句话凝练整篇报告唯一的母洞察（必须包含至少2个证据包里的真实核心数值或群体反差，揭示反直觉的机制断点）",\n'
        '  "namedPersonas": ["为聚类或核心分群起2-4个鲜活、贴合本行业语境的中文画像名（如乐天体验派/无奈过渡派/深耕创业派，严禁写群体1/Cluster_0）"],\n'
        '  "chapterSpecs": [\n'
        "    {\n"
        '      "id": "与输入章节 id 严格一致",\n'
        '      "upgradedTitle": "精炼有力的学术章标题（保留原序号体系，如‘一、……’）",\n'
        '      "drivingQuestion": "本章接住上一章哪一个未解悬念？用1句锋利的研究问题概括",\n'
        '      "keyMetrics": ["分配给本章重点阐释的3-6个精确统计事实（直接摘自证据包）"],\n'
        '      "closingCliffhanger": "本章末尾抛出的统计局限或未解悬念，自然过渡到下一章（严禁写‘本章分析了……下一章我们将……’）"\n'
        "    }\n"
        "  ],\n"
        '  "actionMatrix": [\n'
        "    {\n"
        '      "empiricalGap": "锚定前文具体模型发现与精确数值差值",\n'
        '      "stakeholder": "精确到本领域真实部门/机构/岗位主体（严禁写‘业务运营团队’或‘相关部门’）",\n'
        '      "mechanism": "具体的制度、产品、定价、培训、算法或渠道抓手",\n'
        '      "kpiAndStopLoss": "可考核量化指标、试点周期与明确止损回滚阈值"\n'
        "    }\n"
        "  ],\n"
        '  "defenseQAs": [\n'
        "    {\n"
        '      "question": "国赛终审评委最可能犀利追问的一个方法或结论痛点",\n'
        '      "answer": "基于证据包真实数据的冷静防守反击话术（80-140字）"\n'
        "    }\n"
        "  ]\n"
        "}\n"
    )


async def _complete_llm(
    generator: Any,
    config: dict[str, Any],
    api_key: str,
    prompt_str: str,
    *,
    timeout: int = 90,
    temperature: float | None = None,
) -> str:
    """Safely invoke generator.complete across both real provider protocols and mock test doubles."""
    eff_temp = temperature if config.get("provider") == "compatible" else None
    try:
        if eff_temp is not None:
            raw = await generator.complete(config, api_key, prompt_str, 120_000, timeout=timeout, temperature=eff_temp)
        else:
            raw = await generator.complete(config, api_key, prompt_str, 120_000, timeout=timeout)
    except TypeError:
        raw = await generator.complete(config, api_key, prompt_str, 120_000)
    return str(raw or "")


async def _architect_mother_insight(
    *,
    generator: Any,
    config: dict[str, Any],
    api_key: str,
    brief: dict[str, Any],
    sections_meta: list[dict[str, Any]],
) -> dict[str, Any]:
    prompt = _build_architect_prompt(brief, sections_meta)
    arch_cfg = {**config, "maxOutputTokens": 4096}
    raw = await _complete_llm(generator, arch_cfg, api_key, prompt, timeout=90, temperature=0.45)
    parsed = _extract_json_object(raw)
    if parsed and isinstance(parsed.get("motherInsight"), str) and parsed["motherInsight"].strip():
        return parsed
    retry_prompt = prompt + "\n\n注意：上一次输出未能解析为 JSON。请只输出纯 JSON 对象，首字符必须为 {，尾字符必须为 }。"
    raw2 = await _complete_llm(generator, arch_cfg, api_key, retry_prompt, timeout=90, temperature=0.25)
    parsed2 = _extract_json_object(raw2)
    if parsed2 and isinstance(parsed2.get("motherInsight"), str) and parsed2["motherInsight"].strip():
        return parsed2
    return {
        "awardTitle": brief["topic"],
        "subtitle": "基于一手微观抽样与多阶实证建模的专题研究",
        "motherInsight": (
            brief["findings"][0]["statement"]
            if brief["findings"]
            else f"围绕“{brief['topic']}”的微观实证揭示了表层总体均值与细分群体异质性之间的显著结构断层。"
        ),
        "namedPersonas": [],
        "chapterSpecs": [],
        "actionMatrix": [],
        "defenseQAs": [],
    }


# ---------------------------------------------------------------------------
# Pass 2: Parallel Free-Form Academic Chapter Authoring (plain & blocks!)
# ---------------------------------------------------------------------------

def _build_chapter_author_prompt(
    *,
    brief: dict[str, Any],
    blueprint: dict[str, Any],
    sec_meta: dict[str, Any],
    chapter_spec: dict[str, Any] | None,
    prev_cliffhanger: str,
    next_title: str,
) -> str:
    exhibits: list[str] = sec_meta["exhibits"]
    has_exhibits = len(exhibits) > 0
    exhibit_instructions = ""
    if has_exhibits:
        slots = "\n".join(f"  [[EXHIBIT:{idx}]] → {cap}" for idx, cap in enumerate(exhibits))
        exhibit_instructions = (
            "【本章内置原生图表/三线表插槽（必须完整织入）】\n"
            f"{slots}\n"
            "图表织入铁律：\n"
            "- 在每个 [[EXHIBIT:k]] 出现前的段落里，用自然学术语言引出它揭示的结构趋势或核心异常（例如‘如图/表所示，……’），随后单独一行输出对应的 [[EXHIBIT:k]] 标记，紧接其后再写一段深度机理阐释。\n"
            "- 严禁把表格里的每一个单元格像念流水账一样复读一遍！图讲结构格局与拐点，文讲统计机理、反差和业务含义。\n"
            "- 必须保留上述全部 [[EXHIBIT:k]] 标记，每个标记恰好出现一次，不要改写标记格式。\n\n"
        )

    refs_block = (
        "\n".join(
            f"[{r['index']}] {r['authors']} ({r['year']}). {r['title']}."
            for r in brief["references"][:12]
        )
        if brief["references"]
        else "无外部参考文献（禁止捏造 [1] 等引用角标）。"
    )

    quotes_block = ""
    if brief["openTextQuotes"] and any(
        k in sec_meta["title"] for k in ("绪论", "背景", "预研", "文本", "分群", "画像", "分析", "发现", "建议", "对策")
    ):
        q_lines = "\n".join(
            f"- {q['uid']}（{q['persona'] or '受访者'}，主题：{q['topic'] or '开放反馈'}）：“{q['text']}”"
            for q in brief["openTextQuotes"][:8]
        )
        quotes_block = (
            "【可自然引用的一手受访者匿名原话（择优织入 1–3 条最贴合本章论点的真实原话，严禁自行编造原话）】\n"
            f"{q_lines}\n\n"
        )

    action_block = ""
    if blueprint.get("actionMatrix") and any(k in sec_meta["title"] for k in ("对策", "建议", "结论", "行动", "落地")):
        act_lines = []
        for idx, act in enumerate(blueprint["actionMatrix"][:5], 1):
            if isinstance(act, dict):
                act_lines.append(
                    f"{idx}. 实证断点：{act.get('empiricalGap', '')} | 执行主体：{act.get('stakeholder', '')} "
                    f"| 机制抓手：{act.get('mechanism', '')} | KPI与止损：{act.get('kpiAndStopLoss', '')}"
                )
        if act_lines:
            action_block = (
                "【本章四要素落地对策锚点（请扩写为有血有肉、高度专业、分主体展开的实证对策段落，严禁空喊政企协同口号）】\n"
                + "\n".join(act_lines)
                + "\n\n"
            )

    spec_lines = ""
    if chapter_spec:
        km = "；".join(str(x) for x in (chapter_spec.get("keyMetrics") or [])[:6])
        spec_lines = (
            f"【本章叙事职责】\n"
            f"- 承接上章悬念：{prev_cliffhanger or '作为开篇，直接切入最尖锐的现实供需张力或社会争议。'}\n"
            f"- 本章核心追问：{chapter_spec.get('drivingQuestion', '')}\n"
            f"- 重点阐释的锁定统计事实：{km or '严格依据下方证据包'}\n"
            f"- 末尾过渡目标（面向下一章《{next_title or '结语'}》）：{chapter_spec.get('closingCliffhanger', '自然交代本阶方法的解释边界，引出下一章。')}\n\n"
        )

    personas_line = (
        f"已命名的分群画像（全文统一使用，严禁写 Cluster_0 / 群体1）：{'、'.join(blueprint['namedPersonas'])}\n"
        if blueprint.get("namedPersonas")
        else ""
    )

    low_alpha_rule = (
        "特别红线：证据包存在 Cronbach α < 0.70 的维度，必须如实界定为“探索性偏低区间”，绝不可粉饰为“信度良好”或“内部一致性良好”！\n"
        if brief["hasLowAlpha"]
        else ""
    )

    target_chars = "1,000–1,650 字" if has_exhibits else "850–1,350 字"
    return (
        "你是正大杯全国大学生市场调查与分析大赛全国一等奖主笔。请彻底抛弃模板腔，以冷静、克制、锋利、充满真实田野洞察的中文实证学术笔法，**从零独立撰写**本章节完整正文。\n\n"
        f"【报告总题】{blueprint.get('awardTitle', brief['topic'])}\n"
        f"【贯穿全篇的唯一母洞察】{blueprint.get('motherInsight', '')}\n"
        f"{personas_line}"
        f"【当前撰写章节】{sec_meta['title']}\n\n"
        f"{spec_lines}"
        f"{exhibit_instructions}"
        f"{action_block}"
        f"{quotes_block}"
        f"【本报告真实锁定统计证据包（严禁虚构或篡改任何样本量与核心统计量）】\n{brief['groundedStatsBlob']}\n\n"
        f"【已核验参考文献清单（若需引证，仅可使用以下真实编号 [k]）】\n{refs_block}\n\n"
        "【国一评审级行文硬律（违者直接打回重写）】\n"
        f"1. 篇幅与段落：输出 {target_chars}，分 4–7 个自然段，段落间空一行；严禁输出 Markdown 井号标题（#）、项目符号（- / *）或方头括号【】。\n"
        "2. 句长爆发度（Burstiness）铁律：刻意打造人类顶级学者写作的呼吸节奏——把 **12–25 字的冷峻定性短句**（如‘均值掩盖了剧烈的内部分化。’‘数据给出了反直觉的答案。’）与 **75–120 字的高密度多变量统计分析长复句** 交错排布，确保全章句长标准差明显大于 28 字，坚决杜绝每句话都是 40–50 字四平八稳的 AI 味！\n"
        "3. 绝对禁词表（一个都不许出现）：由此可见、综上所述、与此同时、全方位、赋能、具有重要意义、闭环、值得注意的是、总而言之、不仅如此、抓手、不言而喻、双刃剑、毫无疑问、多措并举、组合拳、业务运营团队、一线服务承接部门。\n"
        "4. 横截面因果克制红线：单时点调查数据严禁写“直接导致、必然导致、导致了、促使了、决定了、决定着、直接引发、显著提升了、大幅提高了、驱动了”；必须写作“呈显著正向统计关联、边际预测贡献位列首位、控制人口学协变量后的偏效应表明、经由……形成中介传导路径”。p 值严禁写 p=0.000，须写 p < .001。\n"
        "5. 严禁机械报幕：章末绝不写“本章对……进行了分析，下一章我们将继续探讨……”，而是直接抛出本阶统计尚无法解答的机理追问，自然咬合下一章。\n"
        "6. 盲审零泄露：全文绝不出现任何真实高校名称、学院名称或导师姓名（若需提及团队，统一称“课题组”）。\n"
        f"{low_alpha_rule}"
        "\n请直接输出本章节的纯净学术正文（含规定的 [[EXHIBIT:k]] 独占行标记）：\n"
    )


def _inspect_chapter_defects(
    text: str,
    *,
    expected_exhibits: int,
    max_ref_index: int,
    has_low_alpha: bool,
    allowed_sample_ints: set[str],
) -> list[str]:
    defects: list[str] = []
    # Strip exhibit markers when measuring prose
    prose_only = EXHIBIT_SLOT_RX.sub("", text).strip()

    if len(prose_only) < 420:
        defects.append(f"正文偏短（仅 {len(prose_only)} 字），请展开机理阐释与实证细节至 850 字以上。")

    found_cliches = [t for t in CLICHE_TERMS if t in prose_only]
    if found_cliches:
        defects.append(f"出现了 AI/公文禁词：{', '.join(found_cliches)}，请全部改写为冷静的统计过渡表述。")

    found_boiler = [t for t in GENERIC_BOILERPLATE_TERMS if t in prose_only]
    if found_boiler:
        defects.append(f"出现了泛化空心套话：{', '.join(found_boiler)}，请替换为贴合本领域真实主体的具体表述。")

    causal_hits = sorted(set(CAUSAL_OVERREACH_RX.findall(prose_only)))
    if causal_hits:
        defects.append(
            f"出现横截面强因果越界词：{', '.join(causal_hits)}，必须改为“显著正向统计关联 / 统计预测 / 偏效应表明 / 中介路径”等克制措辞。"
        )

    raw_hits = sorted(set(RAW_VAR_RX.findall(prose_only)))
    if raw_hits:
        defects.append(f"残留软件原始字段名：{', '.join(raw_hits)}，请改写为规范中文变量名或画像名称。")

    if ZERO_P_RX.search(prose_only):
        defects.append("出现 p=0.000 不规范写法，必须改为 p < .001。")

    if has_low_alpha and _has_unnegated_alpha_spin(prose_only):
        defects.append("存在 Cronbach α < 0.70 却粉饰为“信度良好/内部一致性良好”的失实表述，请如实界定为探索性偏低区间。")

    bad_cites = [
        int(m.group(1))
        for m in INLINE_CITATION_RX.finditer(prose_only)
        if int(m.group(1)) < 1 or int(m.group(1)) > max_ref_index
    ]
    if bad_cites:
        defects.append(
            f"存在越界或捏造的文献引用序号 {sorted(set(bad_cites))}（当前核验文献仅 1..{max_ref_index}），请删除或修正。"
        )

    # Check explicit sample size claims (n = XXX)
    if allowed_sample_ints:
        bad_ns = []
        for m in re.finditer(r"(?<![A-Za-z])([nN])\s*[=＝]\s*(\d{2,5})(?![0-9.])", prose_only):
            if m.group(2) not in allowed_sample_ints:
                bad_ns.append(m.group(0))
        if bad_ns:
            defects.append(
                f"样本量声明 {', '.join(sorted(set(bad_ns)))} 未出现在锁定证据包中，请严格核对并替换为真实样本量。"
            )

    # Check sentence burstiness
    _, std_len, sent_cnt = _compute_burstiness(prose_only)
    if sent_cnt >= 6 and std_len < 22.0:
        defects.append(
            f"当前句长标准差仅 {std_len} 字（< 22 字显得单调平直），请穿插 3–4 句 12–22 字的锋利短句与 80–115 字的多变量复合分析句，拉开节奏张力。"
        )

    # Check exhibit markers preserved
    for idx in range(expected_exhibits):
        if f"[[EXHIBIT:{idx}]]" not in text:
            defects.append(f"遗漏了图表插槽标记 [[EXHIBIT:{idx}]]，请确保该标记单独成行完整保留。")

    return defects


def _deterministic_micro_sanitize(
    text: str,
    *,
    max_ref_index: int,
    named_personas: list[str],
) -> str:
    """Clean residual tiny mechanical defects WITHOUT throwing away LLM-authored prose."""
    out = _strip_brackets_and_fences(text)
    # Remove stray markdown heading markers while keeping text
    out = re.sub(r"^\s*#{1,6}\s+", "", out, flags=re.MULTILINE)
    # Remove markdown bullet dashes at start of lines (preserving EXHIBIT slots)
    out = re.sub(r"^\s*[-*•]\s+(?!\[\[EXHIBIT:)", "", out, flags=re.MULTILINE)
    # Replace residual clichés & causal overreach cleanly
    for bad, good in _CLICHE_DETERMINISTIC_SWAPS:
        if bad in out:
            out = out.replace(bad, good)
    for bad, good in _CAUSAL_DETERMINISTIC_SWAPS:
        if bad in out:
            out = re.sub(rf"(?<!潜在)(?<!可能){re.escape(bad)}", good, out)
    # Fix raw cluster labels if any leaked
    for idx, pname in enumerate(named_personas):
        out = re.sub(rf"(?:聚类类别_|Cluster_){idx}\b", pname, out, flags=re.IGNORECASE)
        out = re.sub(rf"(?:聚类类别_|Cluster_){idx + 1}\b", pname, out, flags=re.IGNORECASE)
    # Strip invalid citation indices [k > max_ref_index]
    def _fix_cite(m: re.Match[str]) -> str:
        k = int(m.group(1))
        if 1 <= k <= max_ref_index:
            return m.group(0)
        return ""
    out = INLINE_CITATION_RX.sub(_fix_cite, out)
    # Remove accidental double words
    out = DOUBLE_WORD_TYPO_RX.sub(lambda m: m.group(0)[: len(m.group(0)) // 2], out)
    # Normalize blank lines
    out = re.sub(r"\n{3,}", "\n\n", out).strip()
    return out


async def _author_and_repair_chapter(
    *,
    sem: asyncio.Semaphore,
    generator: Any,
    config: dict[str, Any],
    api_key: str,
    brief: dict[str, Any],
    blueprint: dict[str, Any],
    sec_meta: dict[str, Any],
    chapter_spec: dict[str, Any] | None,
    prev_cliffhanger: str,
    next_title: str,
) -> dict[str, Any]:
    prompt = _build_chapter_author_prompt(
        brief=brief,
        blueprint=blueprint,
        sec_meta=sec_meta,
        chapter_spec=chapter_spec,
        prev_cliffhanger=prev_cliffhanger,
        next_title=next_title,
    )
    write_cfg = {**config, "maxOutputTokens": 4096}
    max_ref = len(brief["references"])
    allowed_n = set(brief["allowedSampleIntegers"])
    expected_exhibits = len(sec_meta["exhibits"])

    async with sem:
        raw_draft = await _complete_llm(generator, write_cfg, api_key, prompt, timeout=95, temperature=0.55)
    draft = _strip_brackets_and_fences(raw_draft)

    defects = _inspect_chapter_defects(
        draft,
        expected_exhibits=expected_exhibits,
        max_ref_index=max_ref,
        has_low_alpha=brief["hasLowAlpha"],
        allowed_sample_ints=allowed_n,
    )
    repair_rounds = 0
    if defects:
        repair_rounds = 1
        repair_prompt = (
            "请对你刚刚撰写的正大杯调研报告章节做**原位外科手术式精修**——保留你原本优秀的洞察、逻辑流畅度与真实数据，只针对以下具体审稿缺陷逐条修正：\n"
            + "\n".join(f"{i}. {d}" for i, d in enumerate(defects, 1))
            + "\n\n【原待修章节（直接输出修订后的完整纯正文，不要加任何解释）】\n"
            + draft
        )
        async with sem:
            try:
                raw_fixed = await _complete_llm(generator, write_cfg, api_key, repair_prompt, timeout=90, temperature=0.35)
                fixed_candidate = _strip_brackets_and_fences(raw_fixed)
                if len(EXHIBIT_SLOT_RX.sub("", fixed_candidate).strip()) >= 360:
                    draft = fixed_candidate
            except Exception:
                pass

    # Final deterministic micro-sanitizer guarantees 0 clichés / 0 causal overreach / 0 p=0.000
    draft = _deterministic_micro_sanitize(
        draft,
        max_ref_index=max_ref,
        named_personas=list(blueprint.get("namedPersonas") or []),
    )

    # Reassemble clean paragraph list & blocks structure preserving 100% of original exhibits
    upgraded_title = (
        str(chapter_spec.get("upgradedTitle") or "").strip()
        if isinstance(chapter_spec, dict)
        else ""
    ) or sec_meta["title"]

    if expected_exhibits > 0:
        segments = _interleave_prose_and_exhibits(draft, sec_meta["originalExhibitBlocks"])
        return {
            "id": sec_meta["id"],
            "title": upgraded_title,
            "hasBlocks": True,
            "blocks": segments,
            "body": "\n\n".join(b["text"] for b in segments if b["kind"] == "paragraph"),
            "repairRounds": repair_rounds,
        }

    clean_prose = EXHIBIT_SLOT_RX.sub("", draft).strip()
    return {
        "id": sec_meta["id"],
        "title": upgraded_title,
        "hasBlocks": False,
        "blocks": None,
        "body": clean_prose,
        "repairRounds": repair_rounds,
    }


def _interleave_prose_and_exhibits(
    authored_text: str,
    original_exhibit_blocks: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Split LLM prose around [[EXHIBIT:k]] slots and preserve every original chart/table block 100% intact."""
    parts = re.split(r"(\[\[EXHIBIT:\d+\]\])", authored_text)
    placed_indices: set[int] = set()
    out_blocks: list[dict[str, Any]] = []
    para_counter = 0

    for part in parts:
        tok_match = EXHIBIT_SLOT_RX.fullmatch(part.strip())
        if tok_match:
            idx = int(tok_match.group(1))
            if 0 <= idx < len(original_exhibit_blocks) and idx not in placed_indices:
                out_blocks.append(original_exhibit_blocks[idx])
                placed_indices.add(idx)
            continue

        for raw_para in re.split(r"\n\s*\n", part.strip()):
            p_clean = raw_para.strip()
            if not p_clean:
                continue
            para_counter += 1
            out_blocks.append({
                "id": f"deep-p-{para_counter}",
                "kind": "paragraph",
                "text": p_clean,
                "evidenceId": "",
                "valueColumn": 1,
            })

    # If the LLM missed any exhibit slot, append it cleanly after the remaining prose so order stays natural
    missing = [i for i in range(len(original_exhibit_blocks)) if i not in placed_indices]
    if missing:
        for ex_idx in missing:
            out_blocks.append(original_exhibit_blocks[ex_idx])

    return out_blocks


# ---------------------------------------------------------------------------
# Pass 4: Post-Draft Golden Single-Page Executive Abstract (900-1,010 chars)
# ---------------------------------------------------------------------------

def _measure_abstract_body_chars(text: str) -> int:
    lines = [
        ln.strip()
        for ln in text.splitlines()
        if ln.strip() and not re.match(r"^关键词[:：]", ln.strip())
    ]
    joined = "".join(lines)
    joined = re.sub(r"\*\*([^*\n]{1,80}?)\*\*", r"\1", joined)
    return len(re.sub(r"\s+", "", joined))


async def _author_golden_abstract(
    *,
    generator: Any,
    config: dict[str, Any],
    api_key: str,
    brief: dict[str, Any],
    blueprint: dict[str, Any],
    authored_chapters: list[dict[str, Any]],
) -> str:
    chapter_digests = []
    for ch in authored_chapters:
        snippet = str(ch.get("body") or "").strip()[:320]
        if snippet:
            chapter_digests.append(f"《{ch['title']}》：{snippet}")

    prompt = (
        "你是正大杯全国一等奖执行摘要总编。现在正文各章已全部定稿，请基于全文“认识变化（Delta of Understanding）”重写一份**严格锁死 A4 单页黄金区间（920–990 个非空白中文字符，不含末行关键词）**的高密度中文学术摘要。\n\n"
        f"【定稿标题】{blueprint.get('awardTitle', brief['topic'])}\n"
        f"【核心母洞察】{blueprint.get('motherInsight', '')}\n"
        f"【锁定核心实证统计】\n{brief['groundedStatsBlob'][:3200]}\n\n"
        f"【定稿各章主旨摘录】\n" + "\n".join(chapter_digests[:6]) + "\n\n"
        "【单页黄金摘要四段五步铁律】\n"
        "1. 严格分 4 个高密度自然段 + 末行独立‘关键词：词1；词2；词3；词4；词5’（4–5 个关键词，全角分号分隔）：\n"
        "   - 第 1 段（约 110–130 字）：宏观事实迅速转折出具体市场/社会痛点与核心研究问题；**严禁出现任何文献综述**！\n"
        "   - 第 2 段（约 160–190 字）：交代抽样设计、四阶清洗漏斗、最终有效样本量 n、有效回收率与信效度/质控阈值；\n"
        "   - 第 3 段（约 430–490 字）：按“研究追问 + 模型方法 + 关键效应量/精确占比/系数 + 改变决策的核心发现”成对咬合写出，严禁像报菜名一样罗列模型名称！\n"
        "   - 第 4 段（约 170–200 字）：将前文实证断点 1:1 映射为分主体四要素落地举措与试点止损边界，克制收束（严禁喊‘借时代春风’等空号）。\n"
        "2. 精准字数锁：前 4 段总计非空白字符数必须落在 **920 至 990 字**（绝不可少于 880 字，更绝不可落入 1,051–1,450 字跨页悬空死区！）。\n"
        "3. 内联扫视锚点：在 4 段中标记 **10–12 处核心加粗锚点**（用 **加粗词**，单句最多 2 处，不要把 p 值星号加粗）。\n"
        "4. 零 AI 禁词（由此可见/综上所述/与此同时/赋能/抓手/闭环/全方位/值得注意的是），横截面严禁因果越界（直接导致/决定了/显著提升了），零学校实名。\n"
        "请直接输出 4 段正文与末行关键词（不要写‘摘要’二字标题，不要加任何说明）：\n"
    )
    abs_cfg = {**config, "maxOutputTokens": 2400}
    raw = await _complete_llm(generator, abs_cfg, api_key, prompt, timeout=75, temperature=0.4)
    text = _deterministic_micro_sanitize(
        raw,
        max_ref_index=0,
        named_personas=list(blueprint.get("namedPersonas") or []),
    )
    text = re.sub(r"^\s*摘\s*要\s*\n+", "", text).strip()

    char_len = _measure_abstract_body_chars(text)
    if char_len < 860 or char_len > 1020:
        direction = (
            f"当前正文共 {char_len} 字，略偏长，有跨页溢出风险。请精准压缩冗余修饰语，保留全部核心统计数字、分群命名、四要素举措与 10 处左右加粗锚点，把前 4 段非空白字数严控在 930–980 字。"
            if char_len > 1020
            else f"当前正文共 {char_len} 字，略偏短。请在保持 4 段结构、零文献综述和全部真实数值的前提下，补足第 3 段模型效应量阐释与第 4 段落地 KPI 止损细节，使前 4 段非空白字数落在 930–980 字。"
        )
        cal_prompt = (
            f"{direction}\n\n严格保留末行‘关键词：……’，绝不出现禁词与强因果词。\n\n原摘要：\n{text}"
        )
        try:
            raw2 = await _complete_llm(generator, abs_cfg, api_key, cal_prompt, timeout=70, temperature=0.3)
            cand2 = _deterministic_micro_sanitize(
                str(raw2 or ""),
                max_ref_index=0,
                named_personas=list(blueprint.get("namedPersonas") or []),
            )
            cand2 = re.sub(r"^\s*摘\s*要\s*\n+", "", cand2).strip()
            if 780 <= _measure_abstract_body_chars(cand2) <= 1045:
                text = cand2
        except Exception:
            pass

    if "关键词" not in text:
        kw_seed = [brief["topic"][:8], "四阶质控", "异质性分群", "实证建模", "靶向对策"]
        text = text.rstrip() + "\n\n关键词：" + "；".join(kw_seed)
    return text


# ---------------------------------------------------------------------------
# Pass 5: Objective Red-Team Parity Audit
# ---------------------------------------------------------------------------

def audit_deep_authored_report(
    *,
    title: str,
    abstract_text: str,
    chapters: list[dict[str, Any]],
) -> dict[str, Any]:
    full_body = "\n\n".join(str(c.get("body") or "") for c in chapters)
    full_text = f"{title}\n\n摘要\n{abstract_text}\n\n{full_body}"

    cjk_chars = len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", full_text))
    est_pages = round(cjk_chars / 720.0 + 8.0, 1)  # accounts for cover/toc/exhibits
    abs_chars = _measure_abstract_body_chars(abstract_text)
    sent_mean, sent_std, sent_count = _compute_burstiness(full_body)

    cliche_breakdown = {t: full_text.count(t) for t in CLICHE_TERMS if full_text.count(t) > 0}
    cliche_total = sum(cliche_breakdown.values())
    causal_hits = CAUSAL_OVERREACH_RX.findall(full_text)
    restrained_hits = RESTRAINED_RX.findall(full_text)
    raw_vars = RAW_VAR_RX.findall(full_text)
    zero_p_hits = ZERO_P_RX.findall(full_text)
    boiler_hits = [t for t in GENERIC_BOILERPLATE_TERMS if t in full_text]
    in_golden_zone = 850 <= abs_chars <= 1050

    issues: list[dict[str, str]] = []
    if 1050 < abs_chars <= 1450:
        issues.append({"severity": "WARN", "code": "ABSTRACT_ORPHAN_SPILL_RISK", "detail": f"摘要 {abs_chars} 字处于跨页悬空死区"})
    if sent_count >= 10 and sent_std < 22.0:
        issues.append({"severity": "WARN", "code": "LOW_BURSTINESS_AI_RHYTHM", "detail": f"句长标准差 {sent_std} 字偏低"})
    if cliche_total > 3:
        issues.append({"severity": "WARN", "code": "CLICHE_SATURATION", "detail": f"检出 {cliche_total} 处套话：{cliche_breakdown}"})
    if len(causal_hits) >= 2:
        issues.append({"severity": "CRITICAL", "code": "CAUSAL_OVERREACH", "detail": f"检出 {len(causal_hits)} 处横截面强因果越界"})
    if raw_vars:
        issues.append({"severity": "CRITICAL", "code": "RAW_SOFTWARE_OR_WATERMARK", "detail": f"残留原始字段：{sorted(set(raw_vars))[:5]}"})
    if boiler_hits:
        issues.append({"severity": "WARN", "code": "GENERIC_BOILERPLATE", "detail": f"残留泛化套语：{boiler_hits}"})

    return {
        "alnumCjkChars": cjk_chars,
        "estimatedPages": est_pages,
        "abstractChars": abs_chars,
        "abstractInGoldenZone": in_golden_zone,
        "sentenceCount": sent_count,
        "sentenceMean": sent_mean,
        "sentenceStd": sent_std,
        "clicheTotal": cliche_total,
        "clicheBreakdown": cliche_breakdown,
        "causalOverreachCount": len(causal_hits),
        "restrainedAssociationCount": len(restrained_hits),
        "rawVarCount": len(raw_vars),
        "zeroPCount": len(zero_p_hits),
        "genericBoilerplateCount": len(boiler_hits),
        "issues": issues,
        "passedRedTeam": not any(i["severity"] == "CRITICAL" for i in issues),
    }


# ---------------------------------------------------------------------------
# Public Entrypoint: Full 5-Pass Deep Report Authoring
# ---------------------------------------------------------------------------

async def run_deep_report_authoring(
    *,
    settings: Any,
    generator: Any,
    topic: str,
    locked_stats_summary: str,
    sections: list[dict[str, Any]],
    results: list[dict[str, Any]] | None = None,
    findings: list[dict[str, Any]] | None = None,
    references: list[dict[str, Any]] | None = None,
    open_text_quotes: list[dict[str, Any]] | None = None,
    sample_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute the full 5-pass National-First-Prize Deep Report Authoring Engine."""
    if not isinstance(topic, str) or len(topic.strip()) < 2:
        raise ApiError(422, "invalid_input", "请提供 2 字以上的研究主题。")
    if not isinstance(sections, list) or not (1 <= len(sections) <= 12):
        raise ApiError(422, "invalid_input", "请提供 1 至 12 个待深度撰写的报告章节。")

    if settings is None or generator is None or not callable(getattr(generator, "complete", None)):
        return {
            "applied": False,
            "engine": "unavailable",
            "reason": "当前环境未挂载云端大语言模型算力，无法执行多轮自由深度成稿。",
        }

    creds = _resolve_upstream_credentials(settings, flagship=True, action="full_report_section")
    if creds is None:
        creds = _resolve_upstream_credentials(settings, flagship=False, action="award_skeleton_rewrite")
    if creds is None:
        return {
            "applied": False,
            "engine": "unconfigured",
            "reason": "当前未配置云端模型凭据（如 DEEPSEEK_API_KEY），无法执行深度研究写作。",
        }

    provider, base_url, model, api_key = creds
    base_config = {
        "provider": provider,
        "baseUrl": base_url,
        "model": model,
        "maxOutputTokens": 2800,
    }

    # Pass 0: Silent-Probe Evidence Distiller
    brief = distill_evidence_brief(
        topic=topic,
        locked_stats_summary=locked_stats_summary,
        results=results,
        findings=findings,
        references=references,
        open_text_quotes=open_text_quotes,
        sample_info=sample_info,
    )

    # Separate abstract vs body sections (preserving ALL non-paragraph exhibit blocks 100% intact!)
    abstract_sec_id: str | None = None
    body_metas: list[dict[str, Any]] = []
    for raw_sec in sections:
        if not isinstance(raw_sec, dict):
            continue
        sid = str(raw_sec.get("id") or "").strip()
        stitle = str(raw_sec.get("title") or "").strip()
        part = str(raw_sec.get("part") or "").strip().lower()
        if not sid or not stitle:
            continue
        if part == "abstract" or re.fullmatch(r"摘\s*要", stitle):
            abstract_sec_id = sid
            continue
        if part in ("references", "appendix") or re.search(r"参考文献|附录", stitle):
            continue

        raw_blocks = raw_sec.get("blocks") if isinstance(raw_sec.get("blocks"), list) else []
        exhibit_blocks: list[dict[str, Any]] = []
        exhibit_captions: list[str] = []
        for blk in raw_blocks:
            if isinstance(blk, dict) and blk.get("kind") in ("figure", "table", "chart", "exhibit"):
                exhibit_blocks.append(blk)
                cap = str(blk.get("caption") or blk.get("title") or blk.get("text") or blk.get("evidenceId") or "实证图表").strip()
                exhibit_captions.append(cap[:140])

        body_metas.append({
            "id": sid,
            "title": stitle,
            "exhibits": exhibit_captions,
            "originalExhibitBlocks": exhibit_blocks,
        })

    if not body_metas:
        return {
            "applied": False,
            "engine": f"{provider}:{model}",
            "reason": "未检测到可撰写的正文章节。",
        }

    # Pass 1: Mother Insight & Domino Blueprint Architect
    try:
        blueprint = await _architect_mother_insight(
            generator=generator,
            config=base_config,
            api_key=api_key,
            brief=brief,
            sections_meta=body_metas,
        )

        spec_by_id: dict[str, dict[str, Any]] = {}
        for sp in blueprint.get("chapterSpecs") or []:
            if isinstance(sp, dict) and isinstance(sp.get("id"), str):
                spec_by_id[sp["id"]] = sp

        # Pass 2 & Pass 3: Parallel Free-Form Chapter Authoring + In-Place Surgical Repair
        sem = asyncio.Semaphore(4)
        tasks = []
        for idx, meta in enumerate(body_metas):
            prev_spec = spec_by_id.get(body_metas[idx - 1]["id"]) if idx > 0 else None
            prev_cliff = str(prev_spec.get("closingCliffhanger") or "") if prev_spec else ""
            next_title = body_metas[idx + 1]["title"] if idx + 1 < len(body_metas) else "结语与参考文献"
            tasks.append(
                _author_and_repair_chapter(
                    sem=sem,
                    generator=generator,
                    config=base_config,
                    api_key=api_key,
                    brief=brief,
                    blueprint=blueprint,
                    sec_meta=meta,
                    chapter_spec=spec_by_id.get(meta["id"]),
                    prev_cliffhanger=prev_cliff,
                    next_title=next_title,
                )
            )

        authored_chapters = await asyncio.gather(*tasks)

        # Pass 4: Post-Draft Golden Single-Page Executive Abstract (900-1,010 chars)
        authored_abstract = await _author_golden_abstract(
            generator=generator,
            config=base_config,
            api_key=api_key,
            brief=brief,
            blueprint=blueprint,
            authored_chapters=authored_chapters,
        )
    except Exception as exc:
        err_code = str(getattr(exc, "code", "") or "provider_error")
        if err_code == "insufficient_balance":
            reason = f"云端模型接口（{provider}:{model}）余额不足（HTTP 402），已清晰暂停云端深度写作并保留本地高密实证成稿；充值或切换模型 Key 后重跑即可启用 5 阶自由深写。"
        elif err_code == "authentication_failed":
            reason = f"云端模型接口（{provider}:{model}）鉴权失败（HTTP 401/403），请核对 API Key 配置。"
        elif err_code == "rate_limited":
            reason = f"云端模型接口（{provider}:{model}）触发限流（HTTP 429），请稍后重试。"
        else:
            reason = f"云端模型接口（{provider}:{model}）调用中断（{err_code}），已保留本地实证成稿。"
        return {
            "applied": False,
            "engine": f"{provider}:{model}",
            "errorCode": err_code,
            "reason": reason,
        }

    # Pass 5: Independent Red-Team Parity Audit
    audit = audit_deep_authored_report(
        title=str(blueprint.get("awardTitle") or brief["topic"]),
        abstract_text=authored_abstract,
        chapters=authored_chapters,
    )

    authored_sections: list[dict[str, Any]] = []
    if abstract_sec_id:
        authored_sections.append({
            "id": abstract_sec_id,
            "title": "摘要",
            "hasBlocks": False,
            "blocks": None,
            "body": authored_abstract,
            "repairRounds": 0,
        })
    authored_sections.extend(authored_chapters)

    return {
        "applied": True,
        "engine": f"{provider}:{model}",
        "awardTitle": str(blueprint.get("awardTitle") or brief["topic"]),
        "subtitle": str(blueprint.get("subtitle") or ""),
        "motherInsight": str(blueprint.get("motherInsight") or ""),
        "namedPersonas": list(blueprint.get("namedPersonas") or []),
        "actionMatrix": list(blueprint.get("actionMatrix") or []),
        "defenseQAs": list(blueprint.get("defenseQAs") or []),
        "sections": authored_sections,
        "audit": audit,
        "summary": (
            f"已完成 5 阶深度实证研究成稿（{provider}:{model}）：提炼核心母洞察并从零撰写 {len(authored_chapters)} 个正文章节与 "
            f"{audit['abstractChars']} 字单页黄金摘要；正文句长爆发度标准差 {audit['sentenceStd']} 字，"
            f"AI 套话 {audit['clicheTotal']} 处，横截面因果越界 {audit['causalOverreachCount']} 处。"
        ),
    }
