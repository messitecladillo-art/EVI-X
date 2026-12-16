"""HTTP routes for the IDE multi-step file pipeline planner, Harness v2 SSE stream, spill slice reader, and Deep Author v1."""
from __future__ import annotations

import asyncio
import json
import re
import threading
from typing import Any

from fastapi import Depends, Query, Request, Response
from fastapi.responses import StreamingResponse

from application.services.deep_report_author import run_deep_report_authoring
from application.services.ide_pipeline import (
    _clean_outbound,
    build_ide_pipeline_plan,
    execute_ide_harness_stream_events,
    execute_ide_selection_action,
    expand_ide_report_sections,
    read_ide_spill_slice,
    search_verified_ide_literature,
    validate_ide_harness_request_fields,
)
from evix_api.requests import body
from shared.contracts import text as validate_text, uuid_string
from shared.errors import ApiError

IDE_PLAN_REQUIRED = ("prompt",)
IDE_PLAN_OPTIONAL = ("mentions", "hasDataset", "hasQuestionnaire", "sectionCount", "csvPreview")
IDE_PLAN_LIMIT = 2_600_000

IDE_HARNESS_REQUIRED = ("prompt",)
IDE_HARNESS_OPTIONAL = ("projectId", "projectTitle", "csvText", "mentions")

IDE_LIT_REQUIRED = ("query",)
IDE_LIT_OPTIONAL = ("limit",)
IDE_LIT_LIMIT = 16_384

IDE_EXPAND_REQUIRED = ("topic", "sections")
IDE_EXPAND_OPTIONAL = ("lockedStatsSummary",)
IDE_EXPAND_LIMIT = 131_072

IDE_SELECTION_REQUIRED = ("action", "sectionTitle", "selectedText")
IDE_SELECTION_OPTIONAL = ("topic", "userInstruction", "lockedStatsSummary")
IDE_SELECTION_LIMIT = 65_536

IDE_DEEP_AUTHOR_REQUIRED = ("topic", "sections")
IDE_DEEP_AUTHOR_OPTIONAL = (
    "lockedStatsSummary",
    "results",
    "findings",
    "references",
    "openTextQuotes",
    "sampleInfo",
)
IDE_DEEP_AUTHOR_LIMIT = 1_500_000

_SAFE_SSE_EVENT_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")


def _encode_sse_frame(event_type: str, payload: dict[str, Any]) -> str:
    safe_event = event_type if _SAFE_SSE_EVENT_RE.fullmatch(event_type) else "message"
    encoded_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return f"event: {safe_event}\ndata: {encoded_json}\n\n"


def register_ide_pipeline(app, *, auth, db, owned_project, settings=None, generator=None):
    @app.post("/api/projects/{project_id}/ide/plan")
    async def plan_ide_pipeline(
        project_id: str,
        request: Request,
        response: Response,
        user=Depends(auth),
        session=Depends(db),
    ):
        owned_project(session, user, project_id)
        data = await body(request, IDE_PLAN_REQUIRED, IDE_PLAN_OPTIONAL, limit=IDE_PLAN_LIMIT)
        plan = await asyncio.to_thread(
            build_ide_pipeline_plan,
            project_id=project_id,
            prompt=data["prompt"],
            mentions=data.get("mentions"),
            has_dataset=data.get("hasDataset", False),
            has_questionnaire=data.get("hasQuestionnaire", False),
            section_count=data.get("sectionCount", 0),
            csv_preview=data.get("csvPreview"),
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return plan

    @app.post("/api/ide/harness-stream")
    async def stream_ide_harness(
        request: Request,
        user=Depends(auth),
        session=Depends(db),
    ):
        data = await body(request, IDE_HARNESS_REQUIRED, IDE_HARNESS_OPTIONAL, limit=IDE_PLAN_LIMIT)

        resolved_project_id: str | None = None
        fallback_title = "实证调研项目"
        raw_project_id = data.get("projectId")
        if raw_project_id is not None and raw_project_id != "":
            if not isinstance(raw_project_id, str):
                raise ApiError(422, "invalid_input", "项目标识格式无效，请提供合法的项目编号。")
            resolved_project_id = uuid_string(raw_project_id)
            proj = owned_project(session, user, resolved_project_id)
            if getattr(proj, "title", None):
                fallback_title = str(proj.title)

        raw_title = data.get("projectTitle")
        eff_raw_title = raw_title if (isinstance(raw_title, str) and raw_title.strip()) else fallback_title
        clean_prompt, clean_title, clean_csv, safe_mentions = validate_ide_harness_request_fields(
            prompt=data["prompt"],
            project_title=eff_raw_title,
            csv_text=data.get("csvText"),
            mentions=data.get("mentions"),
        )
        user_id_str = str(user.id)
        session.rollback()

        async def event_generator():
            loop = asyncio.get_running_loop()
            queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

            def _producer() -> None:
                try:
                    for ev_type, ev_payload in execute_ide_harness_stream_events(
                        user_id=user_id_str,
                        prompt=clean_prompt,
                        project_id=resolved_project_id,
                        csv_text=clean_csv,
                        project_title=clean_title,
                        mentions=safe_mentions,
                    ):
                        loop.call_soon_threadsafe(queue.put_nowait, ("event", (ev_type, ev_payload)))
                except ApiError as exc:
                    loop.call_soon_threadsafe(
                        queue.put_nowait,
                        (
                            "event",
                            (
                                "error",
                                {
                                    "code": exc.code,
                                    "message": _clean_outbound(exc.message)
                                    or "实时统计分析流程暂时受阻，请核对输入数据后重试。",
                                },
                            ),
                        ),
                    )
                except Exception:
                    loop.call_soon_threadsafe(
                        queue.put_nowait,
                        (
                            "event",
                            (
                                "error",
                                {
                                    "code": "execution_failed",
                                    "message": "实时统计分析流程暂时受阻，请核对输入数据后重试。",
                                },
                            ),
                        ),
                    )
                finally:
                    loop.call_soon_threadsafe(queue.put_nowait, ("done", None))

            worker = threading.Thread(target=_producer, name="evix-ide-harness-sse", daemon=True)
            worker.start()

            while True:
                kind, item = await queue.get()
                if kind == "done":
                    break
                ev_type, ev_payload = item
                yield _encode_sse_frame(ev_type, ev_payload)

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @app.get("/api/ide/spills")
    async def get_ide_spill_slice(
        response: Response,
        spill_uri: str = Query(..., max_length=128),
        row_offset: int = Query(0, ge=0, le=50000),
        row_limit: int = Query(25, ge=1, le=500),
        field_path: str = Query("", max_length=240),
        user=Depends(auth),
    ):
        clean_uri = str(spill_uri or "").strip()
        if not clean_uri.startswith("spill://"):
            raise ApiError(422, "invalid_spill_uri", "请提供有效的长表归档标识。")

        payload = await asyncio.to_thread(
            read_ide_spill_slice,
            user_id=str(user.id),
            spill_uri=clean_uri,
            row_offset=row_offset,
            row_limit=row_limit,
            field_path=field_path,
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return payload

    @app.post("/api/ide/literature-search")
    async def search_ide_literature(
        request: Request,
        response: Response,
        user=Depends(auth),
    ):
        _ = user
        data = await body(request, IDE_LIT_REQUIRED, IDE_LIT_OPTIONAL, limit=IDE_LIT_LIMIT)
        raw_query = data.get("query")
        if not isinstance(raw_query, str):
            raise ApiError(422, "invalid_literature_query", "请提供 2 至 240 字的检索主题或关键词。")
        try:
            validate_text(raw_query, 240, 1)
        except ApiError:
            raise ApiError(422, "invalid_literature_query", "请提供 2 至 240 字的检索主题或关键词。") from None

        raw_limit = data.get("limit", 8)
        if raw_limit is None:
            eff_limit = 8
        elif type(raw_limit) is int and 1 <= raw_limit <= 15:
            eff_limit = raw_limit
        else:
            raise ApiError(422, "invalid_input", "文献返回条数须为 1 至 15 之间的整数。")

        payload = await asyncio.to_thread(
            search_verified_ide_literature,
            query=raw_query,
            limit=eff_limit,
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return payload

    @app.post("/api/ide/expand-sections")
    async def expand_ide_sections(
        request: Request,
        response: Response,
        user=Depends(auth),
    ):
        _ = user
        data = await body(request, IDE_EXPAND_REQUIRED, IDE_EXPAND_OPTIONAL, limit=IDE_EXPAND_LIMIT)
        payload = await expand_ide_report_sections(
            settings=settings,
            generator=generator,
            topic=data.get("topic"),
            locked_stats_summary=data.get("lockedStatsSummary", ""),
            sections=data.get("sections"),
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return payload

    @app.post("/api/ide/selection-action")
    async def run_ide_selection_action(
        request: Request,
        response: Response,
        user=Depends(auth),
    ):
        _ = user
        data = await body(request, IDE_SELECTION_REQUIRED, IDE_SELECTION_OPTIONAL, limit=IDE_SELECTION_LIMIT)
        payload = await execute_ide_selection_action(
            settings=settings,
            generator=generator,
            action=data.get("action"),
            section_title=data.get("sectionTitle"),
            selected_text=data.get("selectedText"),
            topic=data.get("topic", ""),
            user_instruction=data.get("userInstruction", ""),
            locked_stats_summary=data.get("lockedStatsSummary", ""),
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return payload

    @app.post("/api/ide/deep-author-report")
    async def deep_author_ide_report(
        request: Request,
        response: Response,
        user=Depends(auth),
    ):
        _ = user
        data = await body(
            request,
            IDE_DEEP_AUTHOR_REQUIRED,
            IDE_DEEP_AUTHOR_OPTIONAL,
            limit=IDE_DEEP_AUTHOR_LIMIT,
        )
        payload = await run_deep_report_authoring(
            settings=settings,
            generator=generator,
            topic=data.get("topic"),
            locked_stats_summary=data.get("lockedStatsSummary", ""),
            sections=data.get("sections"),
            results=data.get("results"),
            findings=data.get("findings"),
            references=data.get("references"),
            open_text_quotes=data.get("openTextQuotes"),
            sample_info=data.get("sampleInfo"),
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return payload
