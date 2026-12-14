'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { parseSession } from '@evix/shared';
import { errorMessage, hostedRequest } from '@/components/hosted/api-client';
import { isEduCnEmail, parseAdmissionPolicy, type AdmissionPolicyView } from '@/components/hosted/HostedLogin';
import { useHostedSession } from '@/components/hosted/HostedSession';
import { HostedReceipt } from '@/components/hosted/HostedFrame';
import { AtelierGlyph } from '@/components/icons/AtelierGlyph';
import { useContentReveal, useKeyedListMotion } from '@/components/motion/useWorkspaceMotion';

const RESEND_SECONDS = 60;

function sanitizeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/login')) return null;
  return trimmed;
}

function SearchParamsRedirectSync({ onResolved }: { onResolved: (path: string | null) => void }) {
  const searchParams = useSearchParams();
  const nextParam = sanitizeNextPath(searchParams.get('next'));
  useEffect(() => {
    onResolved(nextParam);
  }, [nextParam, onResolved]);
  return null;
}

const subscribeNoop = () => () => {};

function readLocationNext(): string | null {
  try {
    return sanitizeNextPath(new URLSearchParams(window.location.search).get('next'));
  } catch {
    return null;
  }
}

export default function LoginClient() {
  const auth = useHostedSession();
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState('');
  const [pledged, setPledged] = useState(true);
  const [policy, setPolicy] = useState<AdmissionPolicyView>({ allowEduCnSelfSignup: false, defaultTrialCredits: 0 });
  const [resendCooldown, setResendCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [queryNext, setQueryNext] = useState<string | null>(null);
  const locationNext = useSyncExternalStore(subscribeNoop, readLocationNext, () => null);
  const sentEmail = useRef('');
  const codeInputRef = useRef<HTMLInputElement>(null);
  const autoSubmittedKey = useRef('');

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void hostedRequest('/api/auth/admission-policy')
        .then(raw => {
          if (active) setPolicy(parseAdmissionPolicy(raw));
        })
        .catch(() => {});
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!challenge) {
      autoSubmittedKey.current = '';
      return;
    }
    const frame = window.requestAnimationFrame(() => codeInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [challenge]);

  const eduEligible = policy.allowEduCnSelfSignup && isEduCnEmail(email);
  const destination = queryNext ?? locationNext ?? '/agent';
  const fromAgent = destination === '/agent' || destination.startsWith('/agent/') || destination.startsWith('/agent?') || destination.startsWith('/agent#');

  const steps = useKeyedListMotion<HTMLDivElement>({
    ids: ['email', 'verify', 'project'],
    activeId: challenge ? 'verify' : 'email',
  });
  const codeLabel = useContentReveal<HTMLSpanElement>({ token: challenge || null });

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!pledged) {
      setError('请先勾选确认学术诚信与一手数据真实性承诺。');
      return;
    }
    if (challenge && resendCooldown > 0) return;
    setBusy(true);
    setError('');
    try {
      const normalized = email.trim().toLowerCase();
      const result = (await hostedRequest('/api/auth/code', {
        method: 'POST',
        body: { email: normalized, ...(invite.trim() ? { inviteCode: invite.trim() } : {}) },
      })) as { challengeId?: unknown };
      if (typeof result.challengeId !== 'string') throw Error('验证码请求未收到可核对的回执。');
      sentEmail.current = normalized;
      setChallenge(result.challengeId);
      setResendCooldown(RESEND_SECONDS);
      setCode('');
      setNotice(
        eduEligible
          ? '已识别高校 .edu.cn 邮箱，验证码已发送（十分钟内有效；60 秒后可重新获取）。'
          : '受邀邮箱或凭有效邀请码注册的邮箱将收到验证码，十分钟内有效；60 秒后可重新获取。',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitVerification(targetCode: string) {
    if (!pledged) {
      setError('请先勾选确认学术诚信与一手数据真实性承诺。');
      return;
    }
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (sentEmail.current !== email.trim().toLowerCase()) throw Error('邮箱已经改变，请重新获取验证码。');
      if (!/^\d{6}$/.test(targetCode)) throw Error('请输入六位验证码。');
      const value = parseSession(
        await hostedRequest('/api/auth/verify', {
          method: 'POST',
          body: { challengeId: challenge, code: targetCode },
        }),
      );
      auth.accept(value);
      await auth.refresh();
      auth.announce();
      setCode('');
      auth.navigate(destination);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    await submitVerification(code);
  }

  const resendLocked = Boolean(challenge) && resendCooldown > 0;

  return (
    <section className="hosted-login-card">
      <Suspense fallback={null}>
        <SearchParamsRedirectSync onResolved={setQueryNext} />
      </Suspense>
      <div className="hosted-login-intro">
        <span className="hosted-kicker">证见 EVI-X</span>
        <h2>让研究有据可循。</h2>
        <p>登录证见 EVI-X 账号后管理团队项目、保存问卷与报告版本，并按积分直接调用平台统一算力。</p>
        <div className="hosted-steps" ref={steps}>
          <i className="hosted-step-marker" data-motion-marker aria-hidden="true" hidden />
          <span data-motion-id="email" data-active={!challenge} aria-current={!challenge ? 'step' : undefined}>
            01 邮箱与准入
          </span>
          <span data-motion-id="verify" data-active={!!challenge} aria-current={challenge ? 'step' : undefined}>
            02 验证身份
          </span>
          <span data-motion-id="project">{fromAgent ? '03 返回研究主工作台' : '03 进入研究工作区'}</span>
        </div>
        {fromAgent && (
          <p className="hosted-small" style={{ marginTop: 12 }}>
            验证完成后将直接返回 <Link href={destination}>证见 EVI-X 研究主工作台</Link>。
          </p>
        )}
      </div>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
          <AtelierGlyph name="prism" variant="tile" size={18} />
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--wb-text)' }}>邮箱验证码登录 / 自助注册</div>
            <div style={{ fontSize: 12, color: 'var(--wb-muted)' }}>免记忆密码 · 高校邮箱直通 · 赛队项目云端同步</div>
          </div>
        </div>
        {policy.allowEduCnSelfSignup && (
          <p className="hosted-notice" role="status" data-testid="edu-cn-admission-banner">
            高校师生自助准入已开启：持有 .edu.cn 教育网邮箱可免邀请码直接获取验证码注册
            {policy.defaultTrialCredits > 0 ? `，新建赛队默认获赠 ${policy.defaultTrialCredits} 点初始研究额度。` : '。'}
          </p>
        )}
        <form onSubmit={send} aria-busy={busy}>
          <label>
            邮箱
            <input
              type="email"
              value={email}
              maxLength={254}
              autoComplete="email"
              placeholder="name@university.edu.cn"
              required
              disabled={busy}
              onChange={e => {
                setEmail(e.target.value);
                setChallenge('');
                setResendCooldown(0);
                setNotice('');
              }}
            />
          </label>
          <label>
            {eduEligible ? '邀请码（已识别 .edu.cn 高校邮箱，可免填）' : '邀请码（非高校自助准入首次注册时填写）'}
            <input
              value={invite}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              placeholder={eduEligible ? '高校邮箱免填邀请码' : '例如 ABCD-EFGH-JKMN'}
              disabled={busy}
              onChange={e => {
                setInvite(e.target.value);
                setChallenge('');
                setResendCooldown(0);
                setNotice('');
              }}
            />
          </label>
          <div className="hosted-notice" data-testid="academic-integrity-pledge">
            <label>
              <input
                type="checkbox"
                checked={pledged}
                disabled={busy}
                onChange={e => {
                  setPledged(e.target.checked);
                  if (e.target.checked) setError('');
                }}
              />
              学术诚信与一手数据承诺：本人承诺遵守全国大学生市场调查与分析大赛学术规范，平台生成的模拟预测试样本仅用于问卷信效度探针与流程检验，绝不冒充真实受访者一手抽样数据提交评审。
            </label>
          </div>
          <button
            type="submit"
            className="hosted-primary"
            style={{ width: '100%' }}
            data-pending={busy || undefined}
            disabled={busy || !email.trim() || resendLocked || !pledged}
          >
            {busy
              ? '正在处理…'
              : challenge
                ? resendCooldown > 0
                  ? `重新获取验证码（${resendCooldown}s）`
                  : '重新获取验证码'
                : '获取验证码'}
          </button>
        </form>
        {challenge && (
          <form onSubmit={verify} aria-busy={busy}>
            <label>
              <span ref={codeLabel}>六位验证码（粘贴短信或邮件后自动识别验证）</span>
              <input
                ref={codeInputRef}
                value={code}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                disabled={busy}
                onPaste={e => {
                  const raw = e.clipboardData?.getData('text') || '';
                  if (!raw) return;
                  const exactSix = raw.match(/(?<!\d)\d{6}(?!\d)/gu);
                  const digitsOnly = raw.replace(/\D+/gu, '');
                  const extracted = exactSix?.length === 1 ? exactSix[0] : digitsOnly.length === 6 ? digitsOnly : '';
                  if (!extracted) return;
                  e.preventDefault();
                  setCode(extracted);
                  if (pledged && !busy && challenge) {
                    const attemptKey = `${challenge}:${extracted}`;
                    if (autoSubmittedKey.current !== attemptKey) {
                      autoSubmittedKey.current = attemptKey;
                      void submitVerification(extracted);
                    }
                  }
                }}
                onChange={e => {
                  const cleaned = e.target.value.replace(/\D+/gu, '').slice(0, 6);
                  setCode(cleaned);
                  if (cleaned.length === 6 && pledged && !busy && challenge) {
                    const attemptKey = `${challenge}:${cleaned}`;
                    if (autoSubmittedKey.current !== attemptKey) {
                      autoSubmittedKey.current = attemptKey;
                      void submitVerification(cleaned);
                    }
                  }
                }}
              />
            </label>
            <button type="submit" className="hosted-primary" data-pending={busy || undefined} disabled={busy || code.length !== 6 || !pledged}>
              {fromAgent ? '验证并返回研究工作台' : '验证并进入'}
            </button>
          </form>
        )}
        <HostedReceipt text={notice} />
        <HostedReceipt text={error} tone="alert" />
        <p className="hosted-small">
          {policy.allowEduCnSelfSignup
            ? '支持全国高校 .edu.cn 邮箱自助验证注册，其他邮箱凭邀请码加入；已注册的证见 EVI-X 账号直接用邮箱登录。'
            : '内测仅限受邀邮箱或持有邀请码的新成员。已注册的证见 EVI-X 账号直接用邮箱登录；未收到验证码时，请核对邮箱与邀请码，或联系管理员。'}
        </p>
      </div>
    </section>
  );
}
