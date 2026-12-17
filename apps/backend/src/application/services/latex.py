import asyncio
from datetime import timedelta
from sqlalchemy import select, func
from shared.errors import ApiError
from shared.contracts import text
from infrastructure.database.models import RateEvent, User, now
from multi_agent.agents.writing_agent.tools import latex as domain

class LatexService:

    def __init__(self, *, settings, owned_project):
        self.settings = settings
        self.owned_project = owned_project
        self.compiler = domain.LatexCompiler(self.settings)

    def _validate_compile_data(self, data):
        text(data['title'], 120, 1)
        text(data['subtitle'], 240)
        text(data['body'], domain.MAX_BODY)
        if not data['title'].strip():
            raise ApiError()
        format_options = domain.options(data['options'])
        figures, visual_style = data.get('figures'), data.get('visualStyle')
        colors = data.get('figureColors')
        if colors is not None and not figures:
            raise ApiError()
        if data.get('frame') and visual_style is None:
            raise ApiError()
        frame = domain.checked_frame(data.get('frame'), visual_style)
        cover_image = data.get('coverImage')
        if cover_image is not None:
            domain.cover_image_bytes(cover_image)
        images = data.get('images')
        domain.checked_images(images)
        frame_image = data.get('frameImage')
        if frame_image is not None:
            if frame is not None:
                raise ApiError()
            domain.frame_image_bytes(frame_image)
        if figures is not None:
            if not isinstance(figures, list) or not figures or len(figures) > 120 or visual_style is None:
                raise ApiError()
            try:
                domain.figure_tex_preamble(figures, visual_style, colors)
            except (ValueError, TypeError, KeyError, OverflowError):
                raise ApiError() from None
        elif visual_style is not None:
            from multi_agent.agents.writing_agent.services.report_visuals import _visual_style
            if frame is None:
                raise ApiError()
            _visual_style(visual_style)
        return format_options, frame, figures, visual_style, cover_image, frame_image, images, colors

    async def compile_stateless(self, *, data):
        format_options, frame, figures, visual_style, cover_image, frame_image, images, colors = (
            self._validate_compile_data(data)
        )
        return await asyncio.to_thread(
            self.compiler.compile,
            data['title'],
            data['subtitle'],
            data['body'],
            format_options,
            frame,
            figures,
            visual_style,
            cover_image,
            frame_image,
            images,
            **({'figure_colors': colors} if colors is not None else {}),
        )

    async def compile_report(self, *, project_id: str, user, session, check_session, data):
        format_options, frame, figures, visual_style, cover_image, frame_image, images, colors = (
            self._validate_compile_data(data)
        )
        session.execute(select(User).where(User.id == user.id).with_for_update()).scalar_one()
        scope = 'latex:' + user.id
        if session.scalar(select(func.count()).select_from(RateEvent).where(RateEvent.scope == scope, RateEvent.created_at > now() - timedelta(hours=1))) >= self.settings.latex_hourly_compiles:
            raise ApiError(429, 'latex_rate_limit', '本小时编译次数已达上限，请稍后重试。')
        session.add(RateEvent(scope=scope))
        session.commit()
        result = await asyncio.to_thread(
            self.compiler.compile, data['title'], data['subtitle'], data['body'],
            format_options, frame, figures, visual_style, cover_image, frame_image, images,
            **({"figure_colors": colors} if colors is not None else {}),
        )
        current_user = check_session(session)
        self.owned_project(session, current_user, project_id)
        return result
