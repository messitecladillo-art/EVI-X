"""Stateless Sovereign BYOK (Bring-Your-Own-Key) Multi-Model Bridge.

Allows guest or authenticated researchers to connect their own OpenAI-compatible
cloud providers (DeepSeek, OpenAI, Gemini, Qwen/DashScope, OpenRouter, Moonshot,
Zhipu, SiliconFlow) or local Ollama / vLLM loopback endpoints without storing
API keys in Postgres, disk, or logs.

Security contract:
- Strict SSRF allowlist: only explicit canonical HTTPS endpoints of approved LLM
  providers OR explicit loopback (`http://127.0.0.1:<port>/v1` / `http://localhost:<port>/v1`,
  port 1024..65535). Rejects RFC1918 LAN IPs, link-local metadata (`169.254.169.254`),
  non-HTTP schemes, embedded credentials, path traversal, and HTTP 3xx redirects.
- Zero key retention: caller API keys live strictly in per-request memory and are
  never written to disk, database, or response/error payloads.
"""
from __future__ import annotations

import ipaddress
import re
import time
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

import httpx

from application.services.deep_report_author import run_deep_report_authoring
from application.services.ide_pipeline import execute_ide_selection_action
from shared.errors import ApiError

APPROVED_CLOUD_BASES: dict[str, tuple[str, ...]] = {
    "deepseek": ("https://api.deepseek.com/v1", "https://api.deepseek.com"),
    "openai": ("https://api.openai.com/v1",),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai",),
    "qwen": ("https://dashscope.aliyuncs.com/compatible-mode/v1",),
    "openrouter": ("https://openrouter.ai/api/v1",),
    "moonshot": ("https://api.moonshot.cn/v1",),
    "zhipu": ("https://open.bigmodel.cn/api/paas/v4",),
    "siliconflow": ("https://api.siliconflow.cn/v1",),
}

ALL_APPROVED_CLOUD_URLS: frozenset[str] = frozenset(
    url for urls in APPROVED_CLOUD_BASES.values() for url in urls
)

LOCAL_PROVIDERS: frozenset[str] = frozenset({"ollama", "vllm-local", "local"})
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9._:/\-]{2,120}$")


def validate_byok_config(raw: Any) -> dict[str, str]:
    """Validate and canonicalize caller BYOK config with strict SSRF protection."""
    if not isinstance(raw, dict):
        raise ApiError(422, "invalid_byok", "请提供有效的自带模型配置（byok）。")

    provider = str(raw.get("provider") or "").strip().lower()
    base_url = str(raw.get("baseUrl") or "").strip().rstrip("/")
    model = str(raw.get("model") or "").strip()
    api_key = str(raw.get("apiKey") or "").strip()

    if not model or not _MODEL_NAME_RE.fullmatch(model):
        raise ApiError(422, "invalid_byok_model", "模型名称格式不合法。")

    if not base_url and provider in APPROVED_CLOUD_BASES:
        base_url = APPROVED_CLOUD_BASES[provider][0]
    if not base_url or len(base_url) > 256 or re.search(r"[\x00-\x20\x7f\\]", base_url):
        raise ApiError(422, "invalid_byok_base", "模型接口地址格式不合法。")

    parsed = urlsplit(base_url)
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ApiError(422, "ssrf_blocked", "模型接口地址不得包含凭据、查询串或锚点。")
    if any(seg in (".", "..") for seg in parsed.path.split("/")):
        raise ApiError(422, "ssrf_blocked", "模型接口路径不得包含目录穿越片段。")

    host = (parsed.hostname or "").lower()
    is_local_req = provider in LOCAL_PROVIDERS or host in ("127.0.0.1", "localhost")

    if is_local_req:
        if parsed.scheme != "http" or host not in ("127.0.0.1", "localhost"):
            raise ApiError(422, "ssrf_blocked", "本地算力仅允许访问 http://127.0.0.1 或 http://localhost 环回端口。")
        port = parsed.port
        if port is None or not (1024 <= port <= 65535):
            raise ApiError(422, "ssrf_blocked", "本地算力端口必须在 1024–65535 之间。")
        if parsed.path not in ("", "/v1", "/api/v1"):
            raise ApiError(422, "ssrf_blocked", "本地算力路径仅支持 /v1 或 /api/v1。")
        canonical_base = f"http://{host}:{port}{parsed.path or '/v1'}"
        resolved_key = api_key or "local-ollama-no-key"
        return {
            "provider": provider if provider in LOCAL_PROVIDERS else "ollama",
            "baseUrl": canonical_base,
            "model": model,
            "apiKey": resolved_key,
        }

    # Cloud endpoints: strictly reject raw IP addresses (prevents metadata / LAN SSRF) and non-allowlisted hosts
    try:
        ipaddress.ip_address(host)
        raise ApiError(422, "ssrf_blocked", "云端模型接口禁止直接指向 IP 地址。")
    except ValueError:
        pass

    if parsed.scheme != "https" or base_url not in ALL_APPROVED_CLOUD_URLS:
        raise ApiError(
            422,
            "ssrf_blocked",
            "出于安全隔离，云端接口仅允许官方 HTTPS 端点（DeepSeek / OpenAI / Gemini / 通义千问 / OpenRouter / Moonshot / 智谱 / 硅基流动）。",
        )
    if len(api_key) < 8 or len(api_key) > 256:
        raise ApiError(422, "invalid_byok_key", "请填入有效的云端模型 API Key（仅存于当前浏览器会话内存，零入库）。")

    resolved_provider = provider if provider in APPROVED_CLOUD_BASES else "compatible"
    return {
        "provider": resolved_provider,
        "baseUrl": base_url,
        "model": model,
        "apiKey": api_key,
    }


def _redact_error(raw: str, secret: str) -> str:
    msg = str(raw or "")
    if secret and len(secret) >= 6:
        msg = msg.replace(secret, "***")
    return msg[:220]


class ByokOpenAiCompatibleGenerator:
    """Stateless OpenAI-compatible HTTP client with redirects disabled to prevent SSRF."""

    async def complete(
        self,
        config: dict[str, Any],
        key: str,
        message: str,
        limit: int,
        timeout: float = 45.0,
        *,
        temperature: float | None = None,
    ) -> dict[str, Any]:
        base = str(config.get("baseUrl") or "").rstrip("/")
        model = str(config.get("model") or "")
        endpoint = f"{base}/chat/completions"
        headers = {
            "content-type": "application/json",
            "accept": "application/json",
        }
        if key and key != "local-ollama-no-key":
            headers["authorization"] = f"Bearer {key}"

        body_json: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": str(message)}],
            "max_tokens": max(32, min(int(limit or 1400), 4096)),
            "stream": False,
        }
        if temperature is not None:
            body_json["temperature"] = float(temperature)

        async with httpx.AsyncClient(timeout=float(timeout or 45.0), follow_redirects=False) as client:
            try:
                resp = await client.post(endpoint, headers=headers, json=body_json)
            except httpx.HTTPError as exc:
                raise ApiError(
                    502,
                    "byok_upstream_unreachable",
                    f"无法连接所选模型接口：{_redact_error(str(exc), key)}",
                ) from None

        if resp.status_code in (401, 403):
            raise ApiError(401, "byok_auth_failed", "API Key 鉴权失败，请核对密钥或模型权限。")
        if resp.status_code == 402:
            raise ApiError(402, "byok_insufficient_balance", "该模型账号余额不足（HTTP 402），请更换模型或切换至本地 Ollama。")
        if resp.status_code == 429:
            raise ApiError(429, "byok_rate_limited", "上游模型接口触发限流（HTTP 429），请稍后再试。")
        if resp.status_code >= 400:
            snippet = _redact_error(resp.text[:180], key)
            raise ApiError(502, "byok_upstream_error", f"上游模型返回 HTTP {resp.status_code}：{snippet}")

        try:
            payload = resp.json()
        except ValueError:
            raise ApiError(502, "byok_invalid_json", "上游模型返回了非 JSON 响应。") from None

        choices = payload.get("choices") or []
        text = ""
        if choices and isinstance(choices[0], dict):
            msg = choices[0].get("message") or {}
            text = str(msg.get("content") or "")
        usage = payload.get("usage") or {}
        return {
            "text": text,
            "usage": {
                "prompt": int(usage.get("prompt_tokens") or 0),
                "completion": int(usage.get("completion_tokens") or 0),
            },
        }


def _ephemeral_settings(cfg: dict[str, str]) -> Any:
    return SimpleNamespace(
        mode="local_test",
        provider_mode="live",
        managed_vllm_base_url="",
        managed_vllm_api_key="",
        managed_fallback_provider=cfg["provider"],
        managed_fallback_base_url=cfg["baseUrl"],
        managed_fallback_model=cfg["model"],
        managed_fallback_api_key=cfg["apiKey"],
        compatible_bases=[cfg["baseUrl"]],
    )


async def ping_byok_provider(raw_byok: Any) -> dict[str, Any]:
    """Run a 1-token connectivity check against the validated BYOK provider."""
    cfg = validate_byok_config(raw_byok)
    t0 = time.perf_counter()
    gen = ByokOpenAiCompatibleGenerator()
    res = await gen.complete(
        {"provider": cfg["provider"], "baseUrl": cfg["baseUrl"], "model": cfg["model"]},
        cfg["apiKey"],
        "请只回复两个字：连通",
        limit=32,
        timeout=20.0,
        temperature=0.0,
    )
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "schema": "ByokPing/v1",
        "ok": True,
        "provider": cfg["provider"],
        "model": cfg["model"],
        "baseUrl": cfg["baseUrl"],
        "latencyMs": elapsed_ms,
        "replyPreview": str(res.get("text") or "").strip()[:40],
    }


async def run_stateless_byok_selection(raw_byok: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """Run A4 paper inline selection rewrite / de-AI / QA using caller BYOK credentials."""
    cfg = validate_byok_config(raw_byok)
    gen = ByokOpenAiCompatibleGenerator()
    ephemeral = _ephemeral_settings(cfg)
    result = await execute_ide_selection_action(
        settings=ephemeral,
        generator=gen,
        action=payload.get("action"),
        section_title=payload.get("sectionTitle") or payload.get("section_title") or "正文段落",
        selected_text=payload.get("selectedText") or payload.get("selected_text") or "",
        topic=payload.get("topic") or "",
        user_instruction=payload.get("userInstruction") or payload.get("user_instruction") or "",
        locked_stats_summary=payload.get("lockedStatsSummary") or payload.get("locked_stats_summary") or "",
    )
    result["byokProvider"] = cfg["provider"]
    result["byokModel"] = cfg["model"]
    return result


async def run_stateless_byok_author(raw_byok: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """Run 5-pass National-Award deep report authoring using caller BYOK credentials."""
    cfg = validate_byok_config(raw_byok)
    gen = ByokOpenAiCompatibleGenerator()
    ephemeral = _ephemeral_settings(cfg)
    sections = payload.get("sections")
    if not isinstance(sections, list) or not sections:
        raise ApiError(422, "empty_sections", "请提供需要深写的报告章节列表。")
    result = await run_deep_report_authoring(
        settings=ephemeral,
        generator=gen,
        topic=str(payload.get("topic") or "实证研究报告")[:200],
        locked_stats_summary=str(payload.get("lockedStatsSummary") or payload.get("locked_stats_summary") or "")[:6000],
        sections=sections,
        results=payload.get("results") if isinstance(payload.get("results"), list) else None,
        findings=payload.get("findings") if isinstance(payload.get("findings"), list) else None,
        references=payload.get("references") if isinstance(payload.get("references"), list) else None,
        open_text_quotes=payload.get("openTextQuotes") if isinstance(payload.get("openTextQuotes"), list) else None,
        sample_info=payload.get("sampleInfo") if isinstance(payload.get("sampleInfo"), dict) else None,
    )
    result["byokProvider"] = cfg["provider"]
    result["byokModel"] = cfg["model"]
    return result
