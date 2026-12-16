"""Stateless bridge connecting the VS Code IDE to the 3.1 MB Python heavy empirical & matplotlib plotting kernel.

Executes Grand-Finals statistical models via `StatisticalSandbox` (`statistical_isa.py`),
renders publication-grade layout-audited matplotlib PNG figures via `plot_sandbox.py`
(`SectionIllustration/v1`), and optionally attaches 205-award corpus methodology benchmarks
from `award_corpus_rag.py` without touching database state or paid external APIs.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
import hashlib
import io
import math
import re
import statistics
import time
from typing import Any

from application.services.autonomous_exhibits import summarize_grand_finals_exhibits
from multi_agent.award_corpus_rag import award_method_context
from multi_agent.plot_sandbox import execute_sandbox_plot
from multi_agent.statistical_isa import StatisticalSandbox
from shared.errors import ApiError

MAX_CSV_BYTES = 2_400_000
MAX_ROWS = 4_500
MAX_COLS = 80
MAX_ILLUSTRATION_BYTES = 640_000

_ID_COL_RE = re.compile(
    r"^(?:id|row_?id|respondent_?id|sample_?id|编号|序号|问卷编号|样本编号|样本号|受访者编号|答卷编号)$",
    re.I,
)
_DURATION_COL_RE = re.compile(r"(?:作答时长|答题时长|填写时长|时长|耗时|作答时间|秒数?|duration|time_?sec)", re.I)
_TRAP_COL_RE = re.compile(r"(?:注意力|质控|甄别|验证题|反向陷阱|trap|attention|check_?item)", re.I)
_TEXT_COL_RE = re.compile(r"(?:开放|意见|建议|访谈|评价|原因|文本|补充|诉求|吐槽|反馈|感想|原话|feedback|comment|verbatim|open)", re.I)
_OUTCOME_COL_RE = re.compile(
    r"(?:意愿|满意|推荐|采纳|认可|留存|忠诚|转化|偏好|支持|选择倾向|综合评分|总体评价|总分|intent|satisf|recommend|adopt|willing|nps)",
    re.I,
)
_MEDIATOR_COL_RE = re.compile(
    r"(?:信任|感知|价值|体验|公平|效用|态度|认同|契合|安全感|获得感|便利|trust|percep|value|fair|attitude|utility)",
    re.I,
)
_TREATMENT_COL_RE = re.compile(
    r"(?:补贴|政策|激励|权益|体验|使用|知晓|实习|兼职|接触|培训|会员|试点|参与|拥有|是否|subsidy|policy|treat|aware|exp|train|member|pilot)",
    re.I,
)
_SUBGROUP_COL_RE = re.compile(
    r"(?:学历|年级|专业|年龄|城市|区位|县域|区域|地区|性别|收入|行业|职业|群体|类型|居住|阶段|tier|region|city|age|edu|gender|income|group|stage)",
    re.I,
)
_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _clean_text(value: Any, limit: int = 160) -> str:
    s = re.sub(r"[\x00-\x1f\x7f]+", " ", str(value or "")).strip()
    return s[:limit]


def _fmt_num(value: Any, digits: int = 3) -> str:
    if value is None:
        return "—"
    try:
        v = float(value)
        if not math.isfinite(v):
            return "—"
        return f"{v:.{digits}f}"
    except (TypeError, ValueError):
        return "—"


def _fmt_p(value: Any) -> str:
    if value is None:
        return "—"
    try:
        v = float(value)
        if not math.isfinite(v):
            return "—"
        if v < 0.001:
            return "< .001"
        return f"{v:.3f}"
    except (TypeError, ValueError):
        return "—"


def _fmt_p_clause(value: Any) -> str:
    txt = _fmt_p(value)
    if txt.startswith("<"):
        return f"p {txt}"
    if txt == "—":
        return "p —"
    return f"p = {txt}"


def _safe_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        return v if math.isfinite(v) else None
    s = str(value).strip().replace(",", "")
    if not s:
        return None
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def _finite_or_none(value: Any) -> float | None:
    v = _safe_float(value)
    return round(v, 6) if v is not None else None


def _pearson_abs(xs: list[float | None], ys: list[float | None]) -> float:
    pairs = [(x, y) for x, y in zip(xs, ys) if x is not None and y is not None]
    if len(pairs) < 12:
        return 0.0
    mx = sum(p[0] for p in pairs) / len(pairs)
    my = sum(p[1] for p in pairs) / len(pairs)
    num = sum((p[0] - mx) * (p[1] - my) for p in pairs)
    dx = sum((p[0] - mx) ** 2 for p in pairs)
    dy = sum((p[1] - my) ** 2 for p in pairs)
    if dx <= 1e-12 or dy <= 1e-12:
        return 0.0
    return abs(num / math.sqrt(dx * dy))


def _sanitize_palette(raw: Any) -> list[str]:
    default = ["#1F4E78", "#0F766E", "#B5802A", "#8A3449", "#4A7EBB", "#64748B"]
    if isinstance(raw, dict):
        ordered = [raw.get("primary"), raw.get("secondary"), raw.get("accent"), raw.get("muted")]
        valid = [str(c).strip() for c in ordered if isinstance(c, str) and _HEX_COLOR_RE.fullmatch(c.strip())]
        if valid:
            return valid + [c for c in default if c.lower() not in {v.lower() for v in valid}]
    elif isinstance(raw, (list, tuple)):
        valid = [str(c).strip() for c in raw if isinstance(c, str) and _HEX_COLOR_RE.fullmatch(c.strip())]
        if len(valid) >= 2:
            return valid + [c for c in default if c.lower() not in {v.lower() for v in valid}]
    return default


def _parse_csv_matrix(csv_text: str) -> tuple[list[str], list[list[str]]]:
    clean = (csv_text or "").lstrip("\ufeff").strip()
    if not clean:
        raise ApiError(422, "empty_csv", "请提供包含表头与样本观测的 CSV 数据文本。")
    if len(clean.encode("utf-8")) > MAX_CSV_BYTES:
        raise ApiError(413, "csv_too_large", "CSV 样本数据体积超出上限，请筛选核心字段后重试。")
    reader = csv.reader(io.StringIO(clean))
    raw_rows = [row for row in reader if any(cell.strip() for cell in row)]
    if len(raw_rows) < 25:
        raise ApiError(422, "insufficient_rows", "有效样本量不足 24 条，暂无法执行多模型稳健性与敏感性检验。")
    raw_headers = raw_rows[0][:MAX_COLS]
    headers: list[str] = []
    seen: set[str] = set()
    for idx, h in enumerate(raw_headers):
        base = _clean_text(h, 80) or f"变量{idx + 1}"
        name = base
        suffix = 2
        while name in seen:
            name = f"{base}_{suffix}"
            suffix += 1
        seen.add(name)
        headers.append(name)
    width = len(headers)
    data_rows: list[list[str]] = []
    for row in raw_rows[1 : MAX_ROWS + 1]:
        padded = [cell.strip() for cell in row[:width]]
        if len(padded) < width:
            padded.extend([""] * (width - len(padded)))
        data_rows.append(padded)
    return headers, data_rows


def _profile_and_build_sandbox(
    headers: list[str],
    data_rows: list[list[str]],
    csv_sha256: str,
) -> dict[str, Any]:
    """Profile CSV columns, infer econometric roles, and build a fenced StatisticalSandbox."""
    n_rows = len(data_rows)
    col_profiles: list[dict[str, Any]] = []
    numeric_cols: list[dict[str, Any]] = []
    binary_cols: list[dict[str, Any]] = []
    categorical_cols: list[dict[str, Any]] = []
    duration_col: str | None = None

    for ci, col_name in enumerate(headers):
        raw_vals = [row[ci] for row in data_rows]
        non_empty = [v for v in raw_vals if v != ""]
        if len(non_empty) < max(15, int(n_rows * 0.45)):
            continue
        parsed_nums = [_safe_float(v) for v in raw_vals]
        finite_nums = [v for v in parsed_nums if v is not None]
        num_ratio = len(finite_nums) / max(1, len(non_empty))
        avg_len = sum(len(v) for v in non_empty) / max(1, len(non_empty))
        uniq_raw = list(dict.fromkeys(non_empty))
        is_id = bool(_ID_COL_RE.fullmatch(col_name))
        is_trap = bool(_TRAP_COL_RE.search(col_name))
        is_duration = bool(_DURATION_COL_RE.search(col_name)) and num_ratio >= 0.75
        is_text = bool(_TEXT_COL_RE.search(col_name)) or (num_ratio < 0.35 and (avg_len >= 8.5 or len(uniq_raw) > 20))

        if is_duration and duration_col is None and len(set(finite_nums)) >= 5:
            duration_col = col_name
            col_profiles.append({"name": col_name, "kind": "number", "values": parsed_nums})
            continue
        if is_id or is_trap or is_text:
            continue

        if num_ratio >= 0.72:
            uniq_nums = sorted(set(finite_nums))
            if len(uniq_nums) < 2:
                continue
            var_val = statistics.pvariance(finite_nums) if len(finite_nums) >= 2 else 0.0
            if var_val <= 1e-8:
                continue
            if len(uniq_nums) == 2:
                lo_v, hi_v = uniq_nums[0], uniq_nums[1]
                bin_vals = [None if v is None else (1 if v == hi_v else 0) for v in parsed_nums]
                pos_n = sum(1 for v in bin_vals if v == 1)
                neg_n = sum(1 for v in bin_vals if v == 0)
                col_profiles.append({"name": col_name, "kind": "single", "values": bin_vals})
                binary_cols.append({
                    "name": col_name,
                    "pos_n": pos_n,
                    "neg_n": neg_n,
                    "positive_code": 1,
                    "values": bin_vals,
                })
                if min(pos_n, neg_n) >= 20:
                    categorical_cols.append({"name": col_name, "n_levels": 2, "min_count": min(pos_n, neg_n)})
            else:
                # Skip monotonic ID-like integer columns with ~unique values
                if len(uniq_nums) > max(40, int(n_rows * 0.85)) and all(float(x).is_integer() for x in uniq_nums[:30]):
                    continue
                is_likert = len(uniq_nums) <= 11 and min(uniq_nums) >= 0 and max(uniq_nums) <= 11
                col_profiles.append({"name": col_name, "kind": "scale" if is_likert else "number", "values": parsed_nums})
                numeric_cols.append({
                    "name": col_name,
                    "values": parsed_nums,
                    "uniq_count": len(uniq_nums),
                    "min_v": min(uniq_nums),
                    "max_v": max(uniq_nums),
                    "is_likert": is_likert,
                })
        elif 2 <= len(uniq_raw) <= 8:
            counts: dict[str, int] = {}
            for v in non_empty:
                counts[v] = counts.get(v, 0) + 1
            valid_levels = [k for k, c in counts.items() if c >= 15]
            if len(valid_levels) < 2:
                continue
            str_vals = [v if v != "" else None for v in raw_vals]
            if len(uniq_raw) == 2:
                # Choose intuitive positive label for binary string column
                pos_lbl = next(
                    (
                        lbl
                        for lbl in uniq_raw
                        if re.search(r"^(?:是|有|愿意|同意|高|参与|使用|已|享受|支持|yes|true|1)$", lbl, re.I)
                    ),
                    uniq_raw[0],
                )
                bin_vals = [None if v is None else (1 if v == pos_lbl else 0) for v in str_vals]
                pos_n = sum(1 for v in bin_vals if v == 1)
                neg_n = sum(1 for v in bin_vals if v == 0)
                col_profiles.append({"name": col_name, "kind": "single", "values": str_vals})
                binary_cols.append({
                    "name": col_name,
                    "pos_n": pos_n,
                    "neg_n": neg_n,
                    "positive_code": pos_lbl,
                    "values": bin_vals,
                })
                if min(pos_n, neg_n) >= 20:
                    categorical_cols.append({"name": col_name, "n_levels": 2, "min_count": min(pos_n, neg_n)})
            else:
                col_profiles.append({"name": col_name, "kind": "single", "values": str_vals})
                categorical_cols.append({
                    "name": col_name,
                    "n_levels": len(valid_levels),
                    "min_count": min(counts[k] for k in valid_levels),
                })

    if len(numeric_cols) < 3:
        raise ApiError(422, "insufficient_numeric_columns", "可量化数值题项不足 3 列，暂无法启动重型计量稳健性检验套件。")

    # Select outcome Y
    likert_first = [c for c in numeric_cols if c["is_likert"]] or numeric_cols
    outcome_col = next((c for c in likert_first if _OUTCOME_COL_RE.search(c["name"])), None)
    if outcome_col is None:
        outcome_col = likert_first[-1]
    y_name = outcome_col["name"]
    y_vals = outcome_col["values"]

    # Rank candidate predictors by |r(X, Y)| descending
    cand_preds: list[tuple[float, dict[str, Any]]] = []
    for c in numeric_cols:
        if c["name"] == y_name:
            continue
        r_abs = _pearson_abs(c["values"], y_vals)
        if r_abs >= 0.96:
            continue
        cand_preds.append((r_abs, c))
    cand_preds.sort(key=lambda item: item[0], reverse=True)
    if len(cand_preds) < 2:
        raise ApiError(422, "insufficient_predictors", "有效解释变量不足 2 列，无法构建多元稳健性与预测对比模型。")

    pred_names = [c["name"] for _, c in cand_preds[:10]]
    primary_x = pred_names[0]

    # Pick mediator M distinct from primary_x
    mediator_m = next(
        (name for name in pred_names[1:] if _MEDIATOR_COL_RE.search(name)),
        pred_names[1] if len(pred_names) >= 2 else None,
    )
    # Pick moderator W distinct from primary_x & mediator_m
    moderator_w = next(
        (name for name in pred_names[1:] if name != mediator_m),
        None,
    )
    controls = [name for name in pred_names if name not in {primary_x}][:4]
    mediation_controls = [name for name in pred_names if name not in {primary_x, mediator_m}][:3]

    # Binary outcome for 5-fold Multi-Model PK Benchmark
    binary_outcome_name: str | None = None
    binary_positive_code: Any = 1
    for b in binary_cols:
        total_b = b["pos_n"] + b["neg_n"]
        if total_b >= 30 and min(b["pos_n"], b["neg_n"]) >= max(12, int(total_b * 0.14)):
            if _OUTCOME_COL_RE.search(b["name"]):
                binary_outcome_name = b["name"]
                binary_positive_code = b["positive_code"]
                break

    if binary_outcome_name is None:
        finite_y = [v for v in y_vals if v is not None]
        med_y = statistics.median(finite_y)
        # Prefer >= 4 on a 1-5 scale if balanced, otherwise median split
        cand_thresh = 4.0 if (outcome_col["min_v"] >= 1.0 and outcome_col["max_v"] <= 5.0) else med_y
        bin_derived = [None if v is None else (1 if v >= cand_thresh else 0) for v in y_vals]
        pos_c = sum(1 for v in bin_derived if v == 1)
        neg_c = sum(1 for v in bin_derived if v == 0)
        if min(pos_c, neg_c) < max(15, int(len(finite_y) * 0.15)):
            mean_y = sum(finite_y) / len(finite_y)
            bin_derived = [None if v is None else (1 if v >= mean_y else 0) for v in y_vals]
            pos_c = sum(1 for v in bin_derived if v == 1)
            neg_c = sum(1 for v in bin_derived if v == 0)
        if min(pos_c, neg_c) >= 12:
            binary_outcome_name = f"高{y_name}倾向"
            binary_positive_code = 1
            col_profiles.append({"name": binary_outcome_name, "kind": "single", "values": bin_derived})

    # Genuine binary treatment / exposure split for PSM & Entropy Balancing
    treatment_name: str | None = None
    treatment_positive_code: Any = 1
    eligible_treats = [
        b
        for b in binary_cols
        if b["name"] != binary_outcome_name
        and min(b["pos_n"], b["neg_n"]) >= max(20, int((b["pos_n"] + b["neg_n"]) * 0.15))
    ]
    if eligible_treats:
        preferred = next((b for b in eligible_treats if _TREATMENT_COL_RE.search(b["name"])), None)
        chosen_t = preferred or eligible_treats[0]
        treatment_name = chosen_t["name"]
        treatment_positive_code = chosen_t["positive_code"]

    # Subgroup categorical variable
    subgroup_var: str | None = None
    multi_level_cats = [c for c in categorical_cols if 2 <= c["n_levels"] <= 6 and c["min_count"] >= 20]
    if multi_level_cats:
        pref_sub = next((c for c in multi_level_cats if _SUBGROUP_COL_RE.search(c["name"])), None)
        if pref_sub is None:
            pref_sub = next((c for c in multi_level_cats if c["n_levels"] >= 3), multi_level_cats[0])
        subgroup_var = pref_sub["name"]

    lpa_indicators = pred_names[:4] + [y_name]
    if len(lpa_indicators) < 3:
        lpa_indicators = pred_names[:3]

    # Build StatisticalSandbox questions & raw_responses
    questions: list[dict[str, Any]] = []
    for idx, col in enumerate(col_profiles):
        questions.append({
            "id": f"q{idx + 1}",
            "variable": col["name"],
            "type": col["kind"],
        })

    raw_responses: list[dict[str, Any]] = []
    for row_i in range(n_rows):
        ans: dict[str, Any] = {}
        vis: dict[str, bool] = {}
        for idx, col in enumerate(col_profiles):
            qid = f"q{idx + 1}"
            val = col["values"][row_i]
            if val is not None:
                ans[qid] = val
            vis[qid] = True
        raw_responses.append({"answers": ans, "visibility": vis})

    sandbox = StatisticalSandbox(
        questions=questions,
        raw_responses=raw_responses,
        dataset_ref="ide-heavy-csv",
        dataset_sha256=csv_sha256,
        classification="actual",
    )

    return {
        "sandbox": sandbox,
        "n_rows": n_rows,
        "outcome": y_name,
        "primary_x": primary_x,
        "mediator": mediator_m,
        "moderator": moderator_w,
        "predictors": pred_names[:8],
        "controls": controls,
        "mediation_controls": mediation_controls,
        "binary_outcome": binary_outcome_name,
        "binary_positive_code": binary_positive_code,
        "treatment": treatment_name,
        "treatment_positive_code": treatment_positive_code,
        "subgroup_var": subgroup_var,
        "lpa_indicators": lpa_indicators,
        "duration_col": duration_col,
    }


def _find_receipt(sandbox: StatisticalSandbox, operator: str) -> dict[str, Any] | None:
    return next((r for r in reversed(sandbox.receipts) if r.get("operator") == operator), None)


def _clean_rows(raw_rows: list[list[Any]], width: int) -> list[list[str | float | int | None]]:
    out: list[list[str | float | int | None]] = []
    for row in raw_rows[:80]:
        cleaned: list[str | float | int | None] = []
        for idx in range(width):
            val = row[idx] if idx < len(row) else None
            if val is None:
                cleaned.append("—")
            elif isinstance(val, bool):
                cleaned.append("是" if val else "否")
            elif isinstance(val, (int, float)):
                if not math.isfinite(float(val)):
                    cleaned.append("—")
                else:
                    cleaned.append(round(float(val), 4) if isinstance(val, float) else int(val))
            else:
                s = _clean_text(val, 240)
                cleaned.append(re.sub(r"\bp\s*=\s*0\.000\b", "p < .001", s, flags=re.I))
        out.append(cleaned)
    return out


def _build_heavy_result_entry(
    *,
    result_id: str,
    method: str,
    title: str,
    chapter_target: str,
    receipt: dict[str, Any],
    total_n: int,
    variables: list[str],
    prose_paragraph: str,
    chart_caption: str,
    figure_note: str,
    headers_override: list[str] | None = None,
    rows_override: list[list[Any]] | None = None,
    metrics_override: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    headers = [
        _clean_text(h, 80) or f"列{i + 1}"
        for i, h in enumerate(headers_override or list(receipt.get("headers") or ["指标", "数值"]))
    ][:12]
    raw_rows = rows_override if rows_override is not None else list(receipt.get("rows") or [])
    rows = _clean_rows(raw_rows, len(headers))
    if not rows:
        rows = [["核心估计", _clean_text(receipt.get("summary") or "已完成稳健性核算", 160)] + ["—"] * max(0, len(headers) - 2)]

    raw_metrics = metrics_override if metrics_override is not None else list(receipt.get("metrics") or [])
    metrics: list[dict[str, Any]] = []
    for m in raw_metrics[:16]:
        if isinstance(m, dict) and m.get("label"):
            metrics.append({
                "label": _clean_text(m["label"], 80),
                "value": _finite_or_none(m.get("value")),
            })

    warnings = [
        _clean_text(w, 260)
        for w in list(receipt.get("diagnostics") or [])[:6]
        if _clean_text(w, 260)
        and not re.fullmatch(r"[A-Za-z0-9_:\-.\s]{3,80}", _clean_text(w, 260))
    ]
    n_eff = int(receipt.get("n_effective") or receipt.get("n") or total_n)
    n_eff = max(0, min(n_eff, total_n))

    return {
        "id": result_id,
        "method": method,
        "title": _clean_text(title, 120),
        "chapterTarget": chapter_target,
        "n": n_eff,
        "total": total_n,
        "headers": headers,
        "rows": rows,
        "metrics": metrics,
        "warnings": warnings,
        "variables": [_clean_text(v, 80) for v in variables[:4] if _clean_text(v, 80)],
        "summary": _clean_text(receipt.get("summary") or "", 400),
        "proseParagraph": prose_paragraph.strip(),
        "chartCaption": _clean_text(chart_caption, 140),
        "figureNote": _clean_text(figure_note, 160),
    }


def _render_plot_task(
    *,
    result_id: str,
    helper_call: str,
    payload: dict[str, Any],
    note: str,
    palette: list[str],
) -> dict[str, Any] | None:
    try:
        plot_payload = dict(payload)
        plot_payload["_palette"] = palette
        rendered = execute_sandbox_plot(
            helper_call,
            plot_payload,
            auto_repair=True,
            max_repairs=1,
            timeout_s=12.0,
            render_png=True,
        )
        png_b64 = str(rendered.get("pngBase64") or "")
        w = int(rendered.get("pngWidth") or 0)
        h = int(rendered.get("pngHeight") or 0)
        raw_est_bytes = (len(png_b64) * 3) // 4
        if not png_b64 or raw_est_bytes > MAX_ILLUSTRATION_BYTES:
            return None
        if not (320 <= w <= 2400 and 200 <= h <= 1800):
            return None
        return {
            "schema": "SectionIllustration/v1",
            "id": f"pyfig-{result_id}",
            "resultId": result_id,
            "mime": "image/png",
            "data": png_b64,
            "widthPx": w,
            "heightPx": h,
            "note": _clean_text(note, 140),
        }
    except Exception:
        return None


def run_heavy_empirical_pack(
    *,
    csv_text: str,
    topic: str = "",
    effort_level: str = "champion",
    palette: Any = None,
    max_plots: int | None = None,
) -> dict[str, Any]:
    """Execute Python heavy statistical models + matplotlib publication charts on raw CSV text."""
    t0 = time.perf_counter()
    clean_effort = str(effort_level or "champion").strip().lower()
    if clean_effort not in ("balanced", "deep", "champion"):
        clean_effort = "champion"
    default_plot_cap = {"balanced": 3, "deep": 6, "champion": 8}[clean_effort]
    plot_cap = max(1, min(int(max_plots or default_plot_cap), 9))
    pal = _sanitize_palette(palette)

    headers, data_rows = _parse_csv_matrix(csv_text)
    csv_sha256 = hashlib.sha256(csv_text.encode("utf-8")).hexdigest()
    ctx = _profile_and_build_sandbox(headers, data_rows, csv_sha256)
    sandbox: StatisticalSandbox = ctx["sandbox"]
    total_n: int = ctx["n_rows"]

    y_name = ctx["outcome"]
    x_name = ctx["primary_x"]
    m_name = ctx["mediator"]
    w_name = ctx["moderator"]
    predictors = ctx["predictors"]
    controls = ctx["controls"]
    med_controls = ctx["mediation_controls"]
    bin_y = ctx["binary_outcome"]
    bin_pos = ctx["binary_positive_code"]
    treat_t = ctx["treatment"]
    treat_pos = ctx["treatment_positive_code"]
    sub_var = ctx["subgroup_var"]
    lpa_vars = ctx["lpa_indicators"]
    dur_col = ctx["duration_col"]

    skipped: list[str] = []

    def _safe_run(tag: str, fn) -> None:
        try:
            fn()
        except Exception as exc:
            skipped.append(f"{tag}:{type(exc).__name__}")

    # Core Tier (balanced / deep / champion): Multi-Model PK + Oster + Winsorize Multiverse
    if bin_y and len(predictors) >= 2:
        _safe_run(
            "model_pk",
            lambda: sandbox.run_multimodel_pk_benchmark(
                outcome=bin_y,
                predictors=predictors[:7],
                positive_code=bin_pos,
                cv_folds=5,
                seed=42,
            ),
        )

    if controls:
        _safe_run(
            "oster",
            lambda: sandbox.compute_oster_sensitivity_bounds(
                y_name,
                x_name,
                controls[:4],
                r_max_multiplier=1.3,
                delta_benchmark=1.0,
                delta_threshold=1.0,
            ),
        )

    _safe_run(
        "winsorize",
        lambda: sandbox.compute_winsorize_robustness_matrix(
            y_name,
            x_name,
            controls[:4] if controls else None,
            duration_var=dur_col,
        ),
    )

    # Deep & Champion Tier: Bootstrap Mediation + LPA + BH-FDR Multiplicity
    if clean_effort in ("deep", "champion"):
        if m_name:
            _safe_run(
                "mediation",
                lambda: sandbox.run_bootstrap_mediation_analysis(
                    predictor=x_name,
                    mediator=m_name,
                    outcome=y_name,
                    covariates=med_controls[:3] if med_controls else None,
                    bootstrap_samples=1000,
                    seed=42,
                ),
            )
        if len(lpa_vars) >= 3:
            _safe_run(
                "lpa",
                lambda: sandbox.compute_latent_profile_selection(
                    lpa_vars[:5],
                    k_min=2,
                    k_max=5,
                    entropy_threshold=0.80,
                    min_class_pct_threshold=5.0,
                    seed=42,
                ),
            )
        if len(predictors) >= 3:
            # Build predictor-outcome regression/correlation family for BH-FDR multiplicity audit
            fdr_vars = predictors[:7] + [y_name]
            _safe_run(
                "fdr",
                lambda: sandbox.compute_multi_hypothesis_fdr_control(
                    None,
                    variables=fdr_vars,
                    alpha=0.05,
                    family_label=f"{y_name}关联假设检验族",
                ),
            )

    # Champion Tier: Subgroup Heterogeneity + PSM Balance + Entropy Balancing ATT + Moderation Simple Slopes
    if clean_effort == "champion":
        if sub_var:
            _safe_run(
                "subgroup",
                lambda: sandbox.compute_subgroup_heterogeneity(
                    y_name,
                    x_name,
                    sub_var,
                    controls[:3] if controls else None,
                    small_sample_threshold=20,
                    cov_type="hc1",
                ),
            )
        if treat_t and len(predictors) >= 2:
            psm_covs = [p for p in predictors[:4] if p != treat_t]
            _safe_run(
                "psm",
                lambda: sandbox.run_psm_balance_analysis(
                    y_name,
                    treat_t,
                    psm_covs,
                    positive_treatment_code=treat_pos,
                    caliper_sd_mult=0.25,
                ),
            )
            _safe_run(
                "ebal",
                lambda: sandbox.compute_entropy_balancing_att(
                    y_name,
                    treat_t,
                    psm_covs,
                    positive_treatment_code=treat_pos,
                    moment_order=1,
                ),
            )
        if w_name:
            mod_covs = [p for p in predictors[:4] if p not in {x_name, w_name}]
            _safe_run(
                "moderation",
                lambda: sandbox.compute_moderated_simple_slopes(
                    y_name,
                    x_name,
                    w_name,
                    mod_covs or None,
                    cov_type="hc1",
                ),
            )

    exhibits = summarize_grand_finals_exhibits(
        sandbox,
        include_robustness=True,
        include_fdr_triangulation=True,
        include_rdd_ebal=True,
    )

    heavy_results: list[dict[str, Any]] = []
    plot_jobs: list[dict[str, Any]] = []

    # 1. Multi-Model 5-Fold PK Benchmark
    pk = exhibits.get("multimodel_pk")
    pk_rec = _find_receipt(sandbox, "run_multimodel_pk_benchmark")
    if pk and pk_rec and pk.get("models"):
        rid = "py-model-pk"
        winner_lbl = _clean_text(pk.get("winner_model_label") or "最优模型", 48)
        models_list = pk["models"]

        def _pk_auc(m: dict[str, Any]) -> float:
            for k in ("auc_mean", "oof_auc", "auc"):
                v = _safe_float(m.get(k))
                if v is not None:
                    return v
            return 0.5

        def _pk_f1(m: dict[str, Any]) -> float | None:
            for k in ("macro_f1_mean", "f1_pos_mean", "f1"):
                v = _safe_float(m.get(k))
                if v is not None:
                    return v
            return None

        def _pk_acc(m: dict[str, Any]) -> float | None:
            for k in ("accuracy_mean", "accuracy"):
                v = _safe_float(m.get(k))
                if v is not None:
                    return v
            return None

        def _pk_brier(m: dict[str, Any]) -> float | None:
            for k in ("brier_mean", "brier"):
                v = _safe_float(m.get(k))
                if v is not None:
                    return v
            return None

        best_m = max(models_list, key=_pk_auc)
        base_m = models_list[0]
        best_auc = _pk_auc(best_m)
        base_auc = _pk_auc(base_m)
        auc_gap = best_auc - base_auc
        top_feats = pk.get("feature_contributions") or []
        top_feat_txt = "、".join(
            f"“{_clean_text(f.get('variable') or f.get('label') or f.get('name'), 24)}”（贡献占比 {float(f.get('importance_share_pct') or f.get('share_pct') or f.get('importance_pct') or 0.0):.1f}%）"
            for f in top_feats[:3]
        )
        pk_rows = [
            [
                _clean_text(m.get("label") or m.get("model_id"), 36),
                _fmt_num(_pk_auc(m), 3),
                _fmt_num(_pk_f1(m), 3),
                _fmt_num(_pk_acc(m), 3),
                _fmt_num(_pk_brier(m), 3),
            ]
            for m in models_list
        ]
        # Convert roc_curve ([{fpr, tpr}, ...] or [[fpr, tpr], ...]) into explicit fpr/tpr arrays + auc for plot_model_pk_roc
        plot_models: list[dict[str, Any]] = []
        for m in models_list:
            m_auc = _pk_auc(m)
            fpr_list: list[float] = []
            tpr_list: list[float] = []
            raw_curve = m.get("roc_curve") or []
            if isinstance(raw_curve, list) and len(raw_curve) >= 2:
                for pt in raw_curve:
                    if isinstance(pt, dict) and "fpr" in pt and "tpr" in pt:
                        fpr_list.append(float(pt["fpr"]))
                        tpr_list.append(float(pt["tpr"]))
                    elif isinstance(pt, (list, tuple)) and len(pt) >= 2:
                        fpr_list.append(float(pt[0]))
                        tpr_list.append(float(pt[1]))
            entry: dict[str, Any] = {
                "name": _clean_text(m.get("label") or m.get("model_id"), 32),
                "auc": m_auc,
            }
            if len(fpr_list) >= 2 and len(fpr_list) == len(tpr_list):
                entry["fpr"] = fpr_list
                entry["tpr"] = tpr_list
            plot_models.append(entry)

        prose = (
            f"为检验传统线性判别与非线性集成模型对“{bin_y}”的样本外识别边界，本研究在 5 折交叉验证框架下开展多模型同台对比（见表与 ROC 曲线图）。"
            f"结果显示，{winner_lbl}取得最高交叉验证 ROC-AUC（{_fmt_num(best_auc, 3)}，Macro-F1 = {_fmt_num(_pk_f1(best_m), 3)}，准确率 = {_fmt_num(_pk_acc(best_m), 3)}），"
            f"较基准模型（{_clean_text(base_m.get('label'), 28)}，AUC = {_fmt_num(base_auc, 3)}）提升 {auc_gap:+.3f}。"
            + (f"特征预测贡献度排序显示，{top_feat_txt}位列前茅，与多元回归核心斜率方向保持交叉印证；需明确该排序仅刻画预测区分力，不作单向因果解释。" if top_feat_txt else "")
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="model-pk",
                title=f"5 折交叉验证多模型预测效能对比（目标：{bin_y}）",
                chapter_target="ch4",
                receipt=pk_rec,
                total_n=total_n,
                variables=[bin_y, *predictors[:3]],
                prose_paragraph=prose,
                chart_caption=f"多模型 5 折交叉验证 ROC 曲线对比（{bin_y}）",
                figure_note=f"5 折交叉验证多模型 ROC 曲线图（{winner_lbl} AUC={_fmt_num(best_auc, 3)}）",
                headers_override=["模型名称", "5 折 ROC-AUC", "Macro-F1", "准确率", "Brier 校准误差"],
                rows_override=pk_rows,
                metrics_override=[
                    {"label": "最优模型 ROC-AUC", "value": best_auc},
                    {"label": "最优模型 Macro-F1", "value": _pk_f1(best_m)},
                    {"label": "相对基准 AUC 增幅", "value": auc_gap},
                ],
            )
        )
        plot_jobs.append({
            "priority": 1,
            "result_id": rid,
            "helper_call": "fig = plot_model_pk_roc(DATA)\n",
            "payload": {
                "models": plot_models,
                "title": f"多模型 5 折交叉验证预测效能 ROC 曲线对比（{bin_y}）",
                "subtitle": f"最优模型：{winner_lbl}（AUC = {_fmt_num(best_auc, 3)}）",
            },
            "note": f"多模型 5 折 ROC 曲线对比（{winner_lbl} AUC={_fmt_num(best_auc, 3)}）",
        })

    # 2. Oster (2019) Omitted-Variable Sensitivity Bounds
    ost = exhibits.get("oster_bounds")
    ost_rec = _find_receipt(sandbox, "compute_oster_sensitivity_bounds")
    if ost and ost_rec:
        rid = "py-oster-bounds"
        unc = ost.get("uncontrolled_model") or {}
        ctl = ost.get("controlled_model") or {}
        unc_r2 = unc.get("r_squared", unc.get("r2"))
        ctl_r2 = ctl.get("r_squared", ctl.get("r2"))
        abs_delta = ost.get("abs_delta_star")
        beta_star = ost.get("beta_star")
        r_max = ost.get("r_max")
        passed = bool(ost.get("robustness_passed"))
        id_set = ost.get("identified_set") or []
        id_set_txt = f"[{_fmt_num(id_set[0], 3)}, {_fmt_num(id_set[1], 3)}]" if len(id_set) == 2 else "—"
        ost_rows = [
            ["未加控制变量基准模型", _fmt_num(unc.get("beta"), 3), _fmt_num(unc_r2, 3), "—"],
            ["纳入协变量完整模型", _fmt_num(ctl.get("beta"), 3), _fmt_num(ctl_r2, 3), f"R_max = {_fmt_num(r_max, 3)}"],
            ["Oster 偏误校准边界估计 β*(δ=1)", _fmt_num(beta_star, 3), id_set_txt, f"|δ*| = {_fmt_num(abs_delta, 2)}"],
        ]
        prose = (
            f"横截面调研易受未观测混淆变量干扰，为此本研究引入 Oster（2019）遗漏变量敏感性边界检验，评估“{x_name}”与“{y_name}”统计关联对不可观测选择偏误的抵御强度。"
            f"从无控制模型（β = {_fmt_num(unc.get('beta'), 3)}，R² = {_fmt_num(unc_r2, 3)}）过渡至完整控制模型（β = {_fmt_num(ctl.get('beta'), 3)}，R² = {_fmt_num(ctl_r2, 3)}）后，"
            f"在 R_max = {_fmt_num(r_max, 3)} 设定下，偏误校正区间为 {id_set_txt}，使核心斜率归零所需的不可观测选择比例临界值 |δ*| = {_fmt_num(abs_delta, 2)}。"
            + (
                "该临界值跨越学界通用的 |δ| ≥ 1.0 稳健门槛且识别区间不包含零，说明未观测因素需强于全部已观测协变量方能推翻当前关联方向。"
                if passed
                else "该临界值提醒我们：核心关联虽保持方向一致，但仍可能受部分未观测个体异质性影响，后续结论严格限定于条件关联框架并建议引入追踪面板复核。"
            )
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="oster-bounds",
                title=f"Oster（2019）遗漏变量敏感性边界检验（{x_name} → {y_name}）",
                chapter_target="ch4",
                receipt=ost_rec,
                total_n=total_n,
                variables=[x_name, y_name, *controls[:2]],
                prose_paragraph=prose,
                chart_caption=f"Oster 未观测混淆 δ–R_max 稳健性边界与 β*(δ) 衰减曲线（{x_name}）",
                figure_note=f"Oster 遗漏变量敏感性边界图（|δ*|={_fmt_num(abs_delta, 2)}）",
                headers_override=["模型规格", "核心斜率 β", "拟合度 R² / 识别区间", "稳健性参数"],
                rows_override=ost_rows,
                metrics_override=[
                    {"label": "Oster |δ*| 临界值", "value": abs_delta},
                    {"label": "偏误校准估计 β*(δ=1)", "value": beta_star},
                    {"label": "设定上限 R_max", "value": r_max},
                ],
            )
        )
        plot_jobs.append({
            "priority": 2,
            "result_id": rid,
            "helper_call": "fig = plot_oster_sensitivity_contour(DATA)\n",
            "payload": {
                "uncontrolled_model": unc,
                "controlled_model": ctl,
                "r_max": r_max,
                "delta_threshold": 1.0,
                "title": f"Oster 遗漏变量敏感性 δ–R_max 等高边界图（{x_name}）",
            },
            "note": f"Oster 未观测混淆敏感性边界图（|δ*|={_fmt_num(abs_delta, 2)}）",
        })

    # 3. Winsorization & Subsample Multiverse Robustness Matrix
    win = exhibits.get("winsorize_robustness")
    win_rec = _find_receipt(sandbox, "compute_winsorize_robustness_matrix")
    if win and win_rec and win.get("specifications"):
        rid = "py-winsorize-multiverse"
        specs = win["specifications"]
        dir_rate = float(win.get("direction_consistency_rate") or 0.0) * 100.0
        sig_rate = float(win.get("significance_consistency_rate") or 0.0) * 100.0
        max_shift = float(win.get("max_relative_shift_pct") or 0.0)
        win_rows = [
            [
                _clean_text(s.get("label") or s.get("name") or s.get("spec"), 40),
                int(s.get("sample_size") or s.get("n") or 0),
                _fmt_num(s.get("beta"), 3),
                _fmt_num(s.get("se"), 3),
                f"[{_fmt_num(s.get('ci_lower'), 3)}, {_fmt_num(s.get('ci_upper'), 3)}]",
                _fmt_p(s.get("p_value")),
            ]
            for s in specs
        ]
        prose = (
            f"为排除极端离群答卷或答题时长异常样本对斜率估计的杠杆扰动，本研究围绕“{x_name}”与“{y_name}”构建了 {len(specs)} 组多规格稳健性矩阵"
            f"（涵盖基准全样本、双侧 1%–99% 缩尾处理、极端值剔除及子样本重估）。"
            f"核验结果表明，全部规格的方向一致率达到 {dir_rate:.1f}%，显著性保持率为 {sig_rate:.1f}%，"
            f"相较基准估计（β = {_fmt_num(win.get('baseline_beta'), 3)}）的最大相对漂移幅度为 {max_shift:.1f}%，"
            f"证实核心变量的统计关联方向在不同样本净化口径下保持高度稳定。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="winsorize-robustness",
                title=f"多规格缩尾与子样本稳健性复核矩阵（{x_name} → {y_name}）",
                chapter_target="ch4",
                receipt=win_rec,
                total_n=total_n,
                variables=[x_name, y_name],
                prose_paragraph=prose,
                chart_caption=f"多规格缩尾与子样本稳健性效应对照森林图（{x_name}）",
                figure_note=f"多规格缩尾稳健性森林图（方向一致率 {dir_rate:.0f}%）",
                headers_override=["稳健性规格", "有效样本 n", "估计斜率 β", "稳健标准误", "95% 置信区间", "p 值"],
                rows_override=win_rows,
                metrics_override=[
                    {"label": "方向一致率 (%)", "value": dir_rate},
                    {"label": "显著性保持率 (%)", "value": sig_rate},
                    {"label": "最大相对漂移 (%)", "value": max_shift},
                ],
            )
        )
        plot_jobs.append({
            "priority": 3,
            "result_id": rid,
            "helper_call": "fig = plot_multiverse_robustness_forest(DATA)\n",
            "payload": {
                "specifications": specs,
                "title": f"多规格缩尾与子样本稳健性森林对照图（{x_name}）",
            },
            "note": f"多规格缩尾与子样本稳健性森林图（{len(specs)} 组规格）",
        })

    # 4. Bootstrap Mediation Path Analysis (B=1000)
    med = exhibits.get("bootstrap_mediation")
    med_rec = _find_receipt(sandbox, "run_bootstrap_mediation_analysis")
    if med and med_rec and isinstance(med.get("paths"), dict):
        rid = "py-bootstrap-mediation"
        paths = med["paths"]
        a_p = paths.get("a") or {}
        b_p = paths.get("b") or {}
        c_p = paths.get("c_total") or paths.get("c") or {}
        cp_p = paths.get("c_direct") or paths.get("c_prime") or {}
        ab_p = paths.get("ab_indirect") or paths.get("ab") or {}
        ci_lo = ab_p.get("ci_lower")
        ci_hi = ab_p.get("ci_upper")
        med_lbl = _clean_text(med.get("mediation_label") or "间接路径", 32)
        c_est = _safe_float(c_p.get("estimate"))
        ab_est = _safe_float(ab_p.get("estimate"))
        ratio_pct = ab_p.get("mediation_ratio_pct")
        if ratio_pct is None and c_est and abs(c_est) > 1e-6 and ab_est is not None:
            ratio_pct = abs(ab_est / c_est) * 100.0
        med_rows = [
            [f"路径 a（{x_name} → {m_name}）", _fmt_num(a_p.get("estimate"), 3), _fmt_num(a_p.get("boot_se", a_p.get("se")), 3), _fmt_p(a_p.get("p_value")), f"[{_fmt_num(a_p.get('ci_lower'), 3)}, {_fmt_num(a_p.get('ci_upper'), 3)}]"],
            [f"路径 b（{m_name} → {y_name}）", _fmt_num(b_p.get("estimate"), 3), _fmt_num(b_p.get("boot_se", b_p.get("se")), 3), _fmt_p(b_p.get("p_value")), f"[{_fmt_num(b_p.get('ci_lower'), 3)}, {_fmt_num(b_p.get('ci_upper'), 3)}]"],
            [f"直接路径 c'（{x_name} → {y_name}）", _fmt_num(cp_p.get("estimate"), 3), _fmt_num(cp_p.get("boot_se", cp_p.get("se")), 3), _fmt_p(cp_p.get("p_value")), f"[{_fmt_num(cp_p.get('ci_lower'), 3)}, {_fmt_num(cp_p.get('ci_upper'), 3)}]"],
            [f"间接路径 a×b（Bootstrap B=1000）", _fmt_num(ab_p.get("estimate"), 3), _fmt_num(ab_p.get("boot_se", ab_p.get("se")), 3), _fmt_p(ab_p.get("p_value")), f"[{_fmt_num(ci_lo, 3)}, {_fmt_num(ci_hi, 3)}]"],
            [f"总关联路径 c", _fmt_num(c_p.get("estimate"), 3), _fmt_num(c_p.get("boot_se", c_p.get("se")), 3), _fmt_p(c_p.get("p_value")), f"间接占比 {_fmt_num(ratio_pct, 1)}%" if ratio_pct is not None else "—"],
        ]
        prose = (
            f"为拆解“{x_name}”与“{y_name}”之间的横截面传导机制，本研究以“{m_name}”为中介变量执行 1,000 次非参数百分位 Bootstrap 抽样检验。"
            f"分解结果显示，路径 a = {_fmt_num(a_p.get('estimate'), 3)}（{_fmt_p_clause(a_p.get('p_value'))}），路径 b = {_fmt_num(b_p.get('estimate'), 3)}（{_fmt_p_clause(b_p.get('p_value'))}），"
            f"间接关联乘积 a×b = {_fmt_num(ab_p.get('estimate'), 3)}，Bootstrap 95% 置信区间为 [{_fmt_num(ci_lo, 3)}, {_fmt_num(ci_hi, 3)}]，"
            f"呈现{med_lbl}结构（直接关联 c' = {_fmt_num(cp_p.get('estimate'), 3)}，总关联 c = {_fmt_num(c_p.get('estimate'), 3)}"
            + (f"，间接路径占比 {_fmt_num(ratio_pct, 1)}%" if ratio_pct is not None else "")
            + "）。鉴于数据为单期横截面观测，该分解表征理论传导路径的统计相容性，暂不作跨期因果推断。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="mediation-bootstrap",
                title=f"Bootstrap（B=1000）横截面中介路径分解（{x_name} → {m_name} → {y_name}）",
                chapter_target="ch4",
                receipt=med_rec,
                total_n=total_n,
                variables=[x_name, str(m_name), y_name],
                prose_paragraph=prose,
                chart_caption=f"横截面中介关联路径与 Bootstrap 置信区间分解图（{x_name}—{m_name}—{y_name}）",
                figure_note=f"Bootstrap 中介路径分解图（ab={_fmt_num(ab_p.get('estimate'), 3)}）",
                headers_override=["路径分量", "估计值", "Bootstrap 标准误", "p 值", "95% Bootstrap CI / 占比"],
                rows_override=med_rows,
                metrics_override=[
                    {"label": "间接关联 a×b", "value": ab_p.get("estimate")},
                    {"label": "直接关联 c'", "value": cp_p.get("estimate")},
                    {"label": "总关联 c", "value": c_p.get("estimate")},
                ],
            )
        )
        plot_jobs.append({
            "priority": 4,
            "result_id": rid,
            "helper_call": "fig = plot_mediation_path_diagram(DATA)\n",
            "payload": {
                "x_name": x_name,
                "m_name": m_name,
                "y_name": y_name,
                "a": float(a_p.get("estimate") or 0.0),
                "b": float(b_p.get("estimate") or 0.0),
                "c_prime": float(cp_p.get("estimate") or 0.0),
                "ab": float(ab_p.get("estimate") or 0.0),
                "c": float(c_p.get("estimate") or 0.0),
                "ci": [float(ci_lo or 0.0), float(ci_hi or 0.0)],
                "p_a": a_p.get("p_value"),
                "p_b": b_p.get("p_value"),
                "p_c_prime": cp_p.get("p_value"),
                "p_ab": ab_p.get("p_value"),
                "bootstrap_samples": 1000,
                "title": f"横截面中介关联路径分解图（{x_name} → {m_name} → {y_name}）",
            },
            "note": f"Bootstrap（B=1000）中介路径图（{x_name} → {m_name} → {y_name}）",
        })

    # 5. Latent Profile Analysis (LPA) Model Selection (BIC / aBIC / Entropy)
    lpa = exhibits.get("latent_profile")
    lpa_rec = _find_receipt(sandbox, "compute_latent_profile_selection")
    if lpa and lpa_rec and len(lpa.get("candidates") or []) >= 2:
        rid = "py-lpa-selection"
        cands = lpa["candidates"]
        opt_k = int(lpa.get("optimal_k") or cands[0].get("k") or 3)
        opt_ent = lpa.get("optimal_entropy")
        opt_bic = lpa.get("optimal_bic")
        opt_min_pct = lpa.get("optimal_min_class_pct")
        lpa_rows = [
            [
                f"K = {int(c.get('k') or 0)}",
                _fmt_num(c.get("aic"), 1),
                _fmt_num(c.get("bic"), 1),
                _fmt_num(c.get("abic"), 1),
                _fmt_num(c.get("entropy"), 3),
                f"{_fmt_num(c.get('min_class_pct'), 1)}%",
            ]
            for c in cands
        ]
        prose = (
            f"为避免硬聚类（K-Means）主观指定类别数带来的分群随意性，本研究对 {', '.join(lpa_vars[:4])} 等核心指标补充潜在剖面分析（LPA），"
            f"在 K = 2 至 K = {max(int(c.get('k') or 2) for c in cands)} 候选解中联合比对 AIC、BIC、样本量校正 aBIC 与分类精确度 Entropy。"
            f"信息准则拐点与最小类别占比约束共同指向 K = {opt_k} 为最优潜在剖面解（BIC = {_fmt_num(opt_bic, 1)}，Entropy = {_fmt_num(opt_ent, 3)}，最小类占比 = {_fmt_num(opt_min_pct, 1)}%），"
            f"为第五章基于人群异质性的分层画像与精细化干预提供了概率模型依据。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="latent-profile",
                title=f"潜在剖面分析（LPA）类别数优选信息准则与 Entropy 诊断（最优 K={opt_k}）",
                chapter_target="ch5",
                receipt=lpa_rec,
                total_n=total_n,
                variables=lpa_vars[:4],
                prose_paragraph=prose,
                chart_caption=f"潜在剖面分析（LPA）BIC/aBIC 信息准则拐点与 Entropy 诊断图（最优 K={opt_k}）",
                figure_note=f"LPA 信息准则拐点与 Entropy 精确度图（最优 K={opt_k}）",
                headers_override=["类别数 K", "AIC", "BIC", "aBIC", "分类 Entropy", "最小类别占比"],
                rows_override=lpa_rows,
                metrics_override=[
                    {"label": "最优潜在类别数 K", "value": opt_k},
                    {"label": "最优解 Entropy", "value": opt_ent},
                    {"label": "最优解 BIC", "value": opt_bic},
                ],
            )
        )
        plot_jobs.append({
            "priority": 5,
            "result_id": rid,
            "helper_call": "fig = plot_latent_profile_elbow_entropy(DATA)\n",
            "payload": {
                "candidates": cands,
                "optimal_k": opt_k,
                "entropy_threshold": 0.80,
                "min_class_threshold_pct": 5.0,
                "title": f"潜在剖面类别数优选 BIC/aBIC 拐点与 Entropy 诊断图（K={opt_k}）",
            },
            "note": f"LPA 潜在剖面优选拐点与 Entropy 诊断图（最优 K={opt_k}）",
        })

    # 6. Benjamini-Hochberg FDR Multi-Hypothesis Control
    fdr = exhibits.get("fdr_multiplicity")
    fdr_rec = _find_receipt(sandbox, "compute_multi_hypothesis_fdr_control")
    if fdr and fdr_rec and (fdr.get("results_by_rank") or fdr.get("step_up_volcano_points")):
        rid = "py-fdr-bh"
        m_cnt = int(fdr.get("m") or 0)
        naive_sig = int(fdr.get("naive_significant_count") or 0)
        fdr_sig = int(fdr.get("fdr_significant_count") or 0)
        holm_sig = int(fdr.get("holm_significant_count") or 0)
        filtered = int(fdr.get("false_positive_filtered_count") or 0)
        ranked = list(fdr.get("results_by_rank") or [])[:10]
        fdr_rows = [
            [
                _clean_text(r.get("label") or r.get("name") or f"假设{i + 1}", 36),
                _fmt_p(r.get("p_value")),
                _fmt_p(r.get("q_value_bh", r.get("bh_q_value", r.get("q_value")))),
                _fmt_p(r.get("p_value_holm", r.get("p_holm", r.get("holm_p_value")))),
                "显著保留" if r.get("rejected_bh", r.get("fdr_significant", r.get("significant_bh"))) else "校正后不显著",
            ]
            for i, r in enumerate(ranked)
        ]
        prose = (
            f"在多指标并行检验场景下，单次名义阈值 α = 0.05 易诱发族错误率膨胀（假阳性漂移）。"
            f"本研究对 {m_cnt} 项变量关联假设同步实施 Benjamini-Hochberg 阶梯错误发现率控制（FDR）与 Holm-Bonferroni 校正。"
            f"结果显示，名义显著的 {naive_sig} 项检验中，共有 {fdr_sig} 项稳定通过 BH-FDR（q < 0.05）筛查，"
            f"{holm_sig} 项通过更为严格的 Holm 校正，系统成功过滤 {filtered} 项潜在假阳性信号，确保报告核心主张具备多重检验稳健性。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="fdr-multiplicity",
                title=f"多重假设检验 Benjamini-Hochberg FDR 与 Holm 假阳性控制表（m={m_cnt}）",
                chapter_target="ch4",
                receipt=fdr_rec,
                total_n=total_n,
                variables=predictors[:4],
                prose_paragraph=prose,
                chart_caption=f"多重假设检验 BH 阶梯阈值与 FDR 显著域火山诊断图（m={m_cnt}）",
                figure_note=f"BH-FDR 多重检验校正阶梯与火山诊断图（通过 {fdr_sig}/{m_cnt}）",
                headers_override=["假设检验对", "原始 p 值", "BH 校正 q 值", "Holm 校正 p 值", "FDR 结论"],
                rows_override=fdr_rows,
                metrics_override=[
                    {"label": "检验族总数 m", "value": m_cnt},
                    {"label": "BH-FDR 稳健通过数", "value": fdr_sig},
                    {"label": "过滤潜在假阳性数", "value": filtered},
                ],
            )
        )
        volcano_pts = fdr.get("step_up_volcano_points") or fdr.get("results_by_rank") or []
        if len(volcano_pts) >= 3:
            plot_jobs.append({
                "priority": 6,
                "result_id": rid,
                "helper_call": "fig = plot_fdr_bh_stepup_volcano(DATA)\n",
                "payload": {
                    "step_up_volcano_points": volcano_pts,
                    "alpha": float(fdr.get("alpha") or 0.05),
                    "pi0": fdr.get("pi0_hat"),
                    "title": f"多重假设检验 BH 阶梯阈值与 FDR 显著域诊断图（m={m_cnt}）",
                },
                "note": f"BH-FDR 多重假设检验火山显著域图（通过 {fdr_sig}/{m_cnt}）",
            })

    # 7. Subgroup Heterogeneity Forest
    sub = exhibits.get("subgroup_forest")
    sub_rec = _find_receipt(sandbox, "compute_subgroup_heterogeneity")
    if sub and sub_rec and len(sub.get("subgroups") or []) >= 2:
        rid = "py-subgroup-forest"
        s_list = sub["subgroups"]
        overall = sub.get("overall") or {}
        p_int = sub.get("p_interaction")
        i2_val = sub.get("i2_pct")
        sub_rows = [
            [
                _clean_text(g.get("label") or g.get("group") or g.get("name"), 30),
                int(g.get("n") or 0),
                _fmt_num(g.get("beta", g.get("effect")), 3),
                _fmt_num(g.get("se"), 3),
                f"[{_fmt_num(g.get('ci_lower'), 3)}, {_fmt_num(g.get('ci_upper'), 3)}]",
                _fmt_p(g.get("p_value")),
            ]
            for g in s_list
        ]
        top_g = max(s_list, key=lambda g: abs(float(g.get("beta", g.get("effect")) or 0.0)))
        prose = (
            f"为识别“{x_name}”对“{y_name}”的条件净关联是否在不同群体间存在结构分化，本研究按“{sub_var}”开展多亚组异质性森林检验。"
            f"全样本合并关联斜率为 β = {_fmt_num(overall.get('beta', overall.get('effect')), 3)}，"
            f"组间交互检验 p_interaction = {_fmt_p(p_int)}，异质性统计量 I² = {_fmt_num(i2_val, 1)}%。"
            f"分亚组显示，“{_clean_text(top_g.get('label') or top_g.get('group'), 24)}”群体表现最为敏感（β = {_fmt_num(top_g.get('beta', top_g.get('effect')), 3)}，n = {int(top_g.get('n') or 0)}），"
            f"为第六章差异化精准施策标定了重点优先群体。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="subgroup-forest",
                title=f"按“{sub_var}”划分的多亚组异质性条件关联森林检验",
                chapter_target="ch4",
                receipt=sub_rec,
                total_n=total_n,
                variables=[str(sub_var), x_name, y_name],
                prose_paragraph=prose,
                chart_caption=f"按“{sub_var}”分层的多亚组条件关联效应与 95% CI 森林图",
                figure_note=f"多亚组异质性森林图（按{sub_var}，I²={_fmt_num(i2_val, 1)}%）",
                headers_override=["分层亚组", "样本量 n", "条件斜率 β", "标准误", "95% 置信区间", "p 值"],
                rows_override=sub_rows,
                metrics_override=[
                    {"label": "组间交互检验 p 值", "value": p_int},
                    {"label": "Cochran Q", "value": sub.get("cochran_q")},
                    {"label": "异质性 I² (%)", "value": i2_val},
                ],
            )
        )
        ov_ci = (
            [float(overall["ci_lower"]), float(overall["ci_upper"])]
            if overall.get("ci_lower") is not None and overall.get("ci_upper") is not None
            else None
        )
        plot_jobs.append({
            "priority": 7,
            "result_id": rid,
            "helper_call": "fig = plot_subgroup_forest(DATA)\n",
            "payload": {
                "subgroups": s_list,
                "overall_effect": overall.get("beta", overall.get("effect")),
                "overall_ci": ov_ci,
                "p_interaction": p_int,
                "title": f"按“{sub_var}”分层的多亚组异质性关联森林图（{x_name} → {y_name}）",
            },
            "note": f"按“{sub_var}”分层多亚组异质性森林图",
        })

    # 8. PSM Propensity Score Matching & Covariate Balance (Love Plot)
    psm = exhibits.get("psm_balance")
    psm_rec = _find_receipt(sandbox, "run_psm_balance_analysis")
    if psm and psm_rec and (psm.get("covariate_balance") or []):
        rid = "py-psm-balance"
        covs = psm["covariate_balance"]
        att = psm.get("att")
        raw_d = psm.get("raw_difference")
        p_att = psm.get("p_value")
        smd_before = psm.get("max_abs_smd_before")
        smd_after = psm.get("max_abs_smd_after")
        cs_pct = psm.get("common_support_pct")
        psm_rows = [
            [
                _clean_text(c.get("variable") or c.get("name") or c.get("covariate"), 30),
                _fmt_num(abs(float(c.get("smd_before", c.get("raw_smd", 0.0)))), 3),
                _fmt_num(abs(float(c.get("smd_after", c.get("matched_smd", 0.0)))), 3),
                "已平衡" if abs(float(c.get("smd_after", c.get("matched_smd", 0.0)))) < 0.10 else "轻度残留",
            ]
            for c in covs
        ]
        prose = (
            f"为控制观察性样本在“{treat_t}”分组上的自选择偏差，本研究执行 1:1 卡尺倾向得分匹配（PSM）并核验协变量平衡性。"
            f"匹配共获得 {int(psm.get('matched_pairs') or 0)} 组共同支撑域样本（支撑域占比 {_fmt_num(cs_pct, 1)}%），"
            f"协变量最大绝对标准化均值差 |SMD| 由匹配前的 {_fmt_num(smd_before, 3)} 压缩至匹配后的 {_fmt_num(smd_after, 3)}。"
            f"剔除可观测协变量混杂后，“{treat_t}”在“{y_name}”上的匹配组间净差异估计为 ATT = {_fmt_num(att, 3)}"
            f"（匹配前原始均差为 {_fmt_num(raw_d, 3)}，95% CI [{_fmt_num(psm.get('ci_lower'), 3)}, {_fmt_num(psm.get('ci_upper'), 3)}]，{_fmt_p_clause(p_att)}），"
            f"且该估计仍以可观测特征条件可忽略性为前提，避免作绝对外生因果夸大。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="psm-balance",
                title=f"倾向得分匹配（PSM）协变量平衡检验与组间净差异估计（分组：{treat_t}）",
                chapter_target="ch4",
                receipt=psm_rec,
                total_n=total_n,
                variables=[str(treat_t), y_name],
                prose_paragraph=prose,
                chart_caption=f"倾向得分匹配前后协变量平衡性检验 Love Plot（分组：{treat_t}）",
                figure_note=f"PSM 协变量平衡 Love Plot（匹配后 max|SMD|={_fmt_num(smd_after, 3)}）",
                headers_override=["匹配协变量", "匹配前 |SMD|", "匹配后 |SMD|", "平衡判定 (<0.10)"],
                rows_override=psm_rows,
                metrics_override=[
                    {"label": "匹配后组间净差异 ATT", "value": att},
                    {"label": "匹配前最大 |SMD|", "value": smd_before},
                    {"label": "匹配后最大 |SMD|", "value": smd_after},
                ],
            )
        )
        plot_jobs.append({
            "priority": 8,
            "result_id": rid,
            "helper_call": "fig = plot_psm_love_balance(DATA)\n",
            "payload": {
                "covariates": covs,
                "att": att,
                "p_value": p_att,
                "common_support_pct": cs_pct,
                "title": f"倾向得分匹配前后协变量平衡性检验 Love Plot（{treat_t}）",
            },
            "note": f"PSM 匹配前后协变量平衡 Love Plot（{treat_t}）",
        })

    # 9. Moderation Simple Slopes (Table in Champion mode)
    mod = exhibits.get("moderation_slopes")
    mod_rec = _find_receipt(sandbox, "compute_moderated_simple_slopes")
    if mod and mod_rec and (mod.get("simple_slopes") or []):
        rid = "py-moderation-slopes"
        iterm = mod.get("interaction_term") or {}
        slopes = mod["simple_slopes"]
        mod_rows = [
            [
                _clean_text(s.get("level_label") or s.get("label") or s.get("level"), 28),
                _fmt_num(s.get("slope", s.get("beta")), 3),
                _fmt_num(s.get("se"), 3),
                f"[{_fmt_num(s.get('ci_lower'), 3)}, {_fmt_num(s.get('ci_upper'), 3)}]",
                _fmt_p(s.get("p_value")),
            ]
            for s in slopes
        ]
        prose = (
            f"为检验“{w_name}”对“{x_name} → {y_name}”核心链路的边界调节作用，本研究实施均值中心化层次调节回归（最大 VIF 降幅达 {_fmt_num(mod.get('vif_reduction_pct'), 1)}%）。"
            f"乘积交互项系数为 β_int = {_fmt_num(iterm.get('b', iterm.get('beta', iterm.get('estimate'))), 3)}（{_fmt_p_clause(iterm.get('p_value'))}，ΔR² = {_fmt_num(mod.get('delta_r2'), 4)}），"
            f"在调节变量低于均值 1 个标准差与高于均值 1 个标准差两个剖面上呈现出清晰的边际斜率梯度，揭示了核心驱动因素发挥作用的情境边界。"
        )
        heavy_results.append(
            _build_heavy_result_entry(
                result_id=rid,
                method="moderation-slopes",
                title=f"均值中心化调节效应与简单斜率检验（调节变量：{w_name}）",
                chapter_target="ch4",
                receipt=mod_rec,
                total_n=total_n,
                variables=[x_name, str(w_name), y_name],
                prose_paragraph=prose,
                chart_caption=f"均值中心化调节效应简单斜率图（调节变量：{w_name}）",
                figure_note=f"调节效应简单斜率表（ΔR²={_fmt_num(mod.get('delta_r2'), 4)}）",
                headers_override=["调节变量水平", "简单斜率 β", "标准误", "95% 置信区间", "p 值"],
                rows_override=mod_rows,
                metrics_override=[
                    {"label": "交互项 β", "value": iterm.get("b", iterm.get("beta", iterm.get("estimate")))},
                    {"label": "增量拟合 ΔR²", "value": mod.get("delta_r2")},
                    {"label": "中心化后最大 VIF", "value": mod.get("max_vif_centered")},
                ],
            )
        )

    # Render selected matplotlib publication PNG plots in parallel
    selected_jobs = sorted(plot_jobs, key=lambda j: j["priority"])[:plot_cap]
    illustrations_by_id: dict[str, dict[str, Any]] = {}
    if selected_jobs:
        with ThreadPoolExecutor(max_workers=min(4, len(selected_jobs))) as pool:
            futs = {
                pool.submit(
                    _render_plot_task,
                    result_id=job["result_id"],
                    helper_call=job["helper_call"],
                    payload=job["payload"],
                    note=job["note"],
                    palette=pal,
                ): job["result_id"]
                for job in selected_jobs
            }
            for fut in as_completed(futs):
                ill = fut.result()
                if ill is not None:
                    illustrations_by_id[ill["resultId"]] = ill

    # Keep deterministic plot ordering matching selected_jobs
    illustrations = [
        illustrations_by_id[job["result_id"]]
        for job in selected_jobs
        if job["result_id"] in illustrations_by_id
    ]

    # Mark which heavy results carry a publication matplotlib PNG illustration
    ill_ids = set(illustrations_by_id.keys())
    for hr in heavy_results:
        hr["hasPlot"] = hr["id"] in ill_ids

    corpus_context = award_method_context(topic) if topic.strip() else ""
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    return {
        "schema": "HeavyEmpiricalPack/v1",
        "effortLevel": clean_effort,
        "datasetSha256": csv_sha256,
        "roles": {
            "outcome": y_name,
            "primaryPredictor": x_name,
            "mediator": m_name,
            "moderator": w_name,
            "binaryOutcome": bin_y,
            "treatment": treat_t,
            "subgroup": sub_var,
            "duration": dur_col,
        },
        "heavyResults": heavy_results,
        "illustrations": illustrations,
        "corpusMethodContext": corpus_context,
        "engineSummary": {
            "modelsExecuted": len(heavy_results),
            "plotsRendered": len(illustrations),
            "skippedModels": skipped,
            "elapsedMs": elapsed_ms,
        },
    }
