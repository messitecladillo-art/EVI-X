import asyncio
from fastapi import Depends, Request, Response
from evix_api.requests import body
from multi_agent.agents.writing_agent.services import reports as domain
from multi_agent.agents.writing_agent.services.cover_assembly import assemble_cover_request
from multi_agent.agents.writing_agent.services.pre_submission_gate import run_preflight_audit
from multi_agent.agents.writing_agent.services.word_cloud_render import render_dense_wordcloud
from application.services.heavy_empirical_bridge import run_heavy_empirical_pack
from application.services.managed_compute import (
    build_managed_neural_critic,
    refresh_vllm_gateway_health,
)
from application.services.reports import ReportService
from application.services.report_ai_usage import ReportAiUsageService
from shared.contracts import object_fields, strict_json
from shared.errors import ApiError

WORDCLOUD_OPTIONAL = (
    'frequencies', 'words', 'items', 'entries', 'text', 'texts',
    'topic', 'axis', 'shape', 'accent', 'palette', 'maxWords', 'seed',
    'pairedBar', 'paired_bar', 'maskBase64', 'maskDataUrl',
    'id', 'resultId', 'note',
)

COVER_ASSEMBLE_OPTIONAL = (
    'mode', 'coverPipelineMode', 'preset', 'presetId',
    'referencePreset', 'backdropPreset',
    'referenceDataUrl', 'referenceBase64', 'referenceImage',
    'backdropDataUrl', 'backdropBase64', 'backdropImage',
    'vectorTypographySvg', 'competitionName', 'title', 'mainTitle',
    'subtitle', 'teamName', 'typographyStyle', 'style',
    'accent', 'accentHex', 'inkMode', 'anchors', 'referenceAnchors', 'note',
)

PREFLIGHT_AUDIT_OPTIONAL = (
    'title', 'subtitle', 'competitionName', 'sections', 'report',
    'results', 'estimatedPages', 'expectedEdition', 'requireBlindReview',
)

HEAVY_EMPIRICAL_REQUIRED = ('csvText',)
HEAVY_EMPIRICAL_OPTIONAL = ('topic', 'effortLevel', 'palette', 'maxPlots')


def _parse_bool_query(raw: str | None, *, default: bool = True) -> bool:
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if normalized in ('true', '1'):
        return True
    if normalized in ('false', '0'):
        return False
    raise ApiError()


async def _optional_json_body(request: Request, optional: tuple[str, ...], *, limit: int = 4096) -> dict:
    advertised = request.headers.get('content-length')
    if advertised and (not advertised.isdecimal() or int(advertised) > limit):
        raise ApiError(413, 'payload_too_large', '请求内容超过上限。')
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise ApiError(413, 'payload_too_large', '请求内容超过上限。')
        chunks.append(chunk)
    if size == 0:
        return {}
    if request.headers.get('content-type', '').split(';', 1)[0].strip().lower() != 'application/json':
        raise ApiError(415, 'unsupported_media_type', '请求数据格式不受支持，请按标准结构化格式提交。')
    try:
        decoded = b''.join(chunks).decode('utf-8', errors='strict')
    except UnicodeDecodeError:
        raise ApiError() from None
    return object_fields(strict_json(decoded), (), optional)


def register_reports(app, *, auth, db, owned_project, operation, settings=None):
    service = ReportService(owned_project=owned_project, operation=operation)
    usage_service = ReportAiUsageService(owned_project=owned_project)

    @app.post('/api/reports/wordcloud')
    async def create_wordcloud(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, (), WORDCLOUD_OPTIONAL, limit=4_000_000)
        rendered = await asyncio.to_thread(render_dense_wordcloud, data)
        response.headers['cache-control'] = 'no-store'
        return rendered

    @app.post('/api/reports/cover-assemble')
    async def create_assembled_cover(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, (), COVER_ASSEMBLE_OPTIONAL, limit=16_000_000)
        assembled = await asyncio.to_thread(assemble_cover_request, data)
        response.headers['cache-control'] = 'no-store'
        return assembled

    @app.post('/api/reports/preflight-audit')
    async def preflight_audit(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, (), PREFLIGHT_AUDIT_OPTIONAL, limit=2_500_000)
        if settings is not None:
            await refresh_vllm_gateway_health(settings)
        critic = build_managed_neural_critic(settings) if settings is not None else None
        audited = await asyncio.to_thread(run_preflight_audit, data, neural_critic=critic)
        response.headers['cache-control'] = 'no-store'
        return audited

    @app.post('/api/reports/heavy-empirical-pack')
    async def heavy_empirical_pack(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, HEAVY_EMPIRICAL_REQUIRED, HEAVY_EMPIRICAL_OPTIONAL, limit=2_600_000)
        csv_text = data.get('csvText')
        if not isinstance(csv_text, str) or not csv_text.strip():
            raise ApiError(422, 'empty_csv', '请提供有效的 CSV 数据文本。')
        topic = str(data.get('topic') or '').strip()[:240]
        effort = str(data.get('effortLevel') or 'champion').strip().lower()
        palette = data.get('palette')
        max_plots = data.get('maxPlots')
        if max_plots is not None:
            if not isinstance(max_plots, int) or isinstance(max_plots, bool) or not (1 <= max_plots <= 9):
                raise ApiError(422, 'invalid_max_plots', '绘图数量上限需为 1 至 9 的整数。')
        pack = await asyncio.to_thread(
            run_heavy_empirical_pack,
            csv_text=csv_text,
            topic=topic,
            effort_level=effort,
            palette=palette,
            max_plots=max_plots,
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return pack

    @app.get('/api/projects/{project_id}/report/ai-usage')
    def ai_usage(project_id: str, response: Response, user=Depends(auth), session=Depends(db)):
        result = usage_service.ledger(project_id=project_id, user=user, session=session)
        response.headers['cache-control'] = 'no-store'
        response.headers['vary'] = 'Cookie'
        return result

    @app.get('/api/projects/{project_id}/report')
    def get_report(project_id: str, user=Depends(auth), session=Depends(db)):
        return service.get_report(project_id=project_id, user=user, session=session)

    @app.get('/api/projects/{project_id}/report/versions')
    def versions(project_id: str, beforeRevision: int | None = None, user=Depends(auth), session=Depends(db)):
        return service.versions(project_id=project_id, beforeRevision=beforeRevision, user=user, session=session)

    @app.get('/api/projects/{project_id}/report/versions/{version_id}')
    def version(project_id: str, version_id: str, user=Depends(auth), session=Depends(db)):
        return service.version(project_id=project_id, version_id=version_id, user=user, session=session)

    @app.post('/api/projects/{project_id}/report/versions', status_code=201)
    async def save(project_id: str, request: Request, user=Depends(auth), session=Depends(db)):
        data = await body(
            request,
            ('content', 'expectedRevision', 'idempotencyKey'),
            ('allowSectionMerge',),
            limit=domain.MAX_CONTENT_BYTES + domain.MAX_PAGE_ART_BYTES + 100000,
        )
        return await service.save(project_id=project_id, user=user, session=session, data=data)

    @app.post('/api/projects/{project_id}/report/merge-sections', status_code=201)
    async def merge_sections(project_id: str, request: Request, user=Depends(auth), session=Depends(db)):
        data = await body(
            request,
            ('content', 'idempotencyKey'),
            ('expectedRevision', 'baseRevision', 'allowSectionMerge'),
            limit=domain.MAX_CONTENT_BYTES + domain.MAX_PAGE_ART_BYTES + 100000,
        )
        return await service.save(
            project_id=project_id,
            user=user,
            session=session,
            data=data,
            force_section_merge=True,
        )

    @app.get('/api/projects/{project_id}/report/comments')
    def comments(
        project_id: str,
        response: Response,
        sectionId: str | None = None,
        includeResolved: str | None = None,
        user=Depends(auth),
        session=Depends(db),
    ):
        parsed_resolved = _parse_bool_query(includeResolved, default=True)
        result = service.comments(
            project_id=project_id,
            sectionId=sectionId,
            includeResolved=parsed_resolved,
            user=user,
            session=session,
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['vary'] = 'Cookie'
        return result

    @app.post('/api/projects/{project_id}/report/comments', status_code=201)
    async def create_comment(project_id: str, request: Request, response: Response, user=Depends(auth), session=Depends(db)):
        data = await body(request, ('sectionId', 'body'), ('idempotencyKey',), limit=16_384)
        result = await service.create_comment(project_id=project_id, user=user, session=session, data=data)
        response.headers['cache-control'] = 'no-store'
        return result

    @app.post('/api/projects/{project_id}/report/comments/{comment_id}/resolve')
    async def resolve_comment(
        project_id: str,
        comment_id: str,
        request: Request,
        response: Response,
        user=Depends(auth),
        session=Depends(db),
    ):
        data = await _optional_json_body(request, ('resolved', 'idempotencyKey'), limit=4096)
        result = await service.resolve_comment(
            project_id=project_id,
            comment_id=comment_id,
            user=user,
            session=session,
            data=data,
        )
        response.headers['cache-control'] = 'no-store'
        return result
