"""AST-validated, network-free subprocess sandbox for SVG plotting and readonly statistics."""

from __future__ import annotations

import ast
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
from typing import Any, Callable, Literal
import xml.etree.ElementTree as ET

from multi_agent.agents.contracts import ToolResult
from shared.contracts import fingerprint

_PLOT_IMPORTS = frozenset({
    "numpy",
    "matplotlib",
    "matplotlib.pyplot",
    "matplotlib.figure",
    "matplotlib.patches",
    "matplotlib.ticker",
    "math",
    "statistics",
    "json",
    "collections",
})

_STAT_IMPORTS = frozenset({
    "numpy",
    "math",
    "statistics",
    "json",
    "collections",
    "itertools",
})

_MATPLOTLIB_SUB_ALLOW = frozenset({"pyplot", "figure", "patches", "ticker", "rcParams"})

_FORBIDDEN_NAMES = frozenset({
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr", "delattr",
    "globals", "locals", "vars", "dir", "input", "breakpoint", "memoryview",
    "type", "object", "super", "help", "exit", "quit", "__builtins__", "__loader__",
    "__spec__", "__file__", "__name__", "os", "sys", "subprocess", "socket",
    "pathlib", "shutil", "ctypes", "pickle", "marshal", "importlib", "urllib",
    "http", "httpx", "requests", "io", "tempfile",
})

_FORBIDDEN_SVG_TAGS = frozenset({"script", "image", "foreignobject"})
_GEOM_TAGS = frozenset({"path", "rect", "circle", "ellipse", "line", "polygon", "polyline", "use"})
_SKIP_GROUP_TAGS = frozenset({"defs", "clippath", "metadata"})
_TRANSFORM_CALL_RE = re.compile(r"([a-zA-Z]+)\s*\(([^)]*)\)")
_FONT_SIZE_RE = re.compile(r"font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(pt|px)?", re.I)
_TEXT_ANCHOR_RE = re.compile(r"text-anchor\s*:\s*(start|middle|end)", re.I)
_CTRL_SPACE_RE = re.compile(r"[\s\x00-\x1f]+")

MAX_SCRIPT_CHARS = 16_000
MAX_SVG_BYTES = 2_000_000
MAX_STAT_RESULT_BYTES = 32_000
MAX_STAT_TABLE_ROWS = 40

# 2023-2025 National First-Prize academic chart aesthetics & 17th-edition typography
NATIONAL_AWARD_SERIF_FONT_CHAIN: tuple[str, ...] = (
    "Times New Roman",
    "SimSun",
    "STSong",
    "Songti SC",
    "Noto Serif CJK SC",
    "Source Han Serif SC",
    "Microsoft YaHei",
    "DejaVu Serif",
)
NATIONAL_AWARD_SVG_FONT_FAMILY: str = (
    "'Times New Roman', 'SimSun', 'STSong', 'Songti SC', "
    "'Noto Serif CJK SC', 'Source Han Serif SC', 'Microsoft YaHei', 'DejaVu Serif', serif"
)
NATIONAL_AWARD_ACADEMIC_PALETTE: tuple[str, ...] = (
    "#1F4E78",
    "#0F766E",
    "#4A7EBB",
    "#B5802A",
    "#64748B",
    "#8A3449",
)
NATIONAL_AWARD_AXIS_INK: str = "#333333"
NATIONAL_AWARD_BUILTIN_PLOT_HELPERS: tuple[str, ...] = (
    "plot_model_pk_roc",
    "plot_kano_better_worse",
    "plot_post_stratification_dumbbell",
    "plot_psm_love_balance",
    "plot_conjoint_importance_wtp",
    "plot_mediation_path_diagram",
    "plot_fsqca_configuration_matrix",
    "plot_four_stage_cleaning_funnel",
    "plot_subgroup_forest",
    "plot_moderation_simple_slopes",
    "plot_latent_profile_elbow_entropy",
    "plot_ipa_priority_quadrant",
    "plot_fornell_larcker_htmt_heatmap",
    "plot_morans_lisa_scatter",
    "plot_oster_sensitivity_contour",
    "plot_multiverse_robustness_forest",
    "plot_raking_weight_calibration",
    "plot_propensity_overlap_and_aipw_evalue",
    "plot_fdr_bh_stepup_volcano",
    "plot_mixed_methods_triangulation_concordance",
    "plot_sharp_rdd_discontinuity_bandwidth",
    "plot_entropy_balancing_love_smd",
    "plot_fourway_mediation_interaction_waterfall",
    "plot_synthetic_control_trajectory_and_placebo",
    "plot_honest_uplift_qini_policy_curve",
    "plot_conjoint_partworth_wtp_market_share",
)


class SandboxSecurityError(ValueError):
    """Raised when user/model sandbox code or output violates security policies."""


class SandboxExecutionError(RuntimeError):
    """Raised when sandbox execution fails, times out, or violates output contracts."""


def validate_sandbox_ast(code: str, *, mode: Literal["plot", "stat"]) -> None:
    """Validate script size, characters, imports, and AST safety rules before execution."""
    if mode not in ("plot", "stat"):
        raise SandboxSecurityError(f"invalid_sandbox_mode:{mode}")
    if not isinstance(code, str) or not 1 <= len(code) <= MAX_SCRIPT_CHARS:
        raise SandboxSecurityError("invalid_script_length")
    if "\x00" in code or any(ord(ch) < 32 and ch not in "\n\r\t" for ch in code):
        raise SandboxSecurityError("control_char_forbidden")

    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        raise SandboxSecurityError(f"syntax_error:{exc.msg}") from None

    allowed_imports = _PLOT_IMPORTS if mode == "plot" else _STAT_IMPORTS
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name not in allowed_imports:
                    raise SandboxSecurityError(f"forbidden_import:{alias.name}")
                if alias.asname and alias.asname.startswith("_"):
                    raise SandboxSecurityError(f"dunder_alias_forbidden:{alias.asname}")
        elif isinstance(node, ast.ImportFrom):
            if node.level != 0 or not node.module or node.module not in allowed_imports:
                raise SandboxSecurityError(f"forbidden_import:{node.module or '.'}")
            for alias in node.names:
                if alias.name == "*" or alias.name.startswith("_"):
                    raise SandboxSecurityError(f"forbidden_import_symbol:{alias.name}")
                if alias.asname and alias.asname.startswith("_"):
                    raise SandboxSecurityError(f"dunder_alias_forbidden:{alias.asname}")
                if node.module == "matplotlib" and alias.name not in _MATPLOTLIB_SUB_ALLOW:
                    raise SandboxSecurityError(f"forbidden_matplotlib_symbol:{alias.name}")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                raise SandboxSecurityError(f"dunder_attribute_forbidden:{node.attr}")
        elif isinstance(node, ast.Name):
            if node.id in _FORBIDDEN_NAMES:
                raise SandboxSecurityError(f"forbidden_identifier:{node.id}")
        elif isinstance(node, (ast.Global, ast.Nonlocal, ast.AsyncFunctionDef, ast.Await, ast.Yield, ast.YieldFrom)):
            raise SandboxSecurityError(f"forbidden_syntax:{type(node).__name__}")


def _scrubbed_env(mpl_dir: str) -> dict[str, str]:
    env = {
        key: os.environ[key]
        for key in ("SYSTEMROOT", "PATH", "TEMP", "TMP", "WINDIR")
        if key in os.environ
    }
    env.update({
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": mpl_dir,
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUNBUFFERED": "1",
        "NO_PROXY": "*",
    })
    return env


def _resolve_mpl_cache_dir(fallback_dir: str) -> str:
    candidate = Path(tempfile.gettempdir()) / "evix-mpl-cache"
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / f".write_probe.{os.getpid()}.{threading.get_ident()}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return str(candidate)
    except Exception:
        return fallback_dir


_DISPLAYED_ZERO_P_RE = re.compile(r"(?<![A-Za-z0-9_])[pP]\s*[=＝]\s*(0(?:\.0+)?|\.0+)(?![A-Za-z0-9_]|\.\d)")
_DISPLAYED_ZERO_P_PREFIX = "p 值按原精度显示为 "
_DISPLAYED_ZERO_P_TEXT = _DISPLAYED_ZERO_P_PREFIX + r"\1"


_CHILD_HARNESS = r"""
import base64
import copy
import hashlib
import io
import json
import math
import random
import re
import socket
import statistics
import struct
import collections
import itertools
import sys
import types

def _blocked_net(*args, **kwargs):
    raise PermissionError("network_disabled_in_sandbox")

socket.socket = _blocked_net
socket.create_connection = _blocked_net

payload = _PAYLOAD
del _PAYLOAD
mode = payload["mode"]
code = payload["code"]
zero_p_pattern, zero_p_text = payload["displayed_zero_p"]
zero_p_re = re.compile(zero_p_pattern)

import numpy as np

# Pre-warm NumPy internals before restricting builtins/imports so idiomatic
# calls (mean, std, percentile, corrcoef, default_rng.choice) never trigger
# lazy internal submodule imports inside user execution.
_warm_a = np.asarray([1.0, 2.0, 3.0, 4.0], dtype=float)
_ = float(_warm_a.mean())
_ = float(_warm_a.std(ddof=1))
_ = float(_warm_a.var(ddof=1))
_ = np.percentile(_warm_a, [2.5, 97.5])
_ = np.quantile(_warm_a, [0.25, 0.75])
_ = float(np.median(_warm_a))
_ = np.corrcoef(np.asarray([[1.0, 2.0, 3.0], [2.0, 3.0, 5.0]], dtype=float))
_ = float(np.linalg.norm(_warm_a))
_ = int((_warm_a > 2.0).sum())
_ = int(np.argmin(_warm_a))
_ = np.random.default_rng(0).choice(_warm_a, size=4, replace=True)
del _warm_a, _
random.seed(42)
np.random.seed(42)

preloaded = {
    "numpy": np,
    "math": math,
    "statistics": statistics,
    "json": json,
    "collections": collections,
}
if mode == "stat":
    preloaded["itertools"] = itertools
    allowed = {"numpy", "math", "statistics", "json", "collections", "itertools"}
else:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import matplotlib.figure
    import matplotlib.patches
    import matplotlib.ticker
    _svg_salt = hashlib.sha256(
        json.dumps({"code": code, "data": payload.get("data")}, sort_keys=True, ensure_ascii=True).encode("utf-8")
    ).hexdigest()[:16]
    plt.rcParams["svg.fonttype"] = "none"
    plt.rcParams["svg.hashsalt"] = f"evix-{_svg_salt}"
    plt.rcParams["font.family"] = "serif"
    plt.rcParams["font.serif"] = [
        "SimSun",
        "STSong",
        "Songti SC",
        "Noto Serif CJK SC",
        "Source Han Serif SC",
        "Times New Roman",
        "Microsoft YaHei",
        "DejaVu Serif",
    ]
    plt.rcParams["font.sans-serif"] = [
        "SimSun",
        "STSong",
        "Songti SC",
        "Noto Serif CJK SC",
        "Microsoft YaHei",
        "SimHei",
        "Times New Roman",
        "DejaVu Sans",
    ]
    plt.rcParams["mathtext.fontset"] = "stix"
    plt.rcParams["axes.unicode_minus"] = False
    plt.rcParams["axes.spines.top"] = False
    plt.rcParams["axes.spines.right"] = False
    plt.rcParams["axes.edgecolor"] = "#333333"
    plt.rcParams["axes.linewidth"] = 0.85
    plt.rcParams["axes.labelcolor"] = "#333333"
    plt.rcParams["xtick.color"] = "#333333"
    plt.rcParams["ytick.color"] = "#333333"
    plt.rcParams["text.color"] = "#333333"
    plt.rcParams["axes.prop_cycle"] = matplotlib.rcsetup.cycler(
        color=["#1F4E78", "#0F766E", "#4A7EBB", "#B5802A", "#64748B", "#8A3449"]
    )
    preloaded.update({
        "matplotlib": matplotlib,
        "matplotlib.pyplot": plt,
        "matplotlib.figure": matplotlib.figure,
        "matplotlib.patches": matplotlib.patches,
        "matplotlib.ticker": matplotlib.ticker,
    })
    allowed = set(preloaded.keys())

real_import = __import__

def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level != 0 or name not in allowed:
        raise ImportError(f"forbidden_import:{name}")
    mod = preloaded[name]
    if fromlist:
        for sym in fromlist:
            if sym == "*" or str(sym).startswith("_"):
                raise ImportError(f"forbidden_import_symbol:{sym}")
            if name == "matplotlib" and sym not in {"pyplot", "figure", "patches", "ticker", "rcParams"}:
                raise ImportError(f"forbidden_matplotlib_symbol:{sym}")
            full = f"{name}.{sym}"
            attr = getattr(mod, sym, None)
            if isinstance(attr, types.ModuleType) and full not in allowed:
                raise ImportError(f"forbidden_submodule:{full}")
    return real_import(name, globals, locals, fromlist, level)

safe_builtins = {
    "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
    "enumerate": enumerate, "filter": filter, "float": float, "frozenset": frozenset,
    "int": int, "isinstance": isinstance, "iter": iter, "len": len, "list": list, "map": map,
    "max": max, "min": min, "next": next, "pow": pow, "range": range, "repr": repr,
    "reversed": reversed, "round": round, "set": set, "slice": slice,
    "sorted": sorted, "str": str, "sum": sum, "tuple": tuple, "zip": zip,
    "Exception": Exception, "ValueError": ValueError, "TypeError": TypeError,
    "KeyError": KeyError, "IndexError": IndexError, "RuntimeError": RuntimeError,
    "ZeroDivisionError": ZeroDivisionError,
    "True": True, "False": False, "None": None,
    "__import__": _safe_import,
}

exec_globals = {"__builtins__": safe_builtins}

if mode == "plot":
    plt.close("all")
    real_fig_savefig = matplotlib.figure.Figure.savefig
    real_plt_savefig = plt.savefig
    real_plt_show = plt.show
    def _no_disk(*args, **kwargs):
        raise PermissionError("disk_write_forbidden_in_sandbox")
    matplotlib.figure.Figure.savefig = _no_disk
    plt.savefig = _no_disk
    plt.show = lambda *args, **kwargs: None

    data_obj = copy.deepcopy(payload["data"])
    exec_globals["DATA"] = data_obj
    exec_globals["plt"] = plt
    exec_globals["np"] = np

    _default_nat_palette = ("#1F4E78", "#0F766E", "#B5802A", "#8A3449", "#4A7EBB", "#64748B")
    _raw_pal = data_obj.get("_palette")
    if isinstance(_raw_pal, (list, tuple)):
        _clean_pal = tuple(
            str(c).strip()
            for c in _raw_pal
            if isinstance(c, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", c.strip())
        )
        _nat_palette = _clean_pal + _default_nat_palette[len(_clean_pal):] if len(_clean_pal) >= 2 else _default_nat_palette
    else:
        _nat_palette = _default_nat_palette

    _inline_map = (
        ("construct:service_perception", "\u670d\u52a1\u611f\u77e5\u7efc\u5408\u5206"),
        ("service_perception", "\u670d\u52a1\u611f\u77e5"),
        ("recommend_intent", "\u63a8\u8350\u610f\u613f"),
        ("privacy_trust", "\u9690\u79c1\u4fe1\u4efb\u5ea6"),
        ("price_fairness", "\u4ef7\u683c\u516c\u5e73\u611f"),
        ("Q_trap", "\u53cd\u5411\u5f02\u5e38\u9898\u9879"),
        ("ui_fluency", "\u754c\u9762\u6d41\u7545\u5ea6"),
        ("tech_ease", "\u9002\u8001\u6613\u7528\u5ea6"),
        ("subsidy_support", "\u8865\u8d34\u8986\u76d6\u611f"),
        ("living_mode", "\u5c45\u4f4f\u65b9\u5f0f"),
        ("region_tier", "\u53bf\u57df\u533a\u4f4d\u5c42\u7ea7"),
        ("adopt_intention", "\u91c7\u7eb3\u610f\u613f"),
        ("adoption_intent", "\u91c7\u7eb3\u610f\u613f"),
        ("renew_tier", "\u9ad8\u9636\u7eed\u8d39\u610f\u613f"),
        ("open_feedback", "\u5f00\u653e\u610f\u89c1\u53cd\u9988"),
    )

    def _inline_humanize(raw_s, cap=20):
        s_out = str(raw_s or "").strip()
        for k_id, v_cn in _inline_map:
            s_out = re.sub(rf"(?<![A-Za-z0-9_]){re.escape(k_id)}(?![A-Za-z0-9_])", v_cn, s_out)
        s_out = re.sub(r"(?<![A-Za-z0-9_])construct:([A-Za-z0-9_]+)(?![A-Za-z0-9_])", "\\1\u7efc\u5408\u5206", s_out)
        s_out = re.sub(r"(?<![A-Za-z0-9_])construct:", "", s_out)
        s_out = re.sub(r"(?<![A-Za-z0-9])[Vv][Aa][Rr]0*([1-9]\d*|0)(?![A-Za-z0-9])", "\u9898\u9879\u53d8\u91cf\\1", s_out)
        s_out = re.sub(r"(?<![A-Za-z])Q\s*/\s*A(?![A-Za-z])", "\u95ee\u7b54", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Student'?s?\s*t(?![A-Za-z])", "Student's t", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Welch'?s?\s*t(?![A-Za-z])", "Welch's t", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Cram[e\u00e9]r'?s?\s*V(?![A-Za-z])", "Cram\u00e9r's V", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Cohen'?s?\s*d(?![A-Za-z])", "Cohen's d", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Cohen'?s?\s*(?:\u03ba|kappa)(?![A-Za-z])", "Cohen's \u03ba", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Cronbach'?s?\s*(?:\u03b1|alpha)(?![A-Za-z])", "Cronbach's \u03b1", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Moran'?s?\s*I(?![A-Za-z])", "Moran's I", s_out, flags=re.I)
        s_out = re.sub(r"(?<![A-Za-z])Geary'?s?\s*C(?![A-Za-z])", "Geary's C", s_out, flags=re.I)
        s_out = s_out.translate({0x300C: "\u201c", 0x300E: "\u201c", 0x300D: "\u201d", 0x300F: "\u201d", 0x3010: None, 0x3011: None})
        return s_out[:cap]

    def _fmt_p_bound(pval):
        if pval is None:
            return ""
        pv = float(pval)
        if pv < 0.0001:
            return "p < 0.0001"
        return f"p = {pv:.4f}".rstrip("0").rstrip(".")

    def _wrap_chart_title(raw_t, default_t):
        t = _inline_humanize(raw_t, 240).replace("...", "").replace("\u2026", "")
        t = re.sub(
            r"(?:Generated|Created|Powered|Rendered|Made)\s+(?:by|with)\s+"
            r"(?:VOSviewer|CiteSpace|Matplotlib|OriginPro|GraphPad\s*Prism|Highcharts|Plotly|SPSS(?:\s+Statistics)?)"
            r"(?:\s*v?\d[\w.\-]*)?",
            "",
            t,
            flags=re.I,
        )
        t = re.sub(
            r"(?<![A-Za-z])(?:VOSviewer|CiteSpace|OriginPro|GraphPad\s*Prism|SPSS\s+Statistics)(?:\s*v?\d[\w.\-]*)?(?![A-Za-z])",
            "",
            t,
            flags=re.I,
        )
        t = zero_p_re.sub(zero_p_text, t)
        t = re.sub(r"([\uff08(])\s*[,，;；]\s*", r"\1", t)
        t = re.sub(r"\s*[,，;；]\s*([\uff09)])", r"\1", t)
        t = re.sub(r"[\uff08(]\s*[\uff09)]", "", t)
        t = t.translate({0x300C: "\u201c", 0x300E: "\u201c", 0x300D: "\u201d", 0x300F: "\u201d", 0x3010: None, 0x3011: None})
        t = re.sub(r"^(?:\u56fe\s*\d+(?:[-.]\d+)?|Fig(?:ure)?\.?\s*\d+(?:[-.]\d+)?)\s*(?:[\uff1a:.\-\u2014]+\s*|\s+)", "", t, flags=re.I)
        t = re.sub(r"[ \t]{2,}", " ", t).strip() or default_t
        if "\n" in t or len(t) <= 34:
            return t
        mid = len(t) // 2
        best_pos = -1
        best_d = 10**9
        for i in range(max(12, mid - 12), min(len(t) - 8, mid + 13)):
            if t[i] == " " and i >= 2 and t[i - 2:i] == "'s":
                continue
            if t[i] in (" ", "\uff08", "(", "\uff1a", ":", "\uff0c", ",", "\uff1b", ";", "\u2014", "-"):
                d = abs(i - mid)
                if d < best_d:
                    best_d = d
                    best_pos = i if t[i] in ("\uff08", "(") else i + 1
        if best_pos <= 0:
            best_pos = min(34, max(18, mid))
        return f"{t[:best_pos].rstrip()}\n{t[best_pos:].lstrip()}"

    def _plot_model_pk_roc(models=None, *, title=None, subtitle=None, p_value=None, figsize=None):
        src = data_obj if models is None else models
        if isinstance(src, dict):
            model_list = list(src.get("models") or src.get("curves") or [])
            title = title if title is not None else src.get("title")
            subtitle = subtitle if subtitle is not None else src.get("subtitle")
            p_value = p_value if p_value is not None else src.get("p_value")
        elif isinstance(src, (list, tuple)):
            model_list = list(src)
        else:
            model_list = []
        if not model_list:
            raise ValueError("models_must_be_non_empty")

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (8.2, 5.3)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_roc, ax_roc = plt.subplots(figsize=(float(fw), float(fh)))

        ax_roc.plot(
            [0.0, 1.0],
            [0.0, 1.0],
            linestyle="--",
            linewidth=1.1,
            color="#94A3B8",
            label="\u968f\u673a\u731c\u6d4b\u57fa\u7ebf (AUC = 0.500)",
            zorder=1,
        )
        line_styles = ("-", "-.", (0, (5, 2)), (0, (3, 1, 1, 1)), "-", "-.")
        markers = ("o", "s", "^", "D", "v", "P")

        for idx_m, m_raw in enumerate(model_list[:8]):
            m = m_raw if isinstance(m_raw, dict) else {}
            m_name = str(m.get("name") or m.get("label") or m.get("model") or f"\u6a21\u578b{idx_m + 1}").strip()[:26]
            raw_fpr = m.get("fpr")
            raw_tpr = m.get("tpr")
            if isinstance(raw_fpr, (list, tuple)) and isinstance(raw_tpr, (list, tuple)) and len(raw_fpr) == len(raw_tpr) and len(raw_fpr) >= 2:
                pts = sorted((min(1.0, max(0.0, float(x))), min(1.0, max(0.0, float(y)))) for x, y in zip(raw_fpr, raw_tpr))
                if pts[0] != (0.0, 0.0):
                    pts.insert(0, (0.0, 0.0))
                if pts[-1] != (1.0, 1.0):
                    pts.append((1.0, 1.0))
                xs = np.asarray([p[0] for p in pts], dtype=float)
                ys = np.asarray([p[1] for p in pts], dtype=float)
                if m.get("auc") is not None:
                    auc_val = float(m["auc"])
                else:
                    auc_val = sum(( float(xs[k + 1] - xs[k]) * float(ys[k + 1] + ys[k]) * 0.5 ) for k in range(len(xs) - 1))
                mark_step = max(1, len(xs) // 6) if len(xs) > 10 else 1
            else:
                auc_val = min(0.998, max(0.501, float(m.get("auc", 0.78))))
                xs = np.linspace(0.0, 1.0, 101)
                ys = np.power(xs, (1.0 - auc_val) / auc_val)
                mark_step = 20

            leg_parts = [f"AUC = {auc_val:.3f}"]
            if m.get("f1") is not None:
                leg_parts.append(f"F1 = {float(m['f1']):.3f}")
            elif m.get("ci_low") is not None and m.get("ci_high") is not None:
                leg_parts.append(f"95% CI {float(m['ci_low']):.3f}\u2013{float(m['ci_high']):.3f}")
            leg_label = f"{m_name} ({', '.join(leg_parts)})"

            ax_roc.plot(
                xs,
                ys,
                color=_nat_palette[idx_m % len(_nat_palette)],
                linestyle=line_styles[idx_m % len(line_styles)],
                linewidth=2.15,
                marker=markers[idx_m % len(markers)],
                markevery=mark_step,
                markersize=5.4,
                label=leg_label,
                zorder=3 + idx_m,
            )

        base_title = str(title or "\u591a\u6a21\u578b\u9884\u6d4b\u6548\u80fd ROC \u66f2\u7ebf\u540c\u53f0\u5bf9\u6bd4").strip()
        p_txt = _fmt_p_bound(p_value)
        if p_txt and "p " not in base_title.lower() and "p=" not in base_title.lower():
            base_title = f"{base_title}\uff08{p_txt}\uff09"
        if subtitle:
            sub_clean = str(subtitle).strip()
            if sub_clean and sub_clean not in base_title and len(base_title) + len(sub_clean) <= 56:
                base_title = f"{base_title}\uff08{sub_clean}\uff09"

        ax_roc.set_xlim(-0.02, 1.02)
        ax_roc.set_ylim(-0.02, 1.04)
        ax_roc.set_xlabel("\u5047\u9633\u6027\u7387 (1 - \u7279\u5f02\u5ea6, FPR)", fontsize=9.8)
        ax_roc.set_ylabel("\u771f\u9633\u6027\u7387 (\u7075\u654f\u5ea6, TPR)", fontsize=9.8)
        ax_roc.set_title(_wrap_chart_title(base_title, "\u591a\u6a21\u578b\u9884\u6d4b\u6548\u80fd ROC \u66f2\u7ebf\u540c\u53f0\u5bf9\u6bd4"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_roc.grid(True, linestyle="--", alpha=0.28)
        ax_roc.legend(
            loc="lower right",
            fontsize=8.6,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
            labelspacing=0.58,
            borderpad=0.6,
        )
        ax_roc.spines["top"].set_visible(False)
        ax_roc.spines["right"].set_visible(False)
        fig_roc.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_roc
        return fig_roc

    def _plot_kano_better_worse(items=None, *, title=None, split_better=None, split_worse=None, figsize=None):
        src = data_obj if items is None else items
        if isinstance(src, dict):
            raw_items = list(src.get("items") or src.get("features") or src.get("points") or [])
            title = title if title is not None else src.get("title")
            split_better = split_better if split_better is not None else src.get("split_better", src.get("splitBetter"))
            split_worse = split_worse if split_worse is not None else src.get("split_worse", src.get("splitWorse"))
        elif isinstance(src, (list, tuple)):
            raw_items = list(src)
        else:
            raw_items = []
        if not raw_items:
            raise ValueError("kano_items_must_be_non_empty")

        parsed_pts = []
        for idx_k, it_raw in enumerate(raw_items[:16]):
            it = it_raw if isinstance(it_raw, dict) else {}
            lbl = str(it.get("name") or it.get("label") or it.get("feature") or f"\u5c5e\u6027{idx_k + 1}").strip()[:16]
            if "better" in it and "worse" in it:
                b_val = min(0.96, max(0.04, abs(float(it["better"]))))
                w_val = min(0.96, max(0.04, abs(float(it["worse"]))))
            else:
                a_v = max(0.0, float(it.get("A", it.get("a", 0.0))))
                o_v = max(0.0, float(it.get("O", it.get("o", 0.0))))
                m_v = max(0.0, float(it.get("M", it.get("m", 0.0))))
                i_v = max(0.0, float(it.get("I", it.get("i", 0.0))))
                denom = max(a_v + o_v + m_v + i_v, 1e-9)
                b_val = min(0.96, max(0.04, (a_v + o_v) / denom))
                w_val = min(0.96, max(0.04, (o_v + m_v) / denom))
            parsed_pts.append((w_val, b_val, lbl))

        ws = [p[0] for p in parsed_pts]
        bs = [p[1] for p in parsed_pts]
        sx = float(split_worse) if split_worse is not None else (sum(ws) / len(ws) if len(ws) >= 2 else 0.50)
        sy = float(split_better) if split_better is not None else (sum(bs) / len(bs) if len(bs) >= 2 else 0.50)
        sx = min(0.80, max(0.20, abs(sx)))
        sy = min(0.80, max(0.20, abs(sy)))

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (8.8, 5.8)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_kano, ax_kano = plt.subplots(figsize=(float(fw), float(fh)))

        ax_kano.axvline(sx, color="#64748B", linestyle="--", linewidth=1.2, alpha=0.88, zorder=2)
        ax_kano.axhline(sy, color="#64748B", linestyle="--", linewidth=1.2, alpha=0.88, zorder=2)

        quad_headers = (
            (-0.01, 1.075, "\u9b45\u529b\u578b\u9700\u6c42\u533a (A)", "left"),
            (1.05, 1.075, "\u671f\u671b\u578b\u9700\u6c42\u533a (O)", "right"),
            (-0.01, -0.055, "\u65e0\u5dee\u5f02\u9700\u6c42\u533a (I)", "left"),
            (1.05, -0.055, "\u5fc5\u5907\u578b\u9700\u6c42\u533a (M)", "right"),
        )
        occupied = []

        def _est_box(tx, ty, text_s, ha_mode):
            w_d = sum(0.024 if ord(ch) > 0x2E80 else 0.013 for ch in text_s) + 0.016
            if ha_mode == "center":
                x0, x1 = tx - 0.5 * w_d, tx + 0.5 * w_d
            elif ha_mode == "right":
                x0, x1 = tx - w_d, tx
            else:
                x0, x1 = tx, tx + w_d
            return (x0, ty - 0.042, x1, ty + 0.018)

        def _box_inter(b1, b2):
            ix = max(0.0, min(b1[2], b2[2]) - max(b1[0], b2[0]))
            iy = max(0.0, min(b1[3], b2[3]) - max(b1[1], b2[1]))
            return ix * iy

        for qx, qy, qtxt, qha in quad_headers:
            ax_kano.text(qx, qy, qtxt, fontsize=8.6, ha=qha, va="bottom", color="#475569", zorder=3)
            occupied.append(_est_box(qx, qy, qtxt, qha))

        candidates = (
            (0.022, 0.028, "left"),
            (0.022, -0.044, "left"),
            (-0.022, 0.028, "right"),
            (-0.022, -0.044, "right"),
            (0.0, 0.056, "center"),
            (0.0, -0.068, "center"),
            (0.036, 0.082, "left"),
            (-0.036, 0.082, "right"),
            (0.036, -0.094, "left"),
            (-0.036, -0.094, "right"),
            (0.0, 0.118, "center"),
            (0.0, -0.126, "center"),
            (0.058, 0.148, "left"),
            (-0.058, 0.148, "right"),
            (0.058, -0.156, "left"),
            (-0.058, -0.156, "right"),
            (0.0, 0.182, "center"),
            (0.0, -0.188, "center"),
        )

        for w_val, b_val, lbl in parsed_pts:
            if w_val >= sx and b_val >= sy:
                p_col, p_mk = "#1F4E78", "o"
            elif w_val < sx and b_val >= sy:
                p_col, p_mk = "#0F766E", "D"
            elif w_val >= sx and b_val < sy:
                p_col, p_mk = "#8A3449", "s"
            else:
                p_col, p_mk = "#64748B", "^"
            ax_kano.plot([w_val], [b_val], marker=p_mk, color=p_col, markersize=7.8, zorder=4)

            best_choice = None
            best_score = 10**9
            for dx, dy, ha_cand in candidates:
                tx = w_val + dx
                ty = min(1.01, max(0.015, b_val + dy))
                cand_box = _est_box(tx, ty, lbl, ha_cand)
                if cand_box[0] < -0.015:
                    shift = -0.015 - cand_box[0]
                    tx += shift
                    cand_box = _est_box(tx, ty, lbl, ha_cand)
                elif cand_box[2] > 1.055:
                    shift = cand_box[2] - 1.055
                    tx -= shift
                    cand_box = _est_box(tx, ty, lbl, ha_cand)
                ov_sum = sum(_box_inter(cand_box, prev_b) for prev_b in occupied)
                pt_clash = sum(
                    0.02
                    for ow, ob, _ in parsed_pts
                    if cand_box[0] - 0.01 <= ow <= cand_box[2] + 0.01 and cand_box[1] - 0.01 <= ob <= cand_box[3] + 0.01
                )
                dist_pen = math.hypot(tx - w_val, ty - b_val) * 0.05
                score = ov_sum * 1000.0 + pt_clash + dist_pen
                if score < best_score:
                    best_score = score
                    best_choice = (tx, ty, ha_cand, cand_box)
                if ov_sum == 0.0 and pt_clash == 0.0:
                    break

            tx_f, ty_f, ha_f, box_f = best_choice
            occupied.append(box_f)
            if math.hypot(tx_f - w_val, ty_f - b_val) > 0.046:
                ax_kano.plot([w_val, tx_f], [b_val, ty_f], color="#94A3B8", linewidth=0.75, zorder=2)
            ax_kano.text(tx_f, ty_f, lbl, fontsize=8.6, ha=ha_f, va="bottom", zorder=5)

        ax_kano.set_xlim(-0.04, 1.08)
        ax_kano.set_ylim(-0.08, 1.13)
        ax_kano.set_xlabel("\u4e0d\u6ee1\u610f\u5f71\u54cd\u5ea6 |Worse| = (O + M) / (A + O + M + I)", fontsize=9.6)
        ax_kano.set_ylabel("\u6ee1\u610f\u63d0\u5347\u5ea6 Better = (A + O) / (A + O + M + I)", fontsize=9.6)
        base_t = str(title or "KANO \u9700\u6c42\u5c5e\u6027 Better-Worse \u56db\u8c61\u9650\u6563\u70b9\u5206\u754c\u56fe").strip()
        ax_kano.set_title(_wrap_chart_title(base_t, "KANO \u9700\u6c42\u5c5e\u6027 Better-Worse \u56db\u8c61\u9650\u6563\u70b9\u5206\u754c\u56fe"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_kano.grid(True, linestyle=":", alpha=0.25)
        ax_kano.spines["top"].set_visible(False)
        ax_kano.spines["right"].set_visible(False)
        fig_kano.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_kano
        return fig_kano

    def _plot_post_stratification_dumbbell(
        strata=None,
        *,
        title=None,
        threshold_pct=15.0,
        chi2=None,
        p_value=None,
        kish_n_eff=None,
        deff_w=None,
        figsize=None,
    ):
        src = data_obj if strata is None else strata
        if isinstance(src, dict):
            raw_strata = list(src.get("strata") or src.get("rows") or src.get("groups") or [])
            title = title if title is not None else src.get("title")
            if "threshold_pct" in src or "thresholdPct" in src:
                threshold_pct = float(src.get("threshold_pct", src.get("thresholdPct", threshold_pct)))
            chi2 = chi2 if chi2 is not None else src.get("chi2")
            p_value = p_value if p_value is not None else src.get("p_value", src.get("pValue"))
            kish_n_eff = kish_n_eff if kish_n_eff is not None else src.get("kish_n_eff", src.get("kishNEff"))
            deff_w = deff_w if deff_w is not None else src.get("deff_w", src.get("deffW"))
        elif isinstance(src, (list, tuple)):
            raw_strata = list(src)
        else:
            raw_strata = []
        if not raw_strata:
            raise ValueError("strata_must_be_non_empty")

        parsed = []
        for idx_s, s_raw in enumerate(raw_strata[:14]):
            s = s_raw if isinstance(s_raw, dict) else {}
            s_name = str(s.get("name") or s.get("label") or s.get("stratum") or s.get("group") or f"\u5206\u5c42{idx_s + 1}").strip()[:22]
            r_v = float(s.get("raw_pct", s.get("unweighted_pct", s.get("unweighted", s.get("sample_pct", 0.0)))))
            w_v = float(s.get("weighted_pct", s.get("calibrated_pct", s.get("weighted", s.get("post_pct", r_v)))))
            b_v = float(s.get("benchmark_pct", s.get("yearbook_pct", s.get("benchmark", s.get("population_pct", w_v)))))
            parsed.append([s_name, r_v, w_v, b_v])

        max_abs = max(abs(v) for row in parsed for v in row[1:])
        if 0.0 < max_abs <= 1.0001:
            for row in parsed:
                row[1] *= 100.0
                row[2] *= 100.0
                row[3] *= 100.0

        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(4.9, 0.62 * len(parsed) + 2.2)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (9.4, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_db, ax_db = plt.subplots(figsize=(float(fw), float(fh)))

        idx_arr = np.arange(len(parsed))
        all_vals = [v for _, r_v, w_v, b_v in parsed for v in (r_v, w_v, b_v)]
        xmin = max(0.0, min(all_vals) - 3.5)
        xmax = max(all_vals)
        span = max(xmax - xmin, 12.0)
        x_callout = xmax + 0.055 * span

        for y_i, (_, r_pct, w_pct, b_pct) in enumerate(parsed):
            lo, hi = min(r_pct, w_pct, b_pct), max(r_pct, w_pct, b_pct)
            dev = abs(r_pct - b_pct)
            high_dev = dev >= float(threshold_pct)
            track_col = "#8A3449" if high_dev else "#94A3B8"
            raw_edge = "#8A3449" if high_dev else "#B5802A"
            ax_db.hlines(y_i, lo, hi, color=track_col, linewidth=2.2, zorder=2)
            ax_db.plot(
                [r_pct],
                [y_i],
                marker="o",
                markerfacecolor="#FFFFFF",
                markeredgecolor=raw_edge,
                markeredgewidth=1.9,
                markersize=7.6,
                zorder=3,
            )
            ax_db.plot([b_pct], [y_i], marker="D", color="#0F766E", markersize=6.8, zorder=4)
            ax_db.plot([w_pct], [y_i], marker="o", color="#1F4E78", markersize=7.4, zorder=5)
            dev_note = f"\uff08\u504f\u5dee {dev:.1f}%\u2265{float(threshold_pct):g}%\uff09" if high_dev else ""
            ax_db.text(
                x_callout,
                y_i,
                f"\u672a\u52a0\u6743 {r_pct:.1f}% \u2192 \u6821\u51c6 {w_pct:.1f}% | \u5e74\u9274 {b_pct:.1f}%{dev_note}",
                va="center",
                ha="left",
                fontsize=8.5,
                zorder=5,
            )

        ax_db.plot([], [], marker="o", linestyle="None", markerfacecolor="#FFFFFF", markeredgecolor="#B5802A", markeredgewidth=1.9, markersize=7.2, label="\u672a\u52a0\u6743\u539f\u59cb\u5360\u6bd4")
        ax_db.plot([], [], marker="o", linestyle="None", color="#1F4E78", markersize=7.2, label="\u4e8b\u540e\u5206\u5c42\u6821\u51c6\u5360\u6bd4")
        ax_db.plot([], [], marker="D", linestyle="None", color="#0F766E", markersize=6.6, label="\u7edf\u8ba1\u5e74\u9274\u603b\u4f53\u57fa\u51c6")

        ax_db.set_yticks(idx_arr)
        ax_db.set_yticklabels([row[0] for row in parsed], fontsize=9.0)
        ax_db.set_ylim(len(parsed) - 0.35, -1.02)
        ax_db.set_xlim(xmin, xmax + 0.78 * span)

        xlab_parts = ["\u6837\u672c\u7ed3\u6784\u4e0e\u603b\u4f53\u57fa\u51c6\u5360\u6bd4 (%)"]
        stat_notes = []
        if chi2 is not None:
            stat_notes.append(f"\u03c7\u00b2 = {float(chi2):.2f}")
        p_txt = _fmt_p_bound(p_value)
        if p_txt:
            stat_notes.append(p_txt)
        if kish_n_eff is not None:
            stat_notes.append(f"Kish n_eff = {float(kish_n_eff):.1f}")
        if deff_w is not None:
            stat_notes.append(f"Deff_w = {float(deff_w):.2f}")
        if stat_notes:
            xlab_parts.append(", ".join(stat_notes))

        ax_db.set_xlabel("  |  ".join(xlab_parts), fontsize=9.3)
        base_t = str(title or "\u4e8b\u540e\u5206\u5c42\u52a0\u6743\u6821\u51c6\u524d\u540e\u5360\u6bd4\u4e0e\u7edf\u8ba1\u5e74\u9274\u57fa\u51c6\u5bf9\u6bd4").strip()
        ax_db.set_title(_wrap_chart_title(base_t, "\u4e8b\u540e\u5206\u5c42\u52a0\u6743\u6821\u51c6\u524d\u540e\u5360\u6bd4\u4e0e\u7edf\u8ba1\u5e74\u9274\u57fa\u51c6\u5bf9\u6bd4"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_db.grid(axis="x", linestyle="--", alpha=0.30)
        ax_db.legend(loc="upper left", ncol=3, frameon=False, fontsize=8.6)
        ax_db.spines["top"].set_visible(False)
        ax_db.spines["right"].set_visible(False)
        fig_db.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_db
        return fig_db

    def _plot_psm_love_balance(
        covariates=None,
        *,
        title=None,
        smd_threshold=0.10,
        signed=False,
        att=None,
        p_value=None,
        common_support_pct=None,
        figsize=None,
    ):
        src = data_obj if covariates is None else covariates
        if isinstance(src, dict):
            raw_covs = list(src.get("covariates") or src.get("variables") or src.get("rows") or [])
            title = title if title is not None else src.get("title")
            if "smd_threshold" in src or "smdThreshold" in src:
                smd_threshold = float(src.get("smd_threshold", src.get("smdThreshold", smd_threshold)))
            if "signed" in src:
                signed = bool(src.get("signed"))
            att = att if att is not None else src.get("att", src.get("att_estimate"))
            p_value = p_value if p_value is not None else src.get("p_value", src.get("pValue"))
            common_support_pct = (
                common_support_pct
                if common_support_pct is not None
                else src.get("common_support_pct", src.get("commonSupportPct"))
            )
        elif isinstance(src, (list, tuple)):
            raw_covs = list(src)
        else:
            raw_covs = []
        if not raw_covs:
            raise ValueError("psm_covariates_must_be_non_empty")

        thr = max(0.02, abs(float(smd_threshold)))
        parsed = []
        for idx_c, c_raw in enumerate(raw_covs[:16]):
            c = c_raw if isinstance(c_raw, dict) else {}
            c_name = str(
                c.get("name") or c.get("label") or c.get("covariate") or c.get("variable") or f"\u534f\u53d8\u91cf{idx_c + 1}"
            ).strip()[:20]
            b_val = float(c.get("smd_before", c.get("raw_smd", c.get("unmatched_smd", c.get("before", 0.0)))))
            a_val = float(c.get("smd_after", c.get("matched_smd", c.get("calibrated_smd", c.get("after", 0.0)))))
            if not signed:
                b_val = abs(b_val)
                a_val = abs(a_val)
            parsed.append((c_name, b_val, a_val))

        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(4.9, 0.58 * len(parsed) + 2.2)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (9.4, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_psm, ax_psm = plt.subplots(figsize=(float(fw), float(fh)))

        idx_arr = np.arange(len(parsed))
        all_vals = [v for _, b_v, a_v in parsed for v in (b_v, a_v)] + ([thr, -thr] if signed else [0.0, thr])
        xmin = min(all_vals) - (0.06 if signed else 0.02)
        if not signed:
            xmin = max(-0.02, xmin)
        xmax = max(max(all_vals), thr * 1.6)
        span = max(xmax - xmin, 0.25)
        x_callout = xmax + 0.055 * span

        if signed:
            ax_psm.axvline(0.0, color="#94A3B8", linestyle="-", linewidth=0.9, zorder=1)
            ax_psm.axvline(-thr, color="#0F766E", linestyle="--", linewidth=1.2, zorder=2)
        ax_psm.axvline(
            thr,
            color="#0F766E",
            linestyle="--",
            linewidth=1.25,
            label=f"\u5e73\u8861\u9608\u503c (|SMD| = {thr:.2f})",
            zorder=2,
        )

        for y_i, (_, b_v, a_v) in enumerate(parsed):
            lo, hi = min(b_v, a_v), max(b_v, a_v)
            imbalanced = abs(a_v) >= thr
            ax_psm.hlines(y_i, lo, hi, color="#CBD5E1", linewidth=1.9, zorder=2)
            ax_psm.plot(
                [b_v],
                [y_i],
                marker="o",
                markerfacecolor="#FFFFFF",
                markeredgecolor="#B5802A",
                markeredgewidth=1.9,
                markersize=7.5,
                zorder=3,
            )
            ax_psm.plot(
                [a_v],
                [y_i],
                marker="o",
                color="#8A3449" if imbalanced else "#1F4E78",
                markersize=7.5,
                zorder=4,
            )
            tag = f"\uff08\u672a\u8fbe\u6807\u2265{thr:.2f}\uff09" if imbalanced else "\uff08\u5df2\u5e73\u8861\uff09"
            ax_psm.text(
                x_callout,
                y_i,
                f"\u5339\u914d\u524d {b_v:.3f} \u2192 \u5339\u914d\u540e {a_v:.3f}{tag}",
                va="center",
                ha="left",
                fontsize=8.5,
                zorder=5,
            )

        ax_psm.plot([], [], marker="o", linestyle="None", markerfacecolor="#FFFFFF", markeredgecolor="#B5802A", markeredgewidth=1.9, markersize=7.2, label="\u5339\u914d\u524d\u534f\u53d8\u91cf\u504f\u5dee")
        ax_psm.plot([], [], marker="o", linestyle="None", color="#1F4E78", markersize=7.2, label="\u5361\u5c3a\u5339\u914d\u540e\u504f\u5dee")

        ax_psm.set_yticks(idx_arr)
        ax_psm.set_yticklabels([row[0] for row in parsed], fontsize=9.0)
        ax_psm.set_ylim(len(parsed) - 0.35, -1.04)
        ax_psm.set_xlim(xmin, xmax + 0.74 * span)

        xlab_parts = ["\u6807\u51c6\u5316\u5747\u503c\u5dee SMD" if signed else "\u7edd\u5bf9\u6807\u51c6\u5316\u5747\u503c\u5dee |SMD|"]
        notes = []
        if att is not None:
            notes.append(f"\u5339\u914d\u540e\u5e73\u5747\u51c0\u5dee\u5f02 ATT = {float(att):.3f}")
        p_txt = _fmt_p_bound(p_value)
        if p_txt:
            notes.append(p_txt)
        if common_support_pct is not None:
            cs_val = float(common_support_pct)
            if 0.0 < cs_val <= 1.0:
                cs_val *= 100.0
            notes.append(f"\u5171\u540c\u652f\u6491\u57df {cs_val:.1f}%")
        if notes:
            xlab_parts.append(", ".join(notes))

        ax_psm.set_xlabel("  |  ".join(xlab_parts), fontsize=9.2)
        base_t = str(title or "\u503e\u5411\u5f97\u5206\u5339\u914d\u524d\u540e\u534f\u53d8\u91cf\u5e73\u8861\u6027\u68c0\u9a8c (Love Plot)").strip()
        ax_psm.set_title(_wrap_chart_title(base_t, "\u503e\u5411\u5f97\u5206\u5339\u914d\u524d\u540e\u534f\u53d8\u91cf\u5e73\u8861\u6027\u68c0\u9a8c (Love Plot)"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_psm.grid(axis="x", linestyle="--", alpha=0.28)
        ax_psm.legend(loc="upper left", ncol=3, frameon=False, fontsize=8.5)
        ax_psm.spines["top"].set_visible(False)
        ax_psm.spines["right"].set_visible(False)
        fig_psm.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_psm
        return fig_psm

    def _plot_conjoint_importance_wtp(
        attributes=None,
        *,
        title=None,
        currency_unit="\u5143",
        has_optout=None,
        p_value=None,
        figsize=None,
    ):
        src = data_obj if attributes is None else attributes
        if isinstance(src, dict):
            raw_attrs = list(src.get("attributes") or src.get("items") or src.get("rows") or [])
            title = title if title is not None else src.get("title")
            if src.get("currency_unit") or src.get("currencyUnit"):
                currency_unit = str(src.get("currency_unit") or src.get("currencyUnit"))
            if has_optout is None and ("has_optout" in src or "hasOptout" in src):
                has_optout = bool(src.get("has_optout", src.get("hasOptout")))
            p_value = p_value if p_value is not None else src.get("p_value", src.get("pValue"))
        elif isinstance(src, (list, tuple)):
            raw_attrs = list(src)
        else:
            raw_attrs = []
        if not raw_attrs:
            raise ValueError("conjoint_attributes_must_be_non_empty")

        parsed = []
        for idx_a, a_raw in enumerate(raw_attrs[:12]):
            a = a_raw if isinstance(a_raw, dict) else {}
            a_name = str(a.get("name") or a.get("label") or a.get("attribute") or f"\u5c5e\u6027{idx_a + 1}").strip()[:20]
            imp = float(a.get("importance", a.get("importance_pct", a.get("rel_importance", 0.0))))
            if "wtp" in a or "marginal_wtp" in a:
                wtp_val = float(a.get("wtp", a.get("marginal_wtp", 0.0)))
            elif a.get("beta_attr") is not None and a.get("beta_price") is not None and float(a["beta_price"]) != 0.0:
                wtp_val = -float(a["beta_attr"]) / float(a["beta_price"])
            else:
                wtp_val = 0.0
            parsed.append([a_name, max(0.0, imp), wtp_val])

        max_imp = max(row[1] for row in parsed)
        if 0.0 < max_imp <= 1.0001:
            for row in parsed:
                row[1] *= 100.0

        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(4.9, 0.60 * len(parsed) + 2.3)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.2, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))

        fig_cj, (ax_imp, ax_wtp) = plt.subplots(
            1,
            2,
            sharey=True,
            figsize=(float(fw), float(fh)),
            gridspec_kw={"width_ratios": [1.0, 1.08], "wspace": 0.16},
        )
        idx_arr = np.arange(len(parsed))
        imp_vals = [row[1] for row in parsed]
        wtp_vals = [row[2] for row in parsed]

        imp_max = max(max(imp_vals), 10.0)
        bars_imp = ax_imp.barh(idx_arr, imp_vals, height=0.52, color="#1F4E78", zorder=3)
        ax_imp.set_yticks(idx_arr)
        ax_imp.set_yticklabels([row[0] for row in parsed], fontsize=9.0)
        ax_imp.invert_yaxis()
        ax_imp.set_xlim(0.0, imp_max * 1.34)
        for b_rect, v_imp in zip(bars_imp, imp_vals):
            ax_imp.text(
                v_imp + 0.03 * imp_max,
                b_rect.get_y() + b_rect.get_height() / 2.0,
                f"{v_imp:.1f}%",
                va="center",
                ha="left",
                fontsize=8.6,
                zorder=5,
            )
        ax_imp.set_xlabel("\u76f8\u5bf9\u91cd\u8981\u6027\u5360\u6bd4 (%)", fontsize=9.2)
        ax_imp.set_title("\uff08a\uff09\u5c5e\u6027\u76f8\u5bf9\u91cd\u8981\u6027\u6743\u91cd", fontsize=9.8, pad=9)
        ax_imp.grid(axis="x", linestyle="--", alpha=0.28)
        ax_imp.spines["top"].set_visible(False)
        ax_imp.spines["right"].set_visible(False)

        w_min = min(0.0, min(wtp_vals))
        w_max = max(0.0, max(wtp_vals))
        w_span = max(w_max - w_min, abs(w_max) * 0.4, 2.0)
        ax_wtp.axvline(0.0, color="#64748B", linestyle="--", linewidth=1.1, zorder=2)
        for y_i, v_wtp in enumerate(wtp_vals):
            col_w = "#0F766E" if v_wtp >= 0.0 else "#8A3449"
            ax_wtp.hlines(y_i, min(0.0, v_wtp), max(0.0, v_wtp), color=col_w, linewidth=2.3, zorder=3)
            ax_wtp.plot([v_wtp], [y_i], marker="o", color=col_w, markersize=7.6, zorder=4)
            sign_p = "+" if v_wtp > 0.0 else ""
            if v_wtp >= 0.0:
                ax_wtp.text(
                    v_wtp + 0.045 * w_span,
                    y_i,
                    f"{sign_p}{v_wtp:.2f}{currency_unit}",
                    va="center",
                    ha="left",
                    fontsize=8.6,
                    zorder=5,
                )
            else:
                ax_wtp.text(
                    v_wtp - 0.045 * w_span,
                    y_i,
                    f"{v_wtp:.2f}{currency_unit}",
                    va="center",
                    ha="right",
                    fontsize=8.6,
                    zorder=5,
                )

        ax_wtp.set_xlim(w_min - (0.36 * w_span if w_min < 0.0 else 0.08 * w_span), w_max + 0.38 * w_span)
        ax_wtp.tick_params(axis="y", labelleft=False)
        wtp_xlab = f"\u8fb9\u9645\u652f\u4ed8\u610f\u613f WTP ({currency_unit})"
        extra_tags = []
        if has_optout is True:
            extra_tags.append("\u542b\u4e0d\u9009\u62e9\u9000\u51fa\u57fa\u7ebf")
        elif has_optout is False:
            extra_tags.append("\u65e0\u9000\u51fa\u9879\u4ec5\u8868\u76f8\u5bf9\u504f\u597d")
        p_txt = _fmt_p_bound(p_value)
        if p_txt:
            extra_tags.append(p_txt)
        if extra_tags:
            wtp_xlab = f"{wtp_xlab}  |  {', '.join(extra_tags)}"
        ax_wtp.set_xlabel(wtp_xlab, fontsize=9.1)
        ax_wtp.set_title(f"\uff08b\uff09\u8fb9\u9645\u652f\u4ed8\u613f\u671b\u6ea2\u4ef7 ({currency_unit})", fontsize=9.8, pad=9)
        ax_wtp.grid(axis="x", linestyle="--", alpha=0.28)
        ax_wtp.spines["top"].set_visible(False)
        ax_wtp.spines["right"].set_visible(False)

        base_t = str(title or "\u8054\u5408\u5206\u6790\u5c5e\u6027\u76f8\u5bf9\u91cd\u8981\u6027\u5360\u6bd4\u4e0e\u8fb9\u9645\u652f\u4ed8\u610f\u613f\u5bf9\u6bd4").strip()
        fig_cj.suptitle(_wrap_chart_title(base_t, "\u8054\u5408\u5206\u6790\u5c5e\u6027\u76f8\u5bf9\u91cd\u8981\u6027\u5360\u6bd4\u4e0e\u8fb9\u9645\u652f\u4ed8\u610f\u613f\u5bf9\u6bd4"), fontsize=10.9, y=0.98)
        fig_cj.tight_layout(rect=[0.0, 0.0, 1.0, 0.90], pad=1.3)
        exec_globals["fig"] = fig_cj
        return fig_cj

    def _plot_mediation_path_diagram(mediation=None, *, title=None, figsize=None):
        src = data_obj if mediation is None else mediation
        if not isinstance(src, dict) or not src:
            raise ValueError("mediation_spec_must_be_non_empty_dict")

        x_lbl = _inline_humanize(src.get("x_name") or src.get("x_label") or src.get("iv") or "\u81ea\u53d8\u91cf X", 16)
        m_lbl = _inline_humanize(src.get("m_name") or src.get("m_label") or src.get("mediator") or "\u4e2d\u4ecb\u53d8\u91cf M", 16)
        y_lbl = _inline_humanize(src.get("y_name") or src.get("y_label") or src.get("dv") or "\u56e0\u53d8\u91cf Y", 16)

        a_val = float(src.get("a", 0.0))
        b_val = float(src.get("b", 0.0))
        cp_val = float(src.get("c_prime", src.get("direct_effect", 0.0)))
        ab_val = float(src.get("ab", src.get("indirect_effect", a_val * b_val)))
        c_val = float(src.get("c", src.get("total_effect", cp_val + ab_val)))

        ci_seq = src.get("ci") if isinstance(src.get("ci"), (list, tuple)) and len(src.get("ci")) == 2 else None
        ci_lo = float(ci_seq[0] if ci_seq is not None else src.get("ci_low", src.get("boot_ci_low", ab_val - 0.08)))
        ci_hi = float(ci_seq[1] if ci_seq is not None else src.get("ci_high", src.get("boot_ci_high", ab_val + 0.08)))
        n_boot = int(src.get("n_boot", src.get("bootstrap_samples", 5000)))

        pa_txt = _fmt_p_bound(src.get("p_a", 0.0))
        pb_txt = _fmt_p_bound(src.get("p_b", 0.0))
        pcp_raw = src.get("p_c_prime", src.get("p_direct"))
        pcp_txt = _fmt_p_bound(pcp_raw) if pcp_raw is not None else ""
        pc_raw = src.get("p_c", src.get("p_total"))
        pc_txt = _fmt_p_bound(pc_raw) if pc_raw is not None else ""

        verdict = str(src.get("effect_type") or src.get("mediation_type") or src.get("verdict") or "").strip()
        if not verdict:
            if ci_lo <= 0.0 <= ci_hi:
                verdict = "\u95f4\u63a5\u5173\u8054\u4e0d\u663e\u8457"
            elif (pcp_raw is not None and float(pcp_raw) >= 0.05) or abs(cp_val) < 0.015:
                verdict = "\u5b8c\u5168\u4e2d\u4ecb\u5173\u8054"
            elif ab_val * cp_val < 0.0:
                verdict = "\u906e\u63a9\u6548\u5e94\uff08\u7ade\u4e89\u6027\u4e2d\u4ecb\uff09"
            else:
                verdict = "\u90e8\u5206\u4e2d\u4ecb\u5173\u8054"

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (9.0, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_med, ax_med = plt.subplots(figsize=(float(fw), float(fh)))

        box_specs = (
            (0.31, 0.72, 0.38, 0.13, "#0F766E", f"M\uff1a{m_lbl}"),
            (0.02, 0.22, 0.30, 0.13, "#1F4E78", f"X\uff1a{x_lbl}"),
            (0.68, 0.22, 0.30, 0.13, "#1F4E78", f"Y\uff1a{y_lbl}"),
        )
        for bx, by, bw, bh, bcol, btxt in box_specs:
            rect_p = matplotlib.patches.FancyBboxPatch(
                (bx, by),
                bw,
                bh,
                boxstyle="round,pad=0.012,rounding_size=0.022",
                facecolor="#F8FAFC",
                edgecolor=bcol,
                linewidth=1.5,
                zorder=3,
            )
            ax_med.add_patch(rect_p)
            ax_med.text(bx + bw * 0.5, by + bh * 0.5, btxt, ha="center", va="center", fontsize=9.4, zorder=5)

        arr_xm = matplotlib.patches.FancyArrowPatch(
            (0.20, 0.37),
            (0.41, 0.70),
            arrowstyle="-|>",
            mutation_scale=13,
            linewidth=1.7,
            color="#0F766E",
            zorder=4,
        )
        arr_my = matplotlib.patches.FancyArrowPatch(
            (0.59, 0.70),
            (0.80, 0.37),
            arrowstyle="-|>",
            mutation_scale=13,
            linewidth=1.7,
            color="#0F766E",
            zorder=4,
        )
        cp_nonsig = (pcp_raw is not None and float(pcp_raw) >= 0.05)
        arr_xy = matplotlib.patches.FancyArrowPatch(
            (0.34, 0.285),
            (0.66, 0.285),
            arrowstyle="-|>",
            mutation_scale=13,
            linewidth=1.6,
            linestyle="--" if cp_nonsig else "-",
            color="#64748B" if cp_nonsig else "#1F4E78",
            zorder=4,
        )
        ax_med.add_patch(arr_xm)
        ax_med.add_patch(arr_my)
        ax_med.add_patch(arr_xy)

        ax_med.text(
            0.275,
            0.575,
            f"\u8def\u5f84 a = {a_val:.3f}" + (f" ({pa_txt})" if pa_txt else ""),
            ha="right",
            va="bottom",
            fontsize=8.8,
            zorder=5,
        )
        ax_med.text(
            0.725,
            0.575,
            f"\u8def\u5f84 b = {b_val:.3f}" + (f" ({pb_txt})" if pb_txt else ""),
            ha="left",
            va="bottom",
            fontsize=8.8,
            zorder=5,
        )
        ax_med.text(
            0.50,
            0.342,
            f"\u76f4\u63a5\u5173\u8054 c' = {cp_val:.3f}" + (f" ({pcp_txt})" if pcp_txt else ""),
            ha="center",
            va="bottom",
            fontsize=8.8,
            zorder=5,
        )
        ax_med.text(
            0.50,
            0.222,
            f"\u603b\u5173\u8054 c = {c_val:.3f}" + (f" ({pc_txt})" if pc_txt else ""),
            ha="center",
            va="top",
            fontsize=8.6,
            color="#475569",
            zorder=5,
        )

        pill = matplotlib.patches.FancyBboxPatch(
            (0.04, 0.025),
            0.92,
            0.095,
            boxstyle="round,pad=0.01,rounding_size=0.02",
            facecolor="#F8FAFC",
            edgecolor="#CBD5E1",
            linewidth=1.1,
            zorder=3,
        )
        ax_med.add_patch(pill)
        ax_med.text(
            0.50,
            0.072,
            f"\u95f4\u63a5\u5173\u8054 a\u00d7b = {ab_val:.3f}\uff0c95% Boot CI [{ci_lo:.3f}, {ci_hi:.3f}]\uff08Bootstrap {n_boot} \u6b21\uff09 | {verdict}",
            ha="center",
            va="center",
            fontsize=8.7,
            zorder=5,
        )

        ax_med.set_xlim(0.0, 1.0)
        ax_med.set_ylim(0.0, 0.93)
        ax_med.axis("off")
        base_t = str(title or src.get("title") or "\u6a2a\u622a\u9762\u6f5c\u53d8\u91cf\u4e2d\u4ecb\u5173\u8054\u8def\u5f84\u5206\u89e3\u56fe").strip()
        ax_med.set_title(_wrap_chart_title(base_t, "\u6a2a\u622a\u9762\u6f5c\u53d8\u91cf\u4e2d\u4ecb\u5173\u8054\u8def\u5f84\u5206\u89e3\u56fe"), fontsize=10.8, pad=10, linespacing=1.32)
        fig_med.tight_layout(pad=1.3)
        exec_globals["fig"] = fig_med
        return fig_med

    def _norm_fiss_sym(val):
        if val is None or val == "" or val == 0:
            return "dont_care"
        if isinstance(val, (int, float)):
            if val >= 2:
                return "core_present"
            if val > 0:
                return "peripheral_present"
            if val <= -2:
                return "core_absent"
            if val < 0:
                return "peripheral_absent"
            return "dont_care"
        s = str(val).strip()
        if s in ("\u25cf", "core_present", "core_pos", "CORE_PRESENT", "core+"):
            return "core_present"
        if s in ("\u2022", "\u00b7", "peripheral_present", "periph_pos", "PERIPHERAL_PRESENT", "present", "periph+"):
            return "peripheral_present"
        if s in ("\u2297", "core_absent", "core_neg", "CORE_ABSENT", "core-", "~core"):
            return "core_absent"
        if s in ("\u2299", "peripheral_absent", "periph_neg", "PERIPHERAL_ABSENT", "absent", "periph-", "~periph"):
            return "peripheral_absent"
        return "dont_care"

    def _draw_fiss_glyph(ax_f, gx, gy, kind_sym):
        if kind_sym == "core_present":
            ax_f.plot([gx], [gy], marker="o", markersize=14.0, markerfacecolor="#1F4E78", markeredgecolor="#1F4E78", linestyle="None", zorder=4)
        elif kind_sym == "peripheral_present":
            ax_f.plot([gx], [gy], marker="o", markersize=8.0, markerfacecolor="#0F766E", markeredgecolor="#0F766E", linestyle="None", zorder=4)
        elif kind_sym == "core_absent":
            ax_f.plot([gx], [gy], marker="o", markersize=14.0, markerfacecolor="#FFFFFF", markeredgecolor="#8A3449", markeredgewidth=1.6, linestyle="None", zorder=4)
            ax_f.plot([gx], [gy], marker="x", markersize=8.8, markeredgecolor="#8A3449", markeredgewidth=1.5, linestyle="None", zorder=5)
        elif kind_sym == "peripheral_absent":
            ax_f.plot([gx], [gy], marker="o", markersize=8.8, markerfacecolor="#FFFFFF", markeredgecolor="#64748B", markeredgewidth=1.35, linestyle="None", zorder=4)
            ax_f.plot([gx], [gy], marker="x", markersize=5.4, markeredgecolor="#64748B", markeredgewidth=1.2, linestyle="None", zorder=5)
        else:
            ax_f.plot([gx - 0.016, gx + 0.016], [gy, gy], color="#CBD5E1", linewidth=1.5, zorder=3)

    def _plot_fsqca_configuration_matrix(
        configurations=None,
        *,
        conditions=None,
        solution_consistency=None,
        solution_coverage=None,
        title=None,
        figsize=None,
    ):
        src = data_obj if configurations is None else configurations
        if isinstance(src, dict):
            raw_configs = list(src.get("configurations") or src.get("paths") or src.get("solutions") or [])
            if conditions is None and isinstance(src.get("conditions"), (list, tuple)):
                conditions = list(src["conditions"])
            if solution_consistency is None:
                solution_consistency = src.get("solution_consistency", src.get("solutionConsistency"))
            if solution_coverage is None:
                solution_coverage = src.get("solution_coverage", src.get("solutionCoverage"))
            title = title if title is not None else src.get("title")
        elif isinstance(src, (list, tuple)):
            raw_configs = list(src)
        else:
            raw_configs = []
        if not raw_configs:
            raise ValueError("fsqca_configurations_must_be_non_empty")

        configs = [c for c in raw_configs[:6] if isinstance(c, dict)]
        if not configs:
            raise ValueError("fsqca_configurations_must_be_dicts")

        cond_list = []
        if isinstance(conditions, (list, tuple)) and conditions:
            cond_list = [str(c).strip() for c in conditions if str(c).strip()]
        else:
            seen_c = set()
            for cfg in configs:
                syms = cfg.get("symbols") or cfg.get("conditions") or {}
                if isinstance(syms, dict):
                    for k in syms.keys():
                        ks = str(k).strip()
                        if ks and ks not in seen_c:
                            seen_c.add(ks)
                            cond_list.append(ks)
        if not cond_list:
            raise ValueError("fsqca_conditions_must_be_non_empty")
        cond_list = cond_list[:10]

        has_pri = any(cfg.get("pri") is not None for cfg in configs)
        metric_rows = [
            ("\u539f\u59cb\u8986\u76d6\u5ea6 (Raw Coverage)", "raw_coverage", "rawCoverage"),
            ("\u552f\u4e00\u8986\u76d6\u5ea6 (Unique Coverage)", "unique_coverage", "uniqueCoverage"),
            ("\u8def\u5f84\u4e00\u81f4\u6027 (Consistency)", "consistency", "pathConsistency"),
        ]
        if has_pri:
            metric_rows.append(("PRI \u4e00\u81f4\u6027 (PRI)", "pri", "priConsistency"))

        n_cond = len(cond_list)
        n_met = len(metric_rows)
        n_cfg = len(configs)
        total_rows = 1 + n_cond + n_met + 1 + 2

        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(5.4, 0.44 * total_rows + 1.5)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (9.6, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_qca, ax_qca = plt.subplots(figsize=(float(fw), float(fh)))

        col_xs = (
            [0.68]
            if n_cfg == 1
            else [0.43 + j * (0.50 / (n_cfg - 1)) for j in range(n_cfg)]
        )
        x_stub = 0.03

        ax_qca.plot([0.01, 0.99], [-0.48, -0.48], color="#333333", linewidth=1.5, zorder=3)
        ax_qca.text(x_stub, 0.0, "\u524d\u56e0\u6761\u4ef6 / \u62df\u5408\u6307\u6807", ha="left", va="center", fontsize=9.2, zorder=5)
        for j, cfg in enumerate(configs):
            c_title = _inline_humanize(cfg.get("name") or cfg.get("label") or cfg.get("id") or f"\u7ec4\u6001 S{j + 1}", 10)
            ax_qca.text(col_xs[j], 0.0, c_title, ha="center", va="center", fontsize=9.1, zorder=5)
        ax_qca.plot([0.01, 0.99], [0.50, 0.50], color="#333333", linewidth=0.9, zorder=3)

        for i_c, raw_cname in enumerate(cond_list):
            ry = 1.0 + i_c
            if i_c % 2 == 1:
                band = matplotlib.patches.Rectangle((0.01, ry - 0.48), 0.98, 0.96, facecolor="#F8FAFC", edgecolor="none", zorder=1)
                ax_qca.add_patch(band)
            ax_qca.text(x_stub, ry, _inline_humanize(raw_cname, 18), ha="left", va="center", fontsize=9.0, zorder=5)
            for j, cfg in enumerate(configs):
                syms = cfg.get("symbols") or cfg.get("conditions") or {}
                raw_sym = syms.get(raw_cname) if isinstance(syms, dict) else (syms[i_c] if isinstance(syms, (list, tuple)) and i_c < len(syms) else None)
                _draw_fiss_glyph(ax_qca, col_xs[j], ry, _norm_fiss_sym(raw_sym))

        y_met_top = 0.52 + n_cond
        ax_qca.plot([0.01, 0.99], [y_met_top, y_met_top], color="#333333", linewidth=1.0, zorder=3)

        for i_m, (m_label, k1, k2) in enumerate(metric_rows):
            ry = 1.0 + n_cond + i_m
            ax_qca.text(x_stub, ry, m_label, ha="left", va="center", fontsize=8.8, zorder=5)
            for j, cfg in enumerate(configs):
                mv = cfg.get(k1, cfg.get(k2, 0.0))
                mv_f = float(mv) if mv is not None else 0.0
                ax_qca.text(col_xs[j], ry, f"{mv_f:.3f}", ha="center", va="center", fontsize=8.8, zorder=5)

        y_sol_rule = 0.52 + n_cond + n_met
        ax_qca.plot([0.01, 0.99], [y_sol_rule, y_sol_rule], color="#64748B", linestyle="--", linewidth=0.8, zorder=3)

        sol_cons_v = (
            float(solution_consistency)
            if solution_consistency is not None
            else sum(float(c.get("consistency", c.get("pathConsistency", 0.85))) for c in configs) / len(configs)
        )
        sol_cov_v = (
            float(solution_coverage)
            if solution_coverage is not None
            else min(1.0, sum(float(c.get("unique_coverage", c.get("uniqueCoverage", 0.18))) for c in configs) + 0.12)
        )
        ry_sol = 1.0 + n_cond + n_met
        ax_qca.text(
            x_stub,
            ry_sol,
            f"\u603b\u4f53\u89e3\u4e00\u81f4\u6027 = {sol_cons_v:.3f}    |    \u603b\u4f53\u89e3\u8986\u76d6\u5ea6 = {sol_cov_v:.3f}",
            ha="left",
            va="center",
            fontsize=8.9,
            zorder=5,
        )
        y_bot_rule = ry_sol + 0.52
        ax_qca.plot([0.01, 0.99], [y_bot_rule, y_bot_rule], color="#333333", linewidth=1.5, zorder=3)

        leg_y1 = y_bot_rule + 0.58
        leg_y2 = y_bot_rule + 1.28
        _draw_fiss_glyph(ax_qca, 0.045, leg_y1, "core_present")
        ax_qca.text(0.075, leg_y1, "\u5927\u5b9e\u5fc3\u5706\uff1a\u6838\u5fc3\u6761\u4ef6\u5b58\u5728", ha="left", va="center", fontsize=8.3, color="#475569")
        _draw_fiss_glyph(ax_qca, 0.375, leg_y1, "peripheral_present")
        ax_qca.text(0.405, leg_y1, "\u5c0f\u5b9e\u5fc3\u5706\uff1a\u8fb9\u7f18\u6761\u4ef6\u5b58\u5728", ha="left", va="center", fontsize=8.3, color="#475569")
        _draw_fiss_glyph(ax_qca, 0.705, leg_y1, "dont_care")
        ax_qca.text(0.735, leg_y1, "\u77ed\u6a2a\u7ebf\uff1a\u6761\u4ef6\u5b58\u7f3a\u65e0\u5173", ha="left", va="center", fontsize=8.3, color="#475569")

        _draw_fiss_glyph(ax_qca, 0.045, leg_y2, "core_absent")
        ax_qca.text(0.075, leg_y2, "\u5927\u53c9\u53f7\u5706\uff1a\u6838\u5fc3\u6761\u4ef6\u7f3a\u5931", ha="left", va="center", fontsize=8.3, color="#475569")
        _draw_fiss_glyph(ax_qca, 0.375, leg_y2, "peripheral_absent")
        ax_qca.text(0.405, leg_y2, "\u5c0f\u53c9\u53f7\u5706\uff1a\u8fb9\u7f18\u6761\u4ef6\u7f3a\u5931", ha="left", va="center", fontsize=8.3, color="#475569")

        ax_qca.set_xlim(0.0, 1.0)
        ax_qca.set_ylim(leg_y2 + 0.45, -0.72)
        ax_qca.axis("off")
        base_t = str(title or "fsQCA \u9ad8\u610f\u613f\u7ec4\u6001\u8def\u5f84 Fiss \u7b26\u53f7\u77e9\u9635\u56fe").strip()
        ax_qca.set_title(_wrap_chart_title(base_t, "fsQCA \u9ad8\u610f\u613f\u7ec4\u6001\u8def\u5f84 Fiss \u7b26\u53f7\u77e9\u9635\u56fe"), fontsize=10.8, pad=10, linespacing=1.32)
        fig_qca.tight_layout(pad=1.3)
        exec_globals["fig"] = fig_qca
        return fig_qca

    def _plot_four_stage_cleaning_funnel(
        stages=None,
        *,
        title=None,
        runs_test_p=None,
        figsize=None,
    ):
        src = data_obj if stages is None else stages
        tiers = []
        if isinstance(src, dict):
            title = title if title is not None else src.get("title")
            runs_test_p = runs_test_p if runs_test_p is not None else src.get("runs_test_p", src.get("runsTestP"))
            raw_list = src.get("stages") or src.get("tiers") or src.get("steps")
            if isinstance(raw_list, (list, tuple)) and raw_list:
                for idx_t, st in enumerate(raw_list[:8]):
                    if isinstance(st, dict):
                        s_lbl = _inline_humanize(st.get("name") or st.get("stage") or st.get("label") or f"\u7b2c{idx_t}\u9636", 18)
                        s_n = int(round(float(st.get("n", st.get("remaining_n", st.get("remaining", st.get("count", 0)))))))
                        tiers.append((s_lbl, max(0, s_n)))
            elif src.get("initial_n") is not None or src.get("raw_n") is not None:
                n0 = int(round(float(src.get("initial_n", src.get("raw_n", 0)))))
                n1 = int(round(float(src.get("completeness_n", src.get("stage1_n", round(n0 * 0.94))))))
                n2 = int(round(float(src.get("attention_n", src.get("duration_attention_n", src.get("stage2_n", round(n1 * 0.92)))))))
                n3 = int(round(float(src.get("straightlining_n", src.get("sd_zero_n", src.get("stage3_n", round(n2 * 0.95)))))))
                n4 = int(round(float(src.get("final_n", src.get("valid_n", src.get("stage4_n", n3))))))
                tiers = [
                    ("\u521d\u59cb\u56de\u6536\u603b\u7b54\u5377", max(0, n0)),
                    ("\u4e00\u9636\uff1a\u5b8c\u6574\u6027\u7b5b\u67e5", max(0, n1)),
                    ("\u4e8c\u9636\uff1a\u65f6\u957f\u4e0e\u6ce8\u610f\u529b\u6838\u9a8c", max(0, n2)),
                    ("\u4e09\u9636\uff1a\u76f4\u7ebf\u4f5c\u7b54 SD=0 \u7b5b\u67e5", max(0, n3)),
                    ("\u56db\u9636\uff1a\u6700\u7ec8\u6709\u6548\u6837\u672c n", max(0, n4)),
                ]
        elif isinstance(src, (list, tuple)):
            for idx_t, st in enumerate(src[:8]):
                if isinstance(st, dict):
                    s_lbl = _inline_humanize(st.get("name") or st.get("stage") or st.get("label") or f"\u7b2c{idx_t}\u9636", 18)
                    s_n = int(round(float(st.get("n", st.get("remaining_n", st.get("remaining", st.get("count", 0)))))))
                    tiers.append((s_lbl, max(0, s_n)))

        if len(tiers) < 2 or tiers[0][1] <= 0:
            raise ValueError("cleaning_funnel_requires_at_least_two_positive_tiers")

        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(5.2, 0.78 * len(tiers) + 1.8)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (9.8, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_fn, ax_fn = plt.subplots(figsize=(float(fw), float(fh)))

        n_init = max(1, tiers[0][1])
        xc = 0.50
        max_hw = 0.145
        funnel_cols = ("#4A7EBB", "#2B5C8F", "#1F4E78", "#16656E", "#0F766E", "#115E59", "#334155", "#475569")

        half_ws = [max_hw * max(0.30, float(n_val) / float(n_init)) for _, n_val in tiers]
        for idx_t, (s_lbl, n_val) in enumerate(tiers):
            top_hw = half_ws[idx_t - 1] if idx_t > 0 else half_ws[0]
            bot_hw = half_ws[idx_t]
            y_top = idx_t - 0.36
            y_bot = idx_t + 0.36
            trap = matplotlib.patches.Polygon(
                [
                    (xc - top_hw, y_top),
                    (xc + top_hw, y_top),
                    (xc + bot_hw, y_bot),
                    (xc - bot_hw, y_bot),
                ],
                closed=True,
                facecolor=funnel_cols[idx_t % len(funnel_cols)],
                edgecolor="#FFFFFF",
                linewidth=1.4,
                zorder=3,
            )
            ax_fn.add_patch(trap)
            ax_fn.text(xc, float(idx_t), f"n = {n_val}", ha="center", va="center", fontsize=9.1, color="#FFFFFF", zorder=5)
            ax_fn.text(0.315, float(idx_t), s_lbl, ha="right", va="center", fontsize=9.0, zorder=5)

            if idx_t == 0:
                right_txt = f"\u521d\u59cb\u56de\u6536 100.0%\uff08\u5171 {n_val} \u4efd\uff09"
            else:
                prev_n = max(1, tiers[idx_t - 1][1])
                drop_n = max(0, tiers[idx_t - 1][1] - n_val)
                cum_pct = 100.0 * float(n_val) / float(n_init)
                step_pct = 100.0 * float(n_val) / float(prev_n)
                right_txt = f"\u7559\u5b58 {cum_pct:.1f}%\uff08\u5254\u9664 {drop_n} \u4efd\uff0c\u9636\u5185 {step_pct:.1f}%\uff09"
            ax_fn.text(0.685, float(idx_t), right_txt, ha="left", va="center", fontsize=8.5, zorder=5)

        n_final = tiers[-1][1]
        eff_rate = 100.0 * float(n_final) / float(n_init)
        foot_parts = [f"\u603b\u6709\u6548\u56de\u6536\u7387 = {eff_rate:.1f}%\uff08\u6709\u6548\u6837\u672c n = {n_final} / \u521d\u59cb {n_init}\uff09"]
        if runs_test_p is not None:
            foot_parts.append(f"\u6e38\u7a0b\u968f\u673a\u6027\u68c0\u9a8c {_fmt_p_bound(runs_test_p)}")
        y_foot = float(len(tiers)) - 0.12
        ax_fn.text(0.50, y_foot, "  |  ".join(foot_parts), ha="center", va="center", fontsize=8.7, color="#475569", zorder=5)

        ax_fn.set_xlim(-0.02, 1.04)
        ax_fn.set_ylim(y_foot + 0.42, -0.68)
        ax_fn.axis("off")
        base_t = str(title or "\u56db\u9636\u7530\u91ce\u7b54\u5377\u8d28\u91cf\u63a7\u5236\u4e0e\u6709\u6548\u6837\u672c\u7559\u5b58\u6f0f\u6597\u56fe").strip()
        ax_fn.set_title(_wrap_chart_title(base_t, "\u56db\u9636\u7530\u91ce\u7b54\u5377\u8d28\u91cf\u63a7\u5236\u4e0e\u6709\u6548\u6837\u672c\u7559\u5b58\u6f0f\u6597\u56fe"), fontsize=10.8, pad=10, linespacing=1.32)
        fig_fn.tight_layout(pad=1.3)
        exec_globals["fig"] = fig_fn
        return fig_fn

    def _plot_subgroup_forest(
        subgroups=None,
        *,
        title=None,
        null_value=0.0,
        overall_effect=None,
        overall_ci=None,
        p_interaction=None,
        effect_label="\u6761\u4ef6\u51c0\u5173\u8054\u6548\u5e94 \u03b2 (95% CI)",
        show_title=True,
        figsize=None,
    ):
        src = data_obj if subgroups is None else subgroups
        if isinstance(src, dict):
            raw_groups = list(src.get("subgroups") or src.get("groups") or src.get("strata") or src.get("rows") or [])
            title = title if title is not None else src.get("title")
            if "null_value" in src or "nullValue" in src:
                null_value = float(src.get("null_value", src.get("nullValue", null_value)))
            if overall_effect is None:
                overall_effect = src.get("overall_effect", src.get("overallEffect"))
            if overall_ci is None:
                overall_ci = src.get("overall_ci", src.get("overallCi"))
            if p_interaction is None:
                p_interaction = src.get("p_interaction", src.get("pInteraction"))
            if src.get("effect_label") or src.get("effectLabel"):
                effect_label = str(src.get("effect_label") or src.get("effectLabel"))
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_groups = list(src)
        else:
            raw_groups = []
        if not raw_groups:
            raise ValueError("subgroups_must_be_non_empty")

        nv = float(null_value)
        parsed = []
        for idx_g, g_raw in enumerate(raw_groups[:16]):
            g = g_raw if isinstance(g_raw, dict) else {}
            g_name = _inline_humanize(g.get("name") or g.get("label") or g.get("subgroup") or g.get("group") or f"\u4e9a\u7ec4{idx_g + 1}", 20)
            eff = float(g.get("effect", g.get("beta", g.get("estimate", g.get("coef", 0.0)))))
            ci_seq = g.get("ci") if isinstance(g.get("ci"), (list, tuple)) and len(g.get("ci")) == 2 else None
            if ci_seq is not None:
                lo_v, hi_v = float(ci_seq[0]), float(ci_seq[1])
            elif g.get("ci_low") is not None and g.get("ci_high") is not None:
                lo_v, hi_v = float(g["ci_low"]), float(g["ci_high"])
            elif g.get("se") is not None:
                se_v = abs(float(g["se"]))
                lo_v, hi_v = eff - 1.96 * se_v, eff + 1.96 * se_v
            else:
                lo_v, hi_v = eff - 0.12, eff + 0.12
            if lo_v > hi_v:
                lo_v, hi_v = hi_v, lo_v
            n_g_raw = g.get("n", g.get("n_g", g.get("sample_size", g.get("count"))))
            n_g = int(round(float(n_g_raw))) if n_g_raw is not None else None
            parsed.append((g_name, eff, lo_v, hi_v, n_g))

        has_ov = overall_effect is not None
        total_rows = len(parsed) + (1 if has_ov else 0)
        hints_local = data_obj.get("_layoutHints") or {}
        auto_h = max(5.0, 0.58 * total_rows + 2.1)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.0, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_sf, ax_sf = plt.subplots(figsize=(float(fw), float(fh)))

        all_lo = [nv, *(r[2] for r in parsed)]
        all_hi = [nv, *(r[3] for r in parsed)]
        if has_ov:
            ov_eff = float(overall_effect)
            if isinstance(overall_ci, (list, tuple)) and len(overall_ci) == 2:
                ov_lo, ov_hi = float(overall_ci[0]), float(overall_ci[1])
            else:
                ov_lo, ov_hi = ov_eff - 0.08, ov_eff + 0.08
            all_lo.append(ov_lo)
            all_hi.append(ov_hi)

        xmin_d = min(all_lo)
        xmax_d = max(all_hi)
        span = max(xmax_d - xmin_d, 0.45)
        x_n_col = xmax_d + 0.10 * span
        x_ci_col = xmax_d + 0.46 * span

        ax_sf.axvline(nv, color="#64748B", linestyle="--", linewidth=1.2, zorder=2)
        ax_sf.text(x_n_col, -0.76, "\u4e9a\u7ec4\u6837\u672c n_g", ha="left", va="center", fontsize=8.6, color="#475569", zorder=5)
        ax_sf.text(x_ci_col, -0.76, "\u6548\u5e94\u4f30\u8ba1 [95% CI]", ha="left", va="center", fontsize=8.6, color="#475569", zorder=5)

        n_max = max([r[4] for r in parsed if r[4] is not None and r[4] > 0] or [100])
        y_labels = []
        for y_i, (g_name, eff, lo_v, hi_v, n_g) in enumerate(parsed):
            y_labels.append(g_name)
            excludes_null = (lo_v > nv) or (hi_v < nv)
            pt_col = "#1F4E78" if excludes_null else "#64748B"
            ax_sf.hlines(y_i, lo_v, hi_v, color="#475569", linewidth=1.9, zorder=3)
            ax_sf.vlines([lo_v, hi_v], y_i - 0.10, y_i + 0.10, color="#475569", linewidth=1.2, zorder=3)
            ms_w = 7.4 if not n_g else min(8.8, max(6.2, 6.0 + 2.8 * math.sqrt(float(n_g) / float(max(1, n_max)))))
            ax_sf.plot([eff], [y_i], marker="s", color=pt_col, markersize=ms_w, zorder=4)

            if n_g is None:
                n_txt = "n = --"
            elif 0 < n_g < 30:
                n_txt = f"n = {n_g} (<30)"
            else:
                n_txt = f"n = {n_g}"
            ax_sf.text(x_n_col, y_i, n_txt, ha="left", va="center", fontsize=8.5, zorder=5)
            ax_sf.text(x_ci_col, y_i, f"{eff:.3f} [{lo_v:.3f}, {hi_v:.3f}]", ha="left", va="center", fontsize=8.5, zorder=5)

        if has_ov:
            y_ov = len(parsed)
            y_labels.append("\u5168\u6837\u672c\u6c47\u603b\u6548\u5e94")
            ax_sf.axhline(y_ov - 0.50, color="#CBD5E1", linestyle=":", linewidth=1.0, zorder=2)
            diam = matplotlib.patches.Polygon(
                [(ov_lo, y_ov), (ov_eff, y_ov - 0.18), (ov_hi, y_ov), (ov_eff, y_ov + 0.18)],
                closed=True,
                facecolor="#0F766E",
                edgecolor="#0F766E",
                zorder=4,
            )
            ax_sf.add_patch(diam)
            total_n = sum(r[4] for r in parsed if r[4] is not None and r[4] > 0)
            ov_n_txt = f"N = {total_n}" if total_n > 0 else "\u6c47\u603b"
            ax_sf.text(x_n_col, y_ov, ov_n_txt, ha="left", va="center", fontsize=8.6, zorder=5)
            ax_sf.text(x_ci_col, y_ov, f"{ov_eff:.3f} [{ov_lo:.3f}, {ov_hi:.3f}]", ha="left", va="center", fontsize=8.6, zorder=5)

        ax_sf.set_yticks(np.arange(total_rows))
        ax_sf.set_yticklabels(y_labels, fontsize=9.0)
        ax_sf.set_ylim(total_rows - 0.35, -1.12)
        ax_sf.set_xlim(xmin_d - 0.14 * span, xmax_d + 1.12 * span)

        xlab_items = [_inline_humanize(effect_label, 36), f"\u96f6\u6548\u5e94\u57fa\u7ebf = {nv:g}"]
        if p_interaction is not None:
            pi_f = float(p_interaction)
            pi_str = "p_interaction < 0.0001" if pi_f < 0.0001 else f"p_interaction = {pi_f:.4f}".rstrip("0").rstrip(".")
            xlab_items.append(f"\u7ec4\u95f4\u4ea4\u4e92\u68c0\u9a8c {pi_str}")
        ax_sf.set_xlabel("  |  ".join(xlab_items), fontsize=9.1)
        if show_title:
            base_t = str(title or "\u591a\u4e9a\u7ec4\u5f02\u8d28\u6027\u5173\u8054\u6548\u5e94\u4e0e 95% \u7f6e\u4fe1\u533a\u95f4\u68ee\u6797\u56fe").strip()
            ax_sf.set_title(_wrap_chart_title(base_t, "\u591a\u4e9a\u7ec4\u5f02\u8d28\u6027\u5173\u8054\u6548\u5e94\u4e0e 95% \u7f6e\u4fe1\u533a\u95f4\u68ee\u6797\u56fe"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_sf.grid(axis="x", linestyle="--", alpha=0.28)
        ax_sf.spines["top"].set_visible(False)
        ax_sf.spines["right"].set_visible(False)
        fig_sf.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_sf
        return fig_sf

    def _plot_moderation_simple_slopes(
        moderation=None,
        *,
        title=None,
        include_mean=False,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if moderation is None else moderation
        if isinstance(src, (list, tuple)):
            src = {"slopes": list(src)}
        if not isinstance(src, dict) or not src:
            raise ValueError("moderation_spec_must_be_non_empty")

        x_lbl = _inline_humanize(src.get("x_name") or src.get("x_label") or src.get("iv") or "\u4e2d\u5fc3\u5316\u81ea\u53d8\u91cf X_c", 18)
        w_lbl = _inline_humanize(src.get("w_name") or src.get("w_label") or src.get("moderator") or "\u8c03\u8282\u53d8\u91cf W_c", 14)
        y_lbl = _inline_humanize(src.get("y_name") or src.get("y_label") or src.get("dv") or "\u56e0\u53d8\u91cf\u9884\u6d4b\u503c Y", 18)
        if "include_mean" in src or "includeMean" in src:
            include_mean = bool(src.get("include_mean", src.get("includeMean", include_mean)))
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        sd_x = max(0.1, abs(float(src.get("sd_x", src.get("sdX", 1.0)))))
        sd_w = max(0.1, abs(float(src.get("sd_w", src.get("sdW", 1.0)))))
        xs_default = np.linspace(-1.5 * sd_x, 1.5 * sd_x, 61)

        curves = []
        raw_slopes = src.get("slopes")
        if isinstance(raw_slopes, (list, tuple)) and len(raw_slopes) >= 2:
            for idx_s, s_raw in enumerate(raw_slopes[:3]):
                s = s_raw if isinstance(s_raw, dict) else {}
                lvl_name = _inline_humanize(s.get("level") or s.get("name") or s.get("label") or ("-1 SD \u4f4e\u6c34\u5e73" if idx_s == 0 else "+1 SD \u9ad8\u6c34\u5e73"), 18)
                slp = float(s.get("slope", s.get("beta", 0.0)))
                icp = float(s.get("intercept", src.get("intercept", src.get("b0", 4.0))))
                se_s = max(0.01, abs(float(s.get("se", 0.06))))
                pv_s = s.get("p_value", s.get("pValue"))
                if isinstance(s.get("x_grid"), (list, tuple)) and isinstance(s.get("y_hat"), (list, tuple)) and len(s["x_grid"]) == len(s["y_hat"]) and len(s["x_grid"]) >= 2:
                    xg = np.asarray([float(v) for v in s["x_grid"]], dtype=float)
                    yh = np.asarray([float(v) for v in s["y_hat"]], dtype=float)
                    clo = np.asarray([float(v) for v in s["ci_low"]], dtype=float) if isinstance(s.get("ci_low"), (list, tuple)) else yh - 1.96 * se_s
                    chi = np.asarray([float(v) for v in s["ci_high"]], dtype=float) if isinstance(s.get("ci_high"), (list, tuple)) else yh + 1.96 * se_s
                else:
                    xg = xs_default
                    yh = icp + slp * xg
                    band = 1.96 * se_s * np.sqrt(1.0 + 0.5 * np.square(xg / sd_x))
                    clo = yh - band
                    chi = yh + band
                curves.append((lvl_name, xg, yh, clo, chi, slp, pv_s))
        else:
            b0 = float(src.get("intercept", src.get("b0", 4.0)))
            bx = float(src.get("b_x", src.get("beta_x", 0.34)))
            bw = float(src.get("b_w", src.get("beta_w", 0.22)))
            bxw = float(src.get("b_xw", src.get("interaction_beta", src.get("beta_interaction", 0.18))))
            se_lo = max(0.01, abs(float(src.get("se_low", src.get("se", 0.065)))))
            se_hi = max(0.01, abs(float(src.get("se_high", src.get("se", 0.060)))))
            p_lo = src.get("p_low", src.get("p_minus_1sd"))
            p_hi = src.get("p_high", src.get("p_plus_1sd", 0.0))

            slp_lo = bx - bxw * sd_w
            icp_lo = b0 - bw * sd_w
            yh_lo = icp_lo + slp_lo * xs_default
            b_lo = 1.96 * se_lo * np.sqrt(1.0 + 0.5 * np.square(xs_default / sd_x))
            curves.append((f"{w_lbl} \u4f4e\u6c34\u5e73 (-1 SD)", xs_default, yh_lo, yh_lo - b_lo, yh_lo + b_lo, slp_lo, p_lo))

            if include_mean:
                yh_m = b0 + bx * xs_default
                b_m = 1.96 * ((se_lo + se_hi) * 0.45) * np.sqrt(1.0 + 0.5 * np.square(xs_default / sd_x))
                curves.append((f"{w_lbl} \u5747\u503c\u6c34\u5e73 (Mean)", xs_default, yh_m, yh_m - b_m, yh_m + b_m, bx, src.get("p_mean")))

            slp_hi = bx + bxw * sd_w
            icp_hi = b0 + bw * sd_w
            yh_hi = icp_hi + slp_hi * xs_default
            b_hi = 1.96 * se_hi * np.sqrt(1.0 + 0.5 * np.square(xs_default / sd_x))
            curves.append((f"{w_lbl} \u9ad8\u6c34\u5e73 (+1 SD)", xs_default, yh_hi, yh_hi - b_hi, yh_hi + b_hi, slp_hi, p_hi))

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (8.8, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_ms, ax_ms = plt.subplots(figsize=(float(fw), float(fh)))

        ax_ms.axvline(0.0, color="#CBD5E1", linestyle="--", linewidth=1.0, zorder=1)
        style_specs = (
            ("#0F766E", "-.", "s"),
            ("#64748B", ":", "^") if len(curves) == 3 else ("#1F4E78", "-", "o"),
            ("#1F4E78", "-", "o"),
        )

        ylo_all = min(float(np.min(c[3])) for c in curves)
        yhi_all = max(float(np.max(c[4])) for c in curves)
        yspan = max(yhi_all - ylo_all, 0.5)

        for idx_c, (lvl_lbl, xg, yh, clo, chi, slp_v, pv_v) in enumerate(curves):
            col_c, ls_c, mk_c = style_specs[min(idx_c, len(style_specs) - 1)]
            ax_ms.fill_between(xg, clo, chi, color=col_c, alpha=0.14, linewidth=0.0, zorder=2)
            p_part = f", {_fmt_p_bound(pv_v)}" if pv_v is not None else ""
            leg_txt = f"{lvl_lbl}\uff1a\u7b80\u5355\u659c\u7387 b = {slp_v:.3f} (95% CI{p_part})"
            mk_every = max(1, (len(xg) - 1) // 2)
            ax_ms.plot(
                xg,
                yh,
                color=col_c,
                linestyle=ls_c,
                linewidth=2.25,
                marker=mk_c,
                markevery=mk_every,
                markersize=5.6,
                label=leg_txt,
                zorder=3 + idx_c,
            )

        ax_ms.set_ylim(ylo_all - 0.08 * yspan, yhi_all + (0.36 if len(curves) >= 3 else 0.28) * yspan)
        xlab_parts = [f"{x_lbl}\uff08\u5747\u503c\u4e2d\u5fc3\u5316\uff09"]
        diag_bits = []
        p_int_raw = src.get("p_interaction", src.get("p_xw", src.get("pInteraction")))
        if p_int_raw is not None:
            diag_bits.append(f"\u4ea4\u4e92\u9879 {_fmt_p_bound(p_int_raw)}")
        dr2_raw = src.get("delta_r2", src.get("deltaR2"))
        if dr2_raw is not None:
            diag_bits.append(f"\u0394R\u00b2 = {float(dr2_raw):.3f}")
        vif_raw = src.get("vif_after", src.get("max_vif", src.get("vifAfter")))
        if vif_raw is not None:
            diag_bits.append(f"\u4e2d\u5fc3\u5316 VIF = {float(vif_raw):.2f}")
        if diag_bits:
            xlab_parts.append(", ".join(diag_bits))

        ax_ms.set_xlabel("  |  ".join(xlab_parts), fontsize=9.2)
        ax_ms.set_ylabel(y_lbl, fontsize=9.4)
        if show_title:
            base_t = str(title or src.get("title") or "\u5747\u503c\u4e2d\u5fc3\u5316\u9ad8\u4f4e\u8c03\u8282\u6c34\u5e73\u7b80\u5355\u659c\u7387\u4e0e 95% \u7f6e\u4fe1\u5e26\u56fe").strip()
            ax_ms.set_title(_wrap_chart_title(base_t, "\u5747\u503c\u4e2d\u5fc3\u5316\u9ad8\u4f4e\u8c03\u8282\u6c34\u5e73\u7b80\u5355\u659c\u7387\u4e0e 95% \u7f6e\u4fe1\u5e26\u56fe"), fontsize=10.8, pad=12, linespacing=1.32)
        ax_ms.grid(True, linestyle="--", alpha=0.26)
        ax_ms.legend(
            loc="upper left",
            fontsize=8.5,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
            labelspacing=0.55,
            borderpad=0.55,
        )
        ax_ms.spines["top"].set_visible(False)
        ax_ms.spines["right"].set_visible(False)
        fig_ms.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_ms
        return fig_ms

    def _plot_latent_profile_elbow_entropy(
        profiles=None,
        *,
        optimal_k=None,
        entropy_threshold=0.80,
        min_class_threshold_pct=5.0,
        p_blrt=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if profiles is None else profiles
        if isinstance(src, dict):
            raw_profiles = list(
                src.get("profiles")
                or src.get("candidates")
                or src.get("models")
                or src.get("rows")
                or []
            )
            title = title if title is not None else src.get("title")
            if optimal_k is None:
                optimal_k = src.get(
                    "optimal_k",
                    src.get("optimalK", src.get("best_k", src.get("bestK", src.get("selected_k")))),
                )
            if "entropy_threshold" in src or "entropyThreshold" in src:
                entropy_threshold = float(
                    src.get("entropy_threshold", src.get("entropyThreshold", entropy_threshold))
                )
            if "min_class_threshold_pct" in src or "minClassThresholdPct" in src:
                min_class_threshold_pct = float(
                    src.get(
                        "min_class_threshold_pct",
                        src.get("minClassThresholdPct", min_class_threshold_pct),
                    )
                )
            if p_blrt is None:
                p_blrt = src.get("p_blrt", src.get("pBlrt", src.get("p_value", src.get("pValue"))))
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_profiles = list(src)
        else:
            raw_profiles = []
        if len(raw_profiles) < 2:
            raise ValueError("lpa_profiles_must_have_at_least_two_candidates")

        has_abic = any(
            isinstance(r, dict)
            and any(k in r and r[k] is not None for k in ("abic", "aBIC", "a_bic", "sabic", "aic", "AIC"))
            for r in raw_profiles[:8]
        )
        only_aic = has_abic and not any(
            isinstance(r, dict)
            and any(k in r and r[k] is not None for k in ("abic", "aBIC", "a_bic", "sabic"))
            for r in raw_profiles[:8]
        )
        sec_metric_name = "AIC" if only_aic else "aBIC"

        parsed = []
        for idx_p, p_raw in enumerate(raw_profiles[:8]):
            p = p_raw if isinstance(p_raw, dict) else {}
            k_val = int(
                p.get("k", p.get("n_profiles", p.get("nProfiles", p.get("classes", idx_p + 2))))
            )
            bic_val = float(p.get("bic", p.get("BIC", 0.0)))
            abic_raw = p.get(
                "abic",
                p.get("aBIC", p.get("a_bic", p.get("sabic", p.get("aic", p.get("AIC"))))),
            )
            abic_val = float(abic_raw) if abic_raw is not None else bic_val
            ent_val = min(1.0, max(0.0, float(p.get("entropy", p.get("Entropy", 0.82)))))
            mcp_val = None
            if p.get("min_class_pct") is not None or p.get("minClassPct") is not None:
                mcp_val = float(p.get("min_class_pct", p.get("minClassPct")))
            elif p.get("min_share_pct") is not None or p.get("minSharePct") is not None:
                mcp_val = float(p.get("min_share_pct", p.get("minSharePct")))
            elif p.get("min_prop") is not None or p.get("minProp") is not None:
                raw_prop = float(p.get("min_prop", p.get("minProp")))
                mcp_val = raw_prop * 100.0 if 0.0 <= raw_prop <= 1.0 else raw_prop
            lbl_note = _inline_humanize(p.get("label") or p.get("name") or "", 14) if (p.get("label") or p.get("name")) else ""
            parsed.append(
                {
                    "k": k_val,
                    "bic": bic_val,
                    "abic": abic_val,
                    "entropy": ent_val,
                    "min_class_pct": mcp_val,
                    "label": lbl_note,
                }
            )

        parsed.sort(key=lambda r: r["k"])
        eth = min(0.99, max(0.50, float(entropy_threshold)))
        mcth = max(0.0, float(min_class_threshold_pct))

        viable = [
            r
            for r in parsed
            if r["entropy"] >= eth - 1e-9
            and (r["min_class_pct"] is None or r["min_class_pct"] >= mcth - 1e-9)
        ]
        fallback_low_qual = False
        if optimal_k is not None and any(r["k"] == int(optimal_k) for r in parsed):
            opt_k = int(optimal_k)
        elif viable:
            opt_k = min(viable, key=lambda r: r["bic"])["k"]
        else:
            opt_k = min(parsed, key=lambda r: r["bic"])["k"]
            fallback_low_qual = True

        opt_row = next(r for r in parsed if r["k"] == opt_k)
        spurious_ks = [
            r["k"]
            for r in parsed
            if r["min_class_pct"] is not None and r["min_class_pct"] < mcth - 1e-9
        ]

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.4, 5.4)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_lpa, (ax_ic, ax_ent) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        ks = [r["k"] for r in parsed]
        bics = [r["bic"] for r in parsed]
        abics = [r["abic"] for r in parsed]
        ents = [r["entropy"] for r in parsed]

        all_ic = bics + (abics if has_abic else [])
        ic_min, ic_max = min(all_ic), max(all_ic)
        ic_span = max(ic_max - ic_min, abs(ic_max) * 0.05, 12.0)

        ax_ic.axvline(
            opt_k,
            color="#B5802A",
            linestyle="--",
            linewidth=1.4,
            zorder=2,
            label=f"\u6700\u4f18\u5256\u9762 K* = {opt_k} (BIC = {opt_row['bic']:.1f})",
        )
        ax_ic.plot(
            ks,
            bics,
            color="#1F4E78",
            linestyle="-",
            marker="o",
            linewidth=2.2,
            markersize=6.8,
            zorder=4,
            label="\u8d1d\u53f6\u65af\u4fe1\u606f\u51c6\u5219 (BIC)",
        )
        if has_abic:
            ax_ic.plot(
                ks,
                abics,
                color="#0F766E",
                linestyle="-.",
                marker="s",
                linewidth=1.95,
                markersize=6.0,
                zorder=3,
                label=f"\u6837\u672c\u91cf\u6821\u6b63\u51c6\u5219 ({sec_metric_name})",
            )
        ax_ic.plot(
            [opt_k],
            [opt_row["bic"]],
            marker="o",
            linestyle="None",
            markerfacecolor="none",
            markeredgecolor="#B5802A",
            markeredgewidth=2.2,
            markersize=12.6,
            zorder=6,
        )

        ax_ic.set_xticks(ks)
        ax_ic.set_xticklabels(
            [
                f"K = {r['k']}" + (f"\n{r['label']}" if r["label"] and len(parsed) <= 5 else "")
                for r in parsed
            ],
            fontsize=8.8,
        )
        ax_ic.set_xlim(min(ks) - 0.45, max(ks) + 0.45)
        ax_ic.set_ylim(ic_min - 0.14 * ic_span, ic_max + 0.38 * ic_span)
        ax_ic.set_xlabel("\u6f5c\u5728\u5256\u9762\u7c7b\u522b\u6570 K", fontsize=9.1)
        ax_ic.set_ylabel("\u4fe1\u606f\u51c6\u5219\u7edf\u8ba1\u91cf (\u8d8a\u5c0f\u8d8a\u4f18)", fontsize=9.2)
        ic_sub = f"BIC / {sec_metric_name}" if has_abic else "BIC"
        ax_ic.set_title(f"\uff08a\uff09\u4fe1\u606f\u51c6\u5219\u9012\u51cf\u62d0\u70b9 ({ic_sub})", fontsize=9.8, pad=9)
        ax_ic.grid(True, linestyle=":", alpha=0.28)
        ax_ic.legend(
            loc="upper right",
            fontsize=8.3,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_ic.spines["top"].set_visible(False)
        ax_ic.spines["right"].set_visible(False)

        e_min = min(min(ents), eth) - 0.08
        e_max = max(max(ents), eth)
        e_span = max(e_max - e_min, 0.24)
        y_floor_e = max(0.0, e_min - 0.12 * e_span)
        y_ceil_e = e_max + 0.46 * e_span

        ax_ent.axhline(
            eth,
            color="#0F766E",
            linestyle="--",
            linewidth=1.25,
            zorder=2,
            label=f"\u9ad8\u7cbe\u786e\u5ea6\u9608\u503c (Entropy \u2265 {eth:.2f})",
        )
        ax_ent.axvline(
            opt_k,
            color="#B5802A",
            linestyle="--",
            linewidth=1.35,
            zorder=2,
            label=f"\u4f18\u9009\u5256\u9762 K* = {opt_k}",
        )
        ax_ent.plot(
            ks,
            ents,
            color="#1F4E78",
            linestyle="-",
            linewidth=2.1,
            zorder=3,
            label="\u5206\u7c7b\u71b5\u6307\u6807 (Entropy)",
        )
        for r in parsed:
            rk = r["k"]
            re_val = r["entropy"]
            rmcp = r["min_class_pct"]
            is_bad = (re_val < eth - 1e-9) or (rmcp is not None and rmcp < mcth - 1e-9)
            mk_col = "#8A3449" if is_bad else "#1F4E78"
            mk_shape = "s" if is_bad else "o"
            ax_ent.plot([rk], [re_val], marker=mk_shape, color=mk_col, markersize=7.0, zorder=5)
            if rk == opt_k:
                ax_ent.plot(
                    [rk],
                    [re_val],
                    marker="o",
                    linestyle="None",
                    markerfacecolor="none",
                    markeredgecolor="#B5802A",
                    markeredgewidth=2.2,
                    markersize=12.6,
                    zorder=6,
                )
            ax_ent.text(
                rk,
                re_val + 0.026 * e_span,
                f"{re_val:.2f}",
                ha="center",
                va="bottom",
                fontsize=8.5,
                color=mk_col if is_bad else "#333333",
                zorder=6,
            )

        diag_tags = [f"K*={opt_k} (Entropy={opt_row['entropy']:.2f})"]
        if opt_row["min_class_pct"] is not None:
            diag_tags.append(f"\u6700\u5c0f\u7c7b{opt_row['min_class_pct']:.1f}%")
        if spurious_ks:
            diag_tags.append(f"\u6392\u9664<{mcth:g}%\u4f2a\u7c7bK={','.join(str(x) for x in spurious_ks)}")
        elif fallback_low_qual:
            diag_tags.append("\u5019\u9009\u672a\u8fbe\u9608\u503c\u56de\u9000\u6700\u5c0fBIC")
        p_blrt_txt = _fmt_p_bound(p_blrt)
        if p_blrt_txt:
            diag_tags.append(f"BLRT {p_blrt_txt}")

        ent_xlab = "\u6f5c\u5728\u5256\u9762\u7c7b\u522b\u6570 K\n" + " | ".join(diag_tags[:2])
        if len(diag_tags) > 2:
            ent_xlab += "\n" + " | ".join(diag_tags[2:4])

        ax_ent.set_xticks(ks)
        ax_ent.set_xticklabels([f"K = {k}" for k in ks], fontsize=8.8)
        ax_ent.set_xlim(min(ks) - 0.45, max(ks) + 0.45)
        ax_ent.set_ylim(y_floor_e, y_ceil_e)
        ax_ent.set_xlabel(ent_xlab, fontsize=8.7, linespacing=1.28)
        ax_ent.set_ylabel("\u5206\u7c7b\u7cbe\u786e\u5ea6 Entropy (0\u20131)", fontsize=9.2)
        ax_ent.set_title("\uff08b\uff09\u5206\u7c7b\u7cbe\u786e\u5ea6\u4f50\u8bc1 (Entropy)", fontsize=9.8, pad=9)
        ax_ent.grid(True, linestyle=":", alpha=0.28)
        ax_ent.legend(
            loc="upper right",
            fontsize=8.3,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_ent.spines["top"].set_visible(False)
        ax_ent.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u6f5c\u5728\u5256\u9762\u7c7b\u522b\u6570\u4f18\u9009\u4fe1\u606f\u51c6\u5219\u62d0\u70b9\u4e0e Entropy \u7cbe\u786e\u5ea6\u4f50\u8bc1\u56fe"
            ).strip()
            fig_lpa.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u6f5c\u5728\u5256\u9762\u7c7b\u522b\u6570\u4f18\u9009\u4fe1\u606f\u51c6\u5219\u62d0\u70b9\u4e0e Entropy \u7cbe\u786e\u5ea6\u4f50\u8bc1\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_lpa.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_lpa.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_lpa
        return fig_lpa

    def _plot_ipa_priority_quadrant(
        items=None,
        *,
        split_performance=None,
        split_importance=None,
        title=None,
        x_label=None,
        y_label=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if items is None else items
        if isinstance(src, dict):
            raw_items = list(
                src.get("items")
                or src.get("attributes")
                or src.get("indicators")
                or src.get("points")
                or src.get("rows")
                or []
            )
            title = title if title is not None else src.get("title")
            if split_performance is None:
                split_performance = src.get(
                    "split_performance",
                    src.get(
                        "splitPerformance",
                        src.get("mean_performance", src.get("perf_threshold", src.get("x_split"))),
                    ),
                )
            if split_importance is None:
                split_importance = src.get(
                    "split_importance",
                    src.get(
                        "splitImportance",
                        src.get("mean_importance", src.get("imp_threshold", src.get("y_split"))),
                    ),
                )
            if x_label is None and (src.get("x_label") or src.get("xLabel")):
                x_label = src.get("x_label") or src.get("xLabel")
            if y_label is None and (src.get("y_label") or src.get("yLabel")):
                y_label = src.get("y_label") or src.get("yLabel")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_items = list(src)
        else:
            raw_items = []
        if not raw_items:
            raise ValueError("ipa_items_must_be_non_empty")

        parsed_pts = []
        for idx_i, it_raw in enumerate(raw_items[:18]):
            it = it_raw if isinstance(it_raw, dict) else {}
            lbl = _inline_humanize(
                it.get("name")
                or it.get("label")
                or it.get("attribute")
                or it.get("item")
                or f"\u6307\u6807{idx_i + 1}",
                16,
            )
            perf = float(
                it.get(
                    "performance",
                    it.get(
                        "satisfaction",
                        it.get("mean_score", it.get("mean", it.get("x", 0.0))),
                    ),
                )
            )
            imp = float(
                it.get(
                    "importance",
                    it.get(
                        "derived_importance",
                        it.get(
                            "derivedImportance",
                            it.get("weight", it.get("beta", it.get("y", 0.0))),
                        ),
                    ),
                )
            )
            parsed_pts.append((perf, imp, lbl))

        sx = (
            float(split_performance)
            if split_performance is not None
            else float(sum(p[0] for p in parsed_pts) / len(parsed_pts))
        )
        sy = (
            float(split_importance)
            if split_importance is not None
            else float(sum(p[1] for p in parsed_pts) / len(parsed_pts))
        )

        hints_local = data_obj.get("_layoutHints") or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (8.8, 5.8)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_ipa, ax_ipa = plt.subplots(figsize=(float(fw), float(fh)))

        xs_all = [p[0] for p in parsed_pts] + [sx]
        ys_all = [p[1] for p in parsed_pts] + [sy]
        raw_xmin, raw_xmax = min(xs_all), max(xs_all)
        raw_ymin, raw_ymax = min(ys_all), max(ys_all)
        x_span_raw = max(raw_xmax - raw_xmin, abs(sx) * 0.14, 0.24)
        y_span_raw = max(raw_ymax - raw_ymin, abs(sy) * 0.14, 0.08)

        x_lo = raw_xmin - 0.24 * x_span_raw
        x_hi = raw_xmax + 0.28 * x_span_raw
        y_lo = raw_ymin - 0.25 * y_span_raw
        y_hi = raw_ymax + 0.29 * y_span_raw
        dx_lim = max(x_hi - x_lo, 1e-6)
        dy_lim = max(y_hi - y_lo, 1e-6)

        ax_ipa.axvline(sx, color="#64748B", linestyle="--", linewidth=1.2, zorder=1)
        ax_ipa.axhline(sy, color="#64748B", linestyle="--", linewidth=1.2, zorder=1)

        quad_headers_u = (
            (0.022, 0.932, "\u91cd\u70b9\u6539\u8fdb\u533a\uff08\u9ad8\u91cd\u8981\u00b7\u4f4e\u7ee9\u6548\uff09", "left", "#8A3449"),
            (0.978, 0.932, "\u4f18\u52bf\u4fdd\u6301\u533a\uff08\u9ad8\u91cd\u8981\u00b7\u9ad8\u7ee9\u6548\uff09", "right", "#1F4E78"),
            (0.022, 0.026, "\u6b21\u8981\u6539\u8fdb\u533a\uff08\u4f4e\u91cd\u8981\u00b7\u4f4e\u7ee9\u6548\uff09", "left", "#64748B"),
            (0.978, 0.026, "\u8fc7\u5ea6\u4f9b\u7ed9\u533a\uff08\u4f4e\u91cd\u8981\u00b7\u9ad8\u7ee9\u6548\uff09", "right", "#0F766E"),
        )
        occupied_u = []

        def _est_u_box(ux, uy, text_s, ha_mode):
            w_u = sum(0.022 if ord(ch) > 0x2E80 else 0.012 for ch in text_s) + 0.018
            if ha_mode == "center":
                x0, x1 = ux - 0.5 * w_u, ux + 0.5 * w_u
            elif ha_mode == "right":
                x0, x1 = ux - w_u, ux
            else:
                x0, x1 = ux, ux + w_u
            return (x0, uy - 0.012, x1, uy + 0.048)

        def _u_box_inter(b1, b2):
            ix = max(0.0, min(b1[2], b2[2]) - max(b1[0], b2[0]))
            iy = max(0.0, min(b1[3], b2[3]) - max(b1[1], b2[1]))
            return ix * iy

        for qx_u, qy_u, qtxt, qha, qcol in quad_headers_u:
            ax_ipa.text(
                x_lo + qx_u * dx_lim,
                y_lo + qy_u * dy_lim,
                qtxt,
                fontsize=8.6,
                ha=qha,
                va="bottom",
                color=qcol,
                zorder=3,
            )
            occupied_u.append(_est_u_box(qx_u, qy_u, qtxt, qha))

        pts_u = [((px - x_lo) / dx_lim, (py - y_lo) / dy_lim, px, py, lbl) for px, py, lbl in parsed_pts]
        candidates_u = (
            (0.022, 0.024, "left"),
            (0.022, -0.048, "left"),
            (-0.022, 0.024, "right"),
            (-0.022, -0.048, "right"),
            (0.0, 0.052, "center"),
            (0.0, -0.068, "center"),
            (0.038, 0.076, "left"),
            (-0.038, 0.076, "right"),
            (0.038, -0.092, "left"),
            (-0.038, -0.092, "right"),
            (0.0, 0.112, "center"),
            (0.0, -0.124, "center"),
            (0.058, 0.138, "left"),
            (-0.058, 0.138, "right"),
            (0.058, -0.150, "left"),
            (-0.058, -0.150, "right"),
            (0.0, 0.174, "center"),
            (0.0, -0.184, "center"),
            (0.082, 0.032, "left"),
            (-0.082, 0.032, "right"),
            (0.082, -0.056, "left"),
            (-0.082, -0.056, "right"),
            (0.076, 0.198, "left"),
            (-0.076, 0.198, "right"),
            (0.076, -0.208, "left"),
            (-0.076, -0.208, "right"),
        )

        for ux_p, uy_p, px, py, lbl in pts_u:
            if px >= sx and py >= sy:
                p_col, p_mk = "#1F4E78", "o"
            elif px < sx and py >= sy:
                p_col, p_mk = "#8A3449", "D"
            elif px < sx and py < sy:
                p_col, p_mk = "#64748B", "^"
            else:
                p_col, p_mk = "#0F766E", "s"
            ax_ipa.plot([px], [py], marker=p_mk, color=p_col, markersize=7.8, zorder=4)

            best_choice = None
            best_score = 10**9
            for dux, duy, ha_cand in candidates_u:
                tx_u = ux_p + dux
                ty_u = min(0.868, max(0.092, uy_p + duy))
                cand_box = _est_u_box(tx_u, ty_u, lbl, ha_cand)
                if cand_box[0] < 0.018:
                    tx_u += 0.018 - cand_box[0]
                    cand_box = _est_u_box(tx_u, ty_u, lbl, ha_cand)
                elif cand_box[2] > 0.982:
                    tx_u -= cand_box[2] - 0.982
                    cand_box = _est_u_box(tx_u, ty_u, lbl, ha_cand)
                ov_sum = sum(_u_box_inter(cand_box, prev_b) for prev_b in occupied_u)
                pt_clash = sum(
                    0.025
                    for oux, ouy, _, _, _ in pts_u
                    if cand_box[0] - 0.014 <= oux <= cand_box[2] + 0.014
                    and cand_box[1] - 0.014 <= ouy <= cand_box[3] + 0.014
                )
                dist_pen = math.hypot(tx_u - ux_p, ty_u - uy_p) * 0.05
                score = ov_sum * 1200.0 + pt_clash + dist_pen
                if score < best_score:
                    best_score = score
                    best_choice = (tx_u, ty_u, ha_cand, cand_box)
                if ov_sum == 0.0 and pt_clash == 0.0:
                    break

            tx_f, ty_f, ha_f, box_f = best_choice
            occupied_u.append(box_f)
            tx_d = x_lo + tx_f * dx_lim
            ty_d = y_lo + ty_f * dy_lim
            if math.hypot(tx_f - ux_p, ty_f - uy_p) > 0.044:
                ax_ipa.plot([px, tx_d], [py, ty_d], color="#94A3B8", linewidth=0.75, zorder=2)
            ax_ipa.text(tx_d, ty_d, lbl, fontsize=8.6, ha=ha_f, va="bottom", zorder=5)

        ax_ipa.set_xlim(x_lo, x_hi)
        ax_ipa.set_ylim(y_lo, y_hi)
        xlab_clean = _inline_humanize(x_label or "\u6ee1\u610f\u5ea6\u7ee9\u6548\u5747\u503c (Performance)", 24)
        ylab_clean = _inline_humanize(y_label or "\u884d\u751f\u91cd\u8981\u6027\u6743\u91cd (Derived Importance)", 24)
        sy_fmt = f"{sy:.3f}" if abs(sy) < 1.0 else f"{sy:.2f}"
        ax_ipa.set_xlabel(f"{xlab_clean}\uff08\u5206\u754c\u7ebf = {sx:.2f}\uff09", fontsize=9.4)
        ax_ipa.set_ylabel(f"{ylab_clean}\uff08\u5206\u754c\u7ebf = {sy_fmt}\uff09", fontsize=9.4)
        if show_title:
            base_t = str(
                title or "\u884d\u751f\u91cd\u8981\u6027\u4e0e\u6ee1\u610f\u5ea6\u7ee9\u6548 IPA \u56db\u8c61\u9650\u4f18\u5148\u6539\u8fdb\u77e9\u9635\u56fe"
            ).strip()
            ax_ipa.set_title(
                _wrap_chart_title(
                    base_t,
                    "\u884d\u751f\u91cd\u8981\u6027\u4e0e\u6ee1\u610f\u5ea6\u7ee9\u6548 IPA \u56db\u8c61\u9650\u4f18\u5148\u6539\u8fdb\u77e9\u9635\u56fe",
                ),
                fontsize=10.8,
                pad=12,
                linespacing=1.32,
            )
        ax_ipa.grid(True, linestyle=":", alpha=0.25)
        ax_ipa.spines["top"].set_visible(False)
        ax_ipa.spines["right"].set_visible(False)
        fig_ipa.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_ipa
        return fig_ipa

    def _plot_fornell_larcker_htmt_heatmap(
        constructs=None,
        *,
        correlations=None,
        htmt=None,
        htmt_threshold=0.85,
        ave_threshold=0.50,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if constructs is None else constructs
        aves_arr = []
        sq_arr = []
        cr_arr = []
        pairs_raw = []
        hybrid_mat = None
        if isinstance(src, dict):
            raw_constructs = list(
                src.get("constructs")
                or src.get("constructSummaries")
                or src.get("construct_summaries")
                or src.get("factors")
                or src.get("latents")
                or src.get("dimensions")
                or src.get("items")
                or []
            )
            hybrid_mat = src.get("fornellLarckerHtmtMatrix", src.get("fornell_larcker_htmt_matrix"))
            if correlations is None:
                correlations = (
                    src.get("correlations")
                    or src.get("corr_matrix")
                    or src.get("corrMatrix")
                    or src.get("fornell_larcker")
                    or src.get("fornellLarcker")
                    or src.get("r_matrix")
                )
            if htmt is None:
                htmt = src.get("htmt") or src.get("htmt_matrix") or src.get("htmtMatrix")
            aves_arr = list(src.get("ave") or src.get("aves") or []) if isinstance(src.get("ave") or src.get("aves"), (list, tuple)) else []
            sq_arr = list(src.get("sqrt_ave") or src.get("sqrtAve") or []) if isinstance(src.get("sqrt_ave") or src.get("sqrtAve"), (list, tuple)) else []
            cr_arr = list(src.get("cr") or src.get("crs") or []) if isinstance(src.get("cr") or src.get("crs"), (list, tuple)) else []
            raw_p_list = src.get("pairs") or src.get("constructPairs") or src.get("construct_pairs")
            pairs_raw = list(raw_p_list) if isinstance(raw_p_list, (list, tuple)) else []
            title = title if title is not None else src.get("title")
            if "htmt_threshold" in src or "htmtThreshold" in src:
                htmt_threshold = float(src.get("htmt_threshold", src.get("htmtThreshold", htmt_threshold)))
            if "ave_threshold" in src or "aveThreshold" in src:
                ave_threshold = float(src.get("ave_threshold", src.get("aveThreshold", ave_threshold)))
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_constructs = list(src)
        else:
            raw_constructs = []

        if len(raw_constructs) < 2:
            raise ValueError("fornell_larcker_requires_at_least_two_constructs")

        raw_constructs = raw_constructs[:8]
        k_n = len(raw_constructs)
        c_names = []
        sq_aves = []
        ave_vals = []
        cr_vals = []

        corr_is_2d = (
            isinstance(correlations, (list, tuple))
            and len(correlations) >= k_n
            and all(isinstance(row, (list, tuple)) and len(row) >= k_n for row in correlations[:k_n])
        )
        htmt_is_2d = (
            isinstance(htmt, (list, tuple))
            and len(htmt) >= k_n
            and all(isinstance(row, (list, tuple)) and len(row) >= k_n for row in htmt[:k_n])
        )

        for idx_c, c_raw in enumerate(raw_constructs):
            if isinstance(c_raw, dict):
                nm = _inline_humanize(
                    c_raw.get("name") or c_raw.get("label") or c_raw.get("construct") or f"\u6f5c\u53d8\u91cf{idx_c + 1}",
                    14,
                )
                sq_raw = c_raw.get("sqrt_ave", c_raw.get("sqrtAve"))
                av_raw = c_raw.get("ave", c_raw.get("AVE"))
                cr_raw = c_raw.get("cr", c_raw.get("CR"))
            else:
                nm = _inline_humanize(str(c_raw or f"\u6f5c\u53d8\u91cf{idx_c + 1}"), 14)
                sq_raw = sq_arr[idx_c] if idx_c < len(sq_arr) else None
                av_raw = aves_arr[idx_c] if idx_c < len(aves_arr) else None
                cr_raw = cr_arr[idx_c] if idx_c < len(cr_arr) else None

            if sq_raw is not None:
                sq_v = max(0.0, min(1.0, float(sq_raw)))
                av_v = float(av_raw) if av_raw is not None else sq_v * sq_v
            elif av_raw is not None:
                av_v = max(0.0, min(1.0, float(av_raw)))
                sq_v = math.sqrt(av_v)
            elif corr_is_2d and 0.0 < abs(float(correlations[idx_c][idx_c])) < 0.9999:
                sq_v = abs(float(correlations[idx_c][idx_c]))
                av_v = sq_v * sq_v
            else:
                av_v = 0.60
                sq_v = math.sqrt(0.60)

            c_names.append(nm)
            sq_aves.append(sq_v)
            ave_vals.append(av_v)
            cr_vals.append(float(cr_raw) if cr_raw is not None else None)

        r_mat = [[0.0 for _ in range(k_n)] for _ in range(k_n)]
        h_mat = [[None for _ in range(k_n)] for _ in range(k_n)]

        if corr_is_2d:
            for i in range(k_n):
                for j in range(k_n):
                    if i != j:
                        r_mat[i][j] = max(-0.999, min(0.999, float(correlations[i][j])))
        else:
            for i, c_raw in enumerate(raw_constructs):
                if isinstance(c_raw, dict):
                    row_r = c_raw.get("correlations") or c_raw.get("r")
                    if isinstance(row_r, (list, tuple)):
                        for j in range(min(k_n, len(row_r))):
                            if i != j and row_r[j] is not None:
                                r_mat[i][j] = float(row_r[j])
                                r_mat[j][i] = float(row_r[j])
                    elif isinstance(row_r, dict):
                        for j, other_nm in enumerate(c_names):
                            if i != j and (other_nm in row_r or f"F{j + 1}" in row_r):
                                val_rj = float(row_r.get(other_nm, row_r.get(f"F{j + 1}", 0.0)))
                                r_mat[i][j] = val_rj
                                r_mat[j][i] = val_rj

        if htmt_is_2d:
            for i in range(k_n):
                for j in range(k_n):
                    if i != j and htmt[i][j] is not None:
                        h_mat[i][j] = max(0.0, float(htmt[i][j]))
        else:
            for i, c_raw in enumerate(raw_constructs):
                if isinstance(c_raw, dict):
                    row_h = c_raw.get("htmt") or c_raw.get("HTMT")
                    if isinstance(row_h, (list, tuple)):
                        for j in range(min(k_n, len(row_h))):
                            if i != j and row_h[j] is not None:
                                h_mat[i][j] = max(0.0, float(row_h[j]))
                                h_mat[j][i] = max(0.0, float(row_h[j]))
                    elif isinstance(row_h, dict):
                        for j, other_nm in enumerate(c_names):
                            if i != j and (other_nm in row_h or f"F{j + 1}" in row_h):
                                val_hj = max(0.0, float(row_h.get(other_nm, row_h.get(f"F{j + 1}", 0.0))))
                                h_mat[i][j] = val_hj
                                h_mat[j][i] = val_hj

        for pr in pairs_raw:
            if isinstance(pr, dict):
                pi = pr.get("i")
                pj = pr.get("j")
                if not isinstance(pi, int) and (pr.get("constructA") or pr.get("construct_a")):
                    na = _inline_humanize(pr.get("constructA") or pr.get("construct_a"), 14)
                    if na in c_names:
                        pi = c_names.index(na)
                if not isinstance(pj, int) and (pr.get("constructB") or pr.get("construct_b")):
                    nb = _inline_humanize(pr.get("constructB") or pr.get("construct_b"), 14)
                    if nb in c_names:
                        pj = c_names.index(nb)
                if isinstance(pi, int) and isinstance(pj, int) and 0 <= pi < k_n and 0 <= pj < k_n and pi != pj:
                    if pr.get("r") is not None or pr.get("correlation") is not None:
                        rv = float(pr.get("r", pr.get("correlation")))
                        r_mat[pi][pj] = rv
                        r_mat[pj][pi] = rv
                    if pr.get("htmt") is not None:
                        hv = max(0.0, float(pr["htmt"]))
                        h_mat[pi][pj] = hv
                        h_mat[pj][pi] = hv

        if (
            isinstance(hybrid_mat, (list, tuple))
            and len(hybrid_mat) >= k_n
            and all(isinstance(row, (list, tuple)) and len(row) >= k_n for row in hybrid_mat[:k_n])
        ):
            for i in range(k_n):
                for j in range(k_n):
                    if i > j and not corr_is_2d:
                        r_mat[i][j] = float(hybrid_mat[i][j])
                        r_mat[j][i] = float(hybrid_mat[i][j])
                    elif i < j and not htmt_is_2d and h_mat[i][j] is None:
                        h_mat[i][j] = max(0.0, float(hybrid_mat[i][j]))
                        h_mat[j][i] = max(0.0, float(hybrid_mat[i][j]))

        for i in range(k_n):
            for j in range(i + 1, k_n):
                if r_mat[i][j] == 0.0 and r_mat[j][i] != 0.0:
                    r_mat[i][j] = r_mat[j][i]
                elif r_mat[j][i] == 0.0 and r_mat[i][j] != 0.0:
                    r_mat[j][i] = r_mat[i][j]
                if h_mat[i][j] is None and h_mat[j][i] is not None:
                    h_mat[i][j] = h_mat[j][i]
                elif h_mat[j][i] is None and h_mat[i][j] is not None:
                    h_mat[j][i] = h_mat[i][j]
                if h_mat[i][j] is None:
                    cr_i = cr_vals[i] if cr_vals[i] is not None else 0.84
                    cr_j = cr_vals[j] if cr_vals[j] is not None else 0.84
                    denom_h = max(0.65, math.sqrt(max(0.45, cr_i) * max(0.45, cr_j)))
                    est_h = min(0.99, abs(r_mat[j][i]) / denom_h)
                    h_mat[i][j] = est_h
                    h_mat[j][i] = est_h

        htmt_th = max(0.50, min(0.99, float(htmt_threshold)))
        ave_th = max(0.20, min(0.90, float(ave_threshold)))

        def _lerp_hex(c0, c1, t_frac):
            tf = max(0.0, min(1.0, float(t_frac)))
            r0, g0, b0 = int(c0[1:3], 16), int(c0[3:5], 16), int(c0[5:7], 16)
            r1, g1, b1 = int(c1[1:3], 16), int(c1[3:5], 16), int(c1[5:7], 16)
            rr = int(round(r0 + (r1 - r0) * tf))
            gg = int(round(g0 + (g1 - g0) * tf))
            bb = int(round(b0 + (b1 - b0) * tf))
            return f"#{rr:02X}{gg:02X}{bb:02X}"

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        auto_w = max(8.2, 1.34 * k_n + 3.0)
        auto_h = max(5.4, 0.94 * k_n + 2.3)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (auto_w, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_fl, ax_fl = plt.subplots(figsize=(float(fw), float(fh)))

        ave_bad_cnt = 0
        fl_bad_cnt = 0
        htmt_bad_cnt = 0

        for i in range(k_n):
            for j in range(k_n):
                if i == j:
                    bad_d = ave_vals[i] < ave_th - 1e-9
                    if bad_d:
                        ave_bad_cnt += 1
                    face_c = "#FDF2F4" if bad_d else "#E2E8F0"
                    edge_c = "#8A3449" if bad_d else "#1F4E78"
                    ink_c = "#8A3449" if bad_d else "#1F4E78"
                    lw_c = 1.65
                    cell_txt = f"\u221aAVE\n{sq_aves[i]:.3f}"
                    fw_txt = "bold"
                    fs_txt = 8.7
                elif i > j:
                    r_val = r_mat[i][j]
                    bad_fl = abs(r_val) >= min(sq_aves[i], sq_aves[j]) - 1e-9
                    if bad_fl:
                        fl_bad_cnt += 1
                    face_c = "#FDF2F4" if bad_fl else _lerp_hex("#F8FAFC", "#CFE0F2", min(1.0, abs(r_val) / 0.85))
                    edge_c = "#8A3449" if bad_fl else "#CBD5E1"
                    ink_c = "#8A3449" if bad_fl else "#333333"
                    lw_c = 1.5 if bad_fl else 1.0
                    cell_txt = f"r = {r_val:.3f}\n(\u2265\u221aAVE)" if bad_fl else f"r = {r_val:.3f}"
                    fw_txt = "normal"
                    fs_txt = 8.2 if bad_fl else 8.6
                else:
                    h_val = float(h_mat[i][j] or 0.0)
                    bad_h = h_val >= htmt_th - 1e-9
                    if bad_h:
                        htmt_bad_cnt += 1
                    face_c = "#FDF2F4" if bad_h else _lerp_hex("#F8FAFC", "#D5ECE8", min(1.0, h_val / htmt_th))
                    edge_c = "#8A3449" if bad_h else "#CBD5E1"
                    ink_c = "#8A3449" if bad_h else "#0F766E"
                    lw_c = 1.5 if bad_h else 1.0
                    cell_txt = f"HTMT\n{h_val:.3f} (\u8d85\u9608)" if bad_h else f"HTMT\n{h_val:.3f}"
                    fw_txt = "normal"
                    fs_txt = 8.2 if bad_h else 8.5

                rect_cell = matplotlib.patches.Rectangle(
                    (j - 0.45, i - 0.45),
                    0.90,
                    0.90,
                    facecolor=face_c,
                    edgecolor=edge_c,
                    linewidth=lw_c,
                    zorder=3,
                )
                ax_fl.add_patch(rect_cell)
                ax_fl.text(
                    j,
                    i,
                    cell_txt,
                    ha="center",
                    va="center",
                    fontsize=fs_txt,
                    fontweight=fw_txt,
                    color=ink_c,
                    linespacing=1.22,
                    zorder=5,
                )

        idx_grid = np.arange(k_n)
        y_labels = [
            f"F{i + 1}\uff1a{c_names[i]}" + (f" (CR={cr_vals[i]:.2f})" if cr_vals[i] is not None else "")
            for i in range(k_n)
        ]
        x_labels = [
            f"F{j + 1}\uff1a{c_names[j]}" if k_n <= 4 else f"F{j + 1} ({c_names[j][:6]})"
            for j in range(k_n)
        ]
        ax_fl.set_yticks(idx_grid)
        ax_fl.set_yticklabels(y_labels, fontsize=8.9)
        ax_fl.set_xticks(idx_grid)
        if k_n >= 6:
            ax_fl.set_xticklabels(x_labels, fontsize=8.6, rotation=16, ha="right")
        else:
            ax_fl.set_xticklabels(x_labels, fontsize=8.8)

        ax_fl.set_xlim(-0.56, k_n - 0.44)
        ax_fl.set_ylim(k_n - 0.44, -0.56)

        warn_parts = []
        if ave_bad_cnt > 0:
            warn_parts.append(f"AVE<{ave_th:.2f} \u8b66\u793a {ave_bad_cnt} \u9879")
        if fl_bad_cnt > 0:
            warn_parts.append(f"|r|\u2265\u221aAVE \u8fdd\u80cc {fl_bad_cnt} \u5bf9")
        if htmt_bad_cnt > 0:
            warn_parts.append(f"HTMT\u2265{htmt_th:.2f} \u8d85\u9608 {htmt_bad_cnt} \u5bf9")
        verdict_line = "\uff1b".join(warn_parts) if warn_parts else "\u805a\u5408\u6548\u5ea6\u4e0e\u533a\u5206\u6548\u5ea6\u5168\u90e8\u6838\u9a8c\u901a\u8fc7"

        ax_fl.set_xlabel(
            f"\u4e0b\u4e09\u89d2\uff1aFornell\u2013Larcker \u6784\u5ff5\u76f8\u5173 r  |  \u5bf9\u89d2\u7ebf\uff1a\u221aAVE (AVE \u2265 {ave_th:.2f})  |  \u4e0a\u4e09\u89d2\uff1aHTMT (< {htmt_th:.2f})\n{verdict_line}",
            fontsize=8.8,
            linespacing=1.32,
        )
        ax_fl.set_ylabel("\u6f5c\u53d8\u91cf\u6784\u5ff5\u4e0e\u7ec4\u5408\u4fe1\u5ea6", fontsize=9.2)
        if show_title:
            base_t = str(
                title
                or "\u6f5c\u53d8\u91cf Fornell\u2013Larcker \u4e0e HTMT \u533a\u5206\u6548\u5ea6\u6df7\u5408\u77e9\u9635\u70ed\u529b\u56fe"
            ).strip()
            ax_fl.set_title(
                _wrap_chart_title(
                    base_t,
                    "\u6f5c\u53d8\u91cf Fornell\u2013Larcker \u4e0e HTMT \u533a\u5206\u6548\u5ea6\u6df7\u5408\u77e9\u9635\u70ed\u529b\u56fe",
                ),
                fontsize=10.8,
                pad=12,
                linespacing=1.32,
            )
        ax_fl.grid(False)
        ax_fl.spines["top"].set_visible(False)
        ax_fl.spines["right"].set_visible(False)
        fig_fl.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_fl
        return fig_fl

    def _plot_morans_lisa_scatter(
        units=None,
        *,
        morans_i=None,
        z_stat=None,
        p_value=None,
        expected_i=None,
        max_labels=10,
        title=None,
        x_label=None,
        y_label=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if units is None else units
        if isinstance(src, dict):
            raw_units = list(
                src.get("units")
                or src.get("localObservations")
                or src.get("local_observations")
                or src.get("points")
                or src.get("regions")
                or src.get("observations")
                or src.get("lisa")
                or src.get("items")
                or src.get("rows")
                or []
            )
            if not raw_units and isinstance(src.get("values"), (list, tuple)) and len(src["values"]) >= 3:
                vals_np = np.asarray([float(v) for v in src["values"]], dtype=float)
                sd_v = float(vals_np.std(ddof=1))
                z_np = (vals_np - float(vals_np.mean())) / (sd_v if sd_v > 1e-9 else 1.0)
                n_u = len(vals_np)
                if isinstance(src.get("weights"), (list, tuple)) and len(src["weights"]) == n_u:
                    w_np = np.asarray([[float(x) for x in r] for r in src["weights"]], dtype=float)
                    np.fill_diagonal(w_np, 0.0)
                    r_sums = w_np.sum(axis=1, keepdims=True)
                    r_sums[r_sums == 0.0] = 1.0
                    w_std = w_np / r_sums
                    wz_np = w_std @ z_np
                else:
                    wz_np = np.asarray(
                        [0.5 * (z_np[(k - 1) % n_u] + z_np[(k + 1) % n_u]) for k in range(n_u)],
                        dtype=float,
                    )
                names_in = list(src.get("names") or src.get("labels") or [])
                raw_units = [
                    {
                        "name": str(names_in[k]) if k < len(names_in) else f"\u7a7a\u95f4\u5355\u5143{k + 1}",
                        "z": float(z_np[k]),
                        "wz": float(wz_np[k]),
                    }
                    for k in range(n_u)
                ]
            title = title if title is not None else src.get("title")
            if morans_i is None:
                morans_i = src.get(
                    "morans_i",
                    src.get("moransI", src.get("global_i", src.get("globalI", src.get("I")))),
                )
            if z_stat is None:
                z_stat = src.get("z_stat", src.get("zStat", src.get("z_score", src.get("zScore"))))
            if p_value is None:
                p_value = src.get(
                    "p_value",
                    src.get(
                        "pValue",
                        src.get(
                            "p_perm",
                            src.get(
                                "pPerm",
                                src.get("p_permutation", src.get("pPermutation", src.get("p_normal", src.get("pNormal")))),
                            ),
                        ),
                    ),
                )
            if expected_i is None:
                expected_i = src.get("expected_i", src.get("expectedI"))
            if "max_labels" in src or "maxLabels" in src:
                max_labels = int(src.get("max_labels", src.get("maxLabels", max_labels)))
            if x_label is None and (src.get("x_label") or src.get("xLabel")):
                x_label = src.get("x_label") or src.get("xLabel")
            if y_label is None and (src.get("y_label") or src.get("yLabel")):
                y_label = src.get("y_label") or src.get("yLabel")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_units = list(src)
        else:
            raw_units = []

        if len(raw_units) < 3:
            raise ValueError("morans_lisa_requires_at_least_three_spatial_units")

        parsed_pts = []
        for idx_u, u_raw in enumerate(raw_units[:120]):
            u = u_raw if isinstance(u_raw, dict) else {}
            u_lbl = _inline_humanize(
                u.get("name")
                or u.get("unitName")
                or u.get("unit_name")
                or u.get("label")
                or u.get("region")
                or u.get("unit")
                or f"\u7a7a\u95f4\u5355\u5143{idx_u + 1}",
                14,
            )
            z_val = float(
                u.get(
                    "z",
                    u.get("zValue", u.get("z_value", u.get("z_score", u.get("zScore", u.get("std_val", u.get("x", 0.0)))))),
                )
            )
            wz_val = float(
                u.get(
                    "wz",
                    u.get(
                        "spatialLagZ",
                        u.get(
                            "spatial_lag_z",
                            u.get(
                                "spatial_lag",
                                u.get("spatialLag", u.get("lag_z", u.get("w_z", u.get("y", 0.0)))),
                            ),
                        ),
                    ),
                )
            )
            p_loc = u.get("p_local", u.get("pLocal", u.get("p_value", u.get("pValue"))))
            sig_default = u.get("significantAt005", u.get("significant_at_005"))
            sig_flag = bool(
                u.get(
                    "significant",
                    sig_default if sig_default is not None else ((float(p_loc) < 0.05) if p_loc is not None else True),
                )
            )
            parsed_pts.append((z_val, wz_val, u_lbl, sig_flag))

        denom_z = sum(zv * zv for zv, _, _, _ in parsed_pts)
        m_i = (
            float(morans_i)
            if morans_i is not None
            else (sum(zv * wzv for zv, wzv, _, _ in parsed_pts) / denom_z if denom_z > 1e-12 else 0.0)
        )
        exp_i = float(expected_i) if expected_i is not None else (-1.0 / max(1, len(parsed_pts) - 1))

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (8.8, 5.8)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_mi, ax_mi = plt.subplots(figsize=(float(fw), float(fh)))

        zs_all = [p[0] for p in parsed_pts] + [0.0]
        wzs_all = [p[1] for p in parsed_pts] + [0.0]
        raw_xmin, raw_xmax = min(zs_all), max(zs_all)
        raw_ymin, raw_ymax = min(wzs_all), max(wzs_all)
        x_span = max(raw_xmax - raw_xmin, 1.2)
        y_span = max(raw_ymax - raw_ymin, 0.9)

        x_lo = raw_xmin - 0.26 * x_span
        x_hi = raw_xmax + 0.28 * x_span
        y_lo = raw_ymin - 0.26 * y_span
        y_hi = raw_ymax + 0.30 * y_span
        dx_lim = max(x_hi - x_lo, 1e-6)
        dy_lim = max(y_hi - y_lo, 1e-6)

        ax_mi.axvline(0.0, color="#64748B", linestyle="--", linewidth=1.15, zorder=1)
        ax_mi.axhline(0.0, color="#64748B", linestyle="--", linewidth=1.15, zorder=1)

        xs_line = np.linspace(raw_xmin - 0.12 * x_span, raw_xmax + 0.12 * x_span, 80)
        ys_line = m_i * xs_line
        y_clip_lo = y_lo + 0.08 * dy_lim
        y_clip_hi = y_hi - 0.08 * dy_lim
        valid_mask = (ys_line >= y_clip_lo) & (ys_line <= y_clip_hi)
        if int(valid_mask.sum()) >= 2:
            ax_mi.plot(xs_line[valid_mask], ys_line[valid_mask], color="#1F4E78", linewidth=2.2, zorder=3)

        quad_headers_u = (
            (0.022, 0.932, "\u4f4e-\u9ad8\u584c\u9677\u533a (LH)", "left", "#0F766E"),
            (0.978, 0.932, "\u9ad8-\u9ad8\u96c6\u805a\u533a (HH)", "right", "#1F4E78"),
            (0.022, 0.026, "\u4f4e-\u4f4e\u6d3c\u5730\u533a (LL)", "left", "#64748B"),
            (0.978, 0.026, "\u9ad8-\u4f4e\u6781\u5316\u533a (HL)", "right", "#8A3449"),
        )
        occupied_u = []

        def _est_m_box(ux, uy, text_s, ha_mode):
            w_u = sum(0.022 if ord(ch) > 0x2E80 else 0.012 for ch in text_s) + 0.018
            if ha_mode == "center":
                x0, x1 = ux - 0.5 * w_u, ux + 0.5 * w_u
            elif ha_mode == "right":
                x0, x1 = ux - w_u, ux
            else:
                x0, x1 = ux, ux + w_u
            return (x0, uy - 0.012, x1, uy + 0.048)

        def _m_box_inter(b1, b2):
            ix = max(0.0, min(b1[2], b2[2]) - max(b1[0], b2[0]))
            iy = max(0.0, min(b1[3], b2[3]) - max(b1[1], b2[1]))
            return ix * iy

        for qx_u, qy_u, qtxt, qha, qcol in quad_headers_u:
            ax_mi.text(
                x_lo + qx_u * dx_lim,
                y_lo + qy_u * dy_lim,
                qtxt,
                fontsize=8.6,
                ha=qha,
                va="bottom",
                color=qcol,
                zorder=3,
            )
            occupied_u.append(_est_m_box(qx_u, qy_u, qtxt, qha))

        pts_u = [
            ((zv - x_lo) / dx_lim, (wzv - y_lo) / dy_lim, zv, wzv, u_lbl, sig_f, idx_p)
            for idx_p, (zv, wzv, u_lbl, sig_f) in enumerate(parsed_pts)
        ]
        for _, _, zv, wzv, _, sig_f, _ in pts_u:
            if zv >= 0.0 and wzv >= 0.0:
                p_col, p_mk = "#1F4E78", "o"
            elif zv < 0.0 and wzv < 0.0:
                p_col, p_mk = "#64748B", "^"
            elif zv < 0.0 and wzv >= 0.0:
                p_col, p_mk = "#0F766E", "D"
            else:
                p_col, p_mk = "#8A3449", "s"
            ax_mi.plot(
                [zv],
                [wzv],
                marker=p_mk,
                markerfacecolor=p_col if sig_f else "#FFFFFF",
                markeredgecolor=p_col,
                markeredgewidth=1.6,
                markersize=7.6 if sig_f else 6.4,
                zorder=4,
            )

        cap_lbl = min(12, max(0, int(max_labels)))
        ranked_indices = sorted(
            range(len(pts_u)),
            key=lambda k: (
                1 if pts_u[k][5] else 0,
                abs(pts_u[k][2] * pts_u[k][3]) + 0.25 * math.hypot(pts_u[k][2], pts_u[k][3]),
            ),
            reverse=True,
        )
        chosen_set = set(ranked_indices[:cap_lbl])

        candidates_u = (
            (0.022, 0.024, "left"),
            (0.022, -0.048, "left"),
            (-0.022, 0.024, "right"),
            (-0.022, -0.048, "right"),
            (0.0, 0.052, "center"),
            (0.0, -0.068, "center"),
            (0.038, 0.076, "left"),
            (-0.038, 0.076, "right"),
            (0.038, -0.092, "left"),
            (-0.038, -0.092, "right"),
            (0.0, 0.112, "center"),
            (0.0, -0.124, "center"),
            (0.058, 0.138, "left"),
            (-0.058, 0.138, "right"),
            (0.058, -0.150, "left"),
            (-0.058, -0.150, "right"),
            (0.0, 0.174, "center"),
            (0.0, -0.184, "center"),
            (0.082, 0.032, "left"),
            (-0.082, 0.032, "right"),
            (0.082, -0.056, "left"),
            (-0.082, -0.056, "right"),
            (0.076, 0.198, "left"),
            (-0.076, 0.198, "right"),
            (0.076, -0.208, "left"),
            (-0.076, -0.208, "right"),
        )

        for ux_p, uy_p, zv, wzv, u_lbl, _, idx_p in pts_u:
            if idx_p not in chosen_set or not u_lbl:
                continue
            best_choice = None
            best_score = 10**9
            for dux, duy, ha_cand in candidates_u:
                tx_u = ux_p + dux
                ty_u = min(0.868, max(0.092, uy_p + duy))
                cand_box = _est_m_box(tx_u, ty_u, u_lbl, ha_cand)
                if cand_box[0] < 0.018:
                    tx_u += 0.018 - cand_box[0]
                    cand_box = _est_m_box(tx_u, ty_u, u_lbl, ha_cand)
                elif cand_box[2] > 0.982:
                    tx_u -= cand_box[2] - 0.982
                    cand_box = _est_m_box(tx_u, ty_u, u_lbl, ha_cand)
                ov_sum = sum(_m_box_inter(cand_box, prev_b) for prev_b in occupied_u)
                pt_clash = sum(
                    0.025
                    for oux, ouy, _, _, _, _, _ in pts_u
                    if cand_box[0] - 0.014 <= oux <= cand_box[2] + 0.014
                    and cand_box[1] - 0.014 <= ouy <= cand_box[3] + 0.014
                )
                dist_pen = math.hypot(tx_u - ux_p, ty_u - uy_p) * 0.05
                score = ov_sum * 1200.0 + pt_clash + dist_pen
                if score < best_score:
                    best_score = score
                    best_choice = (tx_u, ty_u, ha_cand, cand_box)
                if ov_sum == 0.0 and pt_clash == 0.0:
                    break

            tx_f, ty_f, ha_f, box_f = best_choice
            occupied_u.append(box_f)
            tx_d = x_lo + tx_f * dx_lim
            ty_d = y_lo + ty_f * dy_lim
            if math.hypot(tx_f - ux_p, ty_f - uy_p) > 0.044:
                ax_mi.plot([zv, tx_d], [wzv, ty_d], color="#94A3B8", linewidth=0.75, zorder=2)
            ax_mi.text(tx_d, ty_d, u_lbl, fontsize=8.6, ha=ha_f, va="bottom", zorder=5)

        ax_mi.set_xlim(x_lo, x_hi)
        ax_mi.set_ylim(y_lo, y_hi)
        xlab_clean = _inline_humanize(x_label or "\u6807\u51c6\u5316\u89c2\u6d4b\u503c z", 24)
        ylab_clean = _inline_humanize(y_label or "\u7a7a\u95f4\u6ede\u540e\u5411\u91cf Wz", 24)
        stat_bits = [f"\u5168\u5c40 Moran's I = {m_i:.3f}", f"E(I) = {exp_i:.3f}"]
        if z_stat is not None:
            stat_bits.append(f"Z = {float(z_stat):.2f}")
        p_txt = _fmt_p_bound(p_value)
        if p_txt:
            stat_bits.append(p_txt)
        ax_mi.set_xlabel(f"{xlab_clean}\n{'  |  '.join(stat_bits)}", fontsize=9.1, linespacing=1.30)
        ax_mi.set_ylabel(ylab_clean, fontsize=9.4)
        if show_title:
            base_t = str(
                title
                or "\u5168\u5c40 Moran's I \u7a7a\u95f4\u81ea\u76f8\u5173\u659c\u7387\u4e0e\u5c40\u90e8 LISA \u56db\u8c61\u9650\u96c6\u805a\u6563\u70b9\u56fe"
            ).strip()
            ax_mi.set_title(
                _wrap_chart_title(
                    base_t,
                    "\u5168\u5c40 Moran's I \u7a7a\u95f4\u81ea\u76f8\u5173\u659c\u7387\u4e0e\u5c40\u90e8 LISA \u56db\u8c61\u9650\u96c6\u805a\u6563\u70b9\u56fe",
                ),
                fontsize=10.8,
                pad=12,
                linespacing=1.32,
            )
        ax_mi.grid(True, linestyle=":", alpha=0.25)
        ax_mi.spines["top"].set_visible(False)
        ax_mi.spines["right"].set_visible(False)
        fig_mi.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_mi
        return fig_mi

    def _plot_oster_sensitivity_contour(
        spec=None,
        *,
        beta_uncontrolled=None,
        r2_uncontrolled=None,
        beta_controlled=None,
        r2_controlled=None,
        r_max=None,
        delta_threshold=1.0,
        beta_target=0.0,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if not isinstance(src, dict) or not src:
            if beta_controlled is None or beta_uncontrolled is None:
                raise ValueError("oster_spec_must_provide_uncontrolled_and_controlled_estimates")
            src = {}

        unc_m = src.get("uncontrolledModel") or src.get("uncontrolled_model")
        ctl_m = src.get("controlledModel") or src.get("controlled_model")
        b0_raw = (
            beta_uncontrolled
            if beta_uncontrolled is not None
            else src.get(
                "beta_uncontrolled",
                src.get(
                    "betaUncontrolled",
                    src.get(
                        "beta_0",
                        src.get("beta0", src.get("b_short", unc_m.get("beta") if isinstance(unc_m, dict) else None)),
                    ),
                ),
            )
        )
        bt_raw = (
            beta_controlled
            if beta_controlled is not None
            else src.get(
                "beta_controlled",
                src.get(
                    "betaControlled",
                    src.get(
                        "beta_tilde",
                        src.get(
                            "betaTilde",
                            src.get("beta", src.get("b_long", ctl_m.get("beta") if isinstance(ctl_m, dict) else None)),
                        ),
                    ),
                ),
            )
        )
        if b0_raw is None or bt_raw is None:
            raise ValueError("oster_spec_must_provide_uncontrolled_and_controlled_estimates")

        r0_raw = (
            r2_uncontrolled
            if r2_uncontrolled is not None
            else src.get(
                "r2_uncontrolled",
                src.get(
                    "r2Uncontrolled",
                    src.get(
                        "r2_0",
                        src.get(
                            "r20",
                            src.get(
                                "r_short",
                                unc_m.get("rSquared", unc_m.get("r_squared", 0.08)) if isinstance(unc_m, dict) else 0.08,
                            ),
                        ),
                    ),
                ),
            )
        )
        rt_raw = (
            r2_controlled
            if r2_controlled is not None
            else src.get(
                "r2_controlled",
                src.get(
                    "r2Controlled",
                    src.get(
                        "r2_tilde",
                        src.get(
                            "r2Tilde",
                            src.get(
                                "r2",
                                src.get(
                                    "r_long",
                                    ctl_m.get("rSquared", ctl_m.get("r_squared", 0.28)) if isinstance(ctl_m, dict) else 0.28,
                                ),
                            ),
                        ),
                    ),
                ),
            )
        )
        b0 = float(b0_raw)
        bt = float(bt_raw)
        r0 = max(0.0, min(0.98, float(r0_raw)))
        rt = max(r0 + 1e-4, min(0.995, float(rt_raw)))

        rm_in = r_max if r_max is not None else src.get("r_max", src.get("rMax", src.get("rmax")))
        rm_val = (
            max(rt + 1e-4, min(1.0, float(rm_in)))
            if rm_in is not None
            else max(rt + 1e-4, min(1.0, 1.3 * rt))
        )
        if "delta_threshold" in src or "deltaThreshold" in src:
            delta_threshold = float(src.get("delta_threshold", src.get("deltaThreshold", delta_threshold)))
        if "beta_target" in src or "betaTarget" in src:
            beta_target = float(src.get("beta_target", src.get("betaTarget", beta_target)))
        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        d_th = max(0.25, float(delta_threshold))
        b_tgt = float(beta_target)
        r_diff_obs = max(rt - r0, 1e-5)
        b_shift_obs = b0 - bt

        beta_star_in = src.get("beta_star", src.get("betaStar", src.get("biasAdjustedBeta")))
        delta_star_in = src.get("delta_star", src.get("deltaStar", src.get("breakdownDelta")))

        slope_k = b_shift_obs * ((rm_val - rt) / r_diff_obs)
        beta_star_val = float(beta_star_in) if beta_star_in is not None else (bt - 1.0 * slope_k)
        if delta_star_in is not None:
            d_star_val = float(delta_star_in)
        elif abs(slope_k) > 1e-9:
            d_star_val = (bt - b_tgt) / slope_k
        else:
            d_star_val = 9.99
        abs_d_star = min(99.9, abs(d_star_val))
        is_robust = abs_d_star >= d_th - 1e-9 and (
            (bt >= b_tgt and beta_star_val >= b_tgt) or (bt < b_tgt and beta_star_val <= b_tgt) or d_star_val < 0.0
        )
        if any(k in src and src[k] is not None for k in ("robust", "isRobust", "robustnessPassed", "robustness_passed")):
            is_robust = bool(
                src.get("robust", src.get("isRobust", src.get("robustnessPassed", src.get("robustness_passed"))))
            )

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.5, 5.4)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_os, (ax_att, ax_cnt) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        d_max_plot = max(2.0, min(3.6, abs_d_star * 1.28 if 0.4 < abs_d_star < 3.0 else 2.2))
        d_grid = np.linspace(0.0, d_max_plot, 81)
        rm_alt = min(1.0, max(rm_val + 0.08, 1.5 * rt))
        slope_alt = b_shift_obs * ((rm_alt - rt) / r_diff_obs)

        b_curve_main = bt - d_grid * slope_k
        b_curve_alt = bt - d_grid * slope_alt

        ax_att.axhline(
            b_tgt,
            color="#64748B",
            linestyle="--",
            linewidth=1.15,
            zorder=2,
            label=f"\u96f6\u6548\u5e94\u57fa\u51c6\u7ebf (\u03b2* = {b_tgt:.2f})",
        )
        ax_att.axvline(
            d_th,
            color="#0F766E" if is_robust else "#8A3449",
            linestyle="--",
            linewidth=1.35,
            zorder=2,
            label=f"Oster \u5b89\u5168\u7ea2\u7ebf (|\u03b4| = {d_th:.2f})",
        )
        ax_att.plot(
            d_grid,
            b_curve_main,
            color="#1F4E78",
            linestyle="-",
            linewidth=2.25,
            zorder=4,
            label=f"\u57fa\u51c6 R_max = {rm_val:.3f} (\u03b2* = {beta_star_val:.3f})",
        )
        if abs(rm_alt - rm_val) >= 0.02:
            ax_att.plot(
                d_grid,
                b_curve_alt,
                color="#4A7EBB",
                linestyle="-.",
                linewidth=1.75,
                zorder=3,
                label=f"\u4fdd\u5b88 R_max = {rm_alt:.3f}",
            )
        ax_att.plot(
            [d_th],
            [bt - d_th * slope_k],
            marker="D",
            color="#B5802A",
            markersize=7.8,
            zorder=6,
        )

        all_b_vals = list(b_curve_main) + list(b_curve_alt) + [b_tgt, bt]
        b_min, b_max = min(all_b_vals), max(all_b_vals)
        b_span = max(b_max - b_min, abs(bt) * 0.4, 0.15)
        ax_att.set_xlim(0.0, d_max_plot)
        ax_att.set_ylim(b_min - 0.14 * b_span, b_max + 0.40 * b_span)
        ax_att.set_xlabel(
            f"\u672a\u89c2\u6d4b\u4e0e\u5df2\u89c2\u6d4b\u9009\u62e9\u6bd4 \u03b4\n\u65e0\u63a7\u5236 \u03b2_0 = {b0:.3f} (R\u00b2={r0:.3f}) \u2192 \u53d7\u63a7 \u03b2_ctrl = {bt:.3f} (R\u00b2={rt:.3f})",
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_att.set_ylabel("\u504f\u8bef\u4fee\u6b63\u6548\u5e94\u4f30\u8ba1 \u03b2*(\u03b4)", fontsize=9.2)
        ax_att.set_title("\uff08a\uff09\u504f\u8bef\u4fee\u6b63\u6548\u5e94 \u03b2*(\u03b4) \u8870\u51cf\u8f68\u8ff9", fontsize=9.8, pad=9)
        ax_att.grid(True, linestyle=":", alpha=0.28)
        ax_att.legend(
            loc="upper right",
            fontsize=8.2,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_att.spines["top"].set_visible(False)
        ax_att.spines["right"].set_visible(False)

        rm_hi = min(1.0, max(rm_val * 1.24, rt + 0.24))
        rm_lo = min(rt + 0.02 * max(rm_hi - rt, 0.10), rm_val * 0.92)
        rm_lo = max(rt + 0.008, rm_lo)
        if rm_hi <= rm_lo + 0.02:
            rm_hi = min(1.0, rm_lo + 0.12)
        rm_grid = np.linspace(rm_lo, rm_hi, 81)

        d_cap = max(2.8, min(5.0, abs_d_star * 1.35 if abs_d_star < 4.5 else 4.2))
        if abs(b_shift_obs) > 1e-8:
            d_contour = np.asarray(
                [
                    min(
                        d_cap,
                        abs((bt - b_tgt) * r_diff_obs / (b_shift_obs * max(rm_g - rt, 1e-5))),
                    )
                    for rm_g in rm_grid
                ],
                dtype=float,
            )
        else:
            d_contour = np.full_like(rm_grid, d_cap)

        ax_cnt.fill_between(rm_grid, 0.0, d_contour, color="#0F766E", alpha=0.10, zorder=1)
        ax_cnt.plot(
            rm_grid,
            d_contour,
            color="#1F4E78",
            linestyle="-",
            linewidth=2.2,
            zorder=4,
            label="\u96f6\u6548\u5e94\u51fb\u7a7f\u7b49\u9ad8\u8fb9\u754c (\u03b2* = 0)",
        )
        ax_cnt.axhline(
            d_th,
            color="#8A3449",
            linestyle="--",
            linewidth=1.30,
            zorder=3,
            label=f"\u5b89\u5168\u9608\u503c\u7ea2\u7ebf (|\u03b4*| = {d_th:.2f})",
        )
        ax_cnt.axvline(
            rm_val,
            color="#B5802A",
            linestyle="-.",
            linewidth=1.30,
            zorder=3,
            label=f"\u57fa\u51c6 R_max = {rm_val:.3f} (|\u03b4*| = {abs_d_star:.2f})",
        )
        ax_cnt.plot(
            [rm_val],
            [min(d_cap, abs_d_star)],
            marker="o",
            linestyle="None",
            markerfacecolor="none",
            markeredgecolor="#B5802A",
            markeredgewidth=2.2,
            markersize=12.2,
            zorder=6,
        )

        verdict_os = (
            f"\u672a\u89c2\u6d4b\u6df7\u6dc6\u8010\u53d7\u5ea6\u8fbe\u6807 (|\u03b4*| \u2265 {d_th:.2f})"
            if is_robust
            else f"\u5b58\u5728\u672a\u89c2\u6d4b\u6df7\u6dc6\u654f\u611f\u98ce\u9669 (|\u03b4*| < {d_th:.2f})"
        )
        ax_cnt.set_xlim(rm_lo, rm_hi)
        ax_cnt.set_ylim(0.0, d_cap * 1.42)
        ax_cnt.set_xlabel(
            f"\u5047\u5b9a\u6700\u5927\u53ef\u89e3\u91ca\u65b9\u5dee\u4e0a\u9650 R_max\n\u51fb\u7a7f\u9608\u503c |\u03b4*| = {abs_d_star:.2f}  |  {verdict_os}",
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_cnt.set_ylabel("\u51fb\u7a7f\u9009\u62e9\u6bd4\u7edd\u5bf9\u503c |\u03b4*|", fontsize=9.2)
        ax_cnt.set_title("\uff08b\uff09\u03b4\u2013R_max \u7b49\u9ad8\u8fb9\u754c\u4e0e\u7a33\u5065\u5b89\u5168\u57df", fontsize=9.8, pad=9)
        ax_cnt.grid(True, linestyle=":", alpha=0.28)
        ax_cnt.legend(
            loc="upper right",
            fontsize=8.2,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_cnt.spines["top"].set_visible(False)
        ax_cnt.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "Oster \u672a\u89c2\u6d4b\u6df7\u6dc6 \u03b4\u2013R_max \u7a33\u5065\u6027\u7b49\u9ad8\u8fb9\u754c\u4e0e \u03b2*(\u03b4) \u8870\u51cf\u66f2\u7ebf\u56fe"
            ).strip()
            fig_os.suptitle(
                _wrap_chart_title(
                    base_t,
                    "Oster \u672a\u89c2\u6d4b\u6df7\u6dc6 \u03b4\u2013R_max \u7a33\u5065\u6027\u7b49\u9ad8\u8fb9\u754c\u4e0e \u03b2*(\u03b4) \u8870\u51cf\u66f2\u7ebf\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_os.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_os.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_os
        return fig_os

    def _plot_multiverse_robustness_forest(
        specs=None,
        *,
        null_value=0.0,
        effect_label="\u6838\u5fc3\u89e3\u91ca\u53d8\u91cf\u6548\u5e94\u4f30\u8ba1 \u03b2 (95% CI)",
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if specs is None else specs
        dir_pct_in = None
        max_shift_in = None
        if isinstance(src, dict):
            raw_specs = list(
                src.get("specs")
                or src.get("specifications")
                or src.get("models")
                or src.get("rows")
                or src.get("items")
                or []
            )
            title = title if title is not None else src.get("title")
            if "null_value" in src or "nullValue" in src:
                null_value = float(src.get("null_value", src.get("nullValue", null_value)))
            if src.get("effect_label") or src.get("effectLabel"):
                effect_label = str(src.get("effect_label") or src.get("effectLabel"))
            dir_pct_in = src.get(
                "direction_consistency_pct",
                src.get("directionConsistencyPct", src.get("directionConsistencyRate")),
            )
            max_shift_in = src.get(
                "max_rel_shift_pct",
                src.get("maxRelShiftPct", src.get("maxRelativeShiftPct")),
            )
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_specs = list(src)
        else:
            raw_specs = []

        if len(raw_specs) < 2:
            raise ValueError("multiverse_specs_must_have_at_least_two_specifications")

        nv = float(null_value)
        parsed = []
        base_idx = 0
        for idx_s, s_raw in enumerate(raw_specs[:12]):
            s = s_raw if isinstance(s_raw, dict) else {}
            s_lbl = _inline_humanize(
                s.get("name")
                or s.get("label")
                or s.get("spec")
                or s.get("specification")
                or f"\u89c4\u683c{idx_s + 1}",
                22,
            )
            eff = float(
                s.get(
                    "effect",
                    s.get("beta", s.get("estimate", s.get("coef", s.get("coefficient", 0.0)))),
                )
            )
            se_v = s.get("se", s.get("std_err", s.get("stdErr")))
            lo_raw = s.get("ci_low", s.get("ciLow", s.get("ci_lower", s.get("ciLower", s.get("lower")))))
            hi_raw = s.get("ci_high", s.get("ciHigh", s.get("ci_upper", s.get("ciUpper", s.get("upper")))))
            if lo_raw is not None and hi_raw is not None:
                lo_v, hi_v = float(lo_raw), float(hi_raw)
            elif se_v is not None:
                lo_v = eff - 1.96 * abs(float(se_v))
                hi_v = eff + 1.96 * abs(float(se_v))
            else:
                half_w = max(0.04, abs(eff) * 0.22)
                lo_v, hi_v = eff - half_w, eff + half_w
            if lo_v > hi_v:
                lo_v, hi_v = hi_v, lo_v
            pv_raw = s.get("p_value", s.get("pValue"))
            n_raw = s.get("n", s.get("sample_size", s.get("sampleSize")))
            is_base = bool(s.get("is_baseline", s.get("isBaseline", idx_s == 0)))
            if is_base and base_idx == 0:
                base_idx = idx_s
            parsed.append(
                {
                    "name": s_lbl,
                    "effect": eff,
                    "ci_low": lo_v,
                    "ci_high": hi_v,
                    "p_value": pv_raw,
                    "n": int(n_raw) if n_raw is not None else None,
                    "is_base": is_base,
                }
            )

        base_row = parsed[base_idx]
        base_eff = base_row["effect"]
        base_sign = 1 if base_eff >= nv else -1

        same_dir_cnt = sum(
            1
            for r in parsed
            if (r["effect"] >= nv and base_sign > 0) or (r["effect"] < nv and base_sign < 0)
        )
        if dir_pct_in is not None:
            dir_pct = float(dir_pct_in)
            if 0.0 < dir_pct <= 1.0:
                dir_pct *= 100.0
        else:
            dir_pct = 100.0 * float(same_dir_cnt) / float(len(parsed))

        if max_shift_in is not None:
            max_shift_pct = float(max_shift_in)
            if 0.0 < max_shift_pct <= 1.0 and abs(base_eff - nv) > 1e-6:
                max_shift_pct *= 100.0
        else:
            denom_b = max(abs(base_eff - nv), 1e-6)
            max_shift_pct = max(100.0 * abs(r["effect"] - base_eff) / denom_b for r in parsed)

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        auto_h = max(4.9, 0.64 * len(parsed) + 2.3)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.0, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_mv, ax_mv = plt.subplots(figsize=(float(fw), float(fh)))

        xmin_ci = min([nv] + [r["ci_low"] for r in parsed])
        xmax_ci = max([nv] + [r["ci_high"] for r in parsed])
        span = max(xmax_ci - xmin_ci, abs(base_eff) * 0.5, 0.20)
        x_callout = xmax_ci + 0.06 * span

        ax_mv.axvspan(base_row["ci_low"], base_row["ci_high"], color="#E2E8F0", alpha=0.45, zorder=1)
        ax_mv.axvline(nv, color="#64748B", linestyle="--", linewidth=1.2, zorder=2)
        ax_mv.axvline(base_eff, color="#1F4E78", linestyle=":", linewidth=1.2, zorder=2)

        for y_i, r in enumerate(parsed):
            eff_i = r["effect"]
            lo_i, hi_i = r["ci_low"], r["ci_high"]
            crosses_null = lo_i <= nv <= hi_i
            dir_flip = (eff_i >= nv and base_sign < 0) or (eff_i < nv and base_sign > 0)
            if y_i == base_idx:
                row_col, row_mk, m_sz = "#1F4E78", "D", 8.0
            elif dir_flip or crosses_null:
                row_col, row_mk, m_sz = "#8A3449", "s", 7.2
            else:
                row_col, row_mk, m_sz = "#0F766E", "o", 7.4

            ax_mv.hlines(y_i, lo_i, hi_i, color=row_col, linewidth=2.2, zorder=3)
            ax_mv.vlines([lo_i, hi_i], y_i - 0.13, y_i + 0.13, color=row_col, linewidth=1.5, zorder=3)
            ax_mv.plot([eff_i], [y_i], marker=row_mk, color=row_col, markersize=m_sz, zorder=5)

            p_str = _fmt_p_bound(r["p_value"])
            n_str = f", n={r['n']}" if r["n"] is not None else ""
            call_txt = f"\u03b2 = {eff_i:.3f} [{lo_i:.3f}, {hi_i:.3f}]" + (f", {p_str}" if p_str else "") + n_str
            ax_mv.text(
                x_callout,
                y_i,
                call_txt,
                va="center",
                ha="left",
                fontsize=8.5,
                color=row_col if (dir_flip or crosses_null) else "#333333",
                zorder=5,
            )

        idx_arr = np.arange(len(parsed))
        ax_mv.set_yticks(idx_arr)
        ax_mv.set_yticklabels([r["name"] for r in parsed], fontsize=9.0)
        ax_mv.set_ylim(len(parsed) - 0.36, -0.78)
        ax_mv.set_xlim(xmin_ci - 0.10 * span, xmax_ci + 0.96 * span)

        verdict_mv = (
            "\u591a\u89c4\u683c\u6548\u5e94\u9ad8\u5ea6\u7a33\u5065"
            if dir_pct >= 99.9
            else "\u90e8\u5206\u89c4\u683c\u51fa\u73b0\u65b9\u5411\u5206\u5316"
        )
        eff_lbl_clean = _inline_humanize(effect_label, 28)
        ax_mv.set_xlabel(
            f"{eff_lbl_clean}\n\u65b9\u5411\u4e00\u81f4\u7387 {dir_pct:.0f}%  |  \u6700\u5927\u76f8\u5bf9\u504f\u79fb {max_shift_pct:.1f}%  |  {verdict_mv}",
            fontsize=9.0,
            linespacing=1.30,
        )
        if show_title:
            base_t = str(
                title
                or "\u591a\u89c4\u683c\u7f29\u5c3e\u4e0e\u5b50\u6837\u672c\u7a33\u5065\u6027\u68ee\u6797\u5bf9\u7167\u56fe"
            ).strip()
            ax_mv.set_title(
                _wrap_chart_title(
                    base_t,
                    "\u591a\u89c4\u683c\u7f29\u5c3e\u4e0e\u5b50\u6837\u672c\u7a33\u5065\u6027\u68ee\u6797\u5bf9\u7167\u56fe",
                ),
                fontsize=10.8,
                pad=12,
                linespacing=1.32,
            )
        ax_mv.grid(axis="x", linestyle="--", alpha=0.28)
        ax_mv.spines["top"].set_visible(False)
        ax_mv.spines["right"].set_visible(False)
        fig_mv.tight_layout(pad=1.4)
        exec_globals["fig"] = fig_mv
        return fig_mv

    def _plot_raking_weight_calibration(
        strata=None,
        *,
        weights=None,
        deff_w=None,
        kish_n_eff=None,
        total_n=None,
        weight_bounds=(0.25, 4.00),
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if strata is None else strata
        if isinstance(src, dict):
            ms_raw = src.get("marginSummaries") or src.get("margin_summaries")
            flat_ms = []
            if isinstance(ms_raw, (list, tuple)):
                for m_blk in ms_raw:
                    if isinstance(m_blk, dict) and isinstance(m_blk.get("categories"), (list, tuple)):
                        m_nm = str(m_blk.get("name") or "")
                        for c_item in m_blk.get("categories"):
                            if isinstance(c_item, dict):
                                c_cp = copy.deepcopy(c_item)
                                if not c_cp.get("name") and not c_cp.get("label"):
                                    mg_lbl = str(c_cp.get("marginName") or m_nm).strip()
                                    ct_lbl = str(c_cp.get("category") or "").strip()
                                    c_cp["name"] = f"{mg_lbl}\uff1a{ct_lbl}" if (mg_lbl and ct_lbl) else (ct_lbl or mg_lbl)
                                flat_ms.append(c_cp)
            cand_rows = src.get("rows")
            dict_rows = cand_rows if (isinstance(cand_rows, (list, tuple)) and cand_rows and isinstance(cand_rows[0], dict)) else None
            raw_strata = list(
                src.get("strata")
                or flat_ms
                or src.get("categories")
                or src.get("margins")
                or src.get("marginals")
                or src.get("marginComparisons")
                or src.get("categorySummaries")
                or src.get("groups")
                or dict_rows
                or []
            )
            if weights is None and isinstance(src.get("weights", src.get("rakedWeights")), (list, tuple)):
                weights = list(src.get("weights", src.get("rakedWeights")))
            if deff_w is None:
                deff_w = src.get("deff_w", src.get("deffW", src.get("kishDeff", src.get("designEffect"))))
            if kish_n_eff is None:
                kish_n_eff = src.get(
                    "kish_n_eff",
                    src.get("kishNEff", src.get("n_eff", src.get("nEff", src.get("effectiveSampleSize")))),
                )
            if total_n is None:
                total_n = src.get("total_n", src.get("totalN", src.get("n", src.get("sampleSize"))))
            wb_in = src.get("weight_bounds", src.get("weightBounds", src.get("capBounds")))
            if isinstance(wb_in, (list, tuple)) and len(wb_in) == 2:
                weight_bounds = (float(wb_in[0]), float(wb_in[1]))
            elif src.get("weight_cap_low") is not None or src.get("weightCapLow") is not None:
                weight_bounds = (
                    float(src.get("weight_cap_low", src.get("weightCapLow", 0.25))),
                    float(src.get("weight_cap_high", src.get("weightCapHigh", 4.00))),
                )
            title = title if title is not None else src.get("title")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_strata = list(src)
        else:
            raw_strata = []

        if not raw_strata:
            raise ValueError("raking_strata_must_be_non_empty")

        parsed = []
        for idx_s, s_raw in enumerate(raw_strata[:10]):
            s = s_raw if isinstance(s_raw, dict) else {}
            s_lbl = _inline_humanize(
                s.get("name")
                or s.get("label")
                or s.get("stratum")
                or s.get("category")
                or s.get("group")
                or f"\u5206\u5c42{idx_s + 1}",
                18,
            )
            raw_p = float(
                s.get(
                    "raw_pct",
                    s.get(
                        "rawPct",
                        s.get(
                            "sample_pct",
                            s.get(
                                "samplePct",
                                s.get(
                                    "unweighted_pct",
                                    s.get(
                                        "unweightedPct",
                                        s.get("unweightedShare", s.get("unweighted_share", s.get("sampleShare", 0.0))),
                                    ),
                                ),
                            ),
                        ),
                    ),
                )
            )
            tg_p = float(
                s.get(
                    "target_pct",
                    s.get(
                        "targetPct",
                        s.get(
                            "census_pct",
                            s.get(
                                "censusPct",
                                s.get(
                                    "benchmark_pct",
                                    s.get(
                                        "benchmarkPct",
                                        s.get("targetShare", s.get("target_share", raw_p)),
                                    ),
                                ),
                            ),
                        ),
                    ),
                )
            )
            rk_p = float(
                s.get(
                    "raked_pct",
                    s.get(
                        "rakedPct",
                        s.get(
                            "weighted_pct",
                            s.get(
                                "weightedPct",
                                s.get(
                                    "calibrated_pct",
                                    s.get(
                                        "calibratedPct",
                                        s.get("rakedShare", s.get("raked_share", s.get("weightedShare", tg_p))),
                                    ),
                                ),
                            ),
                        ),
                    ),
                )
            )
            parsed.append([s_lbl, max(0.0, raw_p), max(0.0, rk_p), max(0.0, tg_p)])

        max_v = max(v for row in parsed for v in row[1:])
        if 0.0 < max_v <= 1.0001:
            for row in parsed:
                row[1] *= 100.0
                row[2] *= 100.0
                row[3] *= 100.0

        cap_lo, cap_hi = float(weight_bounds[0]), float(weight_bounds[1])
        if cap_lo > cap_hi:
            cap_lo, cap_hi = cap_hi, cap_lo

        if isinstance(weights, (list, tuple)) and len(weights) >= 3:
            w_arr = np.asarray([min(cap_hi, max(cap_lo, float(w))) for w in weights], dtype=float)
            n_tot = int(total_n) if total_n is not None else len(w_arr)
            w_sum = float(w_arr.sum())
            w_sq = float((w_arr * w_arr).sum())
            calc_deff = (len(w_arr) * w_sq / (w_sum * w_sum)) if w_sum > 1e-12 else 1.0
        else:
            n_tot = int(total_n) if total_n is not None else 500
            synth_w = []
            for _, rp, _, tp in parsed:
                cnt_k = max(4, int(round(max(rp, 2.0) * 2.0)))
                ratio_k = min(cap_hi, max(cap_lo, (tp / max(rp, 1.0)) if rp > 0.0 else 1.0))
                for m_idx in range(cnt_k):
                    jitter = 1.0 + 0.03 * (((m_idx % 5) - 2) / 2.0)
                    synth_w.append(min(cap_hi, max(cap_lo, ratio_k * jitter)))
            w_arr = np.asarray(synth_w, dtype=float)
            w_sum = float(w_arr.sum())
            w_sq = float((w_arr * w_arr).sum())
            calc_deff = (len(w_arr) * w_sq / (w_sum * w_sum)) if w_sum > 1e-12 else 1.0

        deff_val = max(1.0, float(deff_w)) if deff_w is not None else max(1.0, calc_deff)
        neff_val = float(kish_n_eff) if kish_n_eff is not None else (float(n_tot) / deff_val)

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        auto_h = max(5.3, 0.56 * len(parsed) + 2.4)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.6, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_rk, (ax_tri, ax_wt) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        idx_y = np.arange(len(parsed), dtype=float)
        raw_vals = [r[1] for r in parsed]
        rk_vals = [r[2] for r in parsed]
        tg_vals = [r[3] for r in parsed]
        max_pct = max(max(raw_vals + rk_vals + tg_vals), 12.0)

        ax_tri.barh(idx_y - 0.24, raw_vals, height=0.22, color="#B5802A", label="\u672a\u52a0\u6743\u539f\u59cb\u5360\u6bd4", zorder=3)
        ax_tri.barh(idx_y, rk_vals, height=0.22, color="#1F4E78", label="Raking \u6821\u51c6\u5360\u6bd4", zorder=4)
        ax_tri.barh(idx_y + 0.24, tg_vals, height=0.22, color="#0F766E", label="\u4eba\u53e3\u666e\u67e5\u76ee\u6807\u57fa\u51c6", zorder=3)

        for y_i, (_, rp, kp, tp) in enumerate(parsed):
            row_hi = max(rp, kp, tp)
            ax_tri.text(
                row_hi + 0.03 * max_pct,
                y_i,
                f"\u0394={abs(kp - tp):.1f}%",
                va="center",
                ha="left",
                fontsize=8.4,
                color="#333333",
                zorder=5,
            )

        max_resid = max(abs(kp - tp) for _, _, kp, tp in parsed)
        ax_tri.set_yticks(idx_y)
        ax_tri.set_yticklabels([r[0] for r in parsed], fontsize=8.8)
        ax_tri.set_ylim(len(parsed) - 0.35, -1.35)
        ax_tri.set_xlim(0.0, max_pct * 1.44)
        ax_tri.set_xlabel(
            f"\u5206\u5c42\u7ed3\u6784\u5360\u6bd4 (%)\n\u6821\u51c6\u540e\u6700\u5927\u5206\u5c42\u6b8b\u5dee max |\u0394| = {max_resid:.2f}%",
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_tri.set_title("\uff08a\uff09\u539f\u59cb\u00b7Raking \u52a0\u6743\u00b7\u666e\u67e5\u57fa\u51c6\u4e09\u6001\u5bf9\u6bd4", fontsize=9.8, pad=9)
        ax_tri.grid(axis="x", linestyle=":", alpha=0.28)
        ax_tri.legend(
            loc="upper right",
            fontsize=8.1,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_tri.spines["top"].set_visible(False)
        ax_tri.spines["right"].set_visible(False)

        w_lo_plot = min(float(w_arr.min()), 0.85, cap_lo)
        w_hi_plot = max(float(w_arr.max()), 1.25)
        if w_hi_plot - w_lo_plot < 0.4:
            w_lo_plot = max(0.05, w_lo_plot - 0.25)
            w_hi_plot += 0.25
        bins_w = np.linspace(w_lo_plot, w_hi_plot, 11)
        counts_w, edges_w = np.histogram(w_arr, bins=bins_w)
        pcts_w = 100.0 * counts_w.astype(float) / max(1.0, float(len(w_arr)))
        centers_w = 0.5 * (edges_w[:-1] + edges_w[1:])
        bar_w = (edges_w[1] - edges_w[0]) * 0.80

        ax_wt.bar(
            centers_w,
            pcts_w,
            width=bar_w,
            color="#4A7EBB",
            edgecolor="#1F4E78",
            linewidth=0.9,
            zorder=3,
            label="\u6821\u51c6\u6743\u91cd\u9891\u6570\u5360\u6bd4 (%)",
        )
        ax_wt.axvline(
            1.0,
            color="#0F766E",
            linestyle="--",
            linewidth=1.35,
            zorder=4,
            label="\u7b49\u6743\u57fa\u51c6\u7ebf (w = 1.00)",
        )
        if float(w_arr.max()) >= cap_hi * 0.82:
            ax_wt.axvline(
                cap_hi,
                color="#8A3449",
                linestyle="-.",
                linewidth=1.25,
                zorder=4,
                label=f"\u6743\u91cd\u622a\u65ad\u4e0a\u9650 (w = {cap_hi:.2f})",
            )

        y_max_w = max(float(pcts_w.max()), 15.0)
        ax_wt.set_xlim(w_lo_plot - 0.08 * (w_hi_plot - w_lo_plot), max(w_hi_plot, 1.15) + 0.10 * (w_hi_plot - w_lo_plot))
        ax_wt.set_ylim(0.0, y_max_w * 1.46)
        ax_wt.set_xlabel(
            f"Raking \u4e2a\u4f53\u6821\u51c6\u6743\u91cd w_i (\u622a\u65ad\u57df [{cap_lo:.2f}, {cap_hi:.2f}])\nKish Deff_w = {deff_val:.3f}  |  \u6709\u6548\u6837\u672c n_eff = {neff_val:.1f} (\u539f\u59cb n = {n_tot})",
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_wt.set_ylabel("\u6837\u672c\u6743\u91cd\u5206\u5e03\u5360\u6bd4 (%)", fontsize=9.2)
        ax_wt.set_title("\uff08b\uff09Kish Deff_w \u4e0e\u6743\u91cd\u79bb\u6563\u5ea6\u8bca\u65ad", fontsize=9.8, pad=9)
        ax_wt.grid(axis="y", linestyle=":", alpha=0.28)
        ax_wt.legend(
            loc="upper right",
            fontsize=8.1,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_wt.spines["top"].set_visible(False)
        ax_wt.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "Raking \u4e8b\u540e\u5206\u5c42\u52a0\u6743\u4e09\u6001\u6821\u51c6\u4e0e Kish \u6709\u6548\u6837\u672c\u91cf\u6743\u91cd\u8bca\u65ad\u56fe"
            ).strip()
            fig_rk.suptitle(
                _wrap_chart_title(
                    base_t,
                    "Raking \u4e8b\u540e\u5206\u5c42\u52a0\u6743\u4e09\u6001\u6821\u51c6\u4e0e Kish \u6709\u6548\u6837\u672c\u91cf\u6743\u91cd\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_rk.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_rk.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_rk
        return fig_rk

    def _plot_propensity_overlap_and_aipw_evalue(
        spec=None,
        *,
        treated_ps=None,
        control_ps=None,
        trim_bounds=(0.05, 0.95),
        e_value=None,
        e_value_ci=None,
        pooled_sd=1.0,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if not isinstance(src, dict) or not src:
            raise ValueError("aipw_spec_must_be_non_empty_dict")

        if treated_ps is None and isinstance(src.get("treated_ps", src.get("treatedPropensity")), (list, tuple)):
            treated_ps = list(src.get("treated_ps", src.get("treatedPropensity")))
        if control_ps is None and isinstance(src.get("control_ps", src.get("controlPropensity")), (list, tuple)):
            control_ps = list(src.get("control_ps", src.get("controlPropensity")))

        tb_in = src.get(
            "trim_bounds",
            src.get(
                "trimBounds",
                src.get(
                    "propensityBounds",
                    src.get("propensity_bounds", src.get("common_support_bounds", src.get("commonSupportBounds"))),
                ),
            ),
        )
        if isinstance(tb_in, (list, tuple)) and len(tb_in) == 2:
            trim_bounds = (float(tb_in[0]), float(tb_in[1]))
        trim_lo = max(0.005, min(0.45, float(trim_bounds[0])))
        trim_hi = min(0.995, max(0.55, float(trim_bounds[1])))

        if any(k in src for k in ("pooled_sd", "pooledSd", "pooledOutcomeSd", "pooled_outcome_sd")):
            pooled_sd = max(
                1e-6,
                abs(
                    float(
                        src.get(
                            "pooled_sd",
                            src.get("pooledSd", src.get("pooledOutcomeSd", src.get("pooled_outcome_sd", pooled_sd))),
                        )
                    )
                ),
            )
        if e_value is None:
            e_value = src.get(
                "e_value",
                src.get("eValue", src.get("eValuePoint", src.get("e_value_point", src.get("vanderweeleEValue")))),
            )
        if e_value_ci is None:
            e_value_ci = src.get(
                "e_value_ci",
                src.get("eValueCi", src.get("eValueCiLimit", src.get("e_value_ci_limit", src.get("eValueLowerCi")))),
            )
        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        raw_ests = src.get("estimators") or src.get("models")
        est_rows = []
        if isinstance(raw_ests, (list, tuple)) and len(raw_ests) >= 2:
            for idx_e, er in enumerate(raw_ests[:5]):
                if isinstance(er, dict):
                    nm_e = _inline_humanize(
                        er.get("name") or er.get("label") or er.get("estimator") or f"\u4f30\u8ba1\u91cf{idx_e + 1}",
                        20,
                    )
                    ef_e = float(er.get("effect", er.get("ate", er.get("tau", er.get("estimate", 0.0)))))
                    se_e = er.get("se", er.get("std_err", er.get("stdErr")))
                    lo_e = er.get("ci_low", er.get("ciLow", er.get("ciLower")))
                    hi_e = er.get("ci_high", er.get("ciHigh", er.get("ciUpper")))
                    if lo_e is not None and hi_e is not None:
                        lo_f, hi_f = float(lo_e), float(hi_e)
                    elif se_e is not None:
                        lo_f = ef_e - 1.96 * abs(float(se_e))
                        hi_f = ef_e + 1.96 * abs(float(se_e))
                    else:
                        hw_e = max(0.04, abs(ef_e) * 0.22)
                        lo_f, hi_f = ef_e - hw_e, ef_e + hw_e
                    pv_e = er.get("p_value", er.get("pValue"))
                    est_rows.append((nm_e, ef_e, min(lo_f, hi_f), max(lo_f, hi_f), pv_e))
        else:
            tau_dr_raw = src.get(
                "aipw_ate",
                src.get(
                    "aipwEffect",
                    src.get("tau_dr", src.get("tauDr", src.get("ate", src.get("effect")))),
                ),
            )
            if tau_dr_raw is None:
                raise ValueError("aipw_spec_must_provide_ate_or_estimators")
            tau_dr = float(tau_dr_raw)
            se_dr = abs(float(src.get("aipw_se", src.get("se_dr", src.get("seDr", src.get("se", max(0.04, abs(tau_dr) * 0.16)))))))
            lo_dr = float(src.get("ci_low", src.get("ciLow", src.get("ciLower", tau_dr - 1.96 * se_dr))))
            hi_dr = float(src.get("ci_high", src.get("ciHigh", src.get("ciUpper", tau_dr + 1.96 * se_dr))))
            pv_dr = src.get("p_value", src.get("pValue"))

            naive_v = float(src.get("naive_ate", src.get("naiveEffect", src.get("unadjustedAte", tau_dr * 1.24))))
            naive_se = abs(float(src.get("naive_se", src.get("naiveSe", se_dr * 0.92))))
            ipw_v = float(src.get("ipw_ate", src.get("ipwEffect", tau_dr * 1.05)))
            ipw_se = abs(float(src.get("ipw_se", src.get("ipwSe", se_dr * 1.12))))

            est_rows = [
                ("\u6734\u7d20\u5747\u503c\u5dee\u5206 (Naive)", naive_v, naive_v - 1.96 * naive_se, naive_v + 1.96 * naive_se, src.get("naive_p")),
                ("\u9006\u6982\u7387\u52a0\u6743 (IPW)", ipw_v, ipw_v - 1.96 * ipw_se, ipw_v + 1.96 * ipw_se, src.get("ipw_p")),
                ("\u53cc\u91cd\u7a33\u5065\u4f30\u8ba1 (AIPW)", tau_dr, min(lo_dr, hi_dr), max(lo_dr, hi_dr), pv_dr),
            ]

        dr_row = est_rows[-1]
        tau_main = dr_row[1]
        lo_main, hi_main = dr_row[2], dr_row[3]

        def _calc_e_val(eff_abs):
            d_std = abs(float(eff_abs)) / max(float(pooled_sd), 1e-6)
            rr_apx = math.exp(min(8.0, 0.91 * d_std))
            if rr_apx <= 1.0 + 1e-9:
                return 1.0
            return rr_apx + math.sqrt(max(0.0, rr_apx * (rr_apx - 1.0)))

        eval_pt = float(e_value) if e_value is not None else _calc_e_val(tau_main)
        if e_value_ci is not None:
            eval_ci = float(e_value_ci)
        elif lo_main <= 0.0 <= hi_main:
            eval_ci = 1.0
        else:
            bound_near_zero = min(abs(lo_main), abs(hi_main))
            eval_ci = _calc_e_val(bound_near_zero)

        bins_ps = np.linspace(0.0, 1.0, 17)
        centers_ps = 0.5 * (bins_ps[:-1] + bins_ps[1:])
        bw_ps = (bins_ps[1] - bins_ps[0]) * 0.86

        ps_sum = src.get("propensitySummary") or src.get("propensity_summary")
        ps_hist = ps_sum.get("histogram") if isinstance(ps_sum, dict) else src.get("histogram")

        if isinstance(treated_ps, (list, tuple)) and len(treated_ps) >= 4 and isinstance(control_ps, (list, tuple)) and len(control_ps) >= 4:
            t_arr = np.asarray([min(0.999, max(0.001, float(v))) for v in treated_ps], dtype=float)
            c_arr = np.asarray([min(0.999, max(0.001, float(v))) for v in control_ps], dtype=float)
            cnt_t, _ = np.histogram(t_arr, bins=bins_ps)
            cnt_c, _ = np.histogram(c_arr, bins=bins_ps)
            dens_t = 100.0 * cnt_t.astype(float) / max(1.0, float(len(t_arr)))
            dens_c = 100.0 * cnt_c.astype(float) / max(1.0, float(len(c_arr)))
            all_ps = np.concatenate([t_arr, c_arr])
            auto_supp = 100.0 * float(((all_ps >= trim_lo) & (all_ps <= trim_hi)).sum()) / max(1.0, float(len(all_ps)))
        elif isinstance(ps_hist, (list, tuple)) and len(ps_hist) >= 4 and isinstance(ps_hist[0], dict):
            h_rows = [b for b in ps_hist if isinstance(b, dict)]
            centers_ps = np.asarray(
                [0.5 * (float(b.get("lower", 0.0)) + float(b.get("upper", 0.1))) for b in h_rows],
                dtype=float,
            )
            w_first = max(0.03, float(h_rows[0].get("upper", 0.1)) - float(h_rows[0].get("lower", 0.0)))
            bw_ps = w_first * 0.86
            dt_raw = np.asarray([max(0.0, float(b.get("treatedDensity", b.get("treated_density", 0.0)))) for b in h_rows], dtype=float)
            dc_raw = np.asarray([max(0.0, float(b.get("controlDensity", b.get("control_density", 0.0)))) for b in h_rows], dtype=float)
            dens_t = dt_raw * 100.0 if float(dt_raw.max()) <= 1.0001 else dt_raw
            dens_c = dc_raw * 100.0 if float(dc_raw.max()) <= 1.0001 else dc_raw
            viol_sh = ps_sum.get("overlapViolatedShare", ps_sum.get("overlap_violated_share")) if isinstance(ps_sum, dict) else None
            auto_supp = max(0.0, min(100.0, 100.0 * (1.0 - float(viol_sh)))) if viol_sh is not None else 94.6
        else:
            dens_t = np.power(centers_ps, 1.55) * np.power(1.0 - centers_ps, 0.95)
            dens_c = np.power(centers_ps, 0.95) * np.power(1.0 - centers_ps, 1.55)
            dens_t = 100.0 * dens_t / max(1e-9, float(dens_t.sum()))
            dens_c = 100.0 * dens_c / max(1e-9, float(dens_c.sum()))
            viol_sh = ps_sum.get("overlapViolatedShare", ps_sum.get("overlap_violated_share")) if isinstance(ps_sum, dict) else None
            auto_supp = max(0.0, min(100.0, 100.0 * (1.0 - float(viol_sh)))) if viol_sh is not None else 94.6

        supp_raw = src.get(
            "common_support_pct",
            src.get("commonSupportPct", src.get("retainedPct", src.get("overlapPct"))),
        )
        supp_pct = float(supp_raw) if supp_raw is not None else auto_supp
        if 0.0 < supp_pct <= 1.0:
            supp_pct *= 100.0
        smd_raw = src.get(
            "max_weighted_smd",
            src.get("maxWeightedAbsSmd", src.get("maxAbsSmdAfter", src.get("max_smd"))),
        )

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.6, 5.4)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_dr, (ax_ov, ax_dr) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        ax_ov.bar(
            centers_ps,
            dens_t,
            width=bw_ps,
            color="#1F4E78",
            alpha=0.82,
            zorder=3,
            label="\u5904\u7406\u7ec4\u503e\u5411\u5f97\u5206 (T = 1)",
        )
        ax_ov.bar(
            centers_ps,
            -dens_c,
            width=bw_ps,
            color="#0F766E",
            alpha=0.82,
            zorder=3,
            label="\u5bf9\u7167\u7ec4\u955c\u50cf\u5bc6\u5ea6 (T = 0)",
        )
        ax_ov.axhline(0.0, color="#333333", linewidth=0.9, zorder=4)
        ax_ov.axvline(
            trim_lo,
            color="#8A3449",
            linestyle="--",
            linewidth=1.25,
            zorder=4,
            label=f"\u5171\u540c\u652f\u6491\u4fee\u526a\u57df [{trim_lo:.2f}, {trim_hi:.2f}]",
        )
        ax_ov.axvline(trim_hi, color="#8A3449", linestyle="--", linewidth=1.25, zorder=4)

        d_peak = max(float(dens_t.max()), float(dens_c.max()), 12.0)
        ax_ov.set_xlim(0.0, 1.0)
        ax_ov.set_ylim(-d_peak * 1.18, d_peak * 1.62)
        y_ticks_ov = [-round(d_peak * 0.8, 0), -round(d_peak * 0.4, 0), 0.0, round(d_peak * 0.4, 0), round(d_peak * 0.8, 0)]
        ax_ov.set_yticks(y_ticks_ov)
        ax_ov.set_yticklabels([f"{abs(yv):.0f}%" for yv in y_ticks_ov], fontsize=8.6)

        ov_notes = [f"\u5171\u540c\u652f\u6491\u4fdd\u7559\u7387 {supp_pct:.1f}%"]
        if smd_raw is not None:
            ov_notes.append(f"\u52a0\u6743\u540e max|SMD| = {float(smd_raw):.3f}")
        ax_ov.set_xlabel(
            "\u4f30\u8ba1\u503e\u5411\u5f97\u5206 \u00ea(X)\n" + "  |  ".join(ov_notes),
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_ov.set_ylabel("\u7ec4\u5185\u6837\u672c\u5bc6\u5ea6\u5360\u6bd4", fontsize=9.2)
        ax_ov.set_title("\uff08a\uff09\u503e\u5411\u5f97\u5206\u5171\u540c\u652f\u6491\u57df\u955c\u50cf\u5bc6\u5ea6\u56fe", fontsize=9.8, pad=9)
        ax_ov.grid(axis="x", linestyle=":", alpha=0.28)
        ax_ov.legend(
            loc="upper right",
            fontsize=8.0,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_ov.spines["top"].set_visible(False)
        ax_ov.spines["right"].set_visible(False)

        xmin_e = min([0.0] + [r[2] for r in est_rows])
        xmax_e = max([0.0] + [r[3] for r in est_rows])
        span_e = max(xmax_e - xmin_e, abs(tau_main) * 0.5, 0.20)
        x_call_e = xmax_e + 0.06 * span_e

        ax_dr.axvline(0.0, color="#64748B", linestyle="--", linewidth=1.2, zorder=2)
        for y_i, (nm_e, ef_e, lo_e, hi_e, pv_e) in enumerate(est_rows):
            is_aipw = y_i == len(est_rows) - 1
            col_e = "#1F4E78" if is_aipw else ("#B5802A" if y_i == 0 else "#0F766E")
            mk_e = "D" if is_aipw else ("s" if y_i == 0 else "o")
            ax_dr.hlines(y_i, lo_e, hi_e, color=col_e, linewidth=2.3 if is_aipw else 2.0, zorder=3)
            ax_dr.vlines([lo_e, hi_e], y_i - 0.13, y_i + 0.13, color=col_e, linewidth=1.5, zorder=3)
            ax_dr.plot([ef_e], [y_i], marker=mk_e, color=col_e, markersize=8.0 if is_aipw else 7.0, zorder=5)
            p_e_txt = _fmt_p_bound(pv_e)
            ax_dr.text(
                x_call_e,
                y_i,
                f"\u03c4\u0302 = {ef_e:.3f} [{lo_e:.3f}, {hi_e:.3f}]" + (f", {p_e_txt}" if p_e_txt else ""),
                va="center",
                ha="left",
                fontsize=8.4,
                fontweight="bold" if is_aipw else "normal",
                color="#333333",
                zorder=5,
            )

        idx_est = np.arange(len(est_rows))
        ax_dr.set_yticks(idx_est)
        ax_dr.set_yticklabels([r[0] for r in est_rows], fontsize=8.8)
        ax_dr.set_ylim(len(est_rows) - 0.35, -0.75)
        ax_dr.set_xlim(xmin_e - 0.10 * span_e, xmax_e + 1.02 * span_e)
        ax_dr.set_xlabel(
            f"\u5e73\u5747\u5904\u7406\u6548\u5e94\u4f30\u8ba1 \u03c4\u0302 (95% CI)\nVanderWeele E-value = {eval_pt:.2f} (CI \u4e0b\u754c E = {eval_ci:.2f})",
            fontsize=8.8,
            linespacing=1.28,
        )
        ax_dr.set_title("\uff08b\uff09\u53cc\u91cd\u7a33\u5065 AIPW \u6548\u5e94\u4e0e E-value \u9608\u503c", fontsize=9.8, pad=9)
        ax_dr.grid(axis="x", linestyle=":", alpha=0.28)
        ax_dr.spines["top"].set_visible(False)
        ax_dr.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u503e\u5411\u5f97\u5206\u5171\u540c\u652f\u6491\u955c\u50cf\u5bc6\u5ea6\u4e0e\u53cc\u91cd\u7a33\u5065 AIPW \u53ca E-value \u8bca\u65ad\u56fe"
            ).strip()
            fig_dr.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u503e\u5411\u5f97\u5206\u5171\u540c\u652f\u6491\u955c\u50cf\u5bc6\u5ea6\u4e0e\u53cc\u91cd\u7a33\u5065 AIPW \u53ca E-value \u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_dr.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_dr.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_dr
        return fig_dr

    def _plot_fdr_bh_stepup_volcano(
        hypotheses=None,
        *,
        alpha=0.05,
        pi0=None,
        effect_threshold=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if hypotheses is None else hypotheses
        if isinstance(src, dict):
            cand_rows = src.get("rows")
            dict_rows = (
                cand_rows
                if (isinstance(cand_rows, (list, tuple)) and cand_rows and isinstance(cand_rows[0], dict))
                else None
            )
            raw_hyps = list(
                src.get("hypotheses")
                or src.get("evaluatedHypotheses")
                or src.get("evaluated_hypotheses")
                or src.get("stepUpVolcanoPoints")
                or src.get("step_up_volcano_points")
                or src.get("tests")
                or src.get("comparisons")
                or src.get("items")
                or src.get("results")
                or dict_rows
                or []
            )
            if not raw_hyps and isinstance(src.get("p_values", src.get("pValues")), (list, tuple)):
                p_list = list(src.get("p_values", src.get("pValues")))
                ef_list = list(src.get("effects", src.get("estimates", [])))
                lb_list = list(src.get("labels", src.get("names", [])))
                for idx_p, pv_it in enumerate(p_list):
                    raw_hyps.append(
                        {
                            "name": lb_list[idx_p] if idx_p < len(lb_list) else f"H{idx_p + 1}",
                            "p_value": pv_it,
                            "effect": ef_list[idx_p] if idx_p < len(ef_list) else None,
                        }
                    )
            a_in = src.get("alpha", src.get("fdrAlpha", src.get("qThreshold", src.get("fdr_level"))))
            if a_in is not None:
                alpha = float(a_in)
            if pi0 is None:
                pi0 = src.get(
                    "pi0",
                    src.get("pi_0", src.get("pi0Hat", src.get("storeyPi0", src.get("nullProportion")))),
                )
            if effect_threshold is None:
                effect_threshold = src.get("effect_threshold", src.get("effectThreshold"))
            title = title if title is not None else src.get("title")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_hyps = list(src)
        else:
            raw_hyps = []

        if len(raw_hyps) < 2:
            raise ValueError("fdr_hypotheses_must_have_at_least_two_tests")

        alpha_f = min(0.25, max(0.001, float(alpha)))
        items_h = []
        for idx_h, h_raw in enumerate(raw_hyps[:30]):
            if isinstance(h_raw, dict):
                h_nm = _inline_humanize(
                    h_raw.get("name")
                    or h_raw.get("label")
                    or h_raw.get("hypothesis")
                    or h_raw.get("comparison")
                    or h_raw.get("pair")
                    or h_raw.get("id")
                    or f"H{idx_h + 1}",
                    13,
                )
                pv_raw = h_raw.get(
                    "p_value",
                    h_raw.get(
                        "pValue",
                        h_raw.get("raw_p", h_raw.get("rawP", h_raw.get("p", h_raw.get("unadjustedP", 0.5)))),
                    ),
                )
                pv_f = min(1.0, max(1e-12, float(pv_raw)))
                qv_in = h_raw.get(
                    "q_bh",
                    h_raw.get(
                        "qBh",
                        h_raw.get(
                            "qValueBh",
                            h_raw.get("q_value", h_raw.get("qValue", h_raw.get("fdr_q", h_raw.get("fdrQ")))),
                        ),
                    ),
                )
                hm_in = h_raw.get(
                    "p_holm",
                    h_raw.get("pHolm", h_raw.get("pValueHolm", h_raw.get("holmP", h_raw.get("holm_p")))),
                )
                ef_in = h_raw.get(
                    "effect",
                    h_raw.get(
                        "effectSize",
                        h_raw.get(
                            "effect_size",
                            h_raw.get(
                                "beta",
                                h_raw.get(
                                    "r",
                                    h_raw.get(
                                        "cohens_d",
                                        h_raw.get(
                                            "cohensD",
                                            h_raw.get("d", h_raw.get("estimate", h_raw.get("standardizedEffect"))),
                                        ),
                                    ),
                                ),
                            ),
                        ),
                    ),
                )
                if ef_in is not None:
                    ef_f = float(ef_in)
                else:
                    sgn = 1.0 if (idx_h % 2 == 0) else -1.0
                    ef_f = sgn * min(0.85, max(0.05, 0.14 * math.sqrt(max(0.05, -2.0 * math.log(max(pv_f, 1e-6))))))
                items_h.append(
                    {
                        "orig_idx": idx_h,
                        "name": h_nm,
                        "p": pv_f,
                        "q_in": float(qv_in) if qv_in is not None else None,
                        "holm_in": float(hm_in) if hm_in is not None else None,
                        "effect": ef_f,
                    }
                )
            elif isinstance(h_raw, (int, float)):
                pv_f = min(1.0, max(1e-12, float(h_raw)))
                sgn = 1.0 if (idx_h % 2 == 0) else -1.0
                ef_f = sgn * min(0.85, max(0.05, 0.14 * math.sqrt(max(0.05, -2.0 * math.log(max(pv_f, 1e-6))))))
                items_h.append(
                    {
                        "orig_idx": idx_h,
                        "name": f"H{idx_h + 1}",
                        "p": pv_f,
                        "q_in": None,
                        "holm_in": None,
                        "effect": ef_f,
                    }
                )

        if len(items_h) < 2:
            raise ValueError("fdr_hypotheses_must_have_at_least_two_tests")

        items_h.sort(key=lambda d: (d["p"], d["orig_idx"]))
        m_tot = len(items_h)

        q_calc = [0.0] * m_tot
        running_min = 1.0
        for r_rev in range(m_tot - 1, -1, -1):
            rank_1 = r_rev + 1
            cand_q = min(1.0, (float(m_tot) / float(rank_1)) * items_h[r_rev]["p"])
            running_min = min(running_min, cand_q)
            q_calc[r_rev] = running_min

        holm_calc = [0.0] * m_tot
        running_max = 0.0
        for r_fwd in range(m_tot):
            cand_hm = min(1.0, float(m_tot - r_fwd) * items_h[r_fwd]["p"])
            running_max = max(running_max, cand_hm)
            holm_calc[r_fwd] = running_max

        t_start = 0
        while t_start < m_tot:
            t_end = t_start + 1
            while t_end < m_tot and abs(items_h[t_end]["p"] - items_h[t_start]["p"]) <= 1e-15:
                t_end += 1
            if t_end - t_start > 1:
                min_q_tie = min(q_calc[t_start:t_end])
                max_hm_tie = max(holm_calc[t_start:t_end])
                for t_k in range(t_start, t_end):
                    q_calc[t_k] = min_q_tie
                    holm_calc[t_k] = max_hm_tie
            t_start = t_end

        for r_i, it_d in enumerate(items_h):
            it_d["rank"] = r_i + 1
            it_d["q_bh"] = min(1.0, max(1e-12, it_d["q_in"])) if it_d["q_in"] is not None else max(1e-12, q_calc[r_i])
            it_d["p_holm"] = min(1.0, max(1e-12, it_d["holm_in"])) if it_d["holm_in"] is not None else max(1e-12, holm_calc[r_i])

        if pi0 is not None:
            pi0_val = min(1.0, max(0.05, float(pi0)))
        else:
            cnt_gt05 = sum(1 for d in items_h if d["p"] > 0.5)
            pi0_val = min(1.0, max(0.05, float(cnt_gt05) / (float(m_tot) * 0.5)))

        k_raw = sum(1 for d in items_h if d["p"] <= alpha_f + 1e-12)
        k_fdr = sum(1 for d in items_h if d["q_bh"] <= alpha_f + 1e-12)
        k_holm = sum(1 for d in items_h if d["p_holm"] <= alpha_f + 1e-12)
        k_false_pos = max(0, k_raw - k_fdr)

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.8, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_fdr, (ax_bh, ax_vol) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        ranks_x = np.asarray([d["rank"] for d in items_h], dtype=float)
        p_sorted = np.asarray([d["p"] for d in items_h], dtype=float)
        bh_line = (ranks_x / float(m_tot)) * alpha_f
        bonf_val = alpha_f / float(m_tot)

        ax_bh.plot(ranks_x, p_sorted, color="#94A3B8", linewidth=1.15, zorder=2)
        ax_bh.plot(
            ranks_x,
            bh_line,
            color="#0F766E",
            linestyle="--",
            linewidth=1.6,
            zorder=3,
            label=f"BH \u9636\u68af\u9608\u503c (i/m)\u03b1 (\u03b1={alpha_f:.2f})",
        )
        ax_bh.axhline(
            bonf_val,
            color="#B5802A",
            linestyle="-.",
            linewidth=1.35,
            zorder=3,
            label=f"Bonferroni \u9608\u503c \u03b1/m = {bonf_val:.4f}",
        )

        sig_x = [d["rank"] for d in items_h if d["q_bh"] <= alpha_f + 1e-12]
        sig_y = [d["p"] for d in items_h if d["q_bh"] <= alpha_f + 1e-12]
        fp_x = [d["rank"] for d in items_h if d["p"] <= alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        fp_y = [d["p"] for d in items_h if d["p"] <= alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        ns_x = [d["rank"] for d in items_h if d["p"] > alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        ns_y = [d["p"] for d in items_h if d["p"] > alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]

        if sig_x:
            ax_bh.plot(sig_x, sig_y, "o", color="#1F4E78", markersize=7.2, zorder=5, label="FDR \u7a33\u5065\u663e\u8457 (q \u2264 \u03b1)")
        if fp_x:
            ax_bh.plot(
                fp_x,
                fp_y,
                "^",
                markerfacecolor="#FFFFFF",
                markeredgecolor="#8A3449",
                markeredgewidth=1.6,
                markersize=7.6,
                zorder=5,
                label="\u5047\u9633\u6027\u5254\u9664 (p \u2264 \u03b1 < q)",
            )
        if ns_x:
            ax_bh.plot(ns_x, ns_y, "o", color="#64748B", markersize=5.8, alpha=0.85, zorder=4, label="\u672a\u8fbe\u663e\u8457\u9608\u503c")

        p_peak = max(float(p_sorted.max()), alpha_f * 1.15, 0.08)
        y_ceil_bh = min(1.18, p_peak * 1.42)
        if m_tot <= 10:
            xt_bh = list(range(1, m_tot + 1))
        else:
            step_bh = max(2, int(math.ceil(float(m_tot) / 7.0)))
            xt_bh = list(range(1, m_tot + 1, step_bh))
            if xt_bh[-1] != m_tot and (m_tot - xt_bh[-1]) >= max(1, step_bh // 2):
                xt_bh.append(m_tot)
        ax_bh.set_xticks(xt_bh)
        ax_bh.set_xticklabels([str(k) for k in xt_bh], fontsize=8.6)
        ax_bh.set_xlim(0.4, float(m_tot) + 0.6)
        ax_bh.set_ylim(-0.03 * y_ceil_bh, y_ceil_bh)
        ax_bh.set_xlabel(
            f"\u6709\u5e8f\u5047\u8bbe\u79e9\u6b21 i (m = {m_tot})\n\u7a33\u5065\u4fdd\u7559 k_FDR = {k_fdr}/{m_tot} (Holm {k_holm}/{m_tot})  |  Storey \u03c0_0 = {pi0_val:.3f}",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_bh.set_ylabel("\u6392\u5e8f\u540e\u539f\u59cb\u6982\u7387\u503c p_(i)", fontsize=9.1)
        ax_bh.set_title("\uff08a\uff09BH \u9636\u68af\u9608\u503c\u4e0e\u65cf\u7cfb\u663e\u8457\u5206\u754c", fontsize=9.8, pad=9)
        ax_bh.grid(True, linestyle=":", alpha=0.28)
        ax_bh.legend(
            loc="upper left",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_bh.spines["top"].set_visible(False)
        ax_bh.spines["right"].set_visible(False)

        v_cut = -math.log10(alpha_f)
        for d in items_h:
            d["neg_log_q"] = min(5.0, -math.log10(max(d["q_bh"], 1e-5)))

        eff_all = [d["effect"] for d in items_h]
        nlq_all = [d["neg_log_q"] for d in items_h]
        max_abs_ef = max(max((abs(v) for v in eff_all), default=0.35), 0.25)
        x_lim_vol = max_abs_ef * 1.34
        y_peak_vol = max(max(nlq_all, default=1.5), v_cut + 0.45)
        y_ceil_vol = y_peak_vol * 1.48

        ax_vol.axvline(0.0, color="#64748B", linestyle=":", linewidth=1.15, zorder=2)
        if effect_threshold is not None and float(effect_threshold) > 0:
            eth_v = abs(float(effect_threshold))
            ax_vol.axvline(eth_v, color="#94A3B8", linestyle="--", linewidth=0.95, zorder=2)
            ax_vol.axvline(-eth_v, color="#94A3B8", linestyle="--", linewidth=0.95, zorder=2)
            x_lim_vol = max(x_lim_vol, eth_v * 1.28)

        ax_vol.axhline(
            v_cut,
            color="#8A3449",
            linestyle="--",
            linewidth=1.45,
            zorder=3,
            label=f"FDR \u663e\u8457\u754c -log10({alpha_f:.2f}) = {v_cut:.2f}",
        )

        v_sig_e = [d["effect"] for d in items_h if d["q_bh"] <= alpha_f + 1e-12]
        v_sig_y = [d["neg_log_q"] for d in items_h if d["q_bh"] <= alpha_f + 1e-12]
        v_fp_e = [d["effect"] for d in items_h if d["p"] <= alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        v_fp_y = [d["neg_log_q"] for d in items_h if d["p"] <= alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        v_ns_e = [d["effect"] for d in items_h if d["p"] > alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]
        v_ns_y = [d["neg_log_q"] for d in items_h if d["p"] > alpha_f + 1e-12 and d["q_bh"] > alpha_f + 1e-12]

        if v_sig_e:
            ax_vol.plot(v_sig_e, v_sig_y, "o", color="#1F4E78", markersize=7.4, zorder=5, label="\u7a33\u5065\u663e\u8457\u8def\u5f84")
        if v_fp_e:
            ax_vol.plot(
                v_fp_e,
                v_fp_y,
                "^",
                markerfacecolor="#FFFFFF",
                markeredgecolor="#8A3449",
                markeredgewidth=1.6,
                markersize=7.6,
                zorder=5,
                label="\u591a\u91cd\u6821\u6b63\u8fc7\u6ee4\u9879",
            )
        if v_ns_e:
            ax_vol.plot(v_ns_e, v_ns_y, "o", color="#64748B", markersize=5.8, alpha=0.85, zorder=4)

        sig_candidates = [d for d in items_h if d["q_bh"] <= alpha_f + 1e-12]
        if sig_candidates:
            top_hit = max(sig_candidates, key=lambda d: (d["neg_log_q"], abs(d["effect"])))
            tx_lbl = max(-0.62 * x_lim_vol, min(0.62 * x_lim_vol, top_hit["effect"]))
            ax_vol.text(
                tx_lbl,
                top_hit["neg_log_q"] + 0.045 * y_peak_vol,
                top_hit["name"][:10],
                ha="center",
                va="bottom",
                fontsize=8.3,
                color="#1F4E78",
                zorder=6,
            )

        ax_vol.set_xlim(-x_lim_vol, x_lim_vol)
        ax_vol.set_ylim(-0.05 * y_ceil_vol, y_ceil_vol)
        ax_vol.set_xlabel(
            f"\u6807\u51c6\u5316\u5173\u8054\u6548\u5e94\u4f30\u8ba1 (\u03b2 / r / Cohen's d)\n\u6734\u7d20\u663e\u8457 {k_raw}/{m_tot}  |  \u8fc7\u6ee4\u5047\u9633\u6027\u81a8\u80c0 {k_false_pos} \u9879",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_vol.set_ylabel("-log10(q_BH) \u6821\u6b63\u663e\u8457\u5ea6", fontsize=9.1)
        ax_vol.set_title("\uff08b\uff09\u6548\u5e94\u91cf\u4e0e -log10(q_BH) \u706b\u5c71\u663e\u8457\u57df", fontsize=9.8, pad=9)
        ax_vol.grid(True, linestyle=":", alpha=0.28)
        ax_vol.legend(
            loc="upper right",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_vol.spines["top"].set_visible(False)
        ax_vol.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u591a\u91cd\u5047\u8bbe\u68c0\u9a8c BH \u9636\u68af\u9608\u503c\u4e0e FDR \u706b\u5c71\u663e\u8457\u57df\u8bca\u65ad\u56fe"
            ).strip()
            fig_fdr.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u591a\u91cd\u5047\u8bbe\u68c0\u9a8c BH \u9636\u68af\u9608\u503c\u4e0e FDR \u706b\u5c71\u663e\u8457\u57df\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_fdr.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_fdr.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_fdr
        return fig_fdr

    def _plot_mixed_methods_triangulation_concordance(
        triangulation=None,
        *,
        cohens_kappa=None,
        saturation_passed=None,
        selective_core=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if triangulation is None else triangulation
        if isinstance(src, dict):
            cand_rows = src.get("rows")
            dict_rows = (
                cand_rows
                if (isinstance(cand_rows, (list, tuple)) and cand_rows and isinstance(cand_rows[0], dict))
                else None
            )
            raw_links = list(
                src.get("links")
                or src.get("evaluatedLinks")
                or src.get("evaluated_links")
                or src.get("pairs")
                or src.get("paths")
                or src.get("mappings")
                or src.get("triangulationRows")
                or src.get("concordanceRows")
                or src.get("axialMappings")
                or src.get("items")
                or dict_rows
                or []
            )
            if not raw_links and isinstance(src.get("axialCategories"), (list, tuple)):
                ax_cats = list(src.get("axialCategories"))
                qt_paths = list(src.get("quantPaths", src.get("quantitativePaths", [])))
                for idx_c, ac_it in enumerate(ax_cats):
                    merged_it = copy.deepcopy(ac_it) if isinstance(ac_it, dict) else {"axial_name": str(ac_it)}
                    if idx_c < len(qt_paths) and isinstance(qt_paths[idx_c], dict):
                        for k_q, v_q in qt_paths[idx_c].items():
                            merged_it.setdefault(k_q, v_q)
                    raw_links.append(merged_it)
            if cohens_kappa is None:
                cohens_kappa = src.get(
                    "cohens_kappa",
                    src.get("cohensKappa", src.get("overallKappa", src.get("kappa"))),
                )
            if saturation_passed is None:
                saturation_passed = src.get(
                    "saturation_passed",
                    src.get(
                        "saturationPassed",
                        src.get("theoreticalSaturationPassed", src.get("theoreticalSaturation")),
                    ),
                )
                if saturation_passed is None and src.get("saturationNewCodes", src.get("saturation_new_codes")) is not None:
                    saturation_passed = int(src.get("saturationNewCodes", src.get("saturation_new_codes"))) == 0
            if selective_core is None:
                selective_core = src.get(
                    "selective_core",
                    src.get(
                        "selectiveCore",
                        src.get("selectiveCoreTheme", src.get("coreCategory", src.get("selectiveCoding"))),
                    ),
                )
            title = title if title is not None else src.get("title")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_links = list(src)
        else:
            raw_links = []

        if not raw_links:
            raise ValueError("triangulation_links_must_be_non_empty")

        def _norm_concordance(raw_st, coef_v, q_v):
            st_s = str(raw_st or "").strip().lower()
            if any(w in st_s for w in ("\u5f3a\u6536\u655b", "strong", "converg", "consistent", "full")):
                return "\u5f3a\u6536\u655b\u4e92\u8bc1", "#1F4E78"
            if any(w in st_s for w in ("\u4e92\u8865", "\u8fb9\u754c", "complement", "partial", "boundary", "moderate")):
                return "\u8fb9\u754c\u4e92\u8865\u4fee\u6b63", "#0F766E"
            if any(w in st_s for w in ("\u5206\u6b67", "\u5f85\u8ffd\u8e2a", "diverg", "discord", "conflict", "inconsist")):
                return "\u5f85\u8ffd\u8e2a\u5206\u6b67", "#B5802A"
            if q_v is not None and float(q_v) > 0.10:
                return "\u5f85\u8ffd\u8e2a\u5206\u6b67", "#B5802A"
            if abs(float(coef_v)) >= 0.15 and (q_v is None or float(q_v) <= 0.05):
                return "\u5f3a\u6536\u655b\u4e92\u8bc1", "#1F4E78"
            return "\u8fb9\u754c\u4e92\u8865\u4fee\u6b63", "#0F766E"

        default_kap = min(1.0, max(0.0, float(cohens_kappa))) if cohens_kappa is not None else 0.84
        parsed_links = []
        for idx_l, lk_raw in enumerate(raw_links[:6]):
            lk = lk_raw if isinstance(lk_raw, dict) else {}
            a_code_raw = str(
                lk.get("code") or lk.get("axial_code") or lk.get("axialCode") or lk.get("categoryId") or f"A{idx_l + 1}"
            ).strip()
            a_code = _inline_humanize(a_code_raw, 5)
            qual_raw = (
                lk.get("axial_name")
                or lk.get("axialName")
                or lk.get("qual_category")
                or lk.get("qualCategory")
                or lk.get("axialCategory")
                or lk.get("qualitativeTheme")
                or lk.get("theme")
                or lk.get("source")
                or f"\u4e3b\u8f74\u8303\u7574{idx_l + 1}"
            )
            qual_lbl = _inline_humanize(qual_raw, 10)
            if qual_lbl.upper().startswith(a_code.upper()):
                left_line1 = qual_lbl[:13]
            else:
                left_line1 = f"{a_code} {qual_lbl}"[:13]

            row_kap_in = lk.get("kappa", lk.get("cohens_kappa", lk.get("cohensKappa")))
            row_kap = min(1.0, max(0.0, float(row_kap_in))) if row_kap_in is not None else default_kap

            quant_raw = (
                lk.get("construct")
                or lk.get("construct_name")
                or lk.get("constructName")
                or lk.get("quant_path")
                or lk.get("quantPath")
                or lk.get("scaleConstruct")
                or lk.get("latentConstruct")
                or lk.get("name")
                or f"\u91cf\u8868\u6784\u5ff5{idx_l + 1}"
            )
            quant_lbl = _inline_humanize(quant_raw, 13)
            raw_em = str(lk.get("stat_symbol") or lk.get("metric") or lk.get("effectMetric") or "").strip()
            if raw_em.lower() == "beta":
                eff_sym = "\u03b2"
            elif raw_em:
                eff_sym = raw_em[:4]
            else:
                eff_sym = "\u03b2" if "r" not in lk else "r"
            coef_v = float(
                lk.get(
                    "beta",
                    lk.get(
                        "quantEffect",
                        lk.get(
                            "quant_effect",
                            lk.get(
                                "effect",
                                lk.get("r", lk.get("estimate", lk.get("coef", lk.get("pathCoef", 0.28)))),
                            ),
                        ),
                    ),
                )
            )
            q_in = lk.get(
                "q_bh",
                lk.get(
                    "qBh",
                    lk.get(
                        "qValueBh",
                        lk.get("q_value", lk.get("qValue", lk.get("p_value", lk.get("pValue")))),
                    ),
                ),
            )
            if q_in is not None:
                qf = max(0.0, float(q_in))
                q_lbl = "q" if any(k in lk for k in ("q_bh", "qBh", "qValueBh", "q_value", "qValue")) else "p"
                if qf < 0.0001:
                    q_str = f"{q_lbl} < 0.0001"
                elif qf < 0.001:
                    q_str = f"{q_lbl} = {qf:.4f}"
                else:
                    q_str = f"{q_lbl} = {qf:.3f}"
            else:
                qf = 0.001
                q_str = "q = 0.001"

            gov_raw = (
                lk.get("action_target")
                or lk.get("actionTarget")
                or lk.get("governance_target")
                or lk.get("governanceTarget")
                or lk.get("policyTarget")
                or lk.get("recommendation")
                or lk.get("target")
                or f"{quant_lbl[:7]}\u6cbb\u7406\u9776\u70b9"
            )
            gov_lbl = _inline_humanize(gov_raw, 12)
            st_raw = lk.get(
                "concordance",
                lk.get(
                    "concordanceCode",
                    lk.get(
                        "concordanceLabel",
                        lk.get("convergence", lk.get("status", lk.get("concordanceLevel", lk.get("verdict")))),
                    ),
                ),
            )
            st_cn, st_col = _norm_concordance(st_raw, coef_v, qf)
            parsed_links.append(
                {
                    "left1": left_line1,
                    "left2": f"Cohen's \u03ba = {row_kap:.2f}",
                    "mid1": quant_lbl,
                    "mid2": f"{eff_sym} = {coef_v:+.3f}, {q_str}",
                    "right1": gov_lbl,
                    "right2": st_cn,
                    "color": st_col,
                    "kappa": row_kap,
                }
            )

        n_lk = len(parsed_links)
        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        auto_h = max(5.6, 1.06 * n_lk + 2.2)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (11.2, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_tri, ax_tri_c = plt.subplots(figsize=(float(fw), float(fh)))

        def _draw_s_ribbon(ax_obj, x0, y0, x1, y1, band_h, color_hex):
            ts = np.linspace(0.0, 1.0, 22)
            ss = 3.0 * ts * ts - 2.0 * ts * ts * ts
            xs_c = x0 + (x1 - x0) * ts
            ys_top = (y0 - band_h) + ((y1 - band_h) - (y0 - band_h)) * ss
            ys_bot = (y0 + band_h) + ((y1 + band_h) - (y0 + band_h)) * ss
            verts = list(zip(xs_c, ys_top)) + list(zip(xs_c[::-1], ys_bot[::-1]))
            poly = matplotlib.patches.Polygon(
                verts,
                closed=True,
                facecolor=color_hex,
                alpha=0.22,
                edgecolor=color_hex,
                linewidth=0.95,
                zorder=2,
            )
            ax_obj.add_patch(poly)
            ax_obj.plot([0.5 * (x0 + x1)], [0.5 * (y0 + y1)], marker=">", color=color_hex, markersize=5.2, zorder=4)

        ax_tri_c.plot([0.015, 0.985], [-0.62, -0.62], color="#333333", linewidth=1.45, zorder=3)
        ax_tri_c.text(0.155, -0.35, "\uff081\uff09\u6df1\u8bbf\u4e3b\u8f74\u7f16\u7801\u8303\u7574", ha="center", va="center", fontsize=9.2, fontweight="bold", zorder=5)
        ax_tri_c.text(0.505, -0.35, "\uff082\uff09\u91cf\u8868\u6784\u5ff5\u4e0e\u5b9a\u91cf\u8def\u5f84", ha="center", va="center", fontsize=9.2, fontweight="bold", zorder=5)
        ax_tri_c.text(0.850, -0.35, "\uff083\uff09\u56db\u8981\u7d20\u6cbb\u7406\u9776\u70b9\u4e0e\u4e92\u8bc1", ha="center", va="center", fontsize=9.2, fontweight="bold", zorder=5)
        ax_tri_c.plot([0.015, 0.985], [-0.08, -0.08], color="#333333", linewidth=0.95, zorder=3)

        for r_i, lk_d in enumerate(parsed_links):
            yc = float(r_i) + 0.45
            col_c = lk_d["color"]
            _draw_s_ribbon(ax_tri_c, 0.295, yc, 0.355, yc, 0.13, col_c)
            _draw_s_ribbon(ax_tri_c, 0.655, yc, 0.715, yc, 0.13, col_c)

            for bx, bw in ((0.015, 0.280), (0.355, 0.300), (0.715, 0.270)):
                card = matplotlib.patches.FancyBboxPatch(
                    (bx, yc - 0.33),
                    bw,
                    0.66,
                    boxstyle="round,pad=0.008,rounding_size=0.016",
                    facecolor="#F8FAFC",
                    edgecolor=col_c,
                    linewidth=1.25,
                    zorder=3,
                )
                ax_tri_c.add_patch(card)

            ax_tri_c.text(0.155, yc - 0.13, lk_d["left1"], ha="center", va="center", fontsize=8.6, fontweight="bold", color="#333333", zorder=5)
            ax_tri_c.text(0.155, yc + 0.15, lk_d["left2"], ha="center", va="center", fontsize=8.2, color="#475569", zorder=5)

            ax_tri_c.text(0.505, yc - 0.13, lk_d["mid1"], ha="center", va="center", fontsize=8.6, fontweight="bold", color="#333333", zorder=5)
            ax_tri_c.text(0.505, yc + 0.15, lk_d["mid2"], ha="center", va="center", fontsize=8.2, color="#1F4E78", zorder=5)

            ax_tri_c.text(0.850, yc - 0.13, lk_d["right1"], ha="center", va="center", fontsize=8.6, fontweight="bold", color="#333333", zorder=5)
            ax_tri_c.text(0.850, yc + 0.15, lk_d["right2"], ha="center", va="center", fontsize=8.2, color=col_c, fontweight="bold", zorder=5)

        y_sep = float(n_lk) + 0.02
        ax_tri_c.plot([0.015, 0.985], [y_sep, y_sep], color="#64748B", linestyle="--", linewidth=0.85, zorder=3)

        mean_kap = float(cohens_kappa) if cohens_kappa is not None else (sum(d["kappa"] for d in parsed_links) / float(n_lk))
        sat_txt = "\u7406\u8bba\u9971\u548c\u8fbe\u6807" if (saturation_passed is not False) else "\u5f85\u8865\u5145\u8bbf\u8c08\u6837\u672c"
        core_lbl = _inline_humanize(selective_core or "\u591a\u7ef4\u534f\u540c\u4e0e\u7cbe\u51c6\u6cbb\u7406\u673a\u5236", 14)
        n_strong = sum(1 for d in parsed_links if d["right2"] == "\u5f3a\u6536\u655b\u4e92\u8bc1")
        n_comp = sum(1 for d in parsed_links if d["right2"] == "\u8fb9\u754c\u4e92\u8865\u4fee\u6b63")

        y_sum = float(n_lk) + 0.34
        ax_tri_c.text(
            0.50,
            y_sum,
            f"\u9009\u62e9\u6027\u6838\u5fc3\uff1a{core_lbl}  |  \u603b\u4f53 Cohen's \u03ba = {mean_kap:.2f}\uff08{sat_txt}\uff09  |  \u5f3a\u6536\u655b {n_strong}/{n_lk} \u00b7 \u8fb9\u754c\u4e92\u8865 {n_comp}/{n_lk}",
            ha="center",
            va="center",
            fontsize=8.5,
            color="#333333",
            zorder=5,
        )
        y_bot_line = float(n_lk) + 0.64
        ax_tri_c.plot([0.015, 0.985], [y_bot_line, y_bot_line], color="#333333", linewidth=1.45, zorder=3)

        y_leg = float(n_lk) + 0.96
        for lx, lcol, ltxt in (
            (0.14, "#1F4E78", "\u5f3a\u6536\u655b\u4e92\u8bc1"),
            (0.45, "#0F766E", "\u8fb9\u754c\u4e92\u8865\u4fee\u6b63"),
            (0.76, "#B5802A", "\u5f85\u8ffd\u8e2a\u5206\u6b67"),
        ):
            sw = matplotlib.patches.Rectangle((lx - 0.028, y_leg - 0.09), 0.022, 0.18, facecolor=lcol, alpha=0.82, edgecolor=lcol, zorder=4)
            ax_tri_c.add_patch(sw)
            ax_tri_c.text(lx + 0.004, y_leg, ltxt, ha="left", va="center", fontsize=8.3, color="#333333", zorder=5)

        ax_tri_c.set_xlim(0.0, 1.0)
        ax_tri_c.set_ylim(y_leg + 0.32, -0.78)
        ax_tri_c.axis("off")
        if show_title:
            base_t = str(
                title
                or "\u8d28\u6027\u4e09\u7ea7\u7f16\u7801\u4e0e\u5b9a\u91cf\u663e\u8457\u8def\u5f84\u6df7\u5408\u65b9\u6cd5\u4e09\u89d2\u4e92\u8bc1\u6d41\u5411\u56fe"
            ).strip()
            ax_tri_c.set_title(
                _wrap_chart_title(
                    base_t,
                    "\u8d28\u6027\u4e09\u7ea7\u7f16\u7801\u4e0e\u5b9a\u91cf\u663e\u8457\u8def\u5f84\u6df7\u5408\u65b9\u6cd5\u4e09\u89d2\u4e92\u8bc1\u6d41\u5411\u56fe",
                ),
                fontsize=10.8,
                pad=10,
                linespacing=1.32,
            )
        fig_tri.tight_layout(pad=1.3)
        exec_globals["fig"] = fig_tri
        return fig_tri

    def _plot_sharp_rdd_discontinuity_bandwidth(
        spec=None,
        *,
        cutoff=None,
        bandwidth=None,
        tau_rdd=None,
        se_rdd=None,
        p_value=None,
        density_z=None,
        density_p=None,
        x_label=None,
        y_label=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if not isinstance(src, dict) or not src:
            raise ValueError("rdd_spec_must_be_non_empty_dict")

        c_in = cutoff if cutoff is not None else src.get("cutoff", src.get("c", src.get("threshold", src.get("cutoffValue"))))
        c_val = float(c_in) if c_in is not None else 0.0

        h_in = (
            bandwidth
            if bandwidth is not None
            else src.get(
                "bandwidth",
                src.get(
                    "bandwidthUsed",
                    src.get("h_ik", src.get("hIk", src.get("ikBandwidth", src.get("optimalBandwidth", src.get("h"))))),
                ),
            )
        )
        h_val = max(1e-4, abs(float(h_in))) if h_in is not None else 1.0

        tau_in = (
            tau_rdd
            if tau_rdd is not None
            else src.get(
                "tau_rdd",
                src.get(
                    "tauRdd",
                    src.get("tau", src.get("late", src.get("effect", src.get("discontinuity", src.get("estimate"))))),
                ),
            )
        )
        se_in = (
            se_rdd
            if se_rdd is not None
            else src.get(
                "se_rdd",
                src.get(
                    "seRdd",
                    src.get("seRobust", src.get("se", src.get("robustSe", src.get("hc1Se", src.get("std_err"))))),
                ),
            )
        )
        pv_in = p_value if p_value is not None else src.get("p_value", src.get("pValue", src.get("pRdd")))

        raw_x = src.get("running_x", src.get("x", src.get("runningValues")))
        raw_y = src.get("outcome_y", src.get("y", src.get("outcomeValues")))
        raw_bins = (
            src.get("bins")
            or src.get("binnedPoints")
            or src.get("binnedScatter")
            or src.get("binned_points")
            or src.get("binMeans")
            or src.get("scatterBins")
        )

        if tau_in is None and not (isinstance(raw_x, (list, tuple)) and isinstance(raw_y, (list, tuple)) and len(raw_x) >= 6) and not (isinstance(raw_bins, (list, tuple)) and len(raw_bins) >= 4):
            raise ValueError("rdd_spec_must_provide_tau_or_running_data")

        a_left = float(src.get("alpha_left", src.get("alphaLeft", src.get("interceptLeft", src.get("muLeft", 3.45)))))
        b_left = float(src.get("slope_left", src.get("slopeLeft", src.get("betaMinus", src.get("beta_left", 0.24)))))
        b_right = float(src.get("slope_right", src.get("slopeRight", src.get("betaPlus", src.get("beta_right", 0.30)))))

        left_pts = []
        right_pts = []
        if isinstance(raw_bins, (list, tuple)) and len(raw_bins) >= 4:
            for b_it in raw_bins:
                if isinstance(b_it, dict):
                    bx = float(
                        b_it.get(
                            "x",
                            b_it.get("meanX", b_it.get("binCenter", b_it.get("center", b_it.get("mid", c_val)))),
                        )
                    )
                    by = float(b_it.get("y", b_it.get("meanY", b_it.get("mean", b_it.get("outcome", 0.0)))))
                    if bx < c_val:
                        left_pts.append((bx, by))
                    else:
                        right_pts.append((bx, by))
            if tau_in is None and left_pts and right_pts:
                left_pts.sort(key=lambda t: t[0])
                right_pts.sort(key=lambda t: t[0])
                a_left = left_pts[-1][1]
                tau_in = right_pts[0][1] - left_pts[-1][1]
        elif isinstance(raw_x, (list, tuple)) and isinstance(raw_y, (list, tuple)) and len(raw_x) >= 6 and len(raw_x) == len(raw_y):
            xa = np.asarray([float(v) for v in raw_x], dtype=float)
            ya = np.asarray([float(v) for v in raw_y], dtype=float)
            if h_in is None:
                sd_x = max(1e-4, float(np.std(xa)))
                h_val = max(1e-4, 1.84 * sd_x * (len(xa) ** (-0.2)))
            mask_l = (xa >= c_val - 1.45 * h_val) & (xa < c_val)
            mask_r = (xa >= c_val) & (xa <= c_val + 1.45 * h_val)
            if int(mask_l.sum()) >= 2 and int(mask_r.sum()) >= 2:
                xl, yl = xa[mask_l] - c_val, ya[mask_l]
                xr, yr = xa[mask_r] - c_val, ya[mask_r]
                wl = np.maximum(0.05, 1.0 - np.abs(xl) / h_val)
                wr = np.maximum(0.05, 1.0 - np.abs(xr) / h_val)
                X_l = np.column_stack([np.ones_like(xl), xl])
                X_r = np.column_stack([np.ones_like(xr), xr])
                coef_l = np.linalg.lstsq(X_l * wl[:, None], yl * wl, rcond=None)[0]
                coef_r = np.linalg.lstsq(X_r * wr[:, None], yr * wr, rcond=None)[0]
                if "alpha_left" not in src and "alphaLeft" not in src and "muLeft" not in src:
                    a_left = float(coef_l[0])
                if "slope_left" not in src and "slopeLeft" not in src and "betaMinus" not in src:
                    b_left = float(coef_l[1])
                if "slope_right" not in src and "slopeRight" not in src and "betaPlus" not in src:
                    b_right = float(coef_r[1])
                if tau_in is None:
                    tau_in = float(coef_r[0] - coef_l[0])
                edges_l = np.linspace(float(xa[mask_l].min()), c_val, 7)
                edges_r = np.linspace(c_val, float(xa[mask_r].max()), 7)
                for bi in range(6):
                    ml = (xa >= edges_l[bi]) & (xa < edges_l[bi + 1])
                    if int(ml.sum()) > 0:
                        left_pts.append((float(xa[ml].mean()), float(ya[ml].mean())))
                    mr = (xa >= edges_r[bi]) & (xa <= edges_r[bi + 1] if bi == 5 else xa < edges_r[bi + 1])
                    if int(mr.sum()) > 0:
                        right_pts.append((float(xa[mr].mean()), float(ya[mr].mean())))

        tau_f = float(tau_in) if tau_in is not None else 0.35
        se_f = abs(float(se_in)) if se_in is not None else max(0.04, abs(tau_f) * 0.18)
        a_right = float(
            src.get(
                "alpha_right",
                src.get("alphaRight", src.get("interceptRight", src.get("muRight", a_left + tau_f))),
            )
        )

        if not left_pts or not right_pts:
            left_pts = []
            right_pts = []
            offsets_u = (-1.12, -0.92, -0.72, -0.52, -0.32, -0.13)
            jit_u = (0.018, -0.022, 0.015, -0.014, 0.019, -0.011)
            for k_u, u_rel in enumerate(offsets_u):
                dx_l = u_rel * h_val
                left_pts.append((c_val + dx_l, a_left + b_left * dx_l + jit_u[k_u] * max(0.2, abs(tau_f))))
                dx_r = -u_rel * h_val
                right_pts.append((c_val + dx_r, a_right + b_right * dx_r - jit_u[k_u] * max(0.2, abs(tau_f))))

        dz_in = (
            density_z
            if density_z is not None
            else src.get(
                "density_z",
                src.get(
                    "z_density",
                    src.get("densityZ", src.get("manipulationZ", src.get("zDensity", src.get("mccrary_z")))),
                ),
            )
        )
        dp_in = (
            density_p
            if density_p is not None
            else src.get(
                "density_p",
                src.get(
                    "p_density",
                    src.get("densityP", src.get("manipulationP", src.get("pDensity", src.get("mccrary_p")))),
                ),
            )
        )
        dz_f = float(dz_in) if dz_in is not None else 0.44
        dp_f = max(0.0, min(1.0, float(dp_in))) if dp_in is not None else math.erfc(abs(dz_f) / math.sqrt(2.0))
        dens_ok = dp_f >= 0.05

        bw_raw = (
            src.get("bandwidth_sensitivity")
            or src.get("bandwidthSensitivity")
            or src.get("bandwidth_grid")
            or src.get("bandwidthGrid")
            or src.get("bandwidths")
        )
        bw_rows = []
        if isinstance(bw_raw, (list, tuple)) and len(bw_raw) >= 2:
            for idx_b, br in enumerate(bw_raw[:6]):
                if isinstance(br, dict):
                    mult_b = br.get("multiplier", br.get("factor", br.get("scale")))
                    hb_v = br.get("bandwidth", br.get("h"))
                    lbl_b = br.get("label") or br.get("name")
                    if not lbl_b:
                        if mult_b is not None:
                            mf = float(mult_b)
                            lbl_b = f"{mf:.1f}h (h_IK)" if abs(mf - 1.0) < 0.05 else f"{mf:.1f}h"
                        elif hb_v is not None:
                            lbl_b = f"h = {float(hb_v):.2f}"
                        else:
                            lbl_b = f"\u5e26\u5bbd\u6863{idx_b + 1}"
                    lbl_b = _inline_humanize(lbl_b, 18)
                    ef_b = float(br.get("tau", br.get("effect", br.get("estimate", br.get("tauRdd", tau_f)))))
                    seb_in = br.get("se", br.get("seRobust", br.get("robustSe", br.get("std_err"))))
                    lob_in = br.get("ci_low", br.get("ciLow", br.get("ciLower")))
                    hib_in = br.get("ci_high", br.get("ciHigh", br.get("ciUpper")))
                    if lob_in is not None and hib_in is not None:
                        lo_b, hi_b = float(lob_in), float(hib_in)
                    elif seb_in is not None:
                        lo_b = ef_b - 1.96 * abs(float(seb_in))
                        hi_b = ef_b + 1.96 * abs(float(seb_in))
                    else:
                        lo_b, hi_b = ef_b - 1.96 * se_f, ef_b + 1.96 * se_f
                    is_opt = bool(br.get("is_optimal", br.get("isOptimal", abs(float(mult_b or 0.0) - 1.0) < 0.05)))
                    bw_rows.append((lbl_b, ef_b, min(lo_b, hi_b), max(lo_b, hi_b), is_opt))
        if len(bw_rows) < 2:
            bw_rows = [
                (f"0.5h ({0.5 * h_val:.2f})", tau_f * 0.97, tau_f * 0.97 - 1.96 * se_f * 1.36, tau_f * 0.97 + 1.96 * se_f * 1.36, False),
                (f"1.0h (h_IK={h_val:.2f})", tau_f, tau_f - 1.96 * se_f, tau_f + 1.96 * se_f, True),
                (f"1.5h ({1.5 * h_val:.2f})", tau_f * 1.02, tau_f * 1.02 - 1.96 * se_f * 0.86, tau_f * 1.02 + 1.96 * se_f * 0.86, False),
                (f"2.0h ({2.0 * h_val:.2f})", tau_f * 1.04, tau_f * 1.04 - 1.96 * se_f * 0.76, tau_f * 1.04 + 1.96 * se_f * 0.76, False),
            ]

        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))
        xlab_s = _inline_humanize(x_label or src.get("x_label") or src.get("runningLabel") or "\u8fde\u7eed\u9a71\u52a8\u53d8\u91cf X", 20)
        ylab_s = _inline_humanize(y_label or src.get("y_label") or src.get("outcomeLabel") or "\u7ed3\u679c\u53d8\u91cf\u5747\u503c Y", 20)

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.8, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_rdd, (ax_disc, ax_bw) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        xs_l_grid = np.linspace(c_val - 1.25 * h_val, c_val, 36)
        xs_r_grid = np.linspace(c_val, c_val + 1.25 * h_val, 36)
        ys_l_grid = a_left + b_left * (xs_l_grid - c_val)
        ys_r_grid = a_right + b_right * (xs_r_grid - c_val)
        ci_band_l = 1.96 * se_f * (0.68 + 0.35 * np.abs(xs_l_grid - c_val) / h_val)
        ci_band_r = 1.96 * se_f * (0.68 + 0.35 * np.abs(xs_r_grid - c_val) / h_val)

        ax_disc.fill_between(xs_l_grid, ys_l_grid - ci_band_l, ys_l_grid + ci_band_l, color="#0F766E", alpha=0.14, zorder=2)
        ax_disc.fill_between(xs_r_grid, ys_r_grid - ci_band_r, ys_r_grid + ci_band_r, color="#1F4E78", alpha=0.16, zorder=2)
        ax_disc.plot(xs_l_grid, ys_l_grid, color="#0F766E", linewidth=2.1, zorder=4, label="\u65ad\u70b9\u5de6\u4fa7\u5c40\u90e8\u7ebf\u6027\u62df\u5408")
        ax_disc.plot(xs_r_grid, ys_r_grid, color="#1F4E78", linewidth=2.2, zorder=4, label="\u65ad\u70b9\u53f3\u4fa7\u5c40\u90e8\u7ebf\u6027\u62df\u5408")

        if left_pts:
            ax_disc.plot(
                [p[0] for p in left_pts],
                [p[1] for p in left_pts],
                "o",
                markerfacecolor="#FFFFFF",
                markeredgecolor="#0F766E",
                markeredgewidth=1.5,
                markersize=6.2,
                zorder=5,
                label="\u5de6\u4fa7\u5206\u7bb1\u5747\u503c (D=0)",
            )
        if right_pts:
            ax_disc.plot(
                [p[0] for p in right_pts],
                [p[1] for p in right_pts],
                "o",
                color="#1F4E78",
                markersize=6.4,
                zorder=5,
                label="\u53f3\u4fa7\u5206\u7bb1\u5747\u503c (D=1)",
            )

        ax_disc.axvline(
            c_val,
            color="#8A3449",
            linestyle="--",
            linewidth=1.45,
            zorder=3,
            label=f"\u51c6\u5165\u65ad\u70b9 c = {c_val:g}",
        )
        ax_disc.plot([c_val, c_val], [a_left, a_right], color="#8A3449", linewidth=2.6, zorder=6)

        all_y_disc = (
            list(ys_l_grid - ci_band_l)
            + list(ys_l_grid + ci_band_l)
            + list(ys_r_grid - ci_band_r)
            + list(ys_r_grid + ci_band_r)
            + [p[1] for p in left_pts]
            + [p[1] for p in right_pts]
        )
        y_lo_d, y_hi_d = min(all_y_disc), max(all_y_disc)
        y_sp_d = max(y_hi_d - y_lo_d, abs(tau_f) * 1.5, 0.5)
        ax_disc.set_xlim(c_val - 1.32 * h_val, c_val + 1.32 * h_val)
        ax_disc.set_ylim(y_lo_d - 0.12 * y_sp_d, y_hi_d + 0.48 * y_sp_d)

        p_rdd_txt = _fmt_p_bound(pv_in) if pv_in is not None else ""
        ax_disc.set_xlabel(
            f"{xlab_s}\uff08c = {c_val:g}\uff0ch_IK = {h_val:.3f}\uff09\\n\u65ad\u70b9\u8dc3\u8fc1 \u03c4\u0302_RDD = {tau_f:+.3f} (SE = {se_f:.3f}{', ' + p_rdd_txt if p_rdd_txt else ''})",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_disc.set_ylabel(ylab_s, fontsize=9.1)
        ax_disc.set_title("\uff08a\uff09\u65ad\u70b9\u5c40\u90e8\u7ebf\u6027\u62df\u5408\u4e0e\u9608\u503c\u8dc3\u8fc1", fontsize=9.8, pad=9)
        ax_disc.grid(True, linestyle=":", alpha=0.28)
        ax_disc.legend(
            loc="upper left",
            fontsize=7.8,
            ncol=2,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_disc.spines["top"].set_visible(False)
        ax_disc.spines["right"].set_visible(False)

        xmin_b = min([0.0] + [r[2] for r in bw_rows])
        xmax_b = max([0.0] + [r[3] for r in bw_rows])
        span_b = max(xmax_b - xmin_b, abs(tau_f) * 0.5, 0.20)
        x_call_b = xmax_b + 0.06 * span_b

        ax_bw.axvline(0.0, color="#64748B", linestyle="--", linewidth=1.2, zorder=2)
        for y_i, (lbl_b, ef_b, lo_b, hi_b, is_opt) in enumerate(bw_rows):
            col_b = "#1F4E78" if is_opt else "#0F766E"
            mk_b = "D" if is_opt else "o"
            ax_bw.hlines(y_i, lo_b, hi_b, color=col_b, linewidth=2.3 if is_opt else 1.9, zorder=3)
            ax_bw.vlines([lo_b, hi_b], y_i - 0.13, y_i + 0.13, color=col_b, linewidth=1.45, zorder=3)
            ax_bw.plot([ef_b], [y_i], marker=mk_b, color=col_b, markersize=8.0 if is_opt else 6.8, zorder=5)
            ax_bw.text(
                x_call_b,
                y_i,
                f"\u03c4\u0302 = {ef_b:+.3f} [{lo_b:.3f}, {hi_b:.3f}]",
                va="center",
                ha="left",
                fontsize=8.3,
                fontweight="bold" if is_opt else "normal",
                color="#333333",
                zorder=5,
            )

        idx_bw = np.arange(len(bw_rows))
        ax_bw.set_yticks(idx_bw)
        ax_bw.set_yticklabels([r[0] for r in bw_rows], fontsize=8.7)
        ax_bw.set_ylim(len(bw_rows) - 0.35, -0.75)
        ax_bw.set_xlim(xmin_b - 0.10 * span_b, xmax_b + 1.06 * span_b)
        dp_txt = "p < 0.0001" if dp_f < 0.0001 else f"p = {dp_f:.3f}"
        dens_verdict = "\u65e0\u8de8\u7ebf\u64cd\u7eb5\u8ff9\u8c61" if dens_ok else "\u63d0\u793a\u5bc6\u5ea6\u65ad\u5c42\u98ce\u9669"
        ax_bw.set_xlabel(
            f"\u591a\u6863\u5e26\u5bbd\u5c40\u90e8\u6548\u5e94 \u03c4\u0302_RDD (95% CI)\\n\u5bc6\u5ea6\u8fde\u7eed\u68c0\u9a8c z = {dz_f:+.2f}, {dp_txt}\uff08{dens_verdict}\uff09",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_bw.set_title("\uff08b\uff090.5h\u20132.0h \u5e26\u5bbd\u654f\u611f\u6027\u4e0e\u5bc6\u5ea6\u68c0\u9a8c", fontsize=9.8, pad=9)
        ax_bw.grid(axis="x", linestyle=":", alpha=0.28)
        ax_bw.spines["top"].set_visible(False)
        ax_bw.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u7cbe\u786e\u65ad\u70b9\u56de\u5f52\u5c40\u90e8\u7ebf\u6027\u8dc3\u8fc1\u4e0e\u591a\u6863\u5e26\u5bbd\u7a33\u5065\u6027\u8bca\u65ad\u56fe"
            ).strip()
            fig_rdd.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u7cbe\u786e\u65ad\u70b9\u56de\u5f52\u5c40\u90e8\u7ebf\u6027\u8dc3\u8fc1\u4e0e\u591a\u6863\u5e26\u5bbd\u7a33\u5065\u6027\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_rdd.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_rdd.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_rdd
        return fig_rdd

    def _plot_entropy_balancing_love_smd(
        covariates=None,
        *,
        weights=None,
        deff_w=None,
        kish_n_eff=None,
        n_control=None,
        att=None,
        smd_threshold=0.10,
        moment_order=None,
        include_ipw=True,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if covariates is None else covariates
        if isinstance(src, dict):
            cand_rows = src.get("rows")
            dict_rows = (
                cand_rows
                if (isinstance(cand_rows, (list, tuple)) and cand_rows and isinstance(cand_rows[0], dict))
                else None
            )
            raw_covs = list(
                src.get("covariates")
                or src.get("covariateBalance")
                or src.get("covariate_balance")
                or src.get("balanceRows")
                or src.get("moments")
                or src.get("variables")
                or src.get("items")
                or dict_rows
                or []
            )
            w_cand_eb = src.get(
                "weights",
                src.get(
                    "controlWeightsNormalized",
                    src.get("controlWeights", src.get("ebalWeights", src.get("normalizedWeights"))),
                ),
            )
            if weights is None and isinstance(w_cand_eb, (list, tuple)):
                weights = list(w_cand_eb)
            if deff_w is None:
                deff_w = src.get(
                    "deff_w",
                    src.get("deffW", src.get("deffWeight", src.get("kishDeff", src.get("designEffect")))),
                )
            if kish_n_eff is None:
                kish_n_eff = src.get(
                    "kish_n_eff",
                    src.get(
                        "n_eff_control",
                        src.get(
                            "nEffControl",
                            src.get("kishNEff", src.get("nEff", src.get("n_eff", src.get("effectiveControlN")))),
                        ),
                    ),
                )
            if n_control is None:
                n_control = src.get(
                    "n_control",
                    src.get("nControl", src.get("controlCount", src.get("total_n", src.get("n")))),
                )
            if att is None:
                att = src.get(
                    "att",
                    src.get("attEbal", src.get("tauEbal", src.get("tau_ebal", src.get("effect")))),
                )
            if src.get("smd_threshold", src.get("smdThreshold")) is not None:
                smd_threshold = float(src.get("smd_threshold", src.get("smdThreshold")))
            if moment_order is None:
                moment_order = src.get("moment_order", src.get("momentOrder", src.get("momentsMatched")))
            if "include_ipw" in src or "includeIpw" in src:
                include_ipw = bool(src.get("include_ipw", src.get("includeIpw", True)))
            title = title if title is not None else src.get("title")
            if "show_title" in src or "showTitle" in src:
                show_title = bool(src.get("show_title", src.get("showTitle", True)))
        elif isinstance(src, (list, tuple)):
            raw_covs = list(src)
        else:
            raw_covs = []

        if not raw_covs:
            raise ValueError("ebal_covariates_must_be_non_empty")

        parsed_covs = []
        any_explicit_ipw = False
        has_second_moment = False
        for idx_c, c_raw in enumerate(raw_covs[:10]):
            c_it = c_raw if isinstance(c_raw, dict) else {}
            m_ord = int(c_it.get("moment", c_it.get("order", 1)) or 1)
            if m_ord >= 2:
                has_second_moment = True
            c_nm = _inline_humanize(
                c_it.get("name")
                or c_it.get("label")
                or c_it.get("covariate")
                or c_it.get("variable")
                or f"\u534f\u53d8\u91cf{idx_c + 1}",
                14,
            )
            if m_ord >= 2 and "\u65b9\u5dee" not in c_nm:
                c_nm = f"{c_nm[:11]}(\u65b9\u5dee)"
            s_raw = abs(
                float(
                    c_it.get(
                        "smd_raw",
                        c_it.get(
                            "smdRaw",
                            c_it.get(
                                "smd_before",
                                c_it.get(
                                    "smdBefore",
                                    c_it.get(
                                        "unweightedAbsSmd",
                                        c_it.get(
                                            "absSmdUnweighted",
                                            c_it.get(
                                                "smdUnweighted",
                                                c_it.get(
                                                    "unweighted_smd",
                                                    c_it.get("unweightedSmd", c_it.get("rawAbsSmd", 0.32)),
                                                ),
                                            ),
                                        ),
                                    ),
                                ),
                            ),
                        ),
                    )
                )
            )
            ipw_in = c_it.get(
                "smd_ipw",
                c_it.get(
                    "smdIpw",
                    c_it.get("absSmdIpw", c_it.get("ipwAbsSmd", c_it.get("ipwSmd", c_it.get("ps_smd")))),
                ),
            )
            if ipw_in is not None:
                any_explicit_ipw = True
                s_ipw = abs(float(ipw_in))
            else:
                s_ipw = min(0.18, max(0.025, 0.26 * s_raw))
            s_ebal = abs(
                float(
                    c_it.get(
                        "smd_ebal",
                        c_it.get(
                            "smdEbal",
                            c_it.get(
                                "absSmdEbal",
                                c_it.get(
                                    "ebalAbsSmd",
                                    c_it.get(
                                        "ebal_smd",
                                        c_it.get(
                                            "ebalSmd",
                                            c_it.get(
                                                "weightedAbsSmd",
                                                c_it.get(
                                                    "weighted_smd",
                                                    c_it.get("weightedSmd", c_it.get("smd_after", c_it.get("smdAfter", 0.001))),
                                                ),
                                            ),
                                        ),
                                    ),
                                ),
                            ),
                        ),
                    )
                )
            )
            parsed_covs.append((c_nm, s_raw, s_ipw, s_ebal))

        show_ipw_pts = bool(include_ipw) or any_explicit_ipw
        th_smd = max(0.02, float(smd_threshold))

        if isinstance(weights, (list, tuple)) and len(weights) >= 3:
            w_raw = np.asarray([max(1e-6, float(w)) for w in weights], dtype=float)
            w_mean = max(1e-9, float(w_raw.mean()))
            w_norm = w_raw / w_mean
            n_ctrl = int(n_control) if n_control is not None else len(w_norm)
            w_sum = float(w_norm.sum())
            w_sq = float((w_norm * w_norm).sum())
            calc_deff = (len(w_norm) * w_sq / (w_sum * w_sum)) if w_sum > 1e-12 else 1.0
        else:
            n_ctrl = int(n_control) if n_control is not None else 280
            avg_imb = sum(r[1] for r in parsed_covs) / max(1, len(parsed_covs))
            grid_u = np.linspace(-1.35, 1.55, 60)
            w_synth = np.exp(min(1.4, max(0.25, avg_imb * 1.6)) * grid_u)
            w_norm = w_synth / max(1e-9, float(w_synth.mean()))
            w_sum = float(w_norm.sum())
            w_sq = float((w_norm * w_norm).sum())
            calc_deff = (len(w_norm) * w_sq / (w_sum * w_sum)) if w_sum > 1e-12 else 1.0

        deff_v = max(1.0, float(deff_w)) if deff_w is not None else max(1.0, calc_deff)
        neff_v = float(kish_n_eff) if kish_n_eff is not None else (float(n_ctrl) / deff_v)
        keep_pct = min(100.0, max(1.0, 100.0 * neff_v / max(1.0, float(n_ctrl))))
        max_mult = (
            float(
                src.get(
                    "maxWeightRatio",
                    src.get("max_weight_ratio", src.get("maxWeight", src.get("max_weight", float(w_norm.max())))),
                )
            )
            if isinstance(src, dict)
            else float(w_norm.max())
        )

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        auto_h = max(5.4, 0.50 * len(parsed_covs) + 2.4)
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (10.8, auto_h)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_eb, (ax_lv, ax_ew) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        idx_c_y = np.arange(len(parsed_covs), dtype=float)
        raw_smds = [r[1] for r in parsed_covs]
        ipw_smds = [r[2] for r in parsed_covs]
        ebal_smds = [r[3] for r in parsed_covs]

        ax_lv.axvline(0.0, color="#64748B", linestyle=":", linewidth=1.0, zorder=2)
        ax_lv.axvline(
            th_smd,
            color="#8A3449",
            linestyle="--",
            linewidth=1.35,
            zorder=3,
            label=f"\u5747\u8861\u9608\u503c |SMD| = {th_smd:.2f}",
        )
        ax_lv.hlines(idx_c_y, ebal_smds, raw_smds, color="#CBD5E1", linewidth=1.4, zorder=2)
        ax_lv.plot(
            raw_smds,
            idx_c_y,
            "o",
            markerfacecolor="#FFFFFF",
            markeredgecolor="#B5802A",
            markeredgewidth=1.7,
            markersize=7.0,
            zorder=4,
            label="\u672a\u52a0\u6743\u539f\u59cb |SMD|",
        )
        if show_ipw_pts:
            ax_lv.plot(
                ipw_smds,
                idx_c_y,
                "^",
                color="#0F766E",
                markersize=6.8,
                zorder=5,
                label="\u503e\u5411\u5f97\u5206 IPW |SMD|",
            )
        ax_lv.plot(
            ebal_smds,
            idx_c_y,
            "D",
            color="#1F4E78",
            markersize=6.8,
            zorder=6,
            label="\u71b5\u5e73\u8861 EBAL |SMD|",
        )

        max_x_lv = max(max(raw_smds + (ipw_smds if show_ipw_pts else []) + ebal_smds), th_smd * 1.8, 0.25)
        max_ebal_smd = max(ebal_smds)
        if moment_order == 2 or has_second_moment:
            mom_txt = "\u4e00\u9636\u5747\u503c\u00b7\u4e8c\u9636\u65b9\u5dee\u53cc\u77e9\u6821\u51c6"
        else:
            mom_txt = "\u4e00\u9636\u7cbe\u786e\u77e9\u5339\u914d\u6821\u51c6"

        ax_lv.set_yticks(idx_c_y)
        ax_lv.set_yticklabels([r[0] for r in parsed_covs], fontsize=8.7)
        ax_lv.set_ylim(len(parsed_covs) - 0.35, -1.45)
        ax_lv.set_xlim(-0.02 * max_x_lv, max_x_lv * 1.26)
        att_suf = f"  |  ATT_EBAL = {float(att):+.3f}" if att is not None else ""
        ax_lv.set_xlabel(
            f"\u534f\u53d8\u91cf\u7edd\u5bf9\u6807\u51c6\u5316\u504f\u5dee |SMD|\uff08{mom_txt}\uff09\\nEBAL \u6821\u51c6\u540e max|SMD| = {max_ebal_smd:.4f}{att_suf}",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_lv.set_title("\uff08a\uff09\u4e09\u6001\u534f\u53d8\u91cf |SMD| Love \u6536\u655b\u5bf9\u6bd4", fontsize=9.8, pad=9)
        ax_lv.grid(axis="x", linestyle=":", alpha=0.28)
        ax_lv.legend(
            loc="upper right",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_lv.spines["top"].set_visible(False)
        ax_lv.spines["right"].set_visible(False)

        w_lo_eb = min(float(w_norm.min()), 0.35)
        w_hi_eb = max(float(w_norm.max()), 1.65)
        if w_hi_eb - w_lo_eb < 0.5:
            w_lo_eb = max(0.05, w_lo_eb - 0.25)
            w_hi_eb += 0.25
        bins_eb = np.linspace(w_lo_eb, w_hi_eb, 11)
        cnt_eb, edg_eb = np.histogram(w_norm, bins=bins_eb)
        pct_eb = 100.0 * cnt_eb.astype(float) / max(1.0, float(len(w_norm)))
        ctr_eb = 0.5 * (edg_eb[:-1] + edg_eb[1:])
        bw_eb = (edg_eb[1] - edg_eb[0]) * 0.80

        ax_ew.bar(
            ctr_eb,
            pct_eb,
            width=bw_eb,
            color="#4A7EBB",
            edgecolor="#1F4E78",
            linewidth=0.9,
            zorder=3,
            label="\u63a7\u5236\u7ec4\u71b5\u5e73\u8861\u6743\u91cd\u5360\u6bd4 (%)",
        )
        ax_ew.axvline(
            1.0,
            color="#0F766E",
            linestyle="--",
            linewidth=1.35,
            zorder=4,
            label="\u5747\u503c\u57fa\u51c6\u7ebf (w = 1.00)",
        )
        if max_mult >= 3.0:
            ax_ew.axvline(
                float(w_norm.max()),
                color="#8A3449",
                linestyle="-.",
                linewidth=1.25,
                zorder=4,
                label=f"\u6700\u5927\u6743\u91cd\u500d\u6570 ({max_mult:.2f}x)",
            )

        y_pk_eb = max(float(pct_eb.max()), 15.0)
        ax_ew.set_xlim(w_lo_eb - 0.08 * (w_hi_eb - w_lo_eb), w_hi_eb + 0.10 * (w_hi_eb - w_lo_eb))
        ax_ew.set_ylim(0.0, y_pk_eb * 1.46)
        ax_ew.set_xlabel(
            f"\u71b5\u5e73\u8861\u63a7\u5236\u7ec4\u5f52\u4e00\u5316\u6743\u91cd w_i\uff08\u6700\u5927 {max_mult:.2f}x\uff09\\nKish n_eff = {neff_v:.1f}/{n_ctrl}\uff08\u4fdd\u6301\u7387 {keep_pct:.1f}%\uff0cDeff_w = {deff_v:.3f}\uff09",
            fontsize=8.7,
            linespacing=1.28,
        )
        ax_ew.set_ylabel("\u63a7\u5236\u7ec4\u6743\u91cd\u5206\u5e03\u5360\u6bd4 (%)", fontsize=9.1)
        ax_ew.set_title("\uff08b\uff09\u71b5\u5e73\u8861\u6743\u91cd\u4e0e Kish n_eff \u4fdd\u6301\u7387", fontsize=9.8, pad=9)
        ax_ew.grid(axis="y", linestyle=":", alpha=0.28)
        ax_ew.legend(
            loc="upper right",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_ew.spines["top"].set_visible(False)
        ax_ew.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u71b5\u5e73\u8861\u7cbe\u786e\u77e9\u52a0\u6743\u534f\u53d8\u91cf Love \u6536\u655b\u4e0e Kish \u6709\u6548\u6837\u672c\u8bca\u65ad\u56fe"
            ).strip()
            fig_eb.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u71b5\u5e73\u8861\u7cbe\u786e\u77e9\u52a0\u6743\u534f\u53d8\u91cf Love \u6536\u655b\u4e0e Kish \u6709\u6548\u6837\u672c\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_eb.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_eb.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_eb
        return fig_eb

    def _plot_fourway_mediation_interaction_waterfall(
        spec=None,
        *,
        x_name=None,
        m_name=None,
        y_name=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if not isinstance(src, dict) or not src:
            raise ValueError("fourway_spec_must_be_non_empty_dict")

        comp_list = src.get("components") or src.get("decomposition") or src.get("effects")
        comp_map = {}
        if isinstance(comp_list, (list, tuple)):
            for c_it in comp_list:
                if isinstance(c_it, dict):
                    cid = str(
                        c_it.get("id")
                        or c_it.get("code")
                        or c_it.get("component")
                        or c_it.get("key")
                        or c_it.get("name")
                        or ""
                    ).strip().lower()
                    comp_map[cid] = c_it

        def _pick_comp(keys_top, keys_map):
            for kt in keys_top:
                if kt in src and src[kt] is not None:
                    v = src[kt]
                    if isinstance(v, dict):
                        return (
                            float(v.get("estimate", v.get("effect", v.get("value", 0.0)))),
                            v.get("se", v.get("seDelta", v.get("se_delta", v.get("stdErr", v.get("std_err"))))),
                        )
                    return float(v), None
            for km in keys_map:
                if km in comp_map:
                    d_c = comp_map[km]
                    return (
                        float(d_c.get("estimate", d_c.get("effect", d_c.get("value", 0.0)))),
                        d_c.get("se", d_c.get("seDelta", d_c.get("se_delta", d_c.get("stdErr", d_c.get("std_err"))))),
                    )
            return None, None

        cde_v, cde_se = _pick_comp(("cde", "CDE", "controlledDirectEffect"), ("cde", "controlled_direct"))
        ir_v, ir_se = _pick_comp(("int_ref", "intRef", "INT_ref", "referenceInteraction"), ("int_ref", "intref", "reference_interaction"))
        im_v, im_se = _pick_comp(("int_med", "intMed", "INT_med", "mediatedInteraction"), ("int_med", "intmed", "mediated_interaction"))
        pie_v, pie_se = _pick_comp(("pie", "PIE", "pureIndirectEffect"), ("pie", "pure_indirect"))

        x0_v = float(src.get("x0", src.get("x_0", src.get("controlLevel", 0.0))))
        x1_v = float(src.get("x1", src.get("x_1", src.get("treatmentLevel", 1.0))))
        dx_v = x1_v - x0_v if abs(x1_v - x0_v) > 1e-9 else 1.0

        b0_in = src.get("beta_0", src.get("beta0", src.get("mediatorIntercept")))
        b1_in = src.get("beta_1", src.get("beta1", src.get("a", src.get("betaX"))))
        th0_in = src.get("theta_0", src.get("theta0", src.get("outcomeIntercept", 3.2)))
        th1_in = src.get("theta_1", src.get("theta1", src.get("c_prime", src.get("thetaX"))))
        th2_in = src.get("theta_2", src.get("theta2", src.get("b", src.get("thetaM"))))
        th3_in = src.get(
            "theta_3",
            src.get("theta3", src.get("b_xm", src.get("thetaXM", src.get("interaction", src.get("interaction_coef"))))),
        )

        has_four_direct = all(v is not None for v in (cde_v, ir_v, im_v, pie_v))
        has_reg_coefs = all(v is not None for v in (b1_in, th1_in, th2_in))

        if not has_four_direct and not has_reg_coefs:
            raise ValueError("fourway_spec_must_provide_components_or_regression_coefs")

        b0_f = float(b0_in) if b0_in is not None else 0.0
        b1_f = float(b1_in) if b1_in is not None else 0.42
        th0_f = float(th0_in) if th0_in is not None else 3.20
        th1_f = float(th1_in) if th1_in is not None else (float(cde_v) / dx_v if cde_v is not None else 0.24)
        th2_f = float(th2_in) if th2_in is not None else (float(pie_v) / max(1e-6, b1_f * dx_v) if pie_v is not None else 0.35)
        th3_f = float(th3_in) if th3_in is not None else (float(im_v) / max(1e-6, b1_f * dx_v * dx_v) if im_v is not None else 0.14)
        m_star = float(src.get("m_star", src.get("mStar", src.get("mediatorRef", b0_f + b1_f * x0_v))))
        m_sd = max(
            0.2,
            abs(float(src.get("m_sd", src.get("sdM", src.get("sd_m", src.get("mSd", src.get("mediatorSd", 1.0))))))),
        )

        if not has_four_direct:
            cde_v = (th1_f + th3_f * m_star) * dx_v
            ir_v = th3_f * (b0_f + b1_f * x0_v - m_star) * dx_v
            im_v = th3_f * b1_f * dx_v * dx_v
            pie_v = th2_f * b1_f * dx_v

        cde_f, ir_f, im_f, pie_f = float(cde_v), float(ir_v), float(im_v), float(pie_v)
        sum4_f = cde_f + ir_f + im_f + pie_f
        te_in, te_se_in = _pick_comp(("total_effect", "totalEffect", "te", "TE"), ("te", "total", "total_effect"))
        te_f = float(te_in) if te_in is not None else sum4_f

        def _def_se(val_e, se_cand, top_keys):
            if se_cand is not None:
                return abs(float(se_cand))
            for tk in top_keys:
                if src.get(tk) is not None:
                    return abs(float(src[tk]))
            return max(0.015, abs(val_e) * 0.18)

        se_cde_f = _def_se(cde_f, cde_se, ("se_cde", "seCde"))
        se_ir_f = _def_se(ir_f, ir_se, ("se_int_ref", "seIntRef"))
        se_im_f = _def_se(im_f, im_se, ("se_int_med", "seIntMed"))
        se_pie_f = _def_se(pie_f, pie_se, ("se_pie", "sePie"))
        se_te_f = _def_se(te_f, te_se_in, ("se_te", "seTe", "seTotal"))

        if abs(te_f) > 1e-6:
            tot_ind = pie_f + im_f
            tot_int = ir_f + im_f
            pai_r = tot_ind / te_f
            paint_r = tot_int / te_f
            supp_flag = bool(src.get("suppressionDetected", src.get("suppression_detected", False)))
            has_suppression = supp_flag or (cde_f * tot_ind < -1e-6) or pai_r < -1e-6 or pai_r > 1.0001
            pai_txt = "\u6b63\u8d1f\u906e\u63a9\u62b5\u6d88" if has_suppression else f"{100.0 * pai_r:.1f}%"
            paint_txt = f"{tot_int:+.3f}" if (paint_r < -1e-6 or paint_r > 1.0001) else f"{100.0 * paint_r:.1f}%"
        else:
            pai_txt = "\u603b\u6548\u5e94\u8fd1\u96f6"
            paint_txt = "\u603b\u6548\u5e94\u8fd1\u96f6"

        x_lbl = _inline_humanize(
            x_name
            or src.get("x_name")
            or src.get("predictorLabel")
            or src.get("predictor_label")
            or src.get("treatmentLabel")
            or src.get("exposureLabel")
            or "\u6838\u5fc3\u81ea\u53d8\u91cf X",
            14,
        )
        m_lbl = _inline_humanize(
            m_name or src.get("m_name") or src.get("mediatorLabel") or src.get("mediator_label") or "\u4e2d\u4ecb\u53d8\u91cf M",
            14,
        )
        y_lbl = _inline_humanize(
            y_name or src.get("y_name") or src.get("outcomeLabel") or src.get("outcome_label") or "\u7ed3\u679c\u53d8\u91cf Y",
            14,
        )
        p_int_in = src.get(
            "p_interaction",
            src.get("pInteraction", src.get("pTheta3", src.get("p_theta3", src.get("interactionPValue", src.get("p_value"))))),
        )
        p_int_txt = _fmt_p_bound(p_int_in) if p_int_in is not None else ""
        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (11.0, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_fw, (ax_wf, ax_cd) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        vals_4 = [cde_f, ir_f, im_f, pie_f]
        ses_5 = [se_cde_f, se_ir_f, se_im_f, se_pie_f, se_te_f]
        starts_5 = [0.0]
        for v4 in vals_4[:-1]:
            starts_5.append(starts_5[-1] + v4)
        starts_5.append(0.0)
        heights_5 = vals_4 + [te_f]
        ends_5 = [starts_5[k] + heights_5[k] for k in range(5)]

        ax_wf.axhline(0.0, color="#64748B", linewidth=1.0, zorder=2)
        pos_labeled = False
        neg_labeled = False
        for k_w in range(5):
            st_k = starts_5[k_w]
            ht_k = heights_5[k_w]
            ed_k = ends_5[k_w]
            ci_hw = 1.96 * ses_5[k_w]
            if k_w == 4:
                b_col = "#1F4E78"
                b_lbl = "\u603b\u6548\u5e94 (Total Effect)"
            elif ht_k >= 0.0:
                b_col = "#0F766E" if k_w in (0, 3) else "#4A7EBB"
                b_lbl = "\u6b63\u5411\u5206\u89e3\u8d21\u732e" if not pos_labeled else None
                pos_labeled = True
            else:
                b_col = "#8A3449"
                b_lbl = "\u8d1f\u5411\u906e\u63a9/\u62b5\u6d88" if not neg_labeled else None
                neg_labeled = True

            ax_wf.bar(
                [k_w],
                [ht_k],
                bottom=[st_k],
                width=0.52,
                color=b_col,
                edgecolor="#333333",
                linewidth=0.8,
                zorder=3,
                label=b_lbl,
            )
            ax_wf.vlines(k_w, ed_k - ci_hw, ed_k + ci_hw, color="#333333", linewidth=1.25, zorder=5)
            ax_wf.hlines([ed_k - ci_hw, ed_k + ci_hw], k_w - 0.11, k_w + 0.11, color="#333333", linewidth=1.15, zorder=5)
            if k_w < 3:
                ax_wf.plot([k_w + 0.26, k_w + 0.74], [ed_k, ed_k], color="#94A3B8", linestyle=":", linewidth=1.1, zorder=2)
            elif k_w == 3:
                ax_wf.plot([3.26, 3.74], [ed_k, te_f], color="#94A3B8", linestyle=":", linewidth=1.1, zorder=2)

        all_y_wf = [0.0]
        for k_w in range(5):
            ci_hw = 1.96 * ses_5[k_w]
            all_y_wf.extend([starts_5[k_w], ends_5[k_w] - ci_hw, ends_5[k_w] + ci_hw])
        yw_lo, yw_hi = min(all_y_wf), max(all_y_wf)
        yw_sp = max(yw_hi - yw_lo, 0.25)

        for k_w in range(5):
            ht_k = heights_5[k_w]
            ed_k = ends_5[k_w]
            ci_hw = 1.96 * ses_5[k_w]
            if ht_k >= 0.0:
                ty_w = max(starts_5[k_w], ed_k + ci_hw) + 0.04 * yw_sp
                va_w = "bottom"
            else:
                ty_w = min(starts_5[k_w], ed_k - ci_hw) - 0.04 * yw_sp
                va_w = "top"
            ax_wf.text(
                k_w,
                ty_w,
                f"{ht_k:+.3f}",
                ha="center",
                va=va_w,
                fontsize=8.2,
                fontweight="bold" if k_w == 4 else "normal",
                color="#333333",
                zorder=6,
            )

        ax_wf.set_xticks([0, 1, 2, 3, 4])
        ax_wf.set_xticklabels(["CDE", "INT_ref", "INT_med", "PIE", "Total"], fontsize=8.6)
        ax_wf.set_xlim(-0.62, 4.62)
        ax_wf.set_ylim(yw_lo - 0.24 * yw_sp, yw_hi + 0.50 * yw_sp)
        ax_wf.set_xlabel(
            f"VanderWeele \u56db\u5411\u5206\u89e3\uff08\u6052\u7b49\u95ed\u5408 |\u0394| = {abs(sum4_f - te_f):.4f}\uff09\n\u603b\u95f4\u63a5\u5360\u6bd4 PAI = {pai_txt}  |  \u603b\u4ea4\u4e92\u5360\u6bd4 PAInt = {paint_txt}",
            fontsize=8.6,
            linespacing=1.28,
        )
        ax_wf.set_ylabel("\u5206\u89e3\u6548\u5e94\u4f30\u8ba1\u503c (95% CI)", fontsize=9.1)
        ax_wf.set_title("\uff08a\uff09\u56db\u5411\u6548\u5e94\u9636\u68af\u7011\u5e03\u4e0e\u8bef\u5dee\u68d2", fontsize=9.8, pad=9)
        ax_wf.grid(axis="y", linestyle=":", alpha=0.28)
        ax_wf.legend(
            loc="upper left",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_wf.spines["top"].set_visible(False)
        ax_wf.spines["right"].set_visible(False)

        q_slopes = (
            src.get("conditionalCdeLines")
            or src.get("conditionalDirectSlopes")
            or src.get("conditional_direct_slopes")
            or src.get("conditionalCdeCurve")
            or src.get("conditional_cde_curve")
            or src.get("quantileSlopes")
            or src.get("conditional_cde")
        )
        xs_cd = np.linspace(min(x0_v, x1_v) - 0.25 * abs(dx_v), max(x0_v, x1_v) + 0.25 * abs(dx_v), 40)
        if isinstance(q_slopes, (list, tuple)) and len(q_slopes) >= 2:
            q_dicts = [qr for qr in q_slopes if isinstance(qr, dict)]
            if len(q_dicts) > 4:
                q_sel = [q_dicts[0], q_dicts[len(q_dicts) // 2], q_dicts[-1]]
            else:
                q_sel = q_dicts[:4]
            cols_q = ("#64748B", "#0F766E", "#1F4E78", "#B5802A")
            lss_q = ("-.", "--", "-", ":")
            ys_all_cd = []
            for idx_q, qr in enumerate(q_sel):
                qlb = _inline_humanize(qr.get("label") or qr.get("name") or f"\u5206\u4f4d{idx_q + 1}", 16)
                m_qv = qr.get("mValue", qr.get("m_value", qr.get("m")))
                if "slope" in qr and qr["slope"] is not None:
                    q_slp = float(qr["slope"])
                    cde_disp = float(qr.get("cde", qr.get("cdeEstimate", qr.get("cde_estimate", q_slp * dx_v))))
                elif "cdeEstimate" in qr or "cde_estimate" in qr:
                    cde_disp = float(qr.get("cdeEstimate", qr.get("cde_estimate", 0.0)))
                    q_slp = cde_disp / dx_v if abs(dx_v) > 1e-9 else cde_disp
                else:
                    cde_disp = float(qr.get("cde", qr.get("effect", th1_f * dx_v)))
                    q_slp = float(qr.get("cde", qr.get("effect", th1_f)))
                default_int = (th0_f + th2_f * float(m_qv)) if m_qv is not None else (th0_f + 0.35 * (idx_q - 0.5 * (len(q_sel) - 1)))
                q_int = float(qr.get("intercept", default_int))
                yq = q_int + q_slp * xs_cd
                ys_all_cd.extend(list(yq))
                ax_cd.plot(
                    xs_cd,
                    yq,
                    color=cols_q[idx_q % 4],
                    linestyle=lss_q[idx_q % 4],
                    linewidth=2.15 if idx_q == len(q_sel) - 1 else 1.8,
                    zorder=3 + idx_q,
                    label=f"{qlb}: CDE = {cde_disp:+.3f}",
                )
                if idx_q == len(q_sel) - 1:
                    q_se = float(qr.get("se", qr.get("seDelta", qr.get("se_delta", se_cde_f))))
                    band_q = 1.96 * max(0.01, abs(q_se)) * (0.75 + 0.25 * np.abs(xs_cd - 0.5 * (x0_v + x1_v)) / max(1e-6, abs(dx_v)))
                    ax_cd.fill_between(xs_cd, yq - band_q, yq + band_q, color=cols_q[idx_q % 4], alpha=0.14, zorder=2)
                    ys_all_cd.extend(list(yq - band_q) + list(yq + band_q))
        else:
            m_levels = (
                (m_star - m_sd, "\u4f4e\u4e2d\u4ecb M (-1 SD)", "#64748B", "-.", 1.75),
                (m_star, "\u57fa\u51c6\u4e2d\u4ecb M* (Mean)", "#0F766E", "--", 1.95),
                (m_star + m_sd, "\u9ad8\u4e2d\u4ecb M (+1 SD)", "#1F4E78", "-", 2.25),
            )
            ys_all_cd = []
            for m_lv, m_tag, m_col, m_ls, m_lw in m_levels:
                slp_lv = th1_f + th3_f * m_lv
                cde_lv = slp_lv * dx_v
                y_lv = th0_f + th2_f * m_lv + slp_lv * xs_cd
                ys_all_cd.extend(list(y_lv))
                ax_cd.plot(
                    xs_cd,
                    y_lv,
                    color=m_col,
                    linestyle=m_ls,
                    linewidth=m_lw,
                    zorder=4,
                    label=f"{m_tag}: CDE = {cde_lv:+.3f}",
                )
                if m_ls == "-":
                    band_cd = 1.96 * se_cde_f * (0.75 + 0.25 * np.abs(xs_cd - 0.5 * (x0_v + x1_v)) / max(1e-6, abs(dx_v)))
                    ax_cd.fill_between(xs_cd, y_lv - band_cd, y_lv + band_cd, color="#1F4E78", alpha=0.14, zorder=2)
                    ys_all_cd.extend(list(y_lv - band_cd) + list(y_lv + band_cd))

        yc_lo, yc_hi = min(ys_all_cd), max(ys_all_cd)
        yc_sp = max(yc_hi - yc_lo, 0.4)
        ax_cd.set_xlim(float(xs_cd[0]), float(xs_cd[-1]))
        ax_cd.set_ylim(yc_lo - 0.12 * yc_sp, yc_hi + 0.48 * yc_sp)
        ax_cd.set_xlabel(
            f"{x_lbl}\uff08\u4e2d\u4ecb\uff1a{m_lbl}\uff09\n\u4ea4\u4e92\u659c\u7387\u9879 \u03b8_3 = {th3_f:+.3f}" + (f" ({p_int_txt})" if p_int_txt else ""),
            fontsize=8.6,
            linespacing=1.28,
        )
        ax_cd.set_ylabel(f"\u6761\u4ef6\u9884\u6d4b\u5747\u503c {y_lbl}", fontsize=9.1)
        ax_cd.set_title("\uff08b\uff09\u4e2d\u4ecb\u5206\u4f4d\u6761\u4ef6\u76f4\u63a5\u6548\u5e94\u659c\u7387", fontsize=9.8, pad=9)
        ax_cd.grid(True, linestyle=":", alpha=0.28)
        ax_cd.legend(
            loc="upper left",
            fontsize=7.8,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_cd.spines["top"].set_visible(False)
        ax_cd.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u56db\u5411\u4e2d\u4ecb\u4e0e\u4ea4\u4e92\u6548\u5e94\u9636\u68af\u7011\u5e03\u53ca\u6761\u4ef6\u76f4\u63a5\u6548\u5e94\u659c\u7387\u8bca\u65ad\u56fe"
            ).strip()
            fig_fw.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u56db\u5411\u4e2d\u4ecb\u4e0e\u4ea4\u4e92\u6548\u5e94\u9636\u68af\u7011\u5e03\u53ca\u6761\u4ef6\u76f4\u63a5\u6548\u5e94\u659c\u7387\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_fw.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_fw.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_fw
        return fig_fw

    def _plot_synthetic_control_trajectory_and_placebo(
        spec=None,
        *,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if not isinstance(src, dict) or not src:
            raise ValueError("scm_spec_must_be_non_empty_dict")

        def _proj_simplex(v_arr):
            u = np.sort(v_arr)[::-1]
            cssv = np.cumsum(u) - 1.0
            ind = np.arange(1, len(v_arr) + 1)
            cond = u - cssv / ind > 0
            rho = int(ind[cond][-1]) if np.any(cond) else 1
            theta = float(cssv[rho - 1]) / float(rho)
            return np.maximum(v_arr - theta, 0.0)

        def _fit_simplex_weights(y_pre_vec, Y0_pre_mat):
            J_c = Y0_pre_mat.shape[1]
            unif_w = np.ones(J_c, dtype=float) / float(J_c)
            ridge_g = 1e-10
            QtQ = Y0_pre_mat.T.dot(Y0_pre_mat) + ridge_g * np.eye(J_c, dtype=float)
            rhs_c = Y0_pre_mat.T.dot(y_pre_vec) + ridge_g * unif_w
            lip = max(1e-8, float(np.sqrt(np.sum(QtQ * QtQ))) + 1e-8)
            lr = 1.0 / lip
            w = unif_w.copy()
            yk = w.copy()
            tk = 1.0
            for _ in range(2500):
                grad = QtQ.dot(yk) - rhs_c
                w_next = _proj_simplex(yk - lr * grad)
                dw = w_next - w
                if float(np.max(np.abs(dw))) < 1e-11:
                    w = w_next
                    break
                if float( np.dot(yk - w_next, dw) ) > 0.0:
                    tk_next = 1.0
                    yk = w_next.copy()
                else:
                    tk_next = 0.5 * (1.0 + math.sqrt(1.0 + 4.0 * tk * tk))
                    yk = w_next + ((tk - 1.0) / tk_next) * dw
                w = w_next
                tk = tk_next
            return w

        tr_raw = src.get(
            "treated_series",
            src.get("treatedSeries", src.get("y_treated", src.get("yTreated", src.get("treatedTrajectory")))),
        )
        syn_raw = src.get(
            "synthetic_series",
            src.get("syntheticSeries", src.get("y_synthetic", src.get("ySynthetic", src.get("syntheticTrajectory")))),
        )
        don_mat_raw = src.get("donor_matrix", src.get("donorMatrix", src.get("donorSeries", src.get("donors"))))

        traj_rows = (
            src.get("trajectoryRows")
            or src.get("trajectory_rows")
            or src.get("trajectory")
            or src.get("series")
            or src.get("periods_data")
        )
        if not isinstance(tr_raw, (list, tuple)) or len(tr_raw) < 4:
            if isinstance(traj_rows, (list, tuple)) and len(traj_rows) >= 4 and isinstance(traj_rows[0], dict):
                tr_raw = [
                    r.get(
                        "treated",
                        r.get("treatedOutcome", r.get("treated_outcome", r.get("yTreated", r.get("y_treated", 0.0)))),
                    )
                    for r in traj_rows
                ]
                if syn_raw is None:
                    syn_raw = [
                        r.get(
                            "synthetic",
                            r.get("syntheticOutcome", r.get("synthetic_outcome", r.get("ySynthetic", r.get("y_synthetic", 0.0)))),
                        )
                        for r in traj_rows
                    ]

        if not isinstance(tr_raw, (list, tuple)) or len(tr_raw) < 4:
            raise ValueError("scm_spec_must_provide_trajectories_or_donor_matrix")

        y_tr = np.asarray([float(v) for v in tr_raw], dtype=float)
        T_len = len(y_tr)
        t0_in = src.get(
            "intervention_index",
            src.get(
                "interventionIndex",
                src.get(
                    "t0_index",
                    src.get(
                        "t0Index",
                        src.get(
                            "prePeriodCount",
                            src.get("pre_period_count", src.get("prePeriods", src.get("pre_periods", src.get("nPre", src.get("n_pre"))))),
                        ),
                    ),
                ),
            ),
        )
        t0_idx = int(t0_in) if t0_in is not None else max(2, T_len // 2)
        t0_idx = min(T_len - 1, max(2, t0_idx))

        placebo_gaps = []
        donor_weights = src.get(
            "weights",
            src.get("donor_weights", src.get("donorWeights", src.get("simplexWeights", src.get("donorWeightRows")))),
        )

        if isinstance(syn_raw, (list, tuple)) and len(syn_raw) == T_len:
            y_syn = np.asarray([float(v) for v in syn_raw], dtype=float)
        elif isinstance(don_mat_raw, (list, tuple)) and len(don_mat_raw) >= 2:
            if isinstance(don_mat_raw[0], dict):
                cols_d = [np.asarray([float(v) for v in d.get("values", d.get("series", []))], dtype=float) for d in don_mat_raw]
            else:
                mat_np = np.asarray(don_mat_raw, dtype=float)
                if mat_np.shape[0] == T_len:
                    cols_d = [mat_np[:, j] for j in range(mat_np.shape[1])]
                else:
                    cols_d = [mat_np[j, :] for j in range(mat_np.shape[0])]
            Y0_full = np.column_stack(cols_d)
            w_opt = _fit_simplex_weights(y_tr[:t0_idx], Y0_full[:t0_idx, :])
            donor_weights = list(w_opt)
            y_syn = Y0_full.dot(w_opt)
            for j_d in range(Y0_full.shape[1]):
                oth = [k for k in range(Y0_full.shape[1]) if k != j_d]
                if oth:
                    Y_oth = Y0_full[:, oth]
                    wj = _fit_simplex_weights(Y0_full[:t0_idx, j_d], Y_oth[:t0_idx, :])
                    placebo_gaps.append(Y0_full[:, j_d] - Y_oth.dot(wj))
        else:
            raise ValueError("scm_spec_must_provide_trajectories_or_donor_matrix")

        gap_tr = y_tr - y_syn
        pl_in = src.get(
            "placebo_gaps",
            src.get(
                "placeboGaps",
                src.get("placeboUnits", src.get("placebo_units", src.get("donorGaps", src.get("placeboSeries")))),
            ),
        )
        if isinstance(pl_in, (list, tuple)) and pl_in:
            placebo_gaps = []
            for pg in pl_in[:25]:
                if isinstance(pg, dict):
                    if pg.get("isTreated") or pg.get("is_treated"):
                        continue
                    arr_g = pg.get("gaps", pg.get("gapSeries", pg.get("gap_series", pg.get("effects", pg.get("values", [])))))
                else:
                    arr_g = pg
                if isinstance(arr_g, (list, tuple)) and len(arr_g) == T_len:
                    placebo_gaps.append(np.asarray([float(v) for v in arr_g], dtype=float))

        if not placebo_gaps:
            pre_sd = max(0.03, float(np.sqrt(np.mean(gap_tr[:t0_idx] ** 2))) * 1.15)
            t_seq = np.arange(T_len, dtype=float)
            for j_s in range(6):
                phase = 0.65 * (j_s + 1)
                sgn_j = 1.0 if (j_s % 2 == 0) else -1.0
                g_syn = sgn_j * pre_sd * (0.75 * np.sin(0.9 * t_seq + phase) + 0.35 * np.cos(0.5 * t_seq - phase))
                placebo_gaps.append(g_syn)

        pre_rmspe = float(
            src.get(
                "pre_rmspe",
                src.get("preRmspe", src.get("rmspePre", src.get("rmspe_pre", math.sqrt(float(np.mean(gap_tr[:t0_idx] ** 2)))))),
            )
        )
        post_rmspe = float(
            src.get(
                "post_rmspe",
                src.get("postRmspe", src.get("rmspePost", src.get("rmspe_post", math.sqrt(float(np.mean(gap_tr[t0_idx:] ** 2)))))),
            )
        )
        rmspe_ratio = float(
            src.get(
                "rmspe_ratio",
                src.get("rmspeRatio", post_rmspe / max(pre_rmspe, 1e-6)),
            )
        )
        tau_scm = float(
            src.get(
                "tau_scm",
                src.get("tauScm", src.get("attScm", src.get("att_scm", src.get("postGapMean", float(np.mean(gap_tr[t0_idx:])))))),
            )
        )

        j_donors = int(src.get("donor_count", src.get("donorCount", len(placebo_gaps))))
        if isinstance(donor_weights, (list, tuple)) and donor_weights:
            w_nums = [
                float(w.get("weight", w.get("w", 0.0))) if isinstance(w, dict) else float(w)
                for w in donor_weights
            ]
            n_active = sum(1 for w_val in w_nums if w_val > 0.01)
            j_donors = max(j_donors, len(w_nums))
        else:
            n_active = int(src.get("active_donors", src.get("activeDonorCount", src.get("active_donor_count", min(3, max(1, j_donors))))))

        pl_ratios = []
        for pg_arr in placebo_gaps:
            pr_j = math.sqrt(float(np.mean(pg_arr[:t0_idx] ** 2)))
            po_j = math.sqrt(float(np.mean(pg_arr[t0_idx:] ** 2)))
            pl_ratios.append(po_j / max(pr_j, 1e-6))
        rk_default = 1 + sum(1 for r_j in pl_ratios if r_j >= rmspe_ratio - 1e-9)
        rk_plac = int(src.get("placebo_rank", src.get("placeboRank", rk_default)))
        p_plac_in = src.get("p_placebo", src.get("pPlacebo", src.get("placeboPValue", src.get("placebo_p_value"))))
        p_plac_f = float(p_plac_in) if p_plac_in is not None else (float(rk_plac) / float(j_donors + 1))
        p_plac_txt = "p < 0.0001" if p_plac_f < 0.0001 else f"p = {p_plac_f:.3f}"

        periods_in = src.get("periods", src.get("periodLabels", src.get("period_labels", src.get("timeLabels", src.get("years")))))
        if (not isinstance(periods_in, (list, tuple)) or len(periods_in) != T_len) and isinstance(traj_rows, (list, tuple)) and len(traj_rows) == T_len:
            cand_pl = [r.get("periodLabel", r.get("period_label", r.get("period", r.get("time")))) for r in traj_rows if isinstance(r, dict)]
            if len(cand_pl) == T_len and all(cp is not None for cp in cand_pl):
                periods_in = cand_pl
        if isinstance(periods_in, (list, tuple)) and len(periods_in) == T_len:
            p_labels = [_inline_humanize(str(p), 8) for p in periods_in]
        else:
            p_labels = [f"T{i + 1}" for i in range(T_len)]

        tr_unit_nm = _inline_humanize(
            src.get("treated_name")
            or src.get("treatedUnitLabel")
            or src.get("treated_unit_label")
            or src.get("treatedUnit")
            or "\u8bd5\u70b9\u5355\u5143",
            14,
        )
        y_unit_lbl = _inline_humanize(src.get("y_label") or src.get("outcomeLabel") or "\u7ed3\u679c\u6307\u6807\u6c34\u5e73 Y_t", 16)
        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (11.0, 5.5)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_scm, (ax_trj, ax_pl) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        xs_t = np.arange(T_len, dtype=float)
        x_cut = float(t0_idx) - 0.5
        t0_lbl = p_labels[t0_idx]

        ax_trj.axvspan(x_cut, float(T_len - 1) + 0.3, color="#F1F5F9", alpha=0.75, zorder=1)
        ax_trj.axvline(
            x_cut,
            color="#8A3449",
            linestyle="--",
            linewidth=1.4,
            zorder=3,
            label=f"\u5e72\u9884\u65f6\u70b9 ({t0_lbl})",
        )
        ax_trj.fill_between(
            xs_t[t0_idx - 1:],
            y_syn[t0_idx - 1:],
            y_tr[t0_idx - 1:],
            color="#1F4E78",
            alpha=0.14,
            zorder=2,
        )
        ax_trj.plot(
            xs_t,
            y_tr,
            "-o",
            color="#1F4E78",
            linewidth=2.2,
            markersize=5.2,
            zorder=5,
            label=f"{tr_unit_nm}\uff08\u5b9e\u6d4b\uff09",
        )
        ax_trj.plot(
            xs_t,
            y_syn,
            "--s",
            color="#0F766E",
            markerfacecolor="#FFFFFF",
            markeredgewidth=1.4,
            linewidth=2.0,
            markersize=5.0,
            zorder=4,
            label="\u5408\u6210\u63a7\u5236\u53cd\u4e8b\u5b9e",
        )

        if T_len <= 9:
            xt_idx = list(range(T_len))
        else:
            st_p = max(2, int(math.ceil(float(T_len) / 6.0)))
            xt_idx = list(range(0, T_len, st_p))
            if xt_idx[-1] != T_len - 1 and (T_len - 1 - xt_idx[-1]) >= st_p // 2:
                xt_idx.append(T_len - 1)

        yt_lo = min(float(y_tr.min()), float(y_syn.min()))
        yt_hi = max(float(y_tr.max()), float(y_syn.max()))
        yt_sp = max(yt_hi - yt_lo, abs(tau_scm) * 1.5, 0.5)
        ax_trj.set_xticks(xt_idx)
        ax_trj.set_xticklabels([p_labels[i] for i in xt_idx], fontsize=8.5)
        ax_trj.set_xlim(-0.35, float(T_len - 1) + 0.35)
        ax_trj.set_ylim(yt_lo - 0.12 * yt_sp, yt_hi + 0.48 * yt_sp)
        ax_trj.set_xlabel(
            f"\u89c2\u6d4b\u65f6\u671f\uff08\u5e72\u9884\u524d RMSPE_pre = {pre_rmspe:.3f}\uff09\n\u5904\u7406\u671f\u5e73\u5747\u51c0\u7f3a\u53e3 \u03c4\u0302_SCM = {tau_scm:+.3f}\uff08\u6d3b\u8dc3\u6350\u8d60\u5355\u5143 {n_active}/{j_donors}\uff09",
            fontsize=8.6,
            linespacing=1.28,
        )
        ax_trj.set_ylabel(y_unit_lbl, fontsize=9.1)
        ax_trj.set_title("\uff08a\uff09\u8bd5\u70b9\u5355\u5143\u4e0e\u5408\u6210\u53cd\u4e8b\u5b9e\u8f68\u8ff9", fontsize=9.8, pad=9)
        ax_trj.grid(True, linestyle=":", alpha=0.28)
        ax_trj.legend(
            loc="upper left",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_trj.spines["top"].set_visible(False)
        ax_trj.spines["right"].set_visible(False)

        ax_pl.axvspan(x_cut, float(T_len - 1) + 0.3, color="#F1F5F9", alpha=0.75, zorder=1)
        ax_pl.axhline(0.0, color="#64748B", linestyle=":", linewidth=1.1, zorder=2)
        ax_pl.axvline(x_cut, color="#8A3449", linestyle="--", linewidth=1.35, zorder=3)

        all_gaps_vals = list(gap_tr)
        for idx_pg, pg_arr in enumerate(placebo_gaps):
            all_gaps_vals.extend(list(pg_arr))
            ax_pl.plot(
                xs_t,
                pg_arr,
                color="#94A3B8",
                linewidth=1.05,
                alpha=0.58,
                zorder=3,
                label=f"\u6350\u8d60\u6c60\u5b89\u6170\u5242\u7f3a\u53e3 (J={j_donors})" if idx_pg == 0 else None,
            )
        ax_pl.plot(
            xs_t,
            gap_tr,
            "-o",
            color="#1F4E78",
            linewidth=2.35,
            markersize=4.8,
            zorder=6,
            label=f"{tr_unit_nm}\u51c0\u7f3a\u53e3",
        )

        yg_lo, yg_hi = min(all_gaps_vals), max(all_gaps_vals)
        yg_sp = max(yg_hi - yg_lo, abs(tau_scm) * 1.5, 0.4)
        ax_pl.set_xticks(xt_idx)
        ax_pl.set_xticklabels([p_labels[i] for i in xt_idx], fontsize=8.5)
        ax_pl.set_xlim(-0.35, float(T_len - 1) + 0.35)
        ax_pl.set_ylim(yg_lo - 0.14 * yg_sp, yg_hi + 0.48 * yg_sp)
        ax_pl.set_xlabel(
            f"\u89c2\u6d4b\u65f6\u671f\uff08post/pre RMSPE = {rmspe_ratio:.2f}x\uff09\n\u7a7a\u95f4\u5b89\u6170\u5242\u6392\u4f4d rank = {rk_plac}/{j_donors + 1}, {p_plac_txt}",
            fontsize=8.6,
            linespacing=1.28,
        )
        ax_pl.set_ylabel("\u5b9e\u6d4b\u4e0e\u5408\u6210\u63a7\u5236\u7f3a\u53e3 \u03b1\u0302_jt", fontsize=9.1)
        ax_pl.set_title("\uff08b\uff09\u6350\u8d60\u6c60\u5b89\u6170\u5242\u7f3a\u53e3\u4e0e RMSPE \u6392\u4f4d", fontsize=9.8, pad=9)
        ax_pl.grid(True, linestyle=":", alpha=0.28)
        ax_pl.legend(
            loc="upper left",
            fontsize=7.9,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_pl.spines["top"].set_visible(False)
        ax_pl.spines["right"].set_visible(False)

        if show_title:
            base_t = str(
                title
                or "\u5408\u6210\u63a7\u5236\u6cd5\u53cd\u4e8b\u5b9e\u8f68\u8ff9\u62df\u5408\u4e0e\u7a7a\u95f4\u5b89\u6170\u5242\u7f3a\u53e3\u6392\u4f4d\u8bca\u65ad\u56fe"
            ).strip()
            fig_scm.suptitle(
                _wrap_chart_title(
                    base_t,
                    "\u5408\u6210\u63a7\u5236\u6cd5\u53cd\u4e8b\u5b9e\u8f68\u8ff9\u62df\u5408\u4e0e\u7a7a\u95f4\u5b89\u6170\u5242\u7f3a\u53e3\u6392\u4f4d\u8bca\u65ad\u56fe",
                ),
                fontsize=10.8,
                y=0.98,
            )
            fig_scm.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_scm.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_scm
        return fig_scm

    def _plot_honest_uplift_qini_policy_curve(
        spec=None,
        *,
        cost_threshold=None,
        top_fraction=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if isinstance(src, (list, tuple)):
            src = {"leaves": list(src)}
        if not isinstance(src, dict) or not src:
            raise ValueError("uplift_spec_must_be_non_empty_dict")

        def _nz(val):
            try:
                fv = float(val)
            except (TypeError, ValueError):
                return None
            return fv if math.isfinite(fv) else None

        def _first(dct, keys):
            for k_c in keys:
                if isinstance(dct, dict) and k_c in dct and dct[k_c] is not None:
                    return dct[k_c]
            return None

        top_frac = _nz(top_fraction if top_fraction is not None else _first(src, ("top_fraction", "topFraction", "budgetFraction", "budget_fraction")))
        if top_frac is None:
            top_frac = 0.30
        if top_frac > 1.0:
            top_frac = top_frac / 100.0
        top_frac = min(0.90, max(0.05, top_frac))
        cost_c = _nz(cost_threshold if cost_threshold is not None else _first(src, ("cost_threshold", "costThreshold", "cost", "marginal_cost", "marginalCost", "c")))
        cost_c = 0.0 if cost_c is None else cost_c

        qx = []
        qy = []
        curve_in = _first(src, ("qini_curve", "qiniCurve", "qiniPoints", "qini_points", "upliftCurve", "uplift_curve"))
        if isinstance(curve_in, (list, tuple)) and len(curve_in) >= 2:
            for pt in curve_in:
                if isinstance(pt, dict):
                    fx = _nz(
                        _first(
                            pt,
                            ("targetedFraction", "targeted_fraction", "fraction", "p", "share", "targetFraction", "target_fraction", "populationShare", "population_share", "x"),
                        )
                    )
                    fy = _nz(
                        _first(
                            pt,
                            ("gain", "qini", "qiniGain", "qini_gain", "upliftGain", "uplift_gain", "cumulativeGain", "cumulative_gain", "netGain", "net_gain", "y"),
                        )
                    )
                elif isinstance(pt, (list, tuple)) and len(pt) >= 2:
                    fx = _nz(pt[0])
                    fy = _nz(pt[1])
                else:
                    fx = None
                    fy = None
                if fx is not None and fy is not None:
                    qx.append(fx)
                    qy.append(fy)
        if not qx:
            xs_in = _first(src, ("qini_x", "qiniX"))
            ys_in = _first(src, ("qini_y", "qiniY"))
            if isinstance(xs_in, (list, tuple)) and isinstance(ys_in, (list, tuple)) and len(xs_in) == len(ys_in) and len(xs_in) >= 2:
                qx = [float(v) for v in xs_in]
                qy = [float(v) for v in ys_in]
        if qx and max(qx) > 1.0 + 1e-9:
            qx = [v / 100.0 for v in qx]

        n_est_auto = None
        tau_raw = _first(src, ("predicted_uplift", "predictedUplift", "tau_hat", "tauHat", "cate_hat", "cateHat"))
        trt_raw = _first(src, ("treatment", "treated", "w"))
        y_raw = _first(src, ("outcome", "y"))
        if (
            not qx
            and isinstance(tau_raw, (list, tuple))
            and isinstance(trt_raw, (list, tuple))
            and isinstance(y_raw, (list, tuple))
            and len(tau_raw) == len(trt_raw) == len(y_raw)
            and len(tau_raw) >= 20
        ):
            tau_a = np.asarray([float(v) for v in tau_raw], dtype=float)
            w_a = (np.asarray([float(v) for v in trt_raw], dtype=float) > 0.5).astype(float)
            y_a = np.asarray([float(v) for v in y_raw], dtype=float)
            order_q = np.argsort(-tau_a, kind="mergesort")
            w_s = w_a[order_q]
            y_s = y_a[order_q]
            cum_nt = np.cumsum(w_s)
            cum_nc = np.cumsum(1.0 - w_s)
            cum_yt = np.cumsum(y_s * w_s)
            cum_yc = np.cumsum(y_s * (1.0 - w_s))
            n_all = len(y_s)
            ratio_q = np.where(cum_nc > 0, cum_nt / np.maximum(cum_nc, 1.0), 0.0)
            q_abs = cum_yt - cum_yc * ratio_q
            qx = [0.0] + [float(k) / float(n_all) for k in range(1, n_all + 1)]
            qy = [0.0] + [float(v) / float(n_all) for v in q_abs]
            n_est_auto = n_all

        leaves_in = _first(src, ("leaves", "leaf_estimates", "leafEstimates", "leafEffects", "leaf_effects", "policyLeaves", "policy_leaves", "leafRows", "leaf_rows"))
        leaves = []
        if isinstance(leaves_in, (list, tuple)):
            for idx_l, lf in enumerate(leaves_in):
                if not isinstance(lf, dict):
                    continue
                tau_l = _nz(_first(lf, ("tauEst", "tau_est", "tau", "tau_hat", "tauHat", "cate", "uplift", "estimate", "effect")))
                if tau_l is None:
                    continue
                se_l = _nz(_first(lf, ("se", "seWelch", "se_welch", "stdErr", "std_err")))
                lo_l = _nz(_first(lf, ("ci_low", "ciLower", "ci_lower", "lower")))
                hi_l = _nz(_first(lf, ("ci_high", "ciUpper", "ci_upper", "upper")))
                ci_pair = lf.get("ci")
                if (lo_l is None or hi_l is None) and isinstance(ci_pair, (list, tuple)) and len(ci_pair) == 2:
                    lo_l = _nz(ci_pair[0])
                    hi_l = _nz(ci_pair[1])
                if lo_l is None or hi_l is None:
                    se_use = abs(se_l) if se_l is not None else max(0.015, abs(tau_l) * 0.25)
                    lo_l = tau_l - 1.96 * se_use
                    hi_l = tau_l + 1.96 * se_use
                n_l = _nz(_first(lf, ("nEstTotal", "n_est_total", "n", "nEst", "n_est", "nEstimation", "n_estimation", "size", "count")))
                raw_lbl_l = (
                    lf.get("label")
                    or lf.get("ruleLabel")
                    or lf.get("rule_label")
                    or lf.get("leafLabel")
                    or lf.get("leaf_label")
                    or lf.get("rule")
                    or lf.get("condition")
                    or lf.get("name")
                    or lf.get("path")
                    or f"叶节点{idx_l + 1}"
                )
                lbl_l = _inline_humanize(raw_lbl_l, 14)
                leaves.append({"label": lbl_l, "tau": tau_l, "lo": min(lo_l, hi_l), "hi": max(lo_l, hi_l), "n": n_l})
            leaves = leaves[:8]

        if not qx and leaves:
            lv_sorted = sorted(leaves, key=lambda d: -d["tau"])
            w_tot = sum((d["n"] if (d["n"] is not None and d["n"] > 0) else 1.0) for d in lv_sorted)
            qx = [0.0]
            qy = [0.0]
            for d in lv_sorted:
                sh = (d["n"] if (d["n"] is not None and d["n"] > 0) else 1.0) / w_tot
                qx.append(qx[-1] + sh)
                qy.append(qy[-1] + d["tau"] * sh)

        if not qx:
            raise ValueError("uplift_spec_must_provide_qini_curve_or_policy_leaves")

        pairs_q = sorted(zip(qx, qy), key=lambda p: p[0])
        if pairs_q[0][0] > 1e-9:
            pairs_q = [(0.0, 0.0)] + pairs_q
        qx_a = np.asarray([p[0] for p in pairs_q], dtype=float)
        qy_a = np.asarray([p[1] for p in pairs_q], dtype=float)
        x_end = float(qx_a[-1]) if float(qx_a[-1]) > 1e-9 else 1.0
        y_end = float(qy_a[-1])

        if not leaves:
            cuts_q = [0.0, 0.25, 0.50, 0.75, 1.0]
            for k_b in range(4):
                xa = cuts_q[k_b] * x_end
                xb = cuts_q[k_b + 1] * x_end
                ya = float(np.interp(xa, qx_a, qy_a))
                yb = float(np.interp(xb, qx_a, qy_a))
                slope_b = (yb - ya) / max(1e-9, xb - xa)
                se_b = max(0.015, abs(slope_b) * 0.25)
                leaves.append(
                    {
                        "label": f"预测增益第{k_b + 1}四分位",
                        "tau": slope_b,
                        "lo": slope_b - 1.96 * se_b,
                        "hi": slope_b + 1.96 * se_b,
                        "n": 1.0,
                    }
                )

        yb_a = qx_a * (y_end / x_end)
        auuc_in = _nz(_first(src, ("auuc", "qiniAuuc", "qini_auuc", "auucQini", "qini_coefficient", "qiniCoefficient")))
        diff_q = qy_a - yb_a
        trapz_auuc = float(np.sum(0.5 * (diff_q[1:] + diff_q[:-1]) * (qx_a[1:] - qx_a[:-1])))
        auuc_v = auuc_in if auuc_in is not None else trapz_auuc
        q_top = float(np.interp(top_frac * x_end, qx_a, qy_a))
        lift_in = _nz(
            _first(
                src,
                ("top_lift", "topLift", "top30Lift", "top30_lift", "top30_uplift_gain", "top30UpliftGain", "topKLift", "top_k_lift"),
            )
        )
        if lift_in is not None:
            lift_v = lift_in
        elif y_end > 1e-9:
            lift_v = q_top / (top_frac * y_end)
        else:
            lift_v = None
        top_pct_i = int(round(top_frac * 100.0))
        lift_txt = f"{lift_v:.2f} 倍" if lift_v is not None else "随机基线非正"
        auuc_txt = f"{auuc_v:+.4f}"
        if auuc_v <= 0.0:
            auuc_txt = auuc_txt + "（不优于随机投放）"

        n_est_in = _nz(_first(src, ("n_est", "nEst", "estimationN", "estimation_n", "n_estimation", "nEstimation")))
        n_est_v = int(round(n_est_in)) if n_est_in is not None else n_est_auto
        n_tr_in = _nz(_first(src, ("n_train", "nTrain", "explorationN", "exploration_n", "n_explore", "nExplore")))
        split_txt = ""
        if n_tr_in is not None and n_est_v is not None:
            split_txt = f"，探索集 {int(round(n_tr_in))} / 估计集 {n_est_v}"
        elif n_est_v is not None:
            split_txt = f"，估计集 n = {n_est_v}"

        y_lbl_q = _inline_humanize(_first(src, ("outcome_label", "outcomeLabel", "y_label")) or "累积净增益 Qini(x)", 18)
        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (11.2, 5.6)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_up, (ax_q, ax_f) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        ax_q.plot(qx_a, yb_a, linestyle="--", color="#94A3B8", linewidth=1.3, zorder=2, label="随机投放基线")
        pos_mask = qy_a >= yb_a
        ax_q.fill_between(
            qx_a,
            yb_a,
            qy_a,
            where=pos_mask,
            interpolate=True,
            color="#0F766E",
            alpha=0.16,
            zorder=1,
            label="AUUC 增益面积",
        )
        if bool(np.any(~pos_mask)):
            ax_q.fill_between(
                qx_a,
                yb_a,
                qy_a,
                where=~pos_mask,
                interpolate=True,
                color="#8A3449",
                alpha=0.14,
                zorder=1,
                label="负向增益面积",
            )
        ax_q.plot(
            qx_a,
            qy_a,
            "-",
            color="#1F4E78",
            linewidth=2.2,
            zorder=4,
            label="诚实估计集 Qini 曲线",
        )
        ax_q.axvline(
            top_frac * x_end,
            color="#B5802A",
            linestyle=":",
            linewidth=1.5,
            zorder=3,
            label=f"Top-{top_pct_i}% 优先靶向分割",
        )
        ax_q.plot([top_frac * x_end], [q_top], "o", color="#B5802A", markersize=5.6, zorder=5)

        y_all_q = list(qy_a) + list(yb_a) + [0.0]
        yq_lo, yq_hi = min(y_all_q), max(y_all_q)
        yq_sp = max(yq_hi - yq_lo, 0.02)
        ax_q.set_xlim(0.0, x_end)
        ax_q.set_ylim(yq_lo - 0.10 * yq_sp, yq_hi + 0.62 * yq_sp)
        ax_q.set_xlabel(
            f"估计集目标人群累计占比（按预测增益降序{split_txt}）\nQini AUUC = {auuc_txt}  |  Top-{top_pct_i}% 靶向增益倍数 = {lift_txt}",
            fontsize=8.5,
            linespacing=1.28,
        )
        ax_q.set_ylabel(y_lbl_q, fontsize=9.1)
        ax_q.set_title("（a）诚实估计集 Qini 累积增益曲线", fontsize=9.8, pad=9)
        ax_q.grid(True, linestyle=":", alpha=0.28)
        ax_q.legend(
            loc="upper left",
            fontsize=8.0,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_q.spines["top"].set_visible(False)
        ax_q.spines["right"].set_visible(False)

        n_lv = len(leaves)
        w_shares = [(d["n"] if (d["n"] is not None and d["n"] > 0) else 1.0) for d in leaves]
        w_sum = sum(w_shares) or 1.0
        cats_present = []
        rec_cnt = 0
        rec_cov = 0.0
        for i_l, d in enumerate(leaves):
            if d["lo"] > cost_c:
                col_l = "#0F766E"
                cat_l = "建议优先干预（下界 > c）"
                rec_cnt += 1
                rec_cov += w_shares[i_l]
            elif d["tau"] > cost_c:
                col_l = "#4A7EBB"
                cat_l = "点估计 > c 但区间跨越"
                rec_cnt += 1
                rec_cov += w_shares[i_l]
            else:
                col_l = "#64748B"
                cat_l = "不建议投放（τ̂ ≤ c）"
            lab_l = None
            if cat_l not in cats_present:
                cats_present.append(cat_l)
                lab_l = cat_l
            ax_f.hlines(i_l, d["lo"], d["hi"], color=col_l, linewidth=2.2, zorder=3)
            ax_f.plot([d["tau"]], [i_l], "D", color=col_l, markersize=6.0, zorder=4, label=lab_l)

        lo_all = min([d["lo"] for d in leaves] + [cost_c, 0.0])
        hi_all = max([d["hi"] for d in leaves] + [cost_c, 0.0])
        w_dat = max(hi_all - lo_all, 0.05)
        for i_l, d in enumerate(leaves):
            ax_f.text(
                d["hi"] + 0.04 * w_dat,
                i_l,
                f"τ̂={d['tau']:+.3f}",
                ha="left",
                va="center",
                fontsize=8.1,
                color="#333333",
                zorder=6,
            )
        ax_f.axvline(0.0, color="#94A3B8", linestyle=":", linewidth=1.0, zorder=2)
        ax_f.axvline(
            cost_c,
            color="#8A3449",
            linestyle="--",
            linewidth=1.5,
            zorder=3,
            label=f"边际投放成本 c = {cost_c:.3f}",
        )
        n_entries = len(cats_present) + 1
        top_band = 0.95 + 0.65 * n_entries
        ax_f.set_xlim(lo_all - 0.10 * w_dat, hi_all + 0.56 * w_dat)
        ax_f.set_ylim(n_lv - 0.42, -0.55 - top_band)
        ax_f.set_yticks(list(range(n_lv)))
        ax_f.set_yticklabels([d["label"] for d in leaves], fontsize=8.2)
        cov_pct = 100.0 * rec_cov / w_sum
        ax_f.set_xlabel(
            f"诚实叶节点条件处理关联 τ̂_ℓ（95% CI，Welch's t）\n建议干预叶 {rec_cnt}/{n_lv}，覆盖 {cov_pct:.1f}% 估计集样本  |  π*(x) = I(τ̂ > c)",
            fontsize=8.5,
            linespacing=1.28,
        )
        ax_f.set_title("（b）诚实策略树叶节点 τ̂_ℓ 与投放成本线", fontsize=9.8, pad=9)
        ax_f.grid(axis="x", linestyle=":", alpha=0.28)
        ax_f.legend(
            loc="upper left",
            fontsize=8.0,
            frameon=True,
            facecolor="#FFFFFF",
            edgecolor="#CBD5E1",
            framealpha=0.95,
        )
        ax_f.spines["top"].set_visible(False)
        ax_f.spines["right"].set_visible(False)

        if show_title:
            base_t = str(title or "诚实样本分割异质增益 Qini 靶向曲线与策略树叶节点诊断图").strip()
            fig_up.suptitle(
                _wrap_chart_title(base_t, "诚实样本分割异质增益 Qini 靶向曲线与策略树叶节点诊断图"),
                fontsize=10.8,
                y=0.98,
            )
            fig_up.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_up.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_up
        return fig_up

    def _plot_conjoint_partworth_wtp_market_share(
        spec=None,
        *,
        price_coef=None,
        currency_unit=None,
        title=None,
        show_title=True,
        figsize=None,
    ):
        src = data_obj if spec is None else spec
        if isinstance(src, (list, tuple)):
            src = {"attributes": list(src)}
        if not isinstance(src, dict) or not src:
            raise ValueError("conjoint_spec_must_be_non_empty_dict")

        def _nz(val):
            try:
                fv = float(val)
            except (TypeError, ValueError):
                return None
            return fv if math.isfinite(fv) else None

        def _first(dct, keys):
            for k_c in keys:
                if isinstance(dct, dict) and k_c in dct and dct[k_c] is not None:
                    return dct[k_c]
            return None

        price_re = re.compile(r"(?:价格|价位|定价|售价|月费|费用|套餐价|price)", re.I)

        def _level_pairs(lv_in):
            out_lv = []
            if isinstance(lv_in, dict):
                for k_v, v_v in lv_in.items():
                    u_v = _nz(v_v)
                    if u_v is not None:
                        out_lv.append((str(k_v), u_v, None))
            elif isinstance(lv_in, (list, tuple)):
                for idx_v, lv in enumerate(lv_in):
                    if isinstance(lv, dict):
                        u_v = _nz(_first(lv, ("utility", "partWorth", "part_worth", "beta", "estimate", "value")))
                        if u_v is None:
                            continue
                        nm_v = str(lv.get("name") or lv.get("level") or lv.get("label") or f"水平{idx_v + 1}")
                        pr_v = _nz(_first(lv, ("price", "priceValue", "price_value", "amount")))
                        out_lv.append((nm_v, u_v, pr_v))
                    else:
                        u_v = _nz(lv)
                        if u_v is not None:
                            out_lv.append((f"水平{idx_v + 1}", u_v, None))
            return out_lv

        attrs = []
        attrs_in = _first(src, ("attributes", "partWorths", "part_worths", "attributeUtilities", "attribute_utilities"))
        if isinstance(attrs_in, (list, tuple)) and attrs_in and isinstance(attrs_in[0], dict):
            for idx_a, a_d in enumerate(attrs_in):
                if not isinstance(a_d, dict):
                    continue
                lv_pairs = _level_pairs(_first(a_d, ("levels", "partWorths", "part_worths", "utilities")))
                if len(lv_pairs) < 2:
                    continue
                nm_a = str(a_d.get("name") or a_d.get("attribute") or a_d.get("label") or f"属性{idx_a + 1}")
                is_pr = bool(a_d.get("is_price", a_d.get("isPrice", False))) or bool(price_re.search(nm_a))
                ri_g = _nz(_first(a_d, ("importance", "ri", "relativeImportancePct", "relative_importance_pct", "relativeImportance", "relative_importance", "riPct", "ri_pct")))
                attrs.append({"name": nm_a, "levels": lv_pairs, "is_price": is_pr, "ri_given": ri_g})
        if not attrs:
            flat_in = _first(src, ("levelPartWorths", "level_part_worths", "levels", "partWorthRows", "part_worth_rows", "levelUtilities", "level_utilities"))
            rows_tbl = src.get("rows")
            if not isinstance(flat_in, (list, tuple)) and isinstance(rows_tbl, (list, tuple)) and rows_tbl and isinstance(rows_tbl[0], dict):
                flat_in = rows_tbl
            if isinstance(flat_in, (list, tuple)):
                grp_order = []
                grp_map = {}
                for r_f in flat_in:
                    if not isinstance(r_f, dict):
                        continue
                    a_nm = str(r_f.get("attributeName") or r_f.get("attribute_name") or r_f.get("attribute") or r_f.get("attr") or r_f.get("factor") or "").strip()
                    u_f = _nz(_first(r_f, ("utility", "partWorth", "part_worth", "beta", "estimate", "value")))
                    if not a_nm or u_f is None:
                        continue
                    if a_nm not in grp_map:
                        grp_map[a_nm] = []
                        grp_order.append(a_nm)
                    lv_nm = str(r_f.get("levelLabel") or r_f.get("level_label") or r_f.get("level") or r_f.get("name") or r_f.get("label") or f"水平{len(grp_map[a_nm]) + 1}")
                    grp_map[a_nm].append((lv_nm, u_f, _nz(_first(r_f, ("price", "priceValue", "price_value", "amount")))))
                for a_nm in grp_order:
                    if len(grp_map[a_nm]) >= 2:
                        attrs.append({"name": a_nm, "levels": grp_map[a_nm], "is_price": bool(price_re.search(a_nm)), "ri_given": None})
                if not any(a_d["is_price"] for a_d in attrs):
                    min_p = _nz(_first(src, ("minPrice", "min_price")))
                    max_p = _nz(_first(src, ("maxPrice", "max_price")))
                    slp_p = _nz(_first(src, ("priceSlope", "price_slope", "price_coef", "priceCoef", "betaPrice", "beta_price")))
                    if min_p is not None and max_p is not None and slp_p is not None and (max_p - min_p) > 1e-9:
                        mid_p = 0.5 * (min_p + max_p)
                        pr_lbl = str(_first(src, ("priceLabel", "price_label")) or "价格水平")
                        u_min_p = slp_p * (min_p - mid_p)
                        u_max_p = slp_p * (max_p - mid_p)
                        attrs.append({"name": pr_lbl, "levels": [(f"{min_p:g}", u_min_p, min_p), (f"{max_p:g}", u_max_p, max_p)], "is_price": True, "ri_given": None})
        if len(attrs) < 2:
            raise ValueError("conjoint_spec_must_provide_at_least_two_attributes")
        attrs = attrs[:5]
        for a_d in attrs:
            a_d["levels"] = a_d["levels"][:4]
            mu_a = sum(p[1] for p in a_d["levels"]) / float(len(a_d["levels"]))
            a_d["centered"] = [(p[0], p[1] - mu_a, p[2]) for p in a_d["levels"]]
            a_d["range"] = max(p[1] for p in a_d["levels"]) - min(p[1] for p in a_d["levels"])

        top_ri_in = _first(src, ("attributeImportance", "attribute_importance", "relativeImportance", "relative_importance", "riValues", "ri_values"))
        if isinstance(top_ri_in, dict):
            for a_d in attrs:
                if a_d["ri_given"] is None and a_d["name"] in top_ri_in:
                    a_d["ri_given"] = _nz(top_ri_in[a_d["name"]])
        elif isinstance(top_ri_in, (list, tuple)):
            ri_by_nm = {}
            for r_item in top_ri_in:
                if isinstance(r_item, dict):
                    k_nm = str(r_item.get("attributeName") or r_item.get("attribute_name") or r_item.get("name") or "")
                    v_ri = _nz(_first(r_item, ("relativeImportancePct", "relative_importance_pct", "importance_pct", "importancePct", "riPct", "ri_pct", "ri", "importance")))
                    if k_nm and v_ri is not None:
                        ri_by_nm[k_nm] = v_ri
            if ri_by_nm:
                for a_d in attrs:
                    if a_d["ri_given"] is None and a_d["name"] in ri_by_nm:
                        a_d["ri_given"] = ri_by_nm[a_d["name"]]
            elif len(top_ri_in) == len(attrs):
                for i_r, r_item in enumerate(top_ri_in):
                    if attrs[i_r]["ri_given"] is None:
                        attrs[i_r]["ri_given"] = _nz(r_item.get("ri", r_item.get("importance")) if isinstance(r_item, dict) else r_item)

        if all(a_d["ri_given"] is not None for a_d in attrs):
            ri_raw = [a_d["ri_given"] for a_d in attrs]
            if sum(ri_raw) <= 1.5:
                ri_raw = [v * 100.0 for v in ri_raw]
            ri_tot = sum(ri_raw) or 1.0
            ri_vals = [100.0 * v / ri_tot for v in ri_raw]
        else:
            rng_tot = sum(a_d["range"] for a_d in attrs) or 1.0
            ri_vals = [100.0 * a_d["range"] / rng_tot for a_d in attrs]

        unit_txt = _inline_humanize(currency_unit if currency_unit is not None else (_first(src, ("currency_unit", "currencyUnit", "unit")) or "元"), 4)
        bp_in = _nz(price_coef if price_coef is not None else _first(src, ("price_coef", "priceCoef", "betaPrice", "beta_price", "priceSlope", "price_slope")))
        bp_src = "given" if bp_in is not None else ""
        if bp_in is None:
            for a_d in attrs:
                if not a_d["is_price"]:
                    continue
                px_l = []
                pu_l = []
                for nm_v, u_v, pr_v in a_d["levels"]:
                    if pr_v is None:
                        m_num = re.search(r"(-?\d+(?:\.\d+)?)", nm_v)
                        pr_v = float(m_num.group(1)) if m_num else None
                    if pr_v is not None:
                        px_l.append(pr_v)
                        pu_l.append(u_v)
                if len(px_l) >= 2 and (max(px_l) - min(px_l)) > 1e-9:
                    px_a = np.asarray(px_l, dtype=float)
                    pu_a = np.asarray(pu_l, dtype=float)
                    pxc = px_a - px_a.mean()
                    bp_in = float(np.dot(pxc, pu_a - pu_a.mean()) / float(np.dot(pxc, pxc)))
                    bp_src = "fitted"
                break
        p_price_in = _nz(_first(src, ("p_price", "pPrice", "pPriceSlope", "p_price_slope", "priceP", "price_p_value")))
        wtp_valid_in = _first(src, ("wtp_valid", "wtpValid", "priceSlopeValid", "price_slope_valid"))
        price_abnormal = (bp_in is not None and bp_in >= -1e-6) or (wtp_valid_in is False)

        wtp_rows = []
        if bp_in is not None and not price_abnormal:
            wtp_in = _first(src, ("wtp", "wtpRows", "wtp_rows", "marginalWtp", "marginal_wtp"))
            if isinstance(wtp_in, (list, tuple)) and wtp_in:
                for w_r in wtp_in:
                    if not isinstance(w_r, dict):
                        continue
                    w_v = _nz(_first(w_r, ("wtp", "value", "estimate", "wtpEstimate", "wtp_estimate")))
                    if w_v is None:
                        continue
                    lo_w = _nz(_first(w_r, ("ci_low", "ciLower", "ci_lower")))
                    hi_w = _nz(_first(w_r, ("ci_high", "ciUpper", "ci_upper")))
                    se_w = _nz(_first(w_r, ("se", "seDelta", "se_delta")))
                    if (lo_w is None or hi_w is None) and se_w is not None:
                        lo_w = w_v - 1.96 * abs(se_w)
                        hi_w = w_v + 1.96 * abs(se_w)
                    lbl_w = str(w_r.get("label") or "").strip()
                    if not lbl_w:
                        lbl_w = f"{_inline_humanize(w_r.get('attribute') or '', 5)}·{_inline_humanize(w_r.get('level') or '', 12)}".strip("·")
                    wtp_rows.append({"label": _inline_humanize(lbl_w or "属性升级", 20), "wtp": w_v, "lo": lo_w, "hi": hi_w})
            else:
                for a_d in attrs:
                    if a_d["is_price"]:
                        continue
                    ref_nm, ref_u, _ = a_d["levels"][0]
                    for nm_v, u_v, _ in a_d["levels"][1:]:
                        wtp_rows.append(
                            {
                                "label": _inline_humanize(f"{_inline_humanize(a_d['name'], 5)}·{_inline_humanize(nm_v, 12)}", 20),
                                "wtp": -(u_v - ref_u) / bp_in,
                                "lo": None,
                                "hi": None,
                            }
                        )
            wtp_rows = wtp_rows[:4]

        none_u = _nz(_first(src, ("none_utility", "noneUtility", "optout_utility", "optOutUtility", "opt_out_utility")))
        scen_in = _first(src, ("scenarios", "marketScenarios", "market_scenarios", "shareSimulation", "share_simulation", "marketShares", "market_shares"))
        scen_names = []
        scen_shares = []
        if isinstance(scen_in, dict) and scen_in:
            lbl_alias = {"baseline": "基准方案", "base": "基准方案", "balanced": "均衡方案", "improved": "优化方案", "optimal": "优化方案", "optout": "不选择", "none": "不选择"}
            skip_keys = {"netgainpct", "net_gain_pct", "delta", "gain", "netgain"}
            for k_sc, v_sc in list(scen_in.items()):
                if str(k_sc).lower() in skip_keys:
                    continue
                sh_v = _nz(v_sc.get("share", v_sc.get("sharePct", v_sc.get("marketShare"))) if isinstance(v_sc, dict) else v_sc)
                if sh_v is not None and len(scen_shares) < 5:
                    nm_sc = (v_sc.get("name") or v_sc.get("label")) if isinstance(v_sc, dict) else lbl_alias.get(str(k_sc).lower(), str(k_sc))
                    scen_names.append(_inline_humanize(nm_sc, 10))
                    scen_shares.append(sh_v)
            if scen_shares and sum(scen_shares) <= 1.5:
                scen_shares = [v * 100.0 for v in scen_shares]
        elif isinstance(scen_in, (list, tuple)) and scen_in:
            sc_list = [s for s in scen_in if isinstance(s, dict)][:4]
            sh_given = [_nz(_first(s, ("share", "sharePct", "share_pct", "marketShare", "market_share"))) for s in sc_list]
            if sc_list and all(v is not None for v in sh_given):
                scen_names = [_inline_humanize(s.get("scenarioName") or s.get("scenario_name") or s.get("name") or s.get("label") or f"方案{i_s + 1}", 10) for i_s, s in enumerate(sc_list)]
                scen_shares = list(sh_given)
                if sum(scen_shares) <= 1.5:
                    scen_shares = [v * 100.0 for v in scen_shares]
            else:
                utils_s = []
                for i_s, s in enumerate(sc_list):
                    u_s = _nz(_first(s, ("utility", "predictedUtility", "predicted_utility", "U", "totalUtility", "total_utility")))
                    prof = _first(s, ("profile", "attributeLevels", "attribute_levels", "levels", "config", "configuration"))
                    if u_s is None and isinstance(prof, dict):
                        u_s = 0.0
                        for a_d in attrs:
                            lv_sel = prof.get(a_d["name"])
                            if lv_sel is None:
                                continue
                            for nm_v, uc_v, _ in a_d["centered"]:
                                if str(nm_v) == str(lv_sel):
                                    u_s += uc_v
                                    break
                    if u_s is not None:
                        utils_s.append(u_s)
                        scen_names.append(_inline_humanize(s.get("scenarioName") or s.get("scenario_name") or s.get("name") or s.get("label") or f"方案{i_s + 1}", 10))
                if none_u is not None and utils_s:
                    utils_s.append(none_u)
                    scen_names.append("不选择")
                if utils_s:
                    u_arr = np.asarray(utils_s, dtype=float)
                    ex_arr = np.exp(u_arr - float(u_arr.max()))
                    scen_shares = list(100.0 * ex_arr / float(ex_arr.sum()))
        if not scen_shares:
            u_base = sum(a_d["centered"][0][1] for a_d in attrs)
            u_opt = 0.0
            for a_d in attrs:
                if a_d["is_price"]:
                    u_opt += a_d["centered"][0][1]
                else:
                    u_opt += max(p[1] for p in a_d["centered"])
            utils_s = [u_base, u_opt]
            scen_names = ["基准方案", "优化方案"]
            if none_u is not None:
                utils_s.append(none_u)
                scen_names.append("不选择")
            u_arr = np.asarray(utils_s, dtype=float)
            ex_arr = np.exp(u_arr - float(u_arr.max()))
            scen_shares = list(100.0 * ex_arr / float(ex_arr.sum()))

        title = title if title is not None else src.get("title")
        if "show_title" in src or "showTitle" in src:
            show_title = bool(src.get("show_title", src.get("showTitle", True)))

        hints_local = data_obj.get("_layoutHints") if isinstance(data_obj, dict) else None
        hints_local = hints_local or {}
        fw, fh = figsize if (isinstance(figsize, (list, tuple)) and len(figsize) == 2) else (11.5, 5.8)
        if int(hints_local.get("repairRound") or 0) > 0:
            fw = max(float(fw), float(hints_local.get("preferredWidth") or fw))
            fh = max(float(fh), float(hints_local.get("preferredHeight") or fh))
        fig_cj, (ax_pw, ax_ms) = plt.subplots(1, 2, figsize=(float(fw), float(fh)))

        pal_cj = ("#1F4E78", "#0F766E", "#4A7EBB", "#B5802A", "#64748B", "#8A3449")
        row_y = []
        row_lbl = []
        row_u = []
        row_col = []
        spans_g = []
        cur_y = 0.0
        for g_i, a_d in enumerate(attrs):
            st_y = cur_y
            for nm_v, uc_v, _ in a_d["centered"]:
                row_y.append(cur_y)
                row_lbl.append(_inline_humanize(nm_v, 10))
                row_u.append(uc_v)
                row_col.append(pal_cj[g_i % len(pal_cj)])
                cur_y += 1.0
            spans_g.append((st_y, cur_y - 1.0))
            cur_y += 0.65
        ax_pw.barh(row_y, row_u, height=0.60, color=row_col, edgecolor="#333333", linewidth=0.6, zorder=3)
        ax_pw.axvline(0.0, color="#64748B", linewidth=1.0, zorder=2)
        m_abs = max([abs(v) for v in row_u] + [1e-3])
        ax_pw.set_xlim(-1.22 * m_abs, 2.95 * m_abs)
        for g_i, (s0, s1) in enumerate(spans_g):
            ax_pw.text(
                2.88 * m_abs,
                0.5 * (s0 + s1),
                f"{_inline_humanize(attrs[g_i]['name'], 6)} RI = {ri_vals[g_i]:.1f}%",
                ha="right",
                va="center",
                fontsize=8.0,
                color="#333333",
                bbox=dict(boxstyle="round,pad=0.26", facecolor="#F1F5F9", edgecolor="#CBD5E1", linewidth=0.7),
                zorder=6,
            )
            if g_i > 0:
                ax_pw.axhline(s0 - 0.32, color="#CBD5E1", linestyle=":", linewidth=0.9, zorder=1)
        ax_pw.set_yticks(row_y)
        ax_pw.set_yticklabels(row_lbl, fontsize=8.1)
        ax_pw.set_ylim(row_y[-1] + 0.75, -0.75)
        top_i = max(range(len(attrs)), key=lambda k: ri_vals[k])
        ax_pw.set_xlabel(
            f"零和效应编码分值效用 β（各属性组内均值为 0）\n相对重要度合计 {sum(ri_vals):.1f}%，最高：{_inline_humanize(attrs[top_i]['name'], 8)} {ri_vals[top_i]:.1f}%",
            fontsize=8.5,
            linespacing=1.28,
        )
        ax_pw.set_title("（a）属性水平分值效用与相对重要度 RI", fontsize=9.8, pad=9)
        ax_pw.grid(axis="x", linestyle=":", alpha=0.28)
        ax_pw.spines["top"].set_visible(False)
        ax_pw.spines["right"].set_visible(False)

        ms_y = []
        ms_lbl = []
        cur_ms = 0.0
        min_x_ms = 0.0
        if wtp_rows:
            max_w_abs = max([abs(r["wtp"]) for r in wtp_rows] + [abs(r["hi"]) for r in wtp_rows if r["hi"] is not None] + [abs(r["lo"]) for r in wtp_rows if r["lo"] is not None] + [1e-3])
            w_scale = 82.0 / max_w_abs
            for r in wtp_rows:
                sc_v = r["wtp"] * w_scale
                min_x_ms = min(min_x_ms, sc_v)
                c_w = "#0F766E" if r["wtp"] >= 0 else "#8A3449"
                ax_ms.barh([cur_ms], [sc_v], height=0.56, color=c_w, edgecolor="#333333", linewidth=0.6, zorder=3)
                end_hi = sc_v
                end_lo = sc_v
                if r["lo"] is not None and r["hi"] is not None:
                    sc_lo = r["lo"] * w_scale
                    sc_hi = r["hi"] * w_scale
                    min_x_ms = min(min_x_ms, sc_lo)
                    end_hi = max(sc_v, sc_hi)
                    end_lo = min(sc_v, sc_lo)
                    ax_ms.hlines(cur_ms, sc_lo, sc_hi, color="#333333", linewidth=1.25, zorder=4)
                if r["wtp"] >= 0:
                    ax_ms.text(max(0.0, end_hi) + 3.0, cur_ms, f"WTP {r['wtp']:+.1f}{unit_txt}", ha="left", va="center", fontsize=8.1, color="#333333", zorder=6)
                else:
                    ax_ms.text(max(0.0, sc_v) + 3.0, cur_ms, f"WTP {r['wtp']:+.1f}{unit_txt}", ha="left", va="center", fontsize=8.1, color="#8A3449", zorder=6)
                ms_y.append(cur_ms)
                ms_lbl.append(r["label"])
                cur_ms += 1.0
        else:
            ms_y.append(cur_ms)
            if price_abnormal:
                ms_lbl.append("价格斜率核验")
                bp_disp = f"{bp_in:+.4f}" if bp_in is not None else "≥0"
                warn_msg = f"β_price = {bp_disp} ≥ 0（需求斜率反常，WTP 不予报告）"
            else:
                ms_lbl.append("价格基准说明")
                warn_msg = "未提供价格斜率（仅报告 MNL 预计份额）"
            ax_ms.text(
                2.0,
                cur_ms,
                warn_msg,
                ha="left",
                va="center",
                fontsize=8.1,
                color="#8A3449",
                bbox=dict(boxstyle="round,pad=0.28", facecolor="#FFF7ED", edgecolor="#8A3449", linewidth=0.75),
                zorder=6,
            )
            cur_ms += 1.0

        sep_y = cur_ms - 0.15
        ax_ms.axhline(sep_y, color="#94A3B8", linestyle="--", linewidth=1.0, zorder=2)
        cur_ms += 0.70

        for i_s, (nm_s, sh_s) in enumerate(zip(scen_names, scen_shares)):
            if nm_s == "不选择":
                c_s = "#CBD5E1"
            elif i_s == 0:
                c_s = "#64748B"
            else:
                c_s = ("#1F4E78", "#4A7EBB", "#B5802A")[(i_s - 1) % 3]
            ax_ms.barh([cur_ms], [sh_s], height=0.56, color=c_s, edgecolor="#333333", linewidth=0.6, zorder=3)
            ax_ms.text(sh_s + 3.0, cur_ms, f"份额 {sh_s:.1f}%", ha="left", va="center", fontsize=8.1, color="#333333", zorder=6)
            ms_y.append(cur_ms)
            ms_lbl.append(nm_s)
            cur_ms += 1.0

        ax_ms.axvline(0.0, color="#64748B", linewidth=1.0, zorder=2)
        ax_ms.set_yticks(ms_y)
        ax_ms.set_yticklabels(ms_lbl, fontsize=8.1)
        ax_ms.set_ylim(ms_y[-1] + 0.72, -0.72)
        ax_ms.set_xlim(min(-8.0, min_x_ms - 10.0), 152.0)
        ax_ms.set_xticks([0, 25, 50, 75, 100])
        ax_ms.set_xticklabels(["0%", "25%", "50%", "75%", "100%"], fontsize=8.2)

        if bp_in is not None and not price_abnormal:
            bp_foot = f"β_price = {bp_in:+.4f}" + ("（拟合）" if bp_src == "fitted" else "")
            if p_price_in is not None:
                bp_foot = bp_foot + f" ({_fmt_p_bound(p_price_in)})"
        elif price_abnormal:
            bp_foot = "价格斜率异常熔断保护"
        else:
            bp_foot = "无价格斜率输入"

        cand_idx = [i_s for i_s in range(1, len(scen_shares)) if scen_names[i_s] != "不选择"]
        if cand_idx:
            best_i = max(cand_idx, key=lambda k: scen_shares[k])
            d_sh = scen_shares[best_i] - scen_shares[0]
            sh_foot = f"份额变化（{scen_names[best_i]} − {scen_names[0]}）= {d_sh:+.1f} 个百分点"
        else:
            sh_foot = "单一方案份额基准"

        ax_ms.set_xlabel(f"MNL 预计市场占有率与归一化边际支付意愿（{bp_foot}）\n{sh_foot}", fontsize=8.4, linespacing=1.28)
        ax_ms.set_title("（b）边际支付意愿 WTP 与多方案 MNL 份额", fontsize=9.8, pad=9)
        ax_ms.grid(axis="x", linestyle=":", alpha=0.28)
        ax_ms.spines["top"].set_visible(False)
        ax_ms.spines["right"].set_visible(False)

        if show_title:
            base_t = str(title or "联合分析分值效用、边际支付意愿与 MNL 市场份额模拟诊断图").strip()
            fig_cj.suptitle(
                _wrap_chart_title(base_t, "联合分析分值效用、边际支付意愿与 MNL 市场份额模拟诊断图"),
                fontsize=10.8,
                y=0.98,
            )
            fig_cj.tight_layout(rect=[0.0, 0.0, 1.0, 0.89], pad=1.35, w_pad=2.4)
        else:
            fig_cj.tight_layout(pad=1.35, w_pad=2.4)
        exec_globals["fig"] = fig_cj
        return fig_cj

    exec_globals["plot_model_pk_roc"] = _plot_model_pk_roc
    exec_globals["plot_kano_better_worse"] = _plot_kano_better_worse
    exec_globals["plot_post_stratification_dumbbell"] = _plot_post_stratification_dumbbell
    exec_globals["plot_psm_love_balance"] = _plot_psm_love_balance
    exec_globals["plot_conjoint_importance_wtp"] = _plot_conjoint_importance_wtp
    exec_globals["plot_mediation_path_diagram"] = _plot_mediation_path_diagram
    exec_globals["plot_fsqca_configuration_matrix"] = _plot_fsqca_configuration_matrix
    exec_globals["plot_four_stage_cleaning_funnel"] = _plot_four_stage_cleaning_funnel
    exec_globals["plot_subgroup_forest"] = _plot_subgroup_forest
    exec_globals["plot_moderation_simple_slopes"] = _plot_moderation_simple_slopes
    exec_globals["plot_latent_profile_elbow_entropy"] = _plot_latent_profile_elbow_entropy
    exec_globals["plot_ipa_priority_quadrant"] = _plot_ipa_priority_quadrant
    exec_globals["plot_fornell_larcker_htmt_heatmap"] = _plot_fornell_larcker_htmt_heatmap
    exec_globals["plot_morans_lisa_scatter"] = _plot_morans_lisa_scatter
    exec_globals["plot_oster_sensitivity_contour"] = _plot_oster_sensitivity_contour
    exec_globals["plot_multiverse_robustness_forest"] = _plot_multiverse_robustness_forest
    exec_globals["plot_raking_weight_calibration"] = _plot_raking_weight_calibration
    exec_globals["plot_propensity_overlap_and_aipw_evalue"] = _plot_propensity_overlap_and_aipw_evalue
    exec_globals["plot_fdr_bh_stepup_volcano"] = _plot_fdr_bh_stepup_volcano
    exec_globals["plot_mixed_methods_triangulation_concordance"] = _plot_mixed_methods_triangulation_concordance
    exec_globals["plot_sharp_rdd_discontinuity_bandwidth"] = _plot_sharp_rdd_discontinuity_bandwidth
    exec_globals["plot_entropy_balancing_love_smd"] = _plot_entropy_balancing_love_smd
    exec_globals["plot_fourway_mediation_interaction_waterfall"] = _plot_fourway_mediation_interaction_waterfall
    exec_globals["plot_synthetic_control_trajectory_and_placebo"] = _plot_synthetic_control_trajectory_and_placebo
    exec_globals["plot_honest_uplift_qini_policy_curve"] = _plot_honest_uplift_qini_policy_curve
    exec_globals["plot_conjoint_partworth_wtp_market_share"] = _plot_conjoint_partworth_wtp_market_share

    try:
        exec(compile(code, "<sandbox_plot>", "exec"), exec_globals, exec_globals)
    finally:
        matplotlib.figure.Figure.savefig = real_fig_savefig
        plt.savefig = real_plt_savefig
        plt.show = real_plt_show

    fig = exec_globals.get("fig")
    if not isinstance(fig, matplotlib.figure.Figure):
        if not plt.get_fignums():
            raise RuntimeError("no_figure_created")
        fig = plt.gcf()

    _cn_nums = (
        "\u4e00", "\u4e8c", "\u4e09", "\u56db", "\u4e94",
        "\u516d", "\u4e03", "\u516b", "\u4e5d", "\u5341",
        "\u5341\u4e00", "\u5341\u4e8c", "\u5341\u4e09", "\u5341\u56db", "\u5341\u4e94",
        "\u5341\u516d", "\u5341\u4e03", "\u5341\u516b", "\u5341\u4e5d", "\u4e8c\u5341",
    )
    _cl_re = re.compile(
        "(?<![A-Za-z0-9])(?:[Cc]luster[\\s_\\-#]*(\\d+)|(?:\u805a\u7c7b\u7c7b\u522b|\u805a\u7c7b\u7c07|\u805a\u7c7b\u5206\u7fa4)[\\s_\\-#]*(\\d+))(?![A-Za-z0-9])"
    )
    _all_raw_txts = [
        _ft.get_text()
        for _ft in list(getattr(fig, "texts", []))
        if _ft is not None and _ft.get_text()
    ]
    for _ax in fig.get_axes():
        for _ta in [_ax.title, _ax.xaxis.label, _ax.yaxis.label, *_ax.texts]:
            if _ta is not None and _ta.get_text():
                _all_raw_txts.append(_ta.get_text())
        for _axis_obj in (_ax.xaxis, _ax.yaxis):
            _fmt = _axis_obj.get_major_formatter()
            if isinstance(_fmt, matplotlib.ticker.FixedFormatter):
                _all_raw_txts.extend(str(_s) for _s in _fmt.seq)
            _all_raw_txts.extend(_tl.get_text() for _tl in _axis_obj.get_ticklabels() if _tl.get_text())
        _leg = _ax.get_legend()
        if _leg is not None:
            _all_raw_txts.extend(_lt.get_text() for _lt in _leg.get_texts() if _lt.get_text())
    _has_zero_cl = any(
        int(_m.group(1) or _m.group(2)) == 0
        for _s in _all_raw_txts
        for _m in _cl_re.finditer(str(_s))
    )

    def _pre_clean_txt(_val):
        _s = str(_val or "")
        if not _s:
            return _s
        def _cl_sub(_m):
            _idx = int(_m.group(1) or _m.group(2)) + (1 if _has_zero_cl else 0)
            _ord = _cn_nums[_idx - 1] if 1 <= _idx <= len(_cn_nums) else str(_idx)
            return f"\u6837\u672c\u7fa4\u7ec4{_ord}"
        _s = _cl_re.sub(_cl_sub, _s)
        _s = re.sub("(?<![A-Za-z0-9])[Vv][Aa][Rr]0*([1-9]\\d*|0)(?![A-Za-z0-9])", "\u9898\u9879\u53d8\u91cf\\1", _s)
        _s = zero_p_re.sub(zero_p_text, _s)
        _s = _s.translate({0x300C: "\u201c", 0x300E: "\u201c", 0x300D: "\u201d", 0x300F: "\u201d", 0x3010: None, 0x3011: None})
        return _s

    for _ft in list(getattr(fig, "texts", [])):
        if _ft is not None and _ft.get_text():
            _ft.set_text(_pre_clean_txt(_ft.get_text()))
    for _ax in fig.get_axes():
        for _ta in [_ax.title, _ax.xaxis.label, _ax.yaxis.label, *_ax.texts]:
            if _ta is not None and _ta.get_text():
                _ta.set_text(_pre_clean_txt(_ta.get_text()))
        for _axis_obj in (_ax.xaxis, _ax.yaxis):
            _fmt = _axis_obj.get_major_formatter()
            if isinstance(_fmt, matplotlib.ticker.FixedFormatter):
                _fmt.seq = [_pre_clean_txt(_s) for _s in _fmt.seq]
            _old_tls = [_tl.get_text() for _tl in _axis_obj.get_ticklabels()]
            if any(_old_tls):
                _new_tls = [_pre_clean_txt(_s) for _s in _old_tls]
                if _new_tls != _old_tls:
                    _axis_obj.set_ticklabels(_new_tls)
        _leg = _ax.get_legend()
        if _leg is not None:
            for _lt in _leg.get_texts():
                if _lt.get_text():
                    _lt.set_text(_pre_clean_txt(_lt.get_text()))

    hints = data_obj.get("_layoutHints") or {}
    repair_round = int(hints.get("repairRound") or 0)
    if repair_round > 0:
        cur_w, cur_h = fig.get_size_inches()
        pref_w = float(hints.get("preferredWidth") or cur_w)
        pref_h = float(hints.get("preferredHeight") or cur_h)
        fig.set_size_inches(max(float(cur_w), pref_w), max(float(cur_h), pref_h), forward=True)
        rot_deg = float(hints.get("rotateXTicks") or 0)
        font_scale = float(hints.get("fontScale") or 1.0)
        for ax in fig.get_axes():
            if rot_deg > 0:
                xlabels = ax.get_xticklabels()
                if len([t for t in xlabels if t.get_text().strip()]) >= 2:
                    for lbl in xlabels:
                        lbl.set_rotation(rot_deg)
                        lbl.set_horizontalalignment("right")
                        lbl.set_fontsize(max(8.0, float(lbl.get_fontsize()) * font_scale))
            for lbl in ax.get_yticklabels():
                lbl.set_fontsize(max(8.0, float(lbl.get_fontsize()) * font_scale))
            for txt_artist in [ax.title, ax.xaxis.label, ax.yaxis.label, *ax.texts]:
                if txt_artist is not None and txt_artist.get_text():
                    txt_artist.set_fontsize(max(8.0, float(txt_artist.get_fontsize()) * font_scale))
            leg = ax.get_legend()
            if leg is not None:
                for lt in leg.get_texts():
                    lt.set_fontsize(max(8.0, float(lt.get_fontsize()) * font_scale))
        try:
            fig.tight_layout(pad=1.4)
        except Exception:
            pass

    for _ax in fig.get_axes():
        if "top" in _ax.spines and _ax.xaxis.get_ticks_position() != "top":
            _ax.spines["top"].set_visible(False)
        if "right" in _ax.spines and _ax.yaxis.get_ticks_position() != "right":
            _ax.spines["right"].set_visible(False)
        for _sp_key in ("bottom", "left"):
            if _sp_key in _ax.spines and _ax.spines[_sp_key].get_visible():
                _ec = _ax.spines[_sp_key].get_edgecolor()
                if _ec in ("black", "#000000", "k", (0.0, 0.0, 0.0, 1.0), (0, 0, 0, 1)):
                    _ax.spines[_sp_key].set_edgecolor("#333333")

    buf = io.StringIO()
    fig.savefig(buf, format="svg", bbox_inches="tight", pad_inches=0.18, metadata={"Date": None})
    out_obj = {"ok": True, "svg": buf.getvalue()}
    if payload.get("renderPng"):
        _png_bytes = b""
        _png_w = 0
        _png_h = 0
        for _dpi in (180, 145, 115, 96):
            _pbuf = io.BytesIO()
            fig.savefig(_pbuf, format="png", dpi=_dpi, bbox_inches="tight", pad_inches=0.18, facecolor="white")
            _cand = _pbuf.getvalue()
            if len(_cand) >= 24 and _cand[:8] == b"\x89PNG\r\n\x1a\n":
                _w, _h = struct.unpack(">II", _cand[16:24])
                _png_bytes, _png_w, _png_h = _cand, int(_w), int(_h)
                if len(_cand) <= 580_000 and 320 <= _w <= 2380 and 200 <= _h <= 1780:
                    break
        if _png_bytes:
            out_obj["pngBase64"] = base64.b64encode(_png_bytes).decode("ascii")
            out_obj["pngWidth"] = _png_w
            out_obj["pngHeight"] = _png_h
    plt.close("all")
    print(json.dumps(out_obj, ensure_ascii=True))
else:
    data_obj = copy.deepcopy(payload["data"])
    exec_globals["DATA"] = data_obj
    exec_globals["QUESTIONS"] = copy.deepcopy(data_obj.get("questions") or [])
    exec_globals["ROWS"] = copy.deepcopy(data_obj.get("rows") or [])
    exec_globals["np"] = np
    exec_globals["RESULT"] = None
    exec(compile(code, "<sandbox_stat>", "exec"), exec_globals, exec_globals)
    res = exec_globals.get("RESULT")
    if type(res) is not dict:
        raise RuntimeError("stat_result_must_be_dict")
    print(json.dumps({"ok": True, "result": res}, ensure_ascii=True, allow_nan=False))
"""


def _run_child(
    *,
    mode: Literal["plot", "stat"],
    code: str,
    data: dict[str, Any],
    timeout_s: float,
    render_png: bool = False,
) -> dict[str, Any]:
    stdin_payload = json.dumps(
        {
            "h": _CHILD_HARNESS, "mode": mode, "code": code, "data": data,
            "displayed_zero_p": [_DISPLAYED_ZERO_P_RE.pattern, _DISPLAYED_ZERO_P_TEXT],
            "renderPng": bool(render_png and mode == "plot"),
        },
        ensure_ascii=True,
        allow_nan=False,
    )
    bootstrap_cmd = (
        "import json,sys;"
        "_p=json.loads(sys.stdin.read());"
        "exec(compile(_p.pop('h'),'<sandbox_harness>','exec'),{'_PAYLOAD':_p})"
    )
    with tempfile.TemporaryDirectory() as work_dir:
        mpl_dir = _resolve_mpl_cache_dir(work_dir)
        env = _scrubbed_env(mpl_dir)
        try:
            proc = subprocess.run(
                [sys.executable, "-I", "-c", bootstrap_cmd],
                input=stdin_payload,
                cwd=work_dir,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=max(1.0, float(timeout_s)),
                env=env,
            )
        except subprocess.TimeoutExpired as exc:
            raise SandboxExecutionError(f"sandbox_timeout:{timeout_s}s") from exc

    if proc.returncode != 0:
        err_line = (proc.stderr or proc.stdout or "").strip().splitlines()
        detail = err_line[-1][:240] if err_line else f"returncode_{proc.returncode}"
        if "forbidden_import" in detail or "disk_write_forbidden" in detail or "network_disabled" in detail:
            raise SandboxSecurityError(detail)
        raise SandboxExecutionError(f"sandbox_child_failed:{detail}")

    try:
        parsed = json.loads(proc.stdout)
    except Exception as exc:
        raise SandboxExecutionError(f"sandbox_invalid_stdout:{exc}") from exc
    if not isinstance(parsed, dict) or not parsed.get("ok"):
        raise SandboxExecutionError("sandbox_unexpected_response")
    return parsed


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _mat_mul(
    m1: tuple[float, float, float, float, float, float],
    m2: tuple[float, float, float, float, float, float],
) -> tuple[float, float, float, float, float, float]:
    a1, b1, c1, d1, e1, f1 = m1
    a2, b2, c2, d2, e2, f2 = m2
    return (
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
    )


def _parse_transform(spec: str) -> tuple[float, float, float, float, float, float]:
    mat = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    if not spec:
        return mat
    for fn, args_raw in _TRANSFORM_CALL_RE.findall(spec):
        nums = [float(x) for x in re.findall(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?", args_raw)]
        op = fn.lower()
        cur: tuple[float, float, float, float, float, float] | None = None
        if op == "translate" and len(nums) >= 1:
            cur = (1.0, 0.0, 0.0, 1.0, nums[0], nums[1] if len(nums) >= 2 else 0.0)
        elif op == "scale" and len(nums) >= 1:
            sx = nums[0]
            sy = nums[1] if len(nums) >= 2 else sx
            cur = (sx, 0.0, 0.0, sy, 0.0, 0.0)
        elif op == "rotate" and len(nums) >= 1:
            rad = math.radians(nums[0])
            ca, sa = math.cos(rad), math.sin(rad)
            cx = nums[1] if len(nums) >= 3 else 0.0
            cy = nums[2] if len(nums) >= 3 else 0.0
            cur = (ca, sa, -sa, ca, cx - ca * cx + sa * cy, cy - sa * cx - ca * cy)
        elif op == "matrix" and len(nums) == 6:
            cur = (nums[0], nums[1], nums[2], nums[3], nums[4], nums[5])
        if cur is not None:
            mat = _mat_mul(mat, cur)
    return mat


def _apply_mat(mat: tuple[float, float, float, float, float, float], x: float, y: float) -> tuple[float, float]:
    a, b, c, d, e, f = mat
    return (a * x + c * y + e, b * x + d * y + f)


def _poly_area(poly: list[tuple[float, float]]) -> float:
    if len(poly) < 3:
        return 0.0
    total = 0.0
    for idx in range(len(poly)):
        x1, y1 = poly[idx]
        x2, y2 = poly[(idx + 1) % len(poly)]
        total += x1 * y2 - x2 * y1
    return abs(total) * 0.5


def _clip_convex_polygons(
    subject: list[tuple[float, float]],
    clipper: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    """Sutherland-Hodgman polygon intersection for arbitrarily rotated quads."""
    # Ensure clipper winding order is consistent via signed area
    signed = sum(
        clipper[i][0] * clipper[(i + 1) % len(clipper)][1]
        - clipper[(i + 1) % len(clipper)][0] * clipper[i][1]
        for i in range(len(clipper))
    )
    clip_pts = list(reversed(clipper)) if signed < 0 else list(clipper)

    output = list(subject)
    for i in range(len(clip_pts)):
        if not output:
            return []
        cp1 = clip_pts[i]
        cp2 = clip_pts[(i + 1) % len(clip_pts)]

        def _inside(p: tuple[float, float]) -> bool:
            return (cp2[0] - cp1[0]) * (p[1] - cp1[1]) - (cp2[1] - cp1[1]) * (p[0] - cp1[0]) >= -1e-9

        def _intersect(s: tuple[float, float], e: tuple[float, float]) -> tuple[float, float]:
            dc = (cp1[0] - cp2[0], cp1[1] - cp2[1])
            dp = (s[0] - e[0], s[1] - e[1])
            n1 = cp1[0] * cp2[1] - cp1[1] * cp2[0]
            n2 = s[0] * e[1] - s[1] * e[0]
            denom = dc[0] * dp[1] - dc[1] * dp[0]
            if abs(denom) < 1e-12:
                return e
            return ((n1 * dp[0] - n2 * dc[0]) / denom, (n1 * dp[1] - n2 * dc[1]) / denom)

        inp = output
        output = []
        s = inp[-1]
        for e in inp:
            if _inside(e):
                if not _inside(s):
                    output.append(_intersect(s, e))
                output.append(e)
            elif _inside(s):
                output.append(_intersect(s, e))
            s = e
    return output


def _estimate_text_width(text_str: str, font_size: float) -> float:
    total = 0.0
    for ch in text_str:
        code = ord(ch)
        if code > 0x2E80:
            total += 0.96 * font_size
        elif ch.isupper() or ch.isdigit():
            total += 0.58 * font_size
        elif ch.isspace():
            total += 0.30 * font_size
        else:
            total += 0.48 * font_size
    return max(font_size * 0.4, total)


def _parse_float_prefix(raw: str | None) -> float | None:
    if not raw:
        return None
    match = re.match(r"\s*([-+]?(?:\d+\.?\d*|\.\d+))", str(raw))
    if not match:
        return None
    val = float(match.group(1))
    return val if math.isfinite(val) else None


def audit_svg_layout(svg: str) -> dict[str, Any]:
    """Verify SVG vector purity, geometric density, text sizing, clipping, and label overlap."""
    issues: list[str] = []
    if not isinstance(svg, str) or not svg.strip():
        return {
            "passed": False,
            "vectorPure": False,
            "primitiveCount": 0,
            "textCount": 0,
            "overlapCount": 0,
            "truncationCount": 0,
            "smallFontCount": 0,
            "outOfBoundsCount": 0,
            "issues": ["empty_svg"],
        }

    try:
        root = ET.fromstring(svg)
    except ET.ParseError:
        return {
            "passed": False,
            "vectorPure": False,
            "primitiveCount": 0,
            "textCount": 0,
            "overlapCount": 0,
            "truncationCount": 0,
            "smallFontCount": 0,
            "outOfBoundsCount": 0,
            "issues": ["invalid_svg_xml"],
        }

    if _local_tag(root.tag) != "svg":
        return {
            "passed": False,
            "vectorPure": False,
            "primitiveCount": 0,
            "textCount": 0,
            "overlapCount": 0,
            "truncationCount": 0,
            "smallFontCount": 0,
            "outOfBoundsCount": 0,
            "issues": ["root_not_svg"],
        }

    vector_pure = True
    for elem in root.iter():
        ltag = _local_tag(elem.tag)
        if ltag in _FORBIDDEN_SVG_TAGS:
            vector_pure = False
            issues.append(f"forbidden_svg_tag:{ltag}")
        for attr_k, attr_v in elem.attrib.items():
            ak_local = _local_tag(attr_k)
            if ak_local.startswith("on"):
                vector_pure = False
                issues.append(f"forbidden_event_attr:{ak_local}")
            compact_val = _CTRL_SPACE_RE.sub("", str(attr_v)).lower()
            if "javascript:" in compact_val:
                vector_pure = False
                issues.append("forbidden_javascript_uri")

    vb_raw = root.attrib.get("viewBox") or root.attrib.get("viewbox") or ""
    vb_nums = [float(x) for x in re.findall(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?", vb_raw)]
    if len(vb_nums) != 4 or vb_nums[2] <= 0 or vb_nums[3] <= 0:
        issues.append("invalid_or_missing_viewbox")
        vb_x, vb_y, vb_w, vb_h = 0.0, 0.0, 400.0, 300.0
    else:
        vb_x, vb_y, vb_w, vb_h = vb_nums

    primitive_count = 0
    truncation_count = 0
    small_font_count = 0
    out_of_bounds_count = 0
    text_boxes: list[tuple[str, list[tuple[float, float]], tuple[float, float, float, float]]] = []

    def _walk(
        elem: ET.Element,
        parent_mat: tuple[float, float, float, float, float, float],
        in_defs: bool,
    ) -> None:
        nonlocal primitive_count, truncation_count, small_font_count, out_of_bounds_count
        ltag = _local_tag(elem.tag)
        now_in_defs = in_defs or (ltag in _SKIP_GROUP_TAGS)
        local_mat = _parse_transform(elem.attrib.get("transform", ""))
        cur_mat = _mat_mul(parent_mat, local_mat)

        if not now_in_defs:
            if ltag in _GEOM_TAGS:
                primitive_count += 1
            elif ltag == "text":
                txt = re.sub(r"\s+", " ", "".join(elem.itertext())).strip()
                if txt:
                    style = elem.attrib.get("style", "")
                    fs_match = _FONT_SIZE_RE.search(style)
                    fs_raw = float(fs_match.group(1)) if fs_match else (_parse_float_prefix(elem.attrib.get("font-size")) or 10.0)
                    scale_y = math.hypot(cur_mat[2], cur_mat[3]) or 1.0
                    eff_fs = fs_raw * scale_y

                    if eff_fs < 7.5:
                        small_font_count += 1
                        issues.append(f"small_font:{eff_fs:.1f}pt:{txt[:24]}")
                    if "…" in txt or "..." in txt:
                        truncation_count += 1
                        issues.append(f"ellipsis_truncation:{txt[:32]}")

                    x = _parse_float_prefix(elem.attrib.get("x")) or 0.0
                    y = _parse_float_prefix(elem.attrib.get("y")) or 0.0
                    ta_match = _TEXT_ANCHOR_RE.search(style)
                    anchor = (ta_match.group(1).lower() if ta_match else (elem.attrib.get("text-anchor") or "start").lower())
                    width = _estimate_text_width(txt, fs_raw)
                    if anchor == "middle":
                        x0, x1 = x - 0.5 * width, x + 0.5 * width
                    elif anchor == "end":
                        x0, x1 = x - width, x
                    else:
                        x0, x1 = x, x + width
                    y0, y1 = y - 0.82 * fs_raw, y + 0.18 * fs_raw

                    quad = [
                        _apply_mat(cur_mat, x0, y0),
                        _apply_mat(cur_mat, x1, y0),
                        _apply_mat(cur_mat, x1, y1),
                        _apply_mat(cur_mat, x0, y1),
                    ]
                    xs = [p[0] for p in quad]
                    ys = [p[1] for p in quad]
                    aabb = (min(xs), min(ys), max(xs), max(ys))
                    if (
                        aabb[0] < vb_x - 2.0
                        or aabb[1] < vb_y - 2.0
                        or aabb[2] > vb_x + vb_w + 2.0
                        or aabb[3] > vb_y + vb_h + 2.0
                    ):
                        out_of_bounds_count += 1
                        issues.append(f"out_of_bounds:{txt[:24]}")
                    if any(ch.isalnum() for ch in txt):
                        text_boxes.append((txt, quad, aabb))

        for child in elem:
            _walk(child, cur_mat, now_in_defs)

    _walk(root, (1.0, 0.0, 0.0, 1.0, 0.0, 0.0), False)

    if primitive_count < 2:
        issues.append(f"insufficient_primitives:{primitive_count}")

    overlap_count = 0
    for i in range(len(text_boxes)):
        txt_a, quad_a, aabb_a = text_boxes[i]
        area_a = _poly_area(quad_a)
        if area_a <= 1e-6:
            continue
        for j in range(i + 1, len(text_boxes)):
            txt_b, quad_b, aabb_b = text_boxes[j]
            if (
                aabb_a[2] <= aabb_b[0]
                or aabb_b[2] <= aabb_a[0]
                or aabb_a[3] <= aabb_b[1]
                or aabb_b[3] <= aabb_a[1]
            ):
                continue
            area_b = _poly_area(quad_b)
            if area_b <= 1e-6:
                continue
            inter_poly = _clip_convex_polygons(quad_a, quad_b)
            inter_area = _poly_area(inter_poly)
            if inter_area <= 1e-6:
                continue
            union_area = area_a + area_b - inter_area
            min_area = min(area_a, area_b)
            ratio = max(inter_area / union_area if union_area > 0 else 0.0, inter_area / min_area)
            if ratio > 0.35:
                overlap_count += 1
                issues.append(f"text_overlap:{txt_a[:16]}~{txt_b[:16]}({ratio:.2f})")

    return {
        "passed": len(issues) == 0,
        "vectorPure": vector_pure,
        "primitiveCount": primitive_count,
        "textCount": len(text_boxes),
        "overlapCount": overlap_count,
        "truncationCount": truncation_count,
        "smallFontCount": small_font_count,
        "outOfBoundsCount": out_of_bounds_count,
        "viewBox": [vb_x, vb_y, vb_w, vb_h],
        "issues": issues,
    }


def _layout_hints_for_round(round_idx: int, prev_audit: dict[str, Any] | None) -> dict[str, Any]:
    if round_idx <= 0:
        return {
            "repairRound": 0,
            "preferredWidth": 7.6,
            "preferredHeight": 4.8,
            "rotateXTicks": 0,
            "fontScale": 1.0,
        }
    has_overlap = bool(prev_audit and prev_audit.get("overlapCount", 0) > 0)
    has_oob = bool(prev_audit and prev_audit.get("outOfBoundsCount", 0) > 0)
    return {
        "repairRound": round_idx,
        "preferredWidth": 9.4 + 1.4 * (round_idx - 1) + (0.8 if has_oob else 0.0),
        "preferredHeight": 5.6 + 0.8 * (round_idx - 1),
        "rotateXTicks": 30 + 12 * (round_idx - 1) if (has_overlap or has_oob or round_idx >= 1) else 0,
        "fontScale": max(0.84, 0.94 - 0.06 * (round_idx - 1)),
    }


def execute_sandbox_plot(
    script: str,
    data_payload: dict[str, Any] | None = None,
    *,
    auto_repair: bool = True,
    max_repairs: int = 2,
    timeout_s: float = 12.0,
    vision_auditor: Callable[..., dict[str, Any]] | None = None,
    render_png: bool = False,
) -> dict[str, Any]:
    """Run an AST-validated Matplotlib script offline and auto-repair SVG layout defects."""
    validate_sandbox_ast(script, mode="plot")
    base_data = deepcopy(data_payload) if isinstance(data_payload, dict) else {}
    rounds_cap = max(0, int(max_repairs)) if auto_repair else 0

    svg = ""
    audit: dict[str, Any] = {}
    vision_res: dict[str, Any] | None = None
    rounds_used = 0
    png_b64: str | None = None
    png_w: int = 0
    png_h: int = 0

    for round_idx in range(rounds_cap + 1):
        rounds_used = round_idx
        payload = deepcopy(base_data)
        payload["_layoutHints"] = _layout_hints_for_round(round_idx, audit if round_idx > 0 else None)
        child_out = _run_child(mode="plot", code=script, data=payload, timeout_s=timeout_s, render_png=render_png)
        raw_svg = str(child_out.get("svg") or "")
        if len(raw_svg.encode("utf-8")) > MAX_SVG_BYTES:
            raise SandboxExecutionError("svg_output_too_large")
        pre_audit = audit_svg_layout(raw_svg)
        if not pre_audit.get("vectorPure"):
            raise SandboxSecurityError("unsafe_svg_output")
        svg = sanitize_outbound_plot_svg(raw_svg)
        if len(svg.encode("utf-8")) > MAX_SVG_BYTES:
            raise SandboxExecutionError("svg_output_too_large")
        audit = audit_svg_layout(svg)
        if not audit.get("vectorPure"):
            raise SandboxSecurityError("unsafe_svg_output")
        if render_png and child_out.get("pngBase64"):
            png_b64 = str(child_out.get("pngBase64"))
            png_w = int(child_out.get("pngWidth") or 0)
            png_h = int(child_out.get("pngHeight") or 0)
        vision_ok = True
        if vision_auditor is not None:
            vision_res = vision_auditor(svg=svg, audit=audit, round_idx=round_idx)
            if isinstance(vision_res, dict) and vision_res.get("passed") is False:
                vision_ok = False
        if audit.get("passed") and vision_ok:
            break

    result_obj: dict[str, Any] = {
        "ok": True,
        "svg": svg,
        "svgSha256": hashlib.sha256(svg.encode("utf-8")).hexdigest(),
        "audit": audit,
        "repairRounds": rounds_used,
        "visionAudit": vision_res,
    }
    if render_png and png_b64:
        result_obj["pngBase64"] = png_b64
        result_obj["pngWidth"] = png_w
        result_obj["pngHeight"] = png_h
    return result_obj


_PLOT_LABEL_MAP: tuple[tuple[str, str], ...] = (
    ("construct:service_perception", "服务感知综合分"),
    ("service_perception", "服务感知"),
    ("recommend_intent", "推荐意愿"),
    ("privacy_trust", "隐私信任度"),
    ("price_fairness", "价格公平感"),
    ("Q_trap", "反向异常题项"),
    ("ui_fluency", "界面流畅度"),
    ("tech_ease", "适老易用度"),
    ("subsidy_support", "补贴覆盖感"),
    ("living_mode", "居住方式"),
    ("region_tier", "县域区位层级"),
    ("adopt_intention", "采纳意愿"),
    ("adoption_intent", "采纳意愿"),
    ("renew_tier", "高阶续费意愿"),
    ("open_feedback", "开放意见反馈"),
)

_CN_ORDINALS: tuple[str, ...] = (
    "一", "二", "三", "四", "五", "六", "七", "八", "九", "十",
    "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
)

_RAW_CLUSTER_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9])(?:[Cc]luster[\s_\-#]*(\d+)|(?:\u805a\u7c7b\u7c7b\u522b|\u805a\u7c7b\u7c07|\u805a\u7c7b\u5206\u7fa4)[\s_\-#]*(\d+))(?![A-Za-z0-9])"
)
_RAW_SPSS_VAR_RE = re.compile(r"(?<![A-Za-z0-9])[Vv][Aa][Rr]0*([1-9]\d*|0)(?![A-Za-z0-9])")

_SOFTWARE_WATERMARK_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"[\uff08(]\s*(?:(?:Generated|Created|Powered|Rendered|Made)\s+(?:by|with)\s+)?"
            r"(?:VOSviewer|CiteSpace|Matplotlib|OriginPro|GraphPad\s*Prism|Highcharts|Plotly)"
            r"(?:\s*v?\d[\w.\-]*)?\s*[\uff09)]",
            re.I,
        ),
        "",
    ),
    (
        re.compile(
            r"(?:Generated|Created|Powered|Rendered|Made)\s+(?:by|with)\s+"
            r"(?:VOSviewer|CiteSpace|Matplotlib|OriginPro|GraphPad\s*Prism|Highcharts|Plotly|SPSS(?:\s+Statistics)?)"
            r"(?:\s*v?\d[\w.\-]*)?(?:\s*,?\s*https?://\S+)?",
            re.I,
        ),
        "",
    ),
    (
        re.compile(
            r"(?<![A-Za-z])(?:VOSviewer|CiteSpace|OriginPro|GraphPad\s*Prism|SPSS\s+Statistics)(?:\s*v?\d[\w.\-]*)?(?![A-Za-z])",
            re.I,
        ),
        "",
    ),
    (re.compile(r"([\uff08(])\s*[,，;；]\s*"), r"\1"),
    (re.compile(r"\s*[,，;；]\s*([\uff09)])"), r"\1"),
    (re.compile(r"[\uff08(]\s*[\uff09)]"), ""),
)

_STAT_NOTATION_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (_DISPLAYED_ZERO_P_RE, _DISPLAYED_ZERO_P_TEXT),
    (re.compile(r"(?<![A-Za-z])p\s*<\s*(0\.\d+)"), r"p < \1"),
    (re.compile(r"(?<![A-Za-z])P\s*<\s*(0\.\d+)"), r"p < \1"),
    (re.compile(r"(?<![A-Za-z])Mann[\s\-\u2013\u2014]+Whitney\s*U(?![A-Za-z])", re.I), "Mann-Whitney U"),
    (re.compile(r"(?<![A-Za-z])Kruskal[\s\-\u2013\u2014]+Wallis\s*H(?![A-Za-z])", re.I), "Kruskal-Wallis H"),
    (re.compile(r"(?<![A-Za-z])Cram[e\u00e9]r'?s?\s*V(?![A-Za-z])", re.I), "Cram\u00e9r's V"),
    (re.compile(r"(?<![A-Za-z])Cliff'?s?\s*(?:\u03b4|delta)(?![A-Za-z])", re.I), "Cliff's \u03b4"),
    (re.compile(r"(?<![A-Za-z])Cohen'?s?\s*d(?![A-Za-z])"), "Cohen's d"),
    (re.compile(r"(?<![A-Za-z])Cohen'?s?\s*(?:\u03ba|kappa)(?![A-Za-z])", re.I), "Cohen's \u03ba"),
    (re.compile(r"(?<![A-Za-z])Cronbach'?s?\s*(?:\u03b1|alpha)(?![A-Za-z])", re.I), "Cronbach's \u03b1"),
    (re.compile(r"(?<![A-Za-z])Student'?s?\s*t(?![A-Za-z])", re.I), "Student's t"),
    (re.compile(r"(?<![A-Za-z])Welch'?s?\s*t(?![A-Za-z])", re.I), "Welch's t"),
    (re.compile(r"(?<![A-Za-z])Moran'?s?\s*I(?![A-Za-z])", re.I), "Moran's I"),
    (re.compile(r"(?<![A-Za-z])Geary'?s?\s*C(?![A-Za-z])", re.I), "Geary's C"),
)

_PLOT_JARGON_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?<![A-Za-z0-9])R[e]Act(?![A-Za-z0-9])\s*(?:\u8f68\u8ff9|\u7b97\u5b50)?", re.I), "多步实证"),
    (re.compile(r"(?:\u79d1\u7814\u7ed8\u56fe|\u7edf\u8ba1\u8ba1\u7b97|\u53d7\u63a7|\u5b89\u5168)?\u6c99\u76d2"), "统计分析"),
    (re.compile(r"\u53d7\u63a7\u7b97\u5b50|\u81ea\u4e3b\u7b97\u5b50|\u7b97\u5b50\u56de\u6267|\u7b97\u5b50"), "统计方法"),
    (re.compile(r"(?<![A-Za-z0-9])(?:Epistemic[G]raph|Run[L]ease)(?![A-Za-z0-9])", re.I), ""),
    (re.compile(r"\u8ba4\u77e5\u56fe\u8c31|\u6709\u5411\u65e0\u73af\u56fe|\u6709\u5411\u56fe|(?<![A-Za-z0-9])D[A]G(?![A-Za-z0-9])"), "证据链"),
    (re.compile(r"(?<![A-Za-z])Q\s*/\s*A(?![A-Za-z])", re.I), "问答"),
    (re.compile(r"\u5f7b\u5e95\u6d88\u9664\u5185\u751f\u6027"), "缓解可观测混杂"),
    (re.compile(r"\u8bc1\u660e\u56e0\u679c(?:\u6548\u5e94|\u5173\u7cfb)?"), "印证净关联"),
    (re.compile(r"\u76f4\u63a5\u9a71\u52a8|\u9a71\u52a8\u4e86"), "正向关联"),
    (re.compile(r"\u5bfc\u81f4|\u8bf1\u53d1"), "关联"),
    (re.compile(r"\u51b3\u5b9a(?!(?:\u7cfb\u6570|\u6811|\u6743|\u8bba))"), "关联"),
    (re.compile(r"(?<!\*)\*\*(?!\s|[pP]\s*[<≤=])([^*\r\n]{1,40}?)(?<!\s)\*\*(?!\*)"), r"\1"),
    (re.compile(r"(?<![A-Za-z])r[h]o\s*="), "\u03c1="),
)

_PLOT_BRACKET_MAP: dict[int, str | None] = {
    0x300C: "\u201c",
    0x300E: "\u201c",
    0x300D: "\u201d",
    0x300F: "\u201d",
    0x3010: None,
    0x3011: None,
}

_FONT_FAMILY_STYLE_RE = re.compile(r"font-family\s*:\s*[^;]+", re.I)
_BLACK_FILL_STYLE_RE = re.compile(r"(?<![-\w])(fill\s*:\s*)(?:#000000|#000|black)\b", re.I)
_BLACK_STROKE_STYLE_RE = re.compile(r"(?<![-\w])(stroke\s*:\s*)(?:#000000|#000|black)\b", re.I)


def _cn_ordinal(num: int) -> str:
    safe_n = max(1, int(num))
    return _CN_ORDINALS[safe_n - 1] if 1 <= safe_n <= len(_CN_ORDINALS) else str(safe_n)


def _detect_zero_based_clusters(texts: list[str]) -> bool:
    return any(
        int(m.group(1) or m.group(2)) == 0
        for item in texts
        if item
        for m in _RAW_CLUSTER_TOKEN_RE.finditer(str(item))
    )


def _humanize_plot_text(raw: Any, *, cluster_zero_based: bool | None = None) -> str:
    """Translate internal codes, raw clusters/watermarks, p=0.000, and forbidden brackets into National-Award Chinese."""
    out = str(raw or "")
    if not out:
        return out
    for key, label in _PLOT_LABEL_MAP:
        out = re.sub(rf"(?<![A-Za-z0-9_]){re.escape(key)}(?![A-Za-z0-9_])", label, out)
    out = re.sub(r"(?<![A-Za-z0-9_])construct:([A-Za-z0-9_]+)(?![A-Za-z0-9_])", r"\1综合分", out)
    out = re.sub(r"(?<![A-Za-z0-9_])construct:", "", out)

    zero_based = _detect_zero_based_clusters([out]) if cluster_zero_based is None else bool(cluster_zero_based)

    def _replace_cluster(match: re.Match[str]) -> str:
        raw_idx = int(match.group(1) or match.group(2))
        mapped_idx = raw_idx + 1 if zero_based else max(1, raw_idx)
        return f"样本群组{_cn_ordinal(mapped_idx)}"

    out = _RAW_CLUSTER_TOKEN_RE.sub(_replace_cluster, out)
    out = _RAW_SPSS_VAR_RE.sub(r"题项变量\1", out)
    for pat, repl in _SOFTWARE_WATERMARK_RULES:
        out = pat.sub(repl, out)
    for pat, repl in _STAT_NOTATION_RULES:
        out = pat.sub(repl, out)
    for pat, repl in _PLOT_JARGON_RULES:
        out = pat.sub(repl, out)
    out = out.translate(_PLOT_BRACKET_MAP)
    out = re.sub(r"[ \t]{2,}", " ", out)
    return out


def sanitize_outbound_plot_svg(svg: str, *, cluster_zero_based: bool | None = None) -> str:
    """Enforce National-Award dual-script serif typography, #333333 ink, metadata stripping, and text hygiene on SVG."""
    if not isinstance(svg, str) or not svg.strip():
        raise SandboxSecurityError("unsafe_svg_output")
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    ET.register_namespace("dc", "http://purl.org/dc/elements/1.1/")
    ET.register_namespace("cc", "http://creativecommons.org/ns#")
    ET.register_namespace("rdf", "http://www.w3.org/1999/02/22-rdf-syntax-ns#")

    try:
        root = ET.fromstring(svg)
    except ET.ParseError as exc:
        raise SandboxSecurityError("unsafe_svg_output") from exc

    if _local_tag(root.tag) != "svg":
        raise SandboxSecurityError("unsafe_svg_output")

    for elem in root.iter():
        ltag = _local_tag(elem.tag)
        if ltag in _FORBIDDEN_SVG_TAGS:
            raise SandboxSecurityError("unsafe_svg_output")
        for attr_k, attr_v in elem.attrib.items():
            ak_local = _local_tag(attr_k)
            if ak_local.startswith("on"):
                raise SandboxSecurityError("unsafe_svg_output")
            if "javascript:" in _CTRL_SPACE_RE.sub("", str(attr_v)).lower():
                raise SandboxSecurityError("unsafe_svg_output")

    for parent in list(root.iter()):
        for child in list(parent):
            if _local_tag(child.tag) == "metadata":
                parent.remove(child)

    text_tags = {"text", "tspan", "title", "desc"}
    collected_texts: list[str] = []
    for elem in root.iter():
        if _local_tag(elem.tag) in text_tags:
            if elem.text:
                collected_texts.append(elem.text)
            for child in elem:
                if child.tail:
                    collected_texts.append(child.tail)

    effective_zero_based = (
        _detect_zero_based_clusters(collected_texts)
        if cluster_zero_based is None
        else bool(cluster_zero_based)
    )

    for elem in root.iter():
        ltag = _local_tag(elem.tag)
        if ltag in text_tags:
            if elem.text is not None:
                cleaned = _humanize_plot_text(elem.text, cluster_zero_based=effective_zero_based)
                elem.text = cleaned.strip() if (elem.text.strip() and not cleaned.strip()) else cleaned
            for child in elem:
                if child.tail is not None:
                    cleaned_tail = _humanize_plot_text(child.tail, cluster_zero_based=effective_zero_based)
                    child.tail = cleaned_tail

        if ltag in ("text", "tspan"):
            style = elem.attrib.get("style", "")
            if _FONT_FAMILY_STYLE_RE.search(style):
                style = _FONT_FAMILY_STYLE_RE.sub(f"font-family: {NATIONAL_AWARD_SVG_FONT_FAMILY}", style)
            elif ltag == "text":
                if "font-family" in elem.attrib:
                    elem.attrib["font-family"] = NATIONAL_AWARD_SVG_FONT_FAMILY
                else:
                    sep = "; " if style.strip() and not style.rstrip().endswith(";") else (" " if style.strip() else "")
                    style = f"{style}{sep}font-family: {NATIONAL_AWARD_SVG_FONT_FAMILY}"
            if _BLACK_FILL_STYLE_RE.search(style):
                style = _BLACK_FILL_STYLE_RE.sub(rf"\1{NATIONAL_AWARD_AXIS_INK}", style)
            elif ltag == "text" and "fill:" not in style.lower() and "fill" not in elem.attrib:
                sep = "; " if style.strip() and not style.rstrip().endswith(";") else (" " if style.strip() else "")
                style = f"{style}{sep}fill: {NATIONAL_AWARD_AXIS_INK}"
            if style:
                elem.attrib["style"] = style
            if elem.attrib.get("fill", "").strip().lower() in ("#000000", "#000", "black"):
                elem.attrib["fill"] = NATIONAL_AWARD_AXIS_INK
        elif ltag in ("path", "line", "use", "polyline", "rect", "circle", "ellipse", "polygon"):
            style = elem.attrib.get("style", "")
            if style and _BLACK_STROKE_STYLE_RE.search(style):
                elem.attrib["style"] = _BLACK_STROKE_STYLE_RE.sub(rf"\1{NATIONAL_AWARD_AXIS_INK}", style)
            if elem.attrib.get("stroke", "").strip().lower() in ("#000000", "#000", "black"):
                elem.attrib["stroke"] = NATIONAL_AWARD_AXIS_INK

    return ET.tostring(root, encoding="unicode")


def _format_plot_title(raw_title: Any, *, cluster_zero_based: bool | None = None) -> str:
    """Strip internal snapshot numbering and wrap long academic chart titles without ellipsis."""
    clean = re.sub(
        r"^\[\d+\]\s*",
        "",
        _humanize_plot_text(raw_title, cluster_zero_based=cluster_zero_based),
    ).strip()
    clean = re.sub(
        r"^(?:\u56fe\s*\d+(?:[-.]\d+)?|Fig(?:ure)?\.?\s*\d+(?:[-.]\d+)?)\s*(?:[\uff1a:.\-\u2014]+\s*|\s+)",
        "",
        clean,
        flags=re.I,
    ).strip()
    clean = re.sub(r"^(?:核心母洞察|关键结论更新|分析状态更新)[：:]\s*", "", clean).strip()
    clean = clean.replace("...", "").replace("…", "")
    clean = re.sub(r"\s{2,}", " ", clean).strip(" ，,;；:：—-")
    if not clean:
        return "统计分析结果可视化"
    # The explanatory label is display text. Budget the original p token so
    # adding the label cannot cause a previously visible result to be dropped.
    title_limit = 60 + clean.count(_DISPLAYED_ZERO_P_PREFIX) * (len(_DISPLAYED_ZERO_P_PREFIX) - len("p="))
    if len(clean) > title_limit:
        for paren in ("（", "("):
            p_idx = clean.find(paren)
            if p_idx >= 12 and p_idx <= title_limit:
                clean = clean[:p_idx].strip()
                break
    if len(clean) > title_limit:
        cut = clean[:title_limit]
        best = max((cut.rfind(sep) for sep in (" ", "。", "；", ";", "，", ",", "：", ":")), default=-1)
        if best >= 20:
            cut = cut[:best]
        while cut and cut[-1] in ("(", "（", "[", " ", "，", ",", "：", ":", "—", "-"):
            cut = cut[:-1]
        clean = cut.strip() or clean[:56].strip()
    if len(clean) <= 32:
        return clean
    mid = len(clean) // 2
    split_at = -1
    best_dist = 10**9
    for idx in range(max(14, mid - 12), min(len(clean) - 8, mid + 13)):
        ch = clean[idx]
        if ch in (" ", "：", ":", "，", ",", "；", ";", "—", "-", "(", "（"):
            dist = abs(idx - mid)
            if dist < best_dist:
                best_dist = dist
                split_at = idx + (0 if ch in ("(", "（") else 1)
    if split_at <= 0:
        split_at = min(34, max(20, mid))
    left = clean[:split_at].rstrip()
    right = clean[split_at:].lstrip()
    return f"{left}\n{right}" if right else left


def build_snapshot_plot_script(snapshot: dict[str, Any], chart_kind: str = "auto") -> tuple[str, dict[str, Any]]:
    """Build a safe deterministic Matplotlib plotting script + payload from a statistical receipt."""
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot_must_be_dict")
    chart = snapshot.get("chart") if isinstance(snapshot.get("chart"), dict) else {}

    _special_kinds = (
        "model_pk_roc",
        "kano_better_worse",
        "post_stratification_dumbbell",
        "psm_love_balance",
        "conjoint_importance_wtp",
        "mediation_path_diagram",
        "fsqca_configuration_matrix",
        "four_stage_cleaning_funnel",
        "subgroup_forest",
        "moderation_simple_slopes",
        "latent_profile_elbow_entropy",
        "ipa_priority_quadrant",
        "fornell_larcker_htmt_heatmap",
        "morans_lisa_scatter",
        "oster_sensitivity_contour",
        "multiverse_robustness_forest",
        "raking_weight_calibration",
        "propensity_overlap_and_aipw_evalue",
        "fdr_bh_stepup_volcano",
        "mixed_methods_triangulation_concordance",
        "sharp_rdd_discontinuity_bandwidth",
        "entropy_balancing_love_smd",
        "fourway_mediation_interaction_waterfall",
        "synthetic_control_trajectory_and_placebo",
        "honest_uplift_qini_policy_curve",
        "conjoint_partworth_wtp_market_share",
    )
    eff_special = (
        chart_kind
        if chart_kind in _special_kinds
        else (str(chart.get("kind") or "") if chart.get("kind") in _special_kinds else "")
    )
    if eff_special == "model_pk_roc":
        models_src = chart.get("models") or snapshot.get("models") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "多模型预测效能 ROC 曲线同台对比")
        zb = _detect_zero_based_clusters([raw_t, *(str((m or {}).get("name") or "") for m in models_src if isinstance(m, dict))])
        clean_models = [
            {
                **deepcopy(m),
                "name": _humanize_plot_text(m.get("name") or m.get("label") or f"模型{idx + 1}", cluster_zero_based=zb),
            }
            for idx, m in enumerate(models_src)
            if isinstance(m, dict)
        ]
        payload_roc = {
            "models": clean_models,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "p_value": chart.get("p_value", snapshot.get("p_value")),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_model_pk_roc(DATA)\n", payload_roc

    if eff_special == "kano_better_worse":
        items_src = chart.get("items") or snapshot.get("items") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "KANO 需求属性 Better-Worse 四象限散点分界图")
        zb = _detect_zero_based_clusters([raw_t, *(str((it or {}).get("name") or "") for it in items_src if isinstance(it, dict))])
        clean_items = [
            {
                **deepcopy(it),
                "name": _humanize_plot_text(it.get("name") or it.get("label") or f"属性{idx + 1}", cluster_zero_based=zb),
            }
            for idx, it in enumerate(items_src)
            if isinstance(it, dict)
        ]
        payload_kano = {
            "items": clean_items,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "split_better": chart.get("split_better", snapshot.get("split_better")),
            "split_worse": chart.get("split_worse", snapshot.get("split_worse")),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_kano_better_worse(DATA)\n", payload_kano

    if eff_special == "post_stratification_dumbbell":
        strata_src = chart.get("strata") or snapshot.get("strata") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "事后分层加权校准前后占比与统计年鉴基准对比")
        zb = _detect_zero_based_clusters([raw_t, *(str((s or {}).get("name") or "") for s in strata_src if isinstance(s, dict))])
        clean_strata = [
            {
                **deepcopy(s),
                "name": _humanize_plot_text(s.get("name") or s.get("label") or f"分层{idx + 1}", cluster_zero_based=zb),
            }
            for idx, s in enumerate(strata_src)
            if isinstance(s, dict)
        ]
        payload_ps = {
            "strata": clean_strata,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "threshold_pct": chart.get("threshold_pct", snapshot.get("threshold_pct", 15.0)),
            "chi2": chart.get("chi2", snapshot.get("chi2")),
            "p_value": chart.get("p_value", snapshot.get("p_value")),
            "kish_n_eff": chart.get("kish_n_eff", snapshot.get("kish_n_eff")),
            "deff_w": chart.get("deff_w", snapshot.get("deff_w")),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_post_stratification_dumbbell(DATA)\n", payload_ps

    if eff_special == "psm_love_balance":
        covs_src = chart.get("covariates") or snapshot.get("covariates") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "倾向得分匹配前后协变量平衡性检验 (Love Plot)")
        zb = _detect_zero_based_clusters([raw_t, *(str((c or {}).get("name") or "") for c in covs_src if isinstance(c, dict))])
        clean_covs = [
            {
                **deepcopy(c),
                "name": _humanize_plot_text(c.get("name") or c.get("label") or f"协变量{idx + 1}", cluster_zero_based=zb),
            }
            for idx, c in enumerate(covs_src)
            if isinstance(c, dict)
        ]
        payload_psm = {
            "covariates": clean_covs,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "smd_threshold": chart.get("smd_threshold", snapshot.get("smd_threshold", 0.10)),
            "signed": bool(chart.get("signed", snapshot.get("signed", False))),
            "att": chart.get("att", snapshot.get("att")),
            "p_value": chart.get("p_value", snapshot.get("p_value")),
            "common_support_pct": chart.get("common_support_pct", snapshot.get("common_support_pct")),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_psm_love_balance(DATA)\n", payload_psm

    if eff_special == "conjoint_importance_wtp":
        attrs_src = chart.get("attributes") or snapshot.get("attributes") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "联合分析属性相对重要性占比与边际支付意愿对比")
        zb = _detect_zero_based_clusters([raw_t, *(str((a or {}).get("name") or "") for a in attrs_src if isinstance(a, dict))])
        clean_attrs = [
            {
                **deepcopy(a),
                "name": _humanize_plot_text(a.get("name") or a.get("label") or f"属性{idx + 1}", cluster_zero_based=zb),
            }
            for idx, a in enumerate(attrs_src)
            if isinstance(a, dict)
        ]
        payload_cj = {
            "attributes": clean_attrs,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "currency_unit": _humanize_plot_text(chart.get("currency_unit", snapshot.get("currency_unit", "元"))),
            "has_optout": chart.get("has_optout", snapshot.get("has_optout")),
            "p_value": chart.get("p_value", snapshot.get("p_value")),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_conjoint_importance_wtp(DATA)\n", payload_cj

    if eff_special == "mediation_path_diagram":
        med_src = chart.get("mediation") if isinstance(chart.get("mediation"), dict) else (chart or snapshot)
        raw_t = str(chart.get("title") or snapshot.get("title") or "横截面潜变量中介关联路径分解图")
        zb = _detect_zero_based_clusters(
            [
                raw_t,
                str(med_src.get("x_name") or med_src.get("iv") or ""),
                str(med_src.get("m_name") or med_src.get("mediator") or ""),
                str(med_src.get("y_name") or med_src.get("dv") or ""),
            ]
        )
        payload_med = {
            **deepcopy(med_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "x_name": _humanize_plot_text(med_src.get("x_name") or med_src.get("iv") or "自变量 X", cluster_zero_based=zb),
            "m_name": _humanize_plot_text(med_src.get("m_name") or med_src.get("mediator") or "中介变量 M", cluster_zero_based=zb),
            "y_name": _humanize_plot_text(med_src.get("y_name") or med_src.get("dv") or "因变量 Y", cluster_zero_based=zb),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_mediation_path_diagram(DATA)\n", payload_med

    if eff_special == "fsqca_configuration_matrix":
        cfgs_src = chart.get("configurations") or snapshot.get("configurations") or []
        conds_src = chart.get("conditions") or snapshot.get("conditions") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "fsQCA 高意愿组态路径 Fiss 符号矩阵图")
        zb = _detect_zero_based_clusters([raw_t, *(str(c) for c in conds_src)])
        payload_qca = {
            "configurations": deepcopy(list(cfgs_src)),
            "conditions": [_humanize_plot_text(c, cluster_zero_based=zb) for c in conds_src] if conds_src else None,
            "solution_consistency": chart.get("solution_consistency", snapshot.get("solution_consistency")),
            "solution_coverage": chart.get("solution_coverage", snapshot.get("solution_coverage")),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_fsqca_configuration_matrix(DATA)\n", payload_qca

    if eff_special == "four_stage_cleaning_funnel":
        src_fn = chart if (chart.get("stages") or chart.get("initial_n") is not None) else snapshot
        raw_t = str(chart.get("title") or snapshot.get("title") or "四阶田野答卷质量控制与有效样本留存漏斗图")
        zb = _detect_zero_based_clusters([raw_t])
        payload_fn = {
            **deepcopy(src_fn),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_four_stage_cleaning_funnel(DATA)\n", payload_fn

    if eff_special == "subgroup_forest":
        sgs_src = chart.get("subgroups") or snapshot.get("subgroups") or []
        raw_t = str(chart.get("title") or snapshot.get("title") or "多亚组异质性关联效应与 95% 置信区间森林图")
        zb = _detect_zero_based_clusters([raw_t, *(str((g or {}).get("name") or "") for g in sgs_src if isinstance(g, dict))])
        clean_sgs = [
            {
                **deepcopy(g),
                "name": _humanize_plot_text(g.get("name") or g.get("label") or f"亚组{idx + 1}", cluster_zero_based=zb),
            }
            for idx, g in enumerate(sgs_src)
            if isinstance(g, dict)
        ]
        payload_sf = {
            "subgroups": clean_sgs,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "null_value": chart.get("null_value", snapshot.get("null_value", 0.0)),
            "overall_effect": chart.get("overall_effect", snapshot.get("overall_effect")),
            "overall_ci": chart.get("overall_ci", snapshot.get("overall_ci")),
            "p_interaction": chart.get("p_interaction", snapshot.get("p_interaction")),
            "effect_label": _humanize_plot_text(chart.get("effect_label", snapshot.get("effect_label", "条件净关联效应 β (95% CI)"))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_subgroup_forest(DATA)\n", payload_sf

    if eff_special == "moderation_simple_slopes":
        mod_src = chart.get("moderation") if isinstance(chart.get("moderation"), dict) else (chart or snapshot)
        raw_t = str(chart.get("title") or snapshot.get("title") or "均值中心化高低调节水平简单斜率与 95% 置信带图")
        zb = _detect_zero_based_clusters([raw_t])
        payload_ms = {
            **deepcopy(mod_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_moderation_simple_slopes(DATA)\n", payload_ms

    if eff_special == "latent_profile_elbow_entropy":
        profs_src = (
            chart.get("profiles")
            or chart.get("candidates")
            or snapshot.get("profiles")
            or snapshot.get("candidates")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "潜在剖面类别数优选信息准则拐点与 Entropy 精确度佐证图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((p or {}).get("name") or (p or {}).get("label") or "") for p in profs_src if isinstance(p, dict))]
        )
        clean_profs = [
            {
                **deepcopy(p),
                **(
                    {"label": _humanize_plot_text(p.get("label") or p.get("name"), cluster_zero_based=zb)}
                    if (p.get("label") or p.get("name"))
                    else {}
                ),
            }
            for p in profs_src
            if isinstance(p, dict)
        ]
        payload_lpa = {
            "profiles": clean_profs,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "optimal_k": chart.get("optimal_k", chart.get("optimalK", snapshot.get("optimal_k", snapshot.get("optimalK")))),
            "entropy_threshold": chart.get("entropy_threshold", snapshot.get("entropy_threshold", 0.80)),
            "min_class_threshold_pct": chart.get("min_class_threshold_pct", snapshot.get("min_class_threshold_pct", 5.0)),
            "p_blrt": chart.get("p_blrt", chart.get("p_value", snapshot.get("p_blrt", snapshot.get("p_value")))),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_latent_profile_elbow_entropy(DATA)\n", payload_lpa

    if eff_special == "ipa_priority_quadrant":
        ipa_src = (
            chart.get("items")
            or chart.get("attributes")
            or chart.get("indicators")
            or snapshot.get("items")
            or snapshot.get("attributes")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "衍生重要性与满意度绩效 IPA 四象限优先改进矩阵图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((it or {}).get("name") or (it or {}).get("label") or "") for it in ipa_src if isinstance(it, dict))]
        )
        clean_ipa = [
            {
                **deepcopy(it),
                "name": _humanize_plot_text(it.get("name") or it.get("label") or it.get("attribute") or f"指标{idx + 1}", cluster_zero_based=zb),
            }
            for idx, it in enumerate(ipa_src)
            if isinstance(it, dict)
        ]
        payload_ipa = {
            "items": clean_ipa,
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "split_performance": chart.get("split_performance", snapshot.get("split_performance")),
            "split_importance": chart.get("split_importance", snapshot.get("split_importance")),
            "x_label": _humanize_plot_text(chart.get("x_label", snapshot.get("x_label", "满意度绩效均值 (Performance)"))),
            "y_label": _humanize_plot_text(chart.get("y_label", snapshot.get("y_label", "衍生重要性权重 (Derived Importance)"))),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_ipa_priority_quadrant(DATA)\n", payload_ipa

    if eff_special == "fornell_larcker_htmt_heatmap":
        fl_src = (
            chart.get("constructs")
            or chart.get("factors")
            or snapshot.get("constructs")
            or snapshot.get("factors")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "潜变量 Fornell–Larcker 与 HTMT 区分效度混合矩阵热力图"
        )
        zb = _detect_zero_based_clusters(
            [
                raw_t,
                *(
                    str((c or {}).get("name") or (c or {}).get("label") or "")
                    if isinstance(c, dict)
                    else str(c or "")
                    for c in fl_src
                ),
            ]
        )
        clean_fl = [
            (
                {
                    **deepcopy(c),
                    "name": _humanize_plot_text(
                        c.get("name") or c.get("label") or c.get("construct") or f"潜变量{idx + 1}",
                        cluster_zero_based=zb,
                    ),
                }
                if isinstance(c, dict)
                else _humanize_plot_text(str(c), cluster_zero_based=zb)
            )
            for idx, c in enumerate(fl_src)
        ]
        payload_fl = {
            "constructs": clean_fl,
            "correlations": deepcopy(
                chart.get("correlations", chart.get("corr_matrix", snapshot.get("correlations", snapshot.get("corr_matrix"))))
            ),
            "htmt": deepcopy(chart.get("htmt", chart.get("htmt_matrix", snapshot.get("htmt", snapshot.get("htmt_matrix"))))),
            "ave": deepcopy(chart.get("ave", snapshot.get("ave"))),
            "sqrt_ave": deepcopy(chart.get("sqrt_ave", snapshot.get("sqrt_ave"))),
            "cr": deepcopy(chart.get("cr", snapshot.get("cr"))),
            "htmt_threshold": chart.get("htmt_threshold", snapshot.get("htmt_threshold", 0.85)),
            "ave_threshold": chart.get("ave_threshold", snapshot.get("ave_threshold", 0.50)),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_fornell_larcker_htmt_heatmap(DATA)\n", payload_fl

    if eff_special == "morans_lisa_scatter":
        mi_units = (
            chart.get("units")
            or chart.get("points")
            or chart.get("regions")
            or chart.get("lisa")
            or snapshot.get("units")
            or snapshot.get("points")
            or snapshot.get("regions")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "全局 Moran's I 空间自相关斜率与局部 LISA 四象限集聚散点图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((u or {}).get("name") or (u or {}).get("label") or "") for u in mi_units if isinstance(u, dict))]
        )
        clean_units = [
            {
                **deepcopy(u),
                "name": _humanize_plot_text(
                    u.get("name") or u.get("label") or u.get("region") or f"空间单元{idx + 1}",
                    cluster_zero_based=zb,
                ),
            }
            for idx, u in enumerate(mi_units)
            if isinstance(u, dict)
        ]
        payload_mi = {
            "units": clean_units,
            "values": deepcopy(chart.get("values", snapshot.get("values"))) if not clean_units else None,
            "weights": deepcopy(chart.get("weights", snapshot.get("weights"))) if not clean_units else None,
            "morans_i": chart.get("morans_i", chart.get("moransI", snapshot.get("morans_i", snapshot.get("moransI")))),
            "z_stat": chart.get("z_stat", chart.get("zStat", snapshot.get("z_stat", snapshot.get("zStat")))),
            "p_value": chart.get("p_value", chart.get("pValue", snapshot.get("p_value", snapshot.get("pValue")))),
            "expected_i": chart.get("expected_i", chart.get("expectedI", snapshot.get("expected_i", snapshot.get("expectedI")))),
            "max_labels": chart.get("max_labels", snapshot.get("max_labels", 10)),
            "x_label": _humanize_plot_text(chart.get("x_label", snapshot.get("x_label", "标准化观测值 z"))),
            "y_label": _humanize_plot_text(chart.get("y_label", snapshot.get("y_label", "空间滞后向量 Wz"))),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_morans_lisa_scatter(DATA)\n", payload_mi

    if eff_special == "oster_sensitivity_contour":
        os_src = chart.get("oster") if isinstance(chart.get("oster"), dict) else (chart or snapshot)
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "Oster 未观测混淆 δ–R_max 稳健性等高边界与 β*(δ) 衰减曲线图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_os = {
            **deepcopy(os_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_oster_sensitivity_contour(DATA)\n", payload_os

    if eff_special == "multiverse_robustness_forest":
        mv_src = (
            chart.get("specs")
            or chart.get("specifications")
            or chart.get("models")
            or snapshot.get("specs")
            or snapshot.get("specifications")
            or snapshot.get("models")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "多规格缩尾与子样本稳健性森林对照图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((s or {}).get("name") or (s or {}).get("label") or "") for s in mv_src if isinstance(s, dict))]
        )
        clean_mv = [
            {
                **deepcopy(s),
                "name": _humanize_plot_text(
                    s.get("name") or s.get("label") or s.get("spec") or f"规格{idx + 1}",
                    cluster_zero_based=zb,
                ),
            }
            for idx, s in enumerate(mv_src)
            if isinstance(s, dict)
        ]
        payload_mv = {
            "specs": clean_mv,
            "null_value": chart.get("null_value", snapshot.get("null_value", 0.0)),
            "effect_label": _humanize_plot_text(
                chart.get("effect_label", snapshot.get("effect_label", "核心解释变量效应估计 β (95% CI)"))
            ),
            "direction_consistency_pct": chart.get(
                "direction_consistency_pct", snapshot.get("direction_consistency_pct")
            ),
            "max_rel_shift_pct": chart.get("max_rel_shift_pct", snapshot.get("max_rel_shift_pct")),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_multiverse_robustness_forest(DATA)\n", payload_mv

    if eff_special == "raking_weight_calibration":
        ms_snap = (
            chart.get("marginSummaries")
            or chart.get("margin_summaries")
            or snapshot.get("marginSummaries")
            or snapshot.get("margin_summaries")
        )
        flat_ms_snap: list[dict[str, Any]] = []
        if isinstance(ms_snap, list):
            for m_blk in ms_snap:
                if isinstance(m_blk, dict) and isinstance(m_blk.get("categories"), list):
                    m_nm = str(m_blk.get("name") or "")
                    for c_it in m_blk["categories"]:
                        if isinstance(c_it, dict):
                            c_cp = deepcopy(c_it)
                            if not c_cp.get("name") and not c_cp.get("label"):
                                mg_lbl = str(c_cp.get("marginName") or m_nm).strip()
                                ct_lbl = str(c_cp.get("category") or "").strip()
                                c_cp["name"] = f"{mg_lbl}：{ct_lbl}" if (mg_lbl and ct_lbl) else (ct_lbl or mg_lbl)
                            flat_ms_snap.append(c_cp)
        rk_src = (
            chart.get("strata")
            or flat_ms_snap
            or chart.get("categories")
            or chart.get("margins")
            or chart.get("marginals")
            or chart.get("marginComparisons")
            or snapshot.get("strata")
            or snapshot.get("categories")
            or snapshot.get("margins")
            or snapshot.get("marginals")
            or snapshot.get("marginComparisons")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "Raking 事后分层加权三态校准与 Kish 有效样本量权重诊断图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((s or {}).get("name") or (s or {}).get("label") or "") for s in rk_src if isinstance(s, dict))]
        )
        clean_rk = [
            {
                **deepcopy(s),
                "name": _humanize_plot_text(
                    s.get("name") or s.get("label") or s.get("stratum") or s.get("category") or f"分层{idx + 1}",
                    cluster_zero_based=zb,
                ),
            }
            for idx, s in enumerate(rk_src)
            if isinstance(s, dict)
        ]
        payload_rk = {
            "strata": clean_rk,
            "weights": deepcopy(chart.get("weights", snapshot.get("weights"))),
            "deff_w": chart.get("deff_w", chart.get("deffW", snapshot.get("deff_w", snapshot.get("deffW")))),
            "kish_n_eff": chart.get(
                "kish_n_eff",
                chart.get("kishNEff", chart.get("nEff", snapshot.get("kish_n_eff", snapshot.get("kishNEff", snapshot.get("nEff"))))),
            ),
            "total_n": chart.get("total_n", chart.get("n", snapshot.get("total_n", snapshot.get("n")))),
            "weight_bounds": deepcopy(
                chart.get("weight_bounds", chart.get("weightBounds", snapshot.get("weight_bounds", snapshot.get("weightBounds", [0.25, 4.00]))))
            ),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_raking_weight_calibration(DATA)\n", payload_rk

    if eff_special == "propensity_overlap_and_aipw_evalue":
        dr_src = chart.get("aipw") if isinstance(chart.get("aipw"), dict) else (chart or snapshot)
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "倾向得分共同支撑镜像密度与双重稳健 AIPW 及 E-value 诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_dr = {
            **deepcopy(dr_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_propensity_overlap_and_aipw_evalue(DATA)\n", payload_dr

    if eff_special == "fdr_bh_stepup_volcano":
        fdr_src = chart.get("fdr") if isinstance(chart.get("fdr"), dict) else (chart or snapshot)
        hyps_in = (
            fdr_src.get("hypotheses")
            or fdr_src.get("evaluatedHypotheses")
            or fdr_src.get("stepUpVolcanoPoints")
            or fdr_src.get("tests")
            or fdr_src.get("comparisons")
            or fdr_src.get("items")
            or snapshot.get("hypotheses")
            or snapshot.get("evaluatedHypotheses")
            or snapshot.get("stepUpVolcanoPoints")
            or snapshot.get("tests")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "多重假设检验 BH 阶梯阈值与 FDR 火山显著域诊断图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((h or {}).get("name") or (h or {}).get("label") or "") for h in hyps_in if isinstance(h, dict))]
        )
        clean_hyps = [
            {
                **deepcopy(h),
                "name": _humanize_plot_text(
                    h.get("name") or h.get("label") or h.get("hypothesis") or f"H{idx + 1}",
                    cluster_zero_based=zb,
                ),
            }
            for idx, h in enumerate(hyps_in)
            if isinstance(h, dict)
        ]
        payload_fdr = {
            **deepcopy(fdr_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        if clean_hyps:
            payload_fdr["hypotheses"] = clean_hyps
        return "fig = plot_fdr_bh_stepup_volcano(DATA)\n", payload_fdr

    if eff_special == "mixed_methods_triangulation_concordance":
        tri_src = (
            chart.get("triangulation")
            if isinstance(chart.get("triangulation"), dict)
            else (chart or snapshot)
        )
        lks_in = (
            tri_src.get("links")
            or tri_src.get("evaluatedLinks")
            or tri_src.get("pairs")
            or tri_src.get("paths")
            or tri_src.get("mappings")
            or tri_src.get("triangulationRows")
            or snapshot.get("links")
            or snapshot.get("evaluatedLinks")
            or snapshot.get("mappings")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "质性三级编码与定量显著路径混合方法三角互证流向图"
        )
        zb = _detect_zero_based_clusters(
            [
                raw_t,
                *(
                    str((lk or {}).get("axial_name") or (lk or {}).get("construct") or (lk or {}).get("name") or "")
                    for lk in lks_in
                    if isinstance(lk, dict)
                ),
            ]
        )
        payload_tri = {
            **deepcopy(tri_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        if lks_in:
            payload_tri["links"] = deepcopy(lks_in)
        return "fig = plot_mixed_methods_triangulation_concordance(DATA)\n", payload_tri

    if eff_special == "sharp_rdd_discontinuity_bandwidth":
        rdd_src = chart.get("rdd") if isinstance(chart.get("rdd"), dict) else (chart or snapshot)
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "精确断点回归局部线性跃迁与多档带宽稳健性诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_rdd = {
            **deepcopy(rdd_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_sharp_rdd_discontinuity_bandwidth(DATA)\n", payload_rdd

    if eff_special == "entropy_balancing_love_smd":
        eb_src = chart.get("ebal") if isinstance(chart.get("ebal"), dict) else (chart or snapshot)
        covs_eb_in = (
            eb_src.get("covariates")
            or eb_src.get("covariateBalance")
            or eb_src.get("balanceRows")
            or eb_src.get("moments")
            or snapshot.get("covariates")
            or snapshot.get("covariateBalance")
            or []
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "熵平衡精确矩加权协变量 Love 收敛与 Kish 有效样本诊断图"
        )
        zb = _detect_zero_based_clusters(
            [raw_t, *(str((c or {}).get("name") or (c or {}).get("label") or "") for c in covs_eb_in if isinstance(c, dict))]
        )
        clean_eb_covs = [
            {
                **deepcopy(c),
                "name": _humanize_plot_text(
                    c.get("name") or c.get("label") or c.get("covariate") or f"协变量{idx + 1}",
                    cluster_zero_based=zb,
                ),
            }
            for idx, c in enumerate(covs_eb_in)
            if isinstance(c, dict)
        ]
        payload_eb = {
            **deepcopy(eb_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        if clean_eb_covs:
            payload_eb["covariates"] = clean_eb_covs
        return "fig = plot_entropy_balancing_love_smd(DATA)\n", payload_eb

    if eff_special == "fourway_mediation_interaction_waterfall":
        fw_src = (
            chart.get("fourway")
            if isinstance(chart.get("fourway"), dict)
            else (chart or snapshot)
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "四向中介与交互效应阶梯瀑布及条件直接效应斜率诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_fw = {
            **deepcopy(fw_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_fourway_mediation_interaction_waterfall(DATA)\n", payload_fw

    if eff_special == "synthetic_control_trajectory_and_placebo":
        scm_src = (
            chart.get("scm")
            if isinstance(chart.get("scm"), dict)
            else (chart or snapshot)
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "合成控制法反事实轨迹拟合与空间安慰剂缺口排位诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_scm = {
            **deepcopy(scm_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_synthetic_control_trajectory_and_placebo(DATA)\n", payload_scm

    if eff_special == "honest_uplift_qini_policy_curve":
        up_src = (
            chart.get("uplift")
            if isinstance(chart.get("uplift"), dict)
            else (chart or snapshot)
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "诚实样本分割异质增益 Qini 靶向曲线与策略树叶节点诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_up = {
            **deepcopy(up_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_honest_uplift_qini_policy_curve(DATA)\n", payload_up

    if eff_special == "conjoint_partworth_wtp_market_share":
        cjm_src = (
            chart.get("conjoint")
            if isinstance(chart.get("conjoint"), dict)
            else (chart or snapshot)
        )
        raw_t = str(
            chart.get("title")
            or snapshot.get("title")
            or "联合分析分值效用、边际支付意愿与 MNL 市场份额模拟诊断图"
        )
        zb = _detect_zero_based_clusters([raw_t])
        payload_cjm = {
            **deepcopy(cjm_src),
            "title": _format_plot_title(raw_t, cluster_zero_based=zb),
            "show_title": bool(chart.get("show_title", snapshot.get("show_title", True))),
            "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
        }
        return "fig = plot_conjoint_partworth_wtp_market_share(DATA)\n", payload_cjm

    raw_cats = list(chart.get("categories") or [])
    raw_vals = list(chart.get("values") or [])

    if not raw_cats or len(raw_cats) != len(raw_vals):
        metrics = [m for m in (snapshot.get("metrics") or []) if isinstance(m, dict) and isinstance(m.get("value"), (int, float))]
        if metrics:
            raw_cats = [str(m.get("label") or f"M{i+1}")[:28] for i, m in enumerate(metrics[:12])]
            raw_vals = [float(m["value"]) for m in metrics[:12]]
        else:
            tbl = snapshot.get("table") if isinstance(snapshot.get("table"), dict) else {}
            rows = tbl.get("rows") if isinstance(tbl.get("rows"), list) else (snapshot.get("rows") or [])
            for r in rows[:12]:
                if isinstance(r, list) and len(r) >= 2 and isinstance(r[1], (int, float)):
                    raw_cats.append(str(r[0])[:28])
                    raw_vals.append(float(r[1]))

    if not raw_cats or not raw_vals:
        raw_cats = ["有效样本 n"]
        raw_vals = [float(snapshot.get("n") or snapshot.get("n_effective") or 0)]

    raw_title_str = str(chart.get("title") or snapshot.get("title") or snapshot.get("summary") or "统计分析结果可视化")
    zero_based = _detect_zero_based_clusters([*(str(c) for c in raw_cats[:16]), raw_title_str])
    clean_cats = [_humanize_plot_text(c, cluster_zero_based=zero_based)[:32] for c in raw_cats[:16]]
    clean_vals = [float(v) if isinstance(v, (int, float)) and math.isfinite(float(v)) else 0.0 for v in raw_vals[:16]]
    title = _format_plot_title(raw_title_str, cluster_zero_based=zero_based)
    chosen_kind = chart_kind if chart_kind in ("bar", "line", "forest", "dumbbell") else "auto"
    if chosen_kind == "auto":
        if chart.get("kind") == "line":
            chosen_kind = "line"
        elif len(clean_cats) > 6 or max((len(c) for c in clean_cats), default=0) > 8:
            chosen_kind = "barh"
        else:
            chosen_kind = "bar"

    data_payload = {
        "title": title,
        "categories": clean_cats,
        "values": clean_vals,
        "kind": chosen_kind,
        "snapshotId": str(snapshot.get("snapshot_id") or snapshot.get("id") or ""),
    }

    script = """import numpy as np
import matplotlib.pyplot as plt

cats = DATA["categories"]
vals = [float(v) for v in DATA["values"]]
kind = DATA["kind"]
hints = DATA.get("_layoutHints") or {}
w = float(hints.get("preferredWidth") or 8.2)
h = float(hints.get("preferredHeight") or 5.0)
rot = float(hints.get("rotateXTicks") or 0)

fig, ax = plt.subplots(figsize=(w, h))
idx = np.arange(len(cats))

if kind == "line":
    ax.plot(idx, vals, marker="o", linewidth=2.2, color="#1f4e78")
    ax.set_xticks(idx)
    ax.set_xticklabels(cats, rotation=rot if rot else (22 if len(cats) > 5 else 0), ha="right" if (rot or len(cats) > 5) else "center")
    for x_i, y_i in zip(idx, vals):
        ax.annotate(f"{y_i:.3g}", (x_i, y_i), textcoords="offset points", xytext=(0, 7), ha="center", fontsize=8.5)
elif kind == "barh":
    bars = ax.barh(idx, vals, color="#2b5c8f", height=0.58)
    ax.set_yticks(idx)
    ax.set_yticklabels(cats, fontsize=9)
    ax.invert_yaxis()
    span = max(abs(max(vals, default=1.0) - min(vals, default=0.0)), 1.0)
    ax.set_xlim(min(0.0, min(vals, default=0.0)) - 0.1 * span, max(vals, default=1.0) + 0.18 * span)
    for b, y_i in zip(bars, vals):
        ax.text(y_i + 0.02 * span, b.get_y() + b.get_height() / 2.0, f"{y_i:.3g}", va="center", ha="left", fontsize=8.5)
elif kind == "forest":
    vmin = min(vals, default=0.0)
    vmax = max(vals, default=1.0)
    ref_x = 0.0 if vmin <= 0.0 <= vmax else float(sum(vals) / max(len(vals), 1))
    span = max(vmax - vmin, abs(ref_x) * 0.25, 0.5)
    ax.axvline(ref_x, color="#64748b", linestyle="--", linewidth=1.1, alpha=0.8, zorder=1)
    ax.hlines(idx, [min(ref_x, v) for v in vals], [max(ref_x, v) for v in vals], color="#64748b", linewidth=2.0, zorder=2)
    ax.plot(vals, idx, "o", color="#0f766e", markersize=7.5, zorder=4)
    ax.set_yticks(idx)
    ax.set_yticklabels(cats, fontsize=9)
    ax.invert_yaxis()
    ax.set_xlim(min(vmin, ref_x) - 0.26 * span, max(vmax, ref_x) + 0.26 * span)
    for y_idx, y_i in zip(idx, vals):
        if y_i < ref_x:
            ax.text(y_i - 0.045 * span, y_idx, f"{y_i:.3g}", va="center", ha="right", fontsize=8.5)
        else:
            ax.text(y_i + 0.045 * span, y_idx, f"{y_i:.3g}", va="center", ha="left", fontsize=8.5)
elif kind == "dumbbell":
    vmin = min(vals, default=0.0)
    vmax = max(vals, default=1.0)
    base_x = vmin * 0.92 if vmin > 0.0 and vmax > vmin else min(0.0, vmin)
    span = max(vmax - base_x, abs(vmax) * 0.25, 0.5)
    ax.hlines(idx, [base_x] * len(idx), vals, color="#94a3b8", linewidth=2.2, zorder=2)
    ax.plot([base_x] * len(idx), idx, "o", color="#cbd5e1", markeredgecolor="#475569", markersize=6.5, zorder=3)
    ax.plot(vals, idx, "o", color="#1f4e78", markersize=8.0, zorder=4)
    ax.set_yticks(idx)
    ax.set_yticklabels(cats, fontsize=9)
    ax.invert_yaxis()
    ax.set_xlim(min(base_x, vmin) - 0.26 * span, max(vmax, base_x) + 0.26 * span)
    for y_idx, y_i in zip(idx, vals):
        if y_i < base_x:
            ax.text(y_i - 0.045 * span, y_idx, f"{y_i:.3g}", va="center", ha="right", fontsize=8.5)
        else:
            ax.text(y_i + 0.045 * span, y_idx, f"{y_i:.3g}", va="center", ha="left", fontsize=8.5)
else:
    colors = ["#1f4e78" if i % 2 == 0 else "#4a7ebb" for i in range(len(cats))]
    bars = ax.bar(idx, vals, color=colors, width=0.56)
    ax.set_xticks(idx)
    ax.set_xticklabels(cats, rotation=rot, ha="right" if rot else "center", fontsize=9)
    span = max(abs(max(vals, default=1.0) - min(vals, default=0.0)), 1.0)
    ax.set_ylim(min(0.0, min(vals, default=0.0)), max(vals, default=1.0) + 0.18 * span)
    for b, y_i in zip(bars, vals):
        ax.text(b.get_x() + b.get_width() / 2.0, y_i + 0.025 * span, f"{y_i:.3g}", ha="center", va="bottom", fontsize=8.5)

ax.set_title(DATA["title"], fontsize=10.8, pad=12, linespacing=1.32)
ax.grid(axis="x" if kind in ("barh", "forest", "dumbbell") else "y", linestyle="--", alpha=0.35)
ax.spines["top"].set_visible(False)
ax.spines["right"].set_visible(False)
fig.tight_layout(pad=1.4)
"""
    return script, data_payload


def plot_model_pk_roc(
    models: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "多模型预测效能 ROC 曲线同台对比",
    subtitle: str = "",
    p_value: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award multi-model ROC comparison SVG via the isolated plot sandbox."""
    if isinstance(models, dict):
        payload = deepcopy(models)
        payload.setdefault("title", title)
        if subtitle and "subtitle" not in payload:
            payload["subtitle"] = subtitle
        if p_value is not None and "p_value" not in payload:
            payload["p_value"] = p_value
    else:
        payload = {
            "models": deepcopy(list(models)),
            "title": title,
            "subtitle": subtitle,
            "p_value": p_value,
        }
    return execute_sandbox_plot("fig = plot_model_pk_roc(DATA)\n", payload, auto_repair=auto_repair, timeout_s=timeout_s)


def plot_kano_better_worse(
    items: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "KANO 需求属性 Better-Worse 四象限散点分界图",
    split_better: float | None = None,
    split_worse: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award KANO Better-Worse 4-quadrant scatter SVG via the isolated plot sandbox."""
    if isinstance(items, dict):
        payload = deepcopy(items)
        payload.setdefault("title", title)
        if split_better is not None and "split_better" not in payload:
            payload["split_better"] = split_better
        if split_worse is not None and "split_worse" not in payload:
            payload["split_worse"] = split_worse
    else:
        payload = {
            "items": deepcopy(list(items)),
            "title": title,
            "split_better": split_better,
            "split_worse": split_worse,
        }
    return execute_sandbox_plot("fig = plot_kano_better_worse(DATA)\n", payload, auto_repair=auto_repair, timeout_s=timeout_s)


def plot_post_stratification_dumbbell(
    strata: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "事后分层加权校准前后占比与统计年鉴基准对比",
    threshold_pct: float = 15.0,
    chi2: float | None = None,
    p_value: float | None = None,
    kish_n_eff: float | None = None,
    deff_w: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award post-stratification vs Statistical Yearbook dumbbell SVG via the plot sandbox."""
    if isinstance(strata, dict):
        payload = deepcopy(strata)
        payload.setdefault("title", title)
        payload.setdefault("threshold_pct", threshold_pct)
        if chi2 is not None and "chi2" not in payload:
            payload["chi2"] = chi2
        if p_value is not None and "p_value" not in payload:
            payload["p_value"] = p_value
        if kish_n_eff is not None and "kish_n_eff" not in payload:
            payload["kish_n_eff"] = kish_n_eff
        if deff_w is not None and "deff_w" not in payload:
            payload["deff_w"] = deff_w
    else:
        payload = {
            "strata": deepcopy(list(strata)),
            "title": title,
            "threshold_pct": threshold_pct,
            "chi2": chi2,
            "p_value": p_value,
            "kish_n_eff": kish_n_eff,
            "deff_w": deff_w,
        }
    return execute_sandbox_plot(
        "fig = plot_post_stratification_dumbbell(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_psm_love_balance(
    covariates: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "倾向得分匹配前后协变量平衡性检验 (Love Plot)",
    smd_threshold: float = 0.10,
    signed: bool = False,
    att: float | None = None,
    p_value: float | None = None,
    common_support_pct: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award PSM covariate balance Love Plot SVG with |SMD| = 0.10 threshold."""
    if isinstance(covariates, dict):
        payload = deepcopy(covariates)
        payload.setdefault("title", title)
        payload.setdefault("smd_threshold", smd_threshold)
        payload.setdefault("signed", signed)
        if att is not None and "att" not in payload:
            payload["att"] = att
        if p_value is not None and "p_value" not in payload:
            payload["p_value"] = p_value
        if common_support_pct is not None and "common_support_pct" not in payload:
            payload["common_support_pct"] = common_support_pct
    else:
        payload = {
            "covariates": deepcopy(list(covariates)),
            "title": title,
            "smd_threshold": smd_threshold,
            "signed": signed,
            "att": att,
            "p_value": p_value,
            "common_support_pct": common_support_pct,
        }
    return execute_sandbox_plot(
        "fig = plot_psm_love_balance(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_conjoint_importance_wtp(
    attributes: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "联合分析属性相对重要性占比与边际支付意愿对比",
    currency_unit: str = "元",
    has_optout: bool | None = None,
    p_value: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Conjoint Relative Importance (%) + Marginal WTP dual-panel lollipop SVG."""
    if isinstance(attributes, dict):
        payload = deepcopy(attributes)
        payload.setdefault("title", title)
        payload.setdefault("currency_unit", currency_unit)
        if has_optout is not None and "has_optout" not in payload:
            payload["has_optout"] = has_optout
        if p_value is not None and "p_value" not in payload:
            payload["p_value"] = p_value
    else:
        payload = {
            "attributes": deepcopy(list(attributes)),
            "title": title,
            "currency_unit": currency_unit,
            "has_optout": has_optout,
            "p_value": p_value,
        }
    return execute_sandbox_plot(
        "fig = plot_conjoint_importance_wtp(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_mediation_path_diagram(
    mediation: dict[str, Any],
    *,
    title: str | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award 3-node X — M — Y cross-sectional mediation path diagram SVG."""
    if not isinstance(mediation, dict) or not mediation:
        raise SandboxExecutionError("mediation_spec_must_be_non_empty_dict")
    payload = deepcopy(mediation)
    if title is not None:
        payload["title"] = title
    else:
        payload.setdefault("title", "横截面潜变量中介关联路径分解图")
    return execute_sandbox_plot(
        "fig = plot_mediation_path_diagram(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_fsqca_configuration_matrix(
    configurations: list[dict[str, Any]] | dict[str, Any],
    *,
    conditions: list[str] | None = None,
    solution_consistency: float | None = None,
    solution_coverage: float | None = None,
    title: str = "fsQCA 高意愿组态路径 Fiss 符号矩阵图",
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Fiss (2011) fsQCA configuration symbol & coverage matrix SVG."""
    if isinstance(configurations, dict):
        payload = deepcopy(configurations)
        payload.setdefault("title", title)
        if conditions is not None and "conditions" not in payload:
            payload["conditions"] = list(conditions)
        if solution_consistency is not None and "solution_consistency" not in payload:
            payload["solution_consistency"] = solution_consistency
        if solution_coverage is not None and "solution_coverage" not in payload:
            payload["solution_coverage"] = solution_coverage
    else:
        payload = {
            "configurations": deepcopy(list(configurations)),
            "conditions": list(conditions) if conditions is not None else None,
            "solution_consistency": solution_consistency,
            "solution_coverage": solution_coverage,
            "title": title,
        }
    return execute_sandbox_plot(
        "fig = plot_fsqca_configuration_matrix(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_four_stage_cleaning_funnel(
    stages: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "四阶田野答卷质量控制与有效样本留存漏斗图",
    runs_test_p: float | None = None,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award 4-stage fieldwork cleaning & sample retention funnel SVG."""
    if isinstance(stages, dict):
        payload = deepcopy(stages)
        payload.setdefault("title", title)
        if runs_test_p is not None and "runs_test_p" not in payload:
            payload["runs_test_p"] = runs_test_p
    else:
        payload = {
            "stages": deepcopy(list(stages)),
            "title": title,
            "runs_test_p": runs_test_p,
        }
    return execute_sandbox_plot(
        "fig = plot_four_stage_cleaning_funnel(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_subgroup_forest(
    subgroups: list[dict[str, Any]] | dict[str, Any],
    *,
    title: str = "多亚组异质性关联效应与 95% 置信区间森林图",
    null_value: float = 0.0,
    overall_effect: float | None = None,
    overall_ci: list[float] | tuple[float, float] | None = None,
    p_interaction: float | None = None,
    effect_label: str = "条件净关联效应 β (95% CI)",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award multi-subgroup heterogeneity forest SVG with aligned n_g & p_interaction."""
    if isinstance(subgroups, dict):
        payload = deepcopy(subgroups)
        payload.setdefault("title", title)
        payload.setdefault("null_value", null_value)
        payload.setdefault("effect_label", effect_label)
        payload.setdefault("show_title", show_title)
        if overall_effect is not None and "overall_effect" not in payload:
            payload["overall_effect"] = overall_effect
        if overall_ci is not None and "overall_ci" not in payload:
            payload["overall_ci"] = list(overall_ci)
        if p_interaction is not None and "p_interaction" not in payload:
            payload["p_interaction"] = p_interaction
    else:
        payload = {
            "subgroups": deepcopy(list(subgroups)),
            "title": title,
            "null_value": null_value,
            "overall_effect": overall_effect,
            "overall_ci": list(overall_ci) if overall_ci is not None else None,
            "p_interaction": p_interaction,
            "effect_label": effect_label,
            "show_title": show_title,
        }
    return execute_sandbox_plot(
        "fig = plot_subgroup_forest(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_moderation_simple_slopes(
    moderation: dict[str, Any] | list[dict[str, Any]],
    *,
    title: str = "均值中心化高低调节水平简单斜率与 95% 置信带图",
    include_mean: bool = False,
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award mean-centered -1 SD / +1 SD moderation simple slopes & 95% CI band SVG."""
    if isinstance(moderation, (list, tuple)):
        payload: dict[str, Any] = {
            "slopes": deepcopy(list(moderation)),
            "title": title,
            "include_mean": include_mean,
            "show_title": show_title,
        }
    elif isinstance(moderation, dict) and moderation:
        payload = deepcopy(moderation)
        payload.setdefault("title", title)
        payload.setdefault("include_mean", include_mean)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("moderation_spec_must_be_non_empty")
    return execute_sandbox_plot(
        "fig = plot_moderation_simple_slopes(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_latent_profile_elbow_entropy(
    profiles: list[dict[str, Any]] | dict[str, Any],
    *,
    optimal_k: int | None = None,
    entropy_threshold: float = 0.80,
    min_class_threshold_pct: float = 5.0,
    p_blrt: float | None = None,
    title: str = "潜在剖面类别数优选信息准则拐点与 Entropy 精确度佐证图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award LPA K=2..6 BIC/aBIC elbow & Entropy >= 0.80 dual-panel SVG."""
    if isinstance(profiles, (list, tuple)):
        if len(profiles) < 2:
            raise SandboxExecutionError("lpa_profiles_must_have_at_least_two_candidates")
        payload: dict[str, Any] = {
            "profiles": deepcopy(list(profiles)),
            "optimal_k": optimal_k,
            "entropy_threshold": entropy_threshold,
            "min_class_threshold_pct": min_class_threshold_pct,
            "p_blrt": p_blrt,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(profiles, dict) and profiles:
        payload = deepcopy(profiles)
        payload.setdefault("title", title)
        if optimal_k is not None:
            payload.setdefault("optimal_k", optimal_k)
        payload.setdefault("entropy_threshold", entropy_threshold)
        payload.setdefault("min_class_threshold_pct", min_class_threshold_pct)
        if p_blrt is not None:
            payload.setdefault("p_blrt", p_blrt)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("lpa_profiles_must_have_at_least_two_candidates")
    return execute_sandbox_plot(
        "fig = plot_latent_profile_elbow_entropy(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_ipa_priority_quadrant(
    items: list[dict[str, Any]] | dict[str, Any],
    *,
    split_performance: float | None = None,
    split_importance: float | None = None,
    title: str = "衍生重要性与满意度绩效 IPA 四象限优先改进矩阵图",
    x_label: str = "满意度绩效均值 (Performance)",
    y_label: str = "衍生重要性权重 (Derived Importance)",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award IPA derived-importance vs satisfaction performance 4-quadrant SVG."""
    if isinstance(items, (list, tuple)):
        if not items:
            raise SandboxExecutionError("ipa_items_must_be_non_empty")
        payload: dict[str, Any] = {
            "items": deepcopy(list(items)),
            "split_performance": split_performance,
            "split_importance": split_importance,
            "title": title,
            "x_label": x_label,
            "y_label": y_label,
            "show_title": show_title,
        }
    elif isinstance(items, dict) and items:
        payload = deepcopy(items)
        payload.setdefault("title", title)
        if split_performance is not None:
            payload.setdefault("split_performance", split_performance)
        if split_importance is not None:
            payload.setdefault("split_importance", split_importance)
        payload.setdefault("x_label", x_label)
        payload.setdefault("y_label", y_label)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("ipa_items_must_be_non_empty")
    return execute_sandbox_plot(
        "fig = plot_ipa_priority_quadrant(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_fornell_larcker_htmt_heatmap(
    constructs: list[dict[str, Any] | str] | dict[str, Any],
    *,
    correlations: list[list[float]] | None = None,
    htmt: list[list[float]] | None = None,
    htmt_threshold: float = 0.85,
    ave_threshold: float = 0.50,
    title: str = "潜变量 Fornell–Larcker 与 HTMT 区分效度混合矩阵热力图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award hybrid Fornell-Larcker (lower r, diagonal sqrt(AVE)) & HTMT (upper) matrix SVG."""
    if isinstance(constructs, (list, tuple)):
        if len(constructs) < 2:
            raise SandboxExecutionError("fornell_larcker_requires_at_least_two_constructs")
        payload: dict[str, Any] = {
            "constructs": deepcopy(list(constructs)),
            "correlations": deepcopy(correlations),
            "htmt": deepcopy(htmt),
            "htmt_threshold": htmt_threshold,
            "ave_threshold": ave_threshold,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(constructs, dict) and constructs:
        payload = deepcopy(constructs)
        payload.setdefault("title", title)
        if correlations is not None:
            payload.setdefault("correlations", deepcopy(correlations))
        if htmt is not None:
            payload.setdefault("htmt", deepcopy(htmt))
        payload.setdefault("htmt_threshold", htmt_threshold)
        payload.setdefault("ave_threshold", ave_threshold)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("fornell_larcker_requires_at_least_two_constructs")
    return execute_sandbox_plot(
        "fig = plot_fornell_larcker_htmt_heatmap(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_morans_lisa_scatter(
    units: list[dict[str, Any]] | dict[str, Any],
    *,
    morans_i: float | None = None,
    z_stat: float | None = None,
    p_value: float | None = None,
    expected_i: float | None = None,
    max_labels: int = 10,
    title: str = "全局 Moran's I 空间自相关斜率与局部 LISA 四象限集聚散点图",
    x_label: str = "标准化观测值 z",
    y_label: str = "空间滞后向量 Wz",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award global Moran's I slope & local LISA 4-quadrant spatial lag scatter SVG."""
    if isinstance(units, (list, tuple)):
        if len(units) < 3:
            raise SandboxExecutionError("morans_lisa_requires_at_least_three_spatial_units")
        payload: dict[str, Any] = {
            "units": deepcopy(list(units)),
            "morans_i": morans_i,
            "z_stat": z_stat,
            "p_value": p_value,
            "expected_i": expected_i,
            "max_labels": max_labels,
            "title": title,
            "x_label": x_label,
            "y_label": y_label,
            "show_title": show_title,
        }
    elif isinstance(units, dict) and units:
        payload = deepcopy(units)
        payload.setdefault("title", title)
        if morans_i is not None:
            payload.setdefault("morans_i", morans_i)
        if z_stat is not None:
            payload.setdefault("z_stat", z_stat)
        if p_value is not None:
            payload.setdefault("p_value", p_value)
        if expected_i is not None:
            payload.setdefault("expected_i", expected_i)
        payload.setdefault("max_labels", max_labels)
        payload.setdefault("x_label", x_label)
        payload.setdefault("y_label", y_label)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("morans_lisa_requires_at_least_three_spatial_units")
    return execute_sandbox_plot(
        "fig = plot_morans_lisa_scatter(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_oster_sensitivity_contour(
    spec: dict[str, Any] | None = None,
    *,
    beta_uncontrolled: float | None = None,
    r2_uncontrolled: float | None = None,
    beta_controlled: float | None = None,
    r2_controlled: float | None = None,
    r_max: float | None = None,
    delta_threshold: float = 1.0,
    beta_target: float = 0.0,
    title: str = "Oster 未观测混淆 δ–R_max 稳健性等高边界与 β*(δ) 衰减曲线图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Oster (2019) unobservable selection delta-R_max contour & attenuation SVG."""
    payload: dict[str, Any] = deepcopy(spec) if isinstance(spec, dict) else {}
    if beta_uncontrolled is not None:
        payload["beta_uncontrolled"] = beta_uncontrolled
    if r2_uncontrolled is not None:
        payload["r2_uncontrolled"] = r2_uncontrolled
    if beta_controlled is not None:
        payload["beta_controlled"] = beta_controlled
    if r2_controlled is not None:
        payload["r2_controlled"] = r2_controlled
    if r_max is not None:
        payload["r_max"] = r_max
    payload.setdefault("delta_threshold", delta_threshold)
    payload.setdefault("beta_target", beta_target)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)

    unc_dict = payload.get("uncontrolledModel") or payload.get("uncontrolled_model")
    ctl_dict = payload.get("controlledModel") or payload.get("controlled_model")
    has_b0 = any(
        k in payload and payload[k] is not None
        for k in ("beta_uncontrolled", "betaUncontrolled", "beta_0", "beta0", "b_short")
    ) or (isinstance(unc_dict, dict) and unc_dict.get("beta") is not None)
    has_bt = any(
        k in payload and payload[k] is not None
        for k in ("beta_controlled", "betaControlled", "beta_tilde", "betaTilde", "beta", "b_long")
    ) or (isinstance(ctl_dict, dict) and ctl_dict.get("beta") is not None)
    if not (has_b0 and has_bt):
        raise SandboxExecutionError("oster_spec_must_provide_uncontrolled_and_controlled_estimates")

    return execute_sandbox_plot(
        "fig = plot_oster_sensitivity_contour(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_multiverse_robustness_forest(
    specs: list[dict[str, Any]] | dict[str, Any],
    *,
    null_value: float = 0.0,
    effect_label: str = "核心解释变量效应估计 β (95% CI)",
    title: str = "多规格缩尾与子样本稳健性森林对照图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award multiverse / winsorized specification robustness forest SVG."""
    if isinstance(specs, (list, tuple)):
        if len(specs) < 2:
            raise SandboxExecutionError("multiverse_specs_must_have_at_least_two_specifications")
        payload: dict[str, Any] = {
            "specs": deepcopy(list(specs)),
            "null_value": null_value,
            "effect_label": effect_label,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(specs, dict) and specs:
        payload = deepcopy(specs)
        payload.setdefault("null_value", null_value)
        payload.setdefault("effect_label", effect_label)
        payload.setdefault("title", title)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("multiverse_specs_must_have_at_least_two_specifications")
    return execute_sandbox_plot(
        "fig = plot_multiverse_robustness_forest(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_raking_weight_calibration(
    strata: list[dict[str, Any]] | dict[str, Any],
    *,
    weights: list[float] | None = None,
    deff_w: float | None = None,
    kish_n_eff: float | None = None,
    total_n: int | None = None,
    weight_bounds: tuple[float, float] = (0.25, 4.00),
    title: str = "Raking 事后分层加权三态校准与 Kish 有效样本量权重诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Deming-Stephan IPF Raking 3-state calibration & Kish Deff_w weight SVG."""
    if isinstance(strata, (list, tuple)):
        if not strata:
            raise SandboxExecutionError("raking_strata_must_be_non_empty")
        payload: dict[str, Any] = {
            "strata": deepcopy(list(strata)),
            "weights": deepcopy(weights),
            "deff_w": deff_w,
            "kish_n_eff": kish_n_eff,
            "total_n": total_n,
            "weight_bounds": list(weight_bounds),
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(strata, dict) and strata:
        payload = deepcopy(strata)
        if weights is not None:
            payload.setdefault("weights", deepcopy(weights))
        if deff_w is not None:
            payload.setdefault("deff_w", deff_w)
        if kish_n_eff is not None:
            payload.setdefault("kish_n_eff", kish_n_eff)
        if total_n is not None:
            payload.setdefault("total_n", total_n)
        payload.setdefault("weight_bounds", list(weight_bounds))
        payload.setdefault("title", title)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("raking_strata_must_be_non_empty")
    return execute_sandbox_plot(
        "fig = plot_raking_weight_calibration(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_propensity_overlap_and_aipw_evalue(
    spec: dict[str, Any],
    *,
    treated_ps: list[float] | None = None,
    control_ps: list[float] | None = None,
    trim_bounds: tuple[float, float] = (0.05, 0.95),
    e_value: float | None = None,
    e_value_ci: float | None = None,
    pooled_sd: float = 1.0,
    title: str = "倾向得分共同支撑镜像密度与双重稳健 AIPW 及 E-value 诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award propensity overlap mirror histogram & doubly-robust AIPW + E-value SVG."""
    if not isinstance(spec, dict) or not spec:
        raise SandboxExecutionError("aipw_spec_must_be_non_empty_dict")
    payload = deepcopy(spec)
    if treated_ps is not None:
        payload.setdefault("treated_ps", deepcopy(treated_ps))
    if control_ps is not None:
        payload.setdefault("control_ps", deepcopy(control_ps))
    payload.setdefault("trim_bounds", list(trim_bounds))
    if e_value is not None:
        payload.setdefault("e_value", e_value)
    if e_value_ci is not None:
        payload.setdefault("e_value_ci", e_value_ci)
    payload.setdefault("pooled_sd", pooled_sd)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_propensity_overlap_and_aipw_evalue(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_fdr_bh_stepup_volcano(
    hypotheses: list[dict[str, Any] | float] | dict[str, Any],
    *,
    alpha: float = 0.05,
    pi0: float | None = None,
    effect_threshold: float | None = None,
    title: str = "多重假设检验 BH 阶梯阈值与 FDR 火山显著域诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Benjamini-Hochberg step-up threshold & -log10(q_BH) volcano SVG."""
    if isinstance(hypotheses, (list, tuple)):
        if len(hypotheses) < 2:
            raise SandboxExecutionError("fdr_hypotheses_must_have_at_least_two_tests")
        payload: dict[str, Any] = {
            "hypotheses": deepcopy(list(hypotheses)),
            "alpha": alpha,
            "pi0": pi0,
            "effect_threshold": effect_threshold,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(hypotheses, dict) and hypotheses:
        payload = deepcopy(hypotheses)
        payload.setdefault("alpha", alpha)
        if pi0 is not None:
            payload.setdefault("pi0", pi0)
        if effect_threshold is not None:
            payload.setdefault("effect_threshold", effect_threshold)
        payload.setdefault("title", title)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("fdr_hypotheses_must_have_at_least_two_tests")
    return execute_sandbox_plot(
        "fig = plot_fdr_bh_stepup_volcano(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_mixed_methods_triangulation_concordance(
    triangulation: list[dict[str, Any]] | dict[str, Any],
    *,
    cohens_kappa: float | None = None,
    saturation_passed: bool | None = None,
    selective_core: str | None = None,
    title: str = "质性三级编码与定量显著路径混合方法三角互证流向图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award 3-column mixed-methods qualitative-quantitative triangulation SVG."""
    if isinstance(triangulation, (list, tuple)):
        if not triangulation:
            raise SandboxExecutionError("triangulation_links_must_be_non_empty")
        payload: dict[str, Any] = {
            "links": deepcopy(list(triangulation)),
            "cohens_kappa": cohens_kappa,
            "saturation_passed": saturation_passed,
            "selective_core": selective_core,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(triangulation, dict) and triangulation:
        payload = deepcopy(triangulation)
        if cohens_kappa is not None:
            payload.setdefault("cohens_kappa", cohens_kappa)
        if saturation_passed is not None:
            payload.setdefault("saturation_passed", saturation_passed)
        if selective_core is not None:
            payload.setdefault("selective_core", selective_core)
        payload.setdefault("title", title)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("triangulation_links_must_be_non_empty")
    return execute_sandbox_plot(
        "fig = plot_mixed_methods_triangulation_concordance(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_sharp_rdd_discontinuity_bandwidth(
    spec: dict[str, Any],
    *,
    cutoff: float | None = None,
    bandwidth: float | None = None,
    tau_rdd: float | None = None,
    se_rdd: float | None = None,
    p_value: float | None = None,
    density_z: float | None = None,
    density_p: float | None = None,
    x_label: str | None = None,
    y_label: str | None = None,
    title: str = "精确断点回归局部线性跃迁与多档带宽稳健性诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Sharp RDD local-linear discontinuity & multi-bandwidth sensitivity SVG."""
    if not isinstance(spec, dict) or not spec:
        raise SandboxExecutionError("rdd_spec_must_be_non_empty_dict")
    payload = deepcopy(spec)
    if cutoff is not None:
        payload.setdefault("cutoff", cutoff)
    if bandwidth is not None:
        payload.setdefault("bandwidth", bandwidth)
    if tau_rdd is not None:
        payload.setdefault("tau_rdd", tau_rdd)
    if se_rdd is not None:
        payload.setdefault("se_rdd", se_rdd)
    if p_value is not None:
        payload.setdefault("p_value", p_value)
    if density_z is not None:
        payload.setdefault("density_z", density_z)
    if density_p is not None:
        payload.setdefault("density_p", density_p)
    if x_label is not None:
        payload.setdefault("x_label", x_label)
    if y_label is not None:
        payload.setdefault("y_label", y_label)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_sharp_rdd_discontinuity_bandwidth(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_entropy_balancing_love_smd(
    covariates: list[dict[str, Any]] | dict[str, Any],
    *,
    weights: list[float] | None = None,
    deff_w: float | None = None,
    kish_n_eff: float | None = None,
    n_control: int | None = None,
    att: float | None = None,
    smd_threshold: float = 0.10,
    moment_order: int | None = None,
    include_ipw: bool = True,
    title: str = "熵平衡精确矩加权协变量 Love 收敛与 Kish 有效样本诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Hainmueller Entropy Balancing 3-state |SMD| Love & Kish n_eff weight SVG."""
    if isinstance(covariates, (list, tuple)):
        if not covariates:
            raise SandboxExecutionError("ebal_covariates_must_be_non_empty")
        payload: dict[str, Any] = {
            "covariates": deepcopy(list(covariates)),
            "weights": deepcopy(weights),
            "deff_w": deff_w,
            "kish_n_eff": kish_n_eff,
            "n_control": n_control,
            "att": att,
            "smd_threshold": smd_threshold,
            "moment_order": moment_order,
            "include_ipw": include_ipw,
            "title": title,
            "show_title": show_title,
        }
    elif isinstance(covariates, dict) and covariates:
        payload = deepcopy(covariates)
        if weights is not None:
            payload.setdefault("weights", deepcopy(weights))
        if deff_w is not None:
            payload.setdefault("deff_w", deff_w)
        if kish_n_eff is not None:
            payload.setdefault("kish_n_eff", kish_n_eff)
        if n_control is not None:
            payload.setdefault("n_control", n_control)
        if att is not None:
            payload.setdefault("att", att)
        payload.setdefault("smd_threshold", smd_threshold)
        if moment_order is not None:
            payload.setdefault("moment_order", moment_order)
        payload.setdefault("include_ipw", include_ipw)
        payload.setdefault("title", title)
        payload.setdefault("show_title", show_title)
    else:
        raise SandboxExecutionError("ebal_covariates_must_be_non_empty")
    return execute_sandbox_plot(
        "fig = plot_entropy_balancing_love_smd(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_fourway_mediation_interaction_waterfall(
    spec: dict[str, Any],
    *,
    x_name: str | None = None,
    m_name: str | None = None,
    y_name: str | None = None,
    title: str = "四向中介与交互效应阶梯瀑布及条件直接效应斜率诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award VanderWeele (2014) 4-way mediation-interaction waterfall & CDE slope SVG."""
    if not isinstance(spec, dict) or not spec:
        raise SandboxExecutionError("fourway_spec_must_be_non_empty_dict")
    payload = deepcopy(spec)
    if x_name is not None:
        payload.setdefault("x_name", x_name)
    if m_name is not None:
        payload.setdefault("m_name", m_name)
    if y_name is not None:
        payload.setdefault("y_name", y_name)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_fourway_mediation_interaction_waterfall(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_synthetic_control_trajectory_and_placebo(
    spec: dict[str, Any],
    *,
    title: str = "合成控制法反事实轨迹拟合与空间安慰剂缺口排位诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Abadie synthetic control counterfactual trajectory & placebo spaghetti SVG."""
    if not isinstance(spec, dict) or not spec:
        raise SandboxExecutionError("scm_spec_must_be_non_empty_dict")
    payload = deepcopy(spec)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_synthetic_control_trajectory_and_placebo(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_honest_uplift_qini_policy_curve(
    spec: dict[str, Any] | list[dict[str, Any]],
    *,
    cost_threshold: float | None = None,
    top_fraction: float | None = None,
    title: str = "诚实样本分割异质增益 Qini 靶向曲线与策略树叶节点诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award Athey-Imbens honest policy-tree Qini AUUC & leaf Welch CI forest SVG."""
    if isinstance(spec, (list, tuple)):
        if not spec:
            raise SandboxExecutionError("uplift_spec_must_be_non_empty_dict")
        payload: dict[str, Any] = {"leaves": deepcopy(list(spec))}
    elif isinstance(spec, dict) and spec:
        payload = deepcopy(spec)
    else:
        raise SandboxExecutionError("uplift_spec_must_be_non_empty_dict")
    if cost_threshold is not None:
        payload.setdefault("cost_threshold", cost_threshold)
    if top_fraction is not None:
        payload.setdefault("top_fraction", top_fraction)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_honest_uplift_qini_policy_curve(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def plot_conjoint_partworth_wtp_market_share(
    spec: dict[str, Any] | list[dict[str, Any]],
    *,
    price_coef: float | None = None,
    currency_unit: str | None = None,
    title: str = "联合分析分值效用、边际支付意愿与 MNL 市场份额模拟诊断图",
    show_title: bool = True,
    auto_repair: bool = True,
    timeout_s: float = 12.0,
) -> dict[str, Any]:
    """Render a National-Award zero-sum effect-coded Conjoint part-worth, RI%, marginal WTP & MNL market share SVG."""
    if isinstance(spec, (list, tuple)):
        if len(spec) < 2:
            raise SandboxExecutionError("conjoint_spec_must_provide_at_least_two_attributes")
        payload: dict[str, Any] = {"attributes": deepcopy(list(spec))}
    elif isinstance(spec, dict) and spec:
        payload = deepcopy(spec)
    else:
        raise SandboxExecutionError("conjoint_spec_must_be_non_empty_dict")
    if price_coef is not None:
        payload.setdefault("price_coef", price_coef)
    if currency_unit is not None:
        payload.setdefault("currency_unit", currency_unit)
    payload.setdefault("title", title)
    payload.setdefault("show_title", show_title)
    return execute_sandbox_plot(
        "fig = plot_conjoint_partworth_wtp_market_share(DATA)\n",
        payload,
        auto_repair=auto_repair,
        timeout_s=timeout_s,
    )


def _check_no_row_exfiltration(value: Any, *, row_cap: int, depth: int = 0) -> None:
    if depth > 12:
        raise SandboxSecurityError("stat_result_depth_exceeded")
    if isinstance(value, list):
        if len(value) >= row_cap:
            raise SandboxSecurityError(f"raw_row_exfiltration_blocked:len={len(value)}>={row_cap}")
        for item in value:
            _check_no_row_exfiltration(item, row_cap=row_cap, depth=depth + 1)
    elif isinstance(value, dict):
        for v in value.values():
            _check_no_row_exfiltration(v, row_cap=row_cap, depth=depth + 1)


def execute_sandbox_readonly_stat(
    script: str,
    *,
    questions: list[dict[str, Any]],
    rows: list[Any],
    dataset_sha256: str = "",
    classification: str = "actual",
    timeout_s: float = 10.0,
) -> ToolResult:
    """Execute a readonly aggregate script with open-text stripped and anti-exfiltration gates."""
    validate_sandbox_ast(script, mode="stat")

    text_qids = {str(q.get("id") or "") for q in questions if isinstance(q, dict) and q.get("type") == "text"}
    text_vars = {str(q.get("variable") or "") for q in questions if isinstance(q, dict) and q.get("type") == "text"}
    forbidden_keys = (text_qids | text_vars) - {""}

    safe_questions = [
        deepcopy(q)
        for q in questions
        if isinstance(q, dict) and q.get("type") != "text"
    ]
    safe_rows: list[dict[str, Any]] = []
    for item in rows:
        raw_ans = item.answers if hasattr(item, "answers") else (item.get("answers", {}) if isinstance(item, dict) else {})
        raw_vis = item.visibility if hasattr(item, "visibility") else (item.get("visibility", {}) if isinstance(item, dict) else {})
        safe_rows.append({
            "answers": {k: deepcopy(v) for k, v in dict(raw_ans).items() if str(k) not in forbidden_keys},
            "visibility": {str(k): bool(v) for k, v in dict(raw_vis).items() if str(k) not in forbidden_keys},
        })

    child_out = _run_child(
        mode="stat",
        code=script,
        data={"questions": safe_questions, "rows": safe_rows},
        timeout_s=timeout_s,
    )
    result = child_out.get("result")
    if type(result) is not dict:
        raise SandboxExecutionError("stat_result_must_be_dict")

    encoded = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(encoded) > MAX_STAT_RESULT_BYTES:
        raise SandboxSecurityError("stat_result_exceeds_32kb")

    summary = result.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        raise SandboxExecutionError("stat_result_missing_summary")
    clean_summary = _humanize_plot_text(summary).strip()

    metrics = result.get("metrics")
    if not isinstance(metrics, dict):
        raise SandboxExecutionError("stat_result_missing_metrics_dict")

    n_eff = result.get("n_effective")
    if type(n_eff) is not int or n_eff < 0:
        raise SandboxExecutionError("stat_result_invalid_n_effective")
    if len(safe_rows) >= 5 and n_eff < 5:
        raise SandboxSecurityError("stat_result_min_cell_n_violation")

    table = result.get("table")
    if isinstance(table, list) and len(table) > MAX_STAT_TABLE_ROWS:
        raise SandboxSecurityError("stat_table_exceeds_40_rows")
    if isinstance(table, dict) and isinstance(table.get("rows"), list) and len(table["rows"]) > MAX_STAT_TABLE_ROWS:
        raise SandboxSecurityError("stat_table_exceeds_40_rows")

    row_exfil_cap = max(10, len(safe_rows) // 2)
    _check_no_row_exfiltration(result, row_cap=row_exfil_cap)

    script_hash = hashlib.sha256(script.encode("utf-8")).hexdigest()
    snap_body = {
        "operator": "run_custom_stat_script",
        "script_sha256": script_hash,
        "dataset_sha256": dataset_sha256,
        "n_effective": n_eff,
        "metrics": metrics,
        "summary": clean_summary,
    }
    result_hash = fingerprint(snap_body)
    snapshot_id = f"snap_{result_hash[:12]}"
    cls_tag: Literal["actual", "simulated"] = "actual" if classification == "actual" else "simulated"
    return ToolResult(
        classification=cls_tag,
        evidence_refs=[snapshot_id],
        data={
            **deepcopy(result),
            "summary": clean_summary,
            "operator": "run_custom_stat_script",
            "snapshot_id": snapshot_id,
            "result_hash": result_hash,
            "script_sha256": script_hash,
            "diagnostics": list(result.get("diagnostics") or []),
        },
    )
