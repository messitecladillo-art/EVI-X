import asyncio
from fastapi import Depends, Request, Response
from evix_api.requests import body
from evix_api.security import safe_content_disposition
from multi_agent.agents.writing_agent.services import reports as domain
from multi_agent.agents.writing_agent.services.cover_assembly import assemble_cover_request
from multi_agent.agents.writing_agent.services.pre_submission_gate import run_preflight_audit
from multi_agent.agents.writing_agent.services.word_cloud_render import render_dense_wordcloud
from application.services.byok_bridge import (
    ping_byok_provider,
    run_stateless_byok_author,
    run_stateless_byok_selection,
)
from application.services.heavy_empirical_bridge import (
    run_heavy_empirical_pack,
    run_single_heavy_operator,
)
from application.services.jury_court_service import (
    run_defense_arena_pack,
    run_jury_court_audit,
    run_policy_brief_pack,
)
from application.services.latex import LatexService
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

SINGLE_OPERATOR_REQUIRED = ('csvText', 'operatorId')
SINGLE_OPERATOR_OPTIONAL = ('topic', 'palette', 'params')

COMPILE_PDF_REQUIRED = ('title', 'subtitle', 'body', 'options')
COMPILE_PDF_OPTIONAL = ('frame', 'figures', 'visualStyle', 'figureColors', 'coverImage', 'frameImage', 'images')
COMPILE_PDF_LIMIT = 15_000_000

JURY_COURT_REQUIRED = ('report',)
JURY_COURT_OPTIONAL = ('questionnaire', 'estimatedPages', 'requireBlindReview')

DEFENSE_ARENA_REQUIRED = ('report',)
DEFENSE_ARENA_OPTIONAL = ('questionnaire', 'totalSeconds')

POLICY_BRIEF_REQUIRED = ('report',)
POLICY_BRIEF_OPTIONAL = ('questionnaire',)

BYOK_PING_REQUIRED = ('byok',)
BYOK_SELECTION_REQUIRED = ('byok', 'action', 'selectedText')
BYOK_SELECTION_OPTIONAL = ('sectionTitle', 'topic', 'userInstruction', 'lockedStatsSummary')
BYOK_AUTHOR_REQUIRED = ('byok', 'topic', 'sections')
BYOK_AUTHOR_OPTIONAL = ('lockedStatsSummary', 'results', 'findings', 'references', 'openTextQuotes', 'sampleInfo')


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
    latex_service = LatexService(settings=settings, owned_project=owned_project) if settings is not None else None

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
            if not isinstance(max_plots, int) or isinstance(max_plots, bool) or not (1 <= max_plots <= 16):
                raise ApiError(422, 'invalid_max_plots', '绘图数量上限需为 1 至 16 的整数。')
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

    @app.post('/api/reports/run-single-operator')
    async def run_single_operator_route(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, SINGLE_OPERATOR_REQUIRED, SINGLE_OPERATOR_OPTIONAL, limit=2_600_000)
        csv_text = data.get('csvText')
        operator_id = data.get('operatorId')
        if not isinstance(csv_text, str) or not csv_text.strip():
            raise ApiError(422, 'empty_csv', '请提供有效的 CSV 数据文本。')
        if not isinstance(operator_id, str) or not operator_id.strip():
            raise ApiError(422, 'invalid_operator', '请提供有效的算子标识。')
        params_obj = data.get('params')
        if params_obj is not None and not isinstance(params_obj, dict):
            raise ApiError(422, 'invalid_params', '算子参数须为对象格式。')
        pack = await asyncio.to_thread(
            run_single_heavy_operator,
            csv_text=csv_text,
            operator_id=operator_id,
            topic=str(data.get('topic') or '').strip()[:240],
            palette=data.get('palette'),
            params=params_obj,
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return pack

    @app.post('/api/reports/compile-pdf')
    async def compile_stateless_pdf(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        if latex_service is None:
            raise ApiError(503, 'latex_unavailable', '当前环境尚未初始化排版编译服务。')
        data = await body(request, COMPILE_PDF_REQUIRED, COMPILE_PDF_OPTIONAL, limit=COMPILE_PDF_LIMIT)
        result = await latex_service.compile_stateless(data=data)
        ext = '.pdf' if result.get('status') == 'compiled' and result.get('pdfBase64') else '.tex'
        raw_title = str(data.get('title') or '学术研究报告').strip() or '学术研究报告'
        response.headers['content-disposition'] = safe_content_disposition(
            f'{raw_title}{ext}',
            fallback_stem='report-export',
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return result

    @app.post('/api/reports/jury-court-audit')
    async def jury_court_audit(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, JURY_COURT_REQUIRED, JURY_COURT_OPTIONAL, limit=2_500_000)
        report_obj = data.get('report')
        if not isinstance(report_obj, dict):
            raise ApiError(422, 'invalid_report', '请提交有效的结构化报告正文。')
        est_pages = data.get('estimatedPages')
        if est_pages is not None and (not isinstance(est_pages, int) or isinstance(est_pages, bool)):
            est_pages = None
        audited = await asyncio.to_thread(
            run_jury_court_audit,
            report=report_obj,
            questionnaire=data.get('questionnaire'),
            estimated_pages=est_pages,
            require_blind_review=bool(data.get('requireBlindReview', True)),
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return audited

    @app.post('/api/reports/defense-arena')
    async def defense_arena(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, DEFENSE_ARENA_REQUIRED, DEFENSE_ARENA_OPTIONAL, limit=2_500_000)
        report_obj = data.get('report')
        if not isinstance(report_obj, dict):
            raise ApiError(422, 'invalid_report', '请提交有效的结构化报告正文。')
        total_sec = data.get('totalSeconds')
        if not isinstance(total_sec, int) or isinstance(total_sec, bool):
            total_sec = 480
        arena = await asyncio.to_thread(
            run_defense_arena_pack,
            report=report_obj,
            questionnaire=data.get('questionnaire'),
            total_seconds=total_sec,
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return arena

    @app.post('/api/reports/policy-brief')
    async def policy_brief(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, POLICY_BRIEF_REQUIRED, POLICY_BRIEF_OPTIONAL, limit=2_500_000)
        report_obj = data.get('report')
        if not isinstance(report_obj, dict):
            raise ApiError(422, 'invalid_report', '请提交有效的结构化报告正文。')
        brief = await asyncio.to_thread(
            run_policy_brief_pack,
            report=report_obj,
            questionnaire=data.get('questionnaire'),
        )
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return brief

    @app.post('/api/reports/byok-ping')
    async def byok_ping(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, BYOK_PING_REQUIRED, (), limit=16_384)
        res = await ping_byok_provider(data.get('byok'))
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return res

    @app.post('/api/reports/byok-selection')
    async def byok_selection(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, BYOK_SELECTION_REQUIRED, BYOK_SELECTION_OPTIONAL, limit=128_000)
        res = await run_stateless_byok_selection(data.get('byok'), data)
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return res

    @app.post('/api/reports/byok-author')
    async def byok_author(request: Request, response: Response):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            raise ApiError(403, 'origin_forbidden', '请从当前研究工作台页面发起操作。')
        data = await body(request, BYOK_AUTHOR_REQUIRED, BYOK_AUTHOR_OPTIONAL, limit=2_500_000)
        res = await run_stateless_byok_author(data.get('byok'), data)
        response.headers['cache-control'] = 'no-store'
        response.headers['x-content-type-options'] = 'nosniff'
        return res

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
