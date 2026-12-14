'use client';
import Link from 'next/link';
import { useKnowledge } from '@/components/knowledge/KnowledgeProvider';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import BrandMark from '@/components/brand/BrandMark';
import { AtelierGlyph } from '@/components/icons/AtelierGlyph';
import { PageHeading, ThemeProvider, ThemeToggle, WorkbenchFooter, useThemePreference, type Section } from '@/components/workbench/shell-kit';
import { useHostedSession } from './HostedSession';
import { errorMessage } from './api-client';
import { useContentReveal } from '@/components/motion/useWorkspaceMotion';

export function HostedReceipt({ text, tone = 'notice' }: { text: string; tone?: 'notice' | 'alert' }) {
  const receipt = useContentReveal<HTMLParagraphElement>({ token: text ? `${tone}:${text}` : null, enabled: tone !== 'alert' });
  return text ? <p ref={receipt} className={`hosted-${tone}`} role={tone === 'alert' ? 'alert' : 'status'}>{text}</p> : null;
}

export function AccountStatus() {
  const { session, loading, error, logout, refresh } = useHostedSession(), [notice, setNotice] = useState('');
  return <div className="hosted-account" data-state={loading ? 'loading' : error ? 'error' : session?.authenticated ? 'authenticated' : 'signed-out'} aria-busy={loading}>
    {loading ? <span role="status">正在核对登录状态…</span> : error ? <><span role="alert">账号服务暂未就绪</span><button type="button" onClick={() => void refresh().catch(e => setNotice(errorMessage(e)))}>重新连接</button></> : session?.authenticated ? <><span>{session.user?.email}</span><button type="button" onClick={() => void logout().catch(e => setNotice(errorMessage(e)))}>退出</button></> : <Link href="/login">邮箱登录</Link>}
    {notice && <span role="alert">{notice}</span>}
  </div>;
}
export default function HostedFrame({ title, subtitle, children, variant = 'app', density }: { title: string; subtitle: string; children: ReactNode; variant?: 'app' | 'auth'; density?: 'compact' }) {
  const pathname = usePathname(), theme = useThemePreference();
  const { openSearch } = useKnowledge();
  if (variant === 'auth') return <ThemeProvider value={theme}><div className="workbench hosted-app hosted-auth" data-theme={theme}>
    <a className="hosted-skip" href="#hosted-content">跳到主要内容</a>
    <header className="hosted-auth-bar"><Link className="wb-brand" href="/"><BrandMark size={32}/><span><strong>证见 EVI-X</strong><small>智能实证研究台</small></span></Link><div className="wb-top-actions"><Link className="hosted-ghost-link" href="/agent">进入智能研究台</Link><ThemeToggle theme={theme}/></div></header>
    <main id="hosted-content" className="hosted-main hosted-auth-main" tabIndex={-1}><h1 className="hosted-sr-only">{title}</h1>{children}</main>
    <WorkbenchFooter/>
  </div></ThemeProvider>;
  const active: Section = pathname.startsWith('/services') || pathname.startsWith('/invites') ? 'services' : 'workspace';
  return <ThemeProvider value={theme}><div className="workbench hosted-app hosted-single-shell" data-theme={theme} data-section={active} data-page={pathname === '/knowledge' ? 'knowledge' : undefined} data-density={density}>
    <a className="hosted-skip" href="#hosted-content">跳到主要内容</a>
    <header className="hosted-topbar">
      <Link className="wb-brand" href="/agent"><BrandMark size={30}/><span><strong>证见 EVI-X</strong><small>智能实证研究台</small></span></Link>
      <nav className="hosted-topnav" aria-label="空间导航">
        <Link href="/agent" className="hosted-back-agent">← 返回智能研究台</Link>
        <Link href="/projects" aria-current={pathname.startsWith('/projects') ? 'page' : undefined}>团队项目</Link>
        <Link href="/services" aria-current={pathname.startsWith('/services') ? 'page' : undefined}>算力与积分</Link>
        <Link href="/knowledge" aria-current={pathname === '/knowledge' ? 'page' : undefined}>方法知识库</Link>
      </nav>
      <div className="wb-top-actions">
        <button type="button" className="wb-search-toggle" onPointerDown={event => event.preventDefault()} onClick={openSearch}>全局搜索</button>
        <AccountStatus/>
        <ThemeToggle theme={theme}/>
      </div>
    </header>
    <div className="hosted-single-main">
      <PageHeading group={pathname === '/knowledge' ? '知识与方法' : active === 'services' ? '服务与设置' : '项目管理'} title={title} description={subtitle}/>
      <div className="workbench-content"><main id="hosted-content" className="hosted-main" tabIndex={-1}>{children}</main></div>
      <WorkbenchFooter/>
    </div>
  </div></ThemeProvider>;
}
const PROJECTS_BLUEPRINTS = [
  {
    icon: 'kmeans' as const,
    tag: '母型 01 · 消费分群',
    title: '消费旅程与人群异质性分群',
    desc: '串联四阶质控、K-means 聚类、外生行为验证与显性/隐性 IPA 优先级整改。',
  },
  {
    icon: 'sampling' as const,
    tag: '母型 02 · 民生异质',
    title: '民生政策与分层异质性响应',
    desc: '围绕多阶段分层 PPS 抽样、子群异质性回归与分档止损补贴机制展开论证。',
  },
  {
    icon: 'ipa' as const,
    tag: '母型 03 · 空间触点',
    title: '双轨受众与空间触点镜像对比',
    desc: '适配夜间文体、高校街区与城市更新课题，双端镜像核查与四要素落地闭环。',
  },
] as const;

const COMPUTE_TIERS = [
  {
    icon: 'modeling' as const,
    badge: '0 积分 · 永久免费',
    title: '本地确定性实证计量引擎',
    desc: '浏览器内原生完成四阶数据清洗、Cronbach α、KMO/EFA、OLS+BP、二元 Logistic、IPA 与 K-means 建模，零算力消耗且原始数据不出本机。',
  },
  {
    icon: 'prism' as const,
    badge: '.edu.cn 赠 5,000 积分',
    title: '高校赛队托管云端深扩',
    desc: '使用教育网邮箱自助注册即可解锁 8 章节并发锁数字学术深扩、A4 纸面选区精修/评委质询及双语 OpenAlex 文献核验。',
  },
  {
    icon: 'fingerprint' as const,
    badge: '加密隔离 · 零落盘',
    title: '自管密钥多模型路由',
    desc: '支持接入 DeepSeek、OpenAI 与 Qwen 自有密钥，按章节写作、文献综述与答辩推演精细分配模型节点并执行硬超时熔断。',
  },
] as const;

const TRANSPARENT_RATES = [
  { task: '本地 21 阶实证统计、矢量图表与双卷 DOCX 导出', cost: '0 积分', note: '浏览器离线可用' },
  { task: 'A4 纸面选中段落学术润色 / 去 AI / 评委追问', cost: '1–2 积分', note: '数字指纹锁定' },
  { task: '8 章节并发锁数字学术深扩与双语文献核验', cost: '12–20 积分', note: '防数值漂移校验' },
  { task: '硅基受访者预调研探针与全稿红队对抗体检', cost: '15–80 积分', note: '全稿上限封顶' },
] as const;

export function LoginRequired({
  children,
  variant = 'projects',
}: {
  children: ReactNode;
  variant?: 'projects' | 'services';
}) {
  const { session, loading, error } = useHostedSession();
  if (loading) return <p className="hosted-empty" role="status">正在读取你的工作区…</p>;
  if (error && !session?.authenticated) return <p className="hosted-alert" role="alert">{error}</p>;
  if (!session?.authenticated) {
    if (variant === 'services') {
      return (
        <div className="hosted-atelier-showcase">
          <div className="hosted-launchpad-grid">
            <section className="hosted-launchpad-card hosted-launchpad-featured">
              <div className="hosted-launchpad-head">
                <AtelierGlyph name="prism" variant="tile" size={20} />
                <span className="hosted-kicker">赛队统一算力与透明计费</span>
              </div>
              <h2>登录开启高校 5,000 点初始额度</h2>
              <p>
                持有全国高校 <code>.edu.cn</code> 教育网邮箱免邀请码自助注册；未登录状态下仍可在智能研究台免费无限次运行全部 21 阶本地实证统计、图表生成与双卷导出。
              </p>
              <ul className="hosted-launchpad-points">
                <li>原始问卷 CSV 全程在浏览器本地计算，零云端落盘</li>
                <li>8 章节并发学术深扩执行数字指纹锁，拒绝指标漂移</li>
                <li>支持按需切换平台托管额度或团队自有 DeepSeek / OpenAI 密钥</li>
              </ul>
              <div className="hosted-actions">
                <Link className="hosted-primary" href="/login">
                  使用邮箱登录
                  <AtelierGlyph name="arrow-right" size={14} variant="outline" />
                </Link>
                <Link className="hosted-secondary" href="/agent">
                  免登录先用本地研究台
                </Link>
              </div>
            </section>

            <section className="hosted-launchpad-card">
              <div className="hosted-launchpad-head">
                <AtelierGlyph name="compliance" variant="tile" size={20} />
                <span className="hosted-kicker">算力消耗透明口径</span>
              </div>
              <div className="hosted-rate-list">
                {TRANSPARENT_RATES.map(row => (
                  <div key={row.task} className="hosted-rate-row">
                    <div>
                      <strong>{row.task}</strong>
                      <small>{row.note}</small>
                    </div>
                    <span className="hosted-rate-badge">{row.cost}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="hosted-tier-grid">
            {COMPUTE_TIERS.map(tier => (
              <article key={tier.title} className="hosted-tier-card">
                <div className="hosted-tier-top">
                  <AtelierGlyph name={tier.icon} variant="tile" size={18} />
                  <span className="hosted-tier-badge">{tier.badge}</span>
                </div>
                <h3>{tier.title}</h3>
                <p>{tier.desc}</p>
              </article>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="hosted-atelier-showcase">
        <div className="hosted-launchpad-grid">
          <section className="hosted-launchpad-card hosted-launchpad-featured">
            <div className="hosted-launchpad-head">
              <AtelierGlyph name="prism" variant="tile" size={20} />
              <span className="hosted-kicker">本地优先 · 即刻开研</span>
            </div>
            <h2>免登录直入实证调研工作台</h2>
            <p>
              拖入真实问卷 CSV 或输入研究主题，1 秒跑通四阶质控、21 阶国赛计量模型、原生矢量图与双卷 Word/CTeX 排版；可随时挂载本机目录与桌面编辑器双向同步。
            </p>
            <div className="hosted-actions">
              <Link className="hosted-primary" href="/agent">
                立即进入智能研究台
                <AtelierGlyph name="arrow-up-right" size={14} variant="outline" />
              </Link>
              <Link className="hosted-secondary" href="/preflight">
                提交前盲审体检
              </Link>
            </div>
          </section>

          <section className="hosted-launchpad-card">
            <div className="hosted-launchpad-head">
              <AtelierGlyph name="cloud-sync" variant="tile" size={20} />
              <span className="hosted-kicker">赛队云端协同与版本归档</span>
            </div>
            <h2>建立属于你的云端研究项目</h2>
            <p>
              通过高校 <code>.edu.cn</code> 或受邀邮箱登录后，项目工程、问卷修订历史、共享团队权限与赛队 5,000 点算力额度将在账号内自动同步保存。
            </p>
            <div className="hosted-actions">
              <Link className="hosted-primary" href="/login">
                使用邮箱登录
                <AtelierGlyph name="arrow-right" size={14} variant="outline" />
              </Link>
              <Link className="hosted-secondary" href="/services">
                查看算力与积分说明
              </Link>
            </div>
          </section>
        </div>

        <div className="hosted-section-title" style={{ marginTop: 28 }}>
          <h2>国赛高分论证母型快捷入口 <small>205 篇语料提炼</small></h2>
        </div>
        <div className="hosted-tier-grid">
          {PROJECTS_BLUEPRINTS.map(bp => (
            <Link key={bp.title} href="/agent" className="hosted-tier-card hosted-tier-link">
              <div className="hosted-tier-top">
                <AtelierGlyph name={bp.icon} variant="tile" size={18} />
                <span className="hosted-tier-badge">{bp.tag}</span>
              </div>
              <h3>{bp.title}</h3>
              <p>{bp.desc}</p>
              <span className="hosted-tier-cta">在研究台套用骨架 →</span>
            </Link>
          ))}
        </div>
      </div>
    );
  }
  return children;
}
