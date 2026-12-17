'use client';

import { useEffect, useState } from 'react';
import {
  clearSovereignByokConfig,
  loadSovereignByokConfig,
  pingSovereignByok,
  saveSovereignByokConfig,
  SOVEREIGN_PROVIDER_PRESETS,
  type SovereignByokConfig,
  type SovereignProviderId,
} from '@/lib/ide/sovereign-model-store';

type Props = {
  open: boolean;
  onClose: () => void;
  onChanged: (active: SovereignByokConfig | null) => void;
  onOpenHostedServices?: () => void;
};

export default function IdeModelVaultPopover({
  open,
  onClose,
  onChanged,
  onOpenHostedServices,
}: Props) {
  const [provider, setProvider] = useState<SovereignProviderId>('deepseek');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const saved = loadSovereignByokConfig();
    if (saved) {
      setProvider(saved.provider);
      setBaseUrl(saved.baseUrl);
      setModel(saved.model);
      setApiKey(saved.apiKey);
      setEnabled(saved.enabled);
    }
    setStatus(null);
  }, [open]);

  if (!open) return null;

  const activePreset =
    SOVEREIGN_PROVIDER_PRESETS.find(p => p.id === provider) ?? SOVEREIGN_PROVIDER_PRESETS[0];

  const handleSelectPreset = (id: SovereignProviderId) => {
    const p = SOVEREIGN_PROVIDER_PRESETS.find(item => item.id === id);
    if (!p) return;
    setProvider(p.id);
    setBaseUrl(p.baseUrl);
    setModel(p.defaultModel);
    setStatus(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setStatus(null);
    try {
      const res = await pingSovereignByok({ provider, baseUrl, model, apiKey });
      setStatus({ ok: res.ok, msg: res.message });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    if (!activePreset.isLocal && apiKey.trim().length < 8) {
      setStatus({ ok: false, msg: '云端模型需填写有效 API Key（本地 Ollama/vLLM 无需密钥）。' });
      return;
    }
    const cfg: SovereignByokConfig = {
      enabled: true,
      provider,
      baseUrl: baseUrl.trim(),
      model: model.trim() || activePreset.defaultModel,
      apiKey: apiKey.trim(),
      label: `${activePreset.name} · ${model.trim() || activePreset.defaultModel}`,
    };
    saveSovereignByokConfig(cfg);
    setEnabled(true);
    onChanged(cfg);
    setStatus({ ok: true, msg: `已启用主权算力「${cfg.label}」（仅驻留当前标签页内存，零数据库入库）。` });
  };

  const handleClear = () => {
    clearSovereignByokConfig();
    setApiKey('');
    setEnabled(false);
    onChanged(null);
    setStatus({ ok: true, msg: '已从当前浏览器会话彻底清除自带 API Key。' });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="主权零入库多模型算力保险箱"
      data-testid="evix-model-vault-dialog"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(15, 23, 42, 0.42)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(640px, 95vw)',
          maxHeight: '90vh',
          overflowY: 'auto',
          borderRadius: 16,
          padding: 22,
          background: 'var(--paper)',
          color: 'var(--ink)',
          border: '1px solid var(--line-strong)',
          boxShadow: '0 24px 64px rgba(15, 23, 42, 0.25)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-soft)' }}>
              SOVEREIGN ZERO-DB BYOK MODEL VAULT
            </div>
            <h3 style={{ margin: '3px 0 0', fontSize: 17, fontWeight: 700 }}>
              主权零入库多模型算力保险箱
            </h3>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ink-soft)' }}>
              无需登录或托管积分：直连自带云端 Key 或本机 Ollama / vLLM LoRA，解锁 5 阶深写与 A4 划词 3 秒去 AI 味精修。密钥仅存于当前标签页 <code>sessionStorage</code>，关闭即焚。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              border: '1px solid var(--line)',
              background: 'transparent',
              color: 'var(--ink)',
              borderRadius: 8,
              padding: '4px 10px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
          {SOVEREIGN_PROVIDER_PRESETS.map(p => {
            const active = p.id === provider;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                style={{
                  padding: '6px 11px',
                  borderRadius: 8,
                  border: active ? '1.5px solid var(--accent)' : '1px solid var(--line)',
                  background: active ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'var(--surface)',
                  color: 'var(--ink)',
                  fontSize: 12,
                  fontWeight: active ? 700 : 500,
                  cursor: 'pointer',
                }}
              >
                {p.name}
              </button>
            );
          })}
        </div>

        <div style={{ fontSize: 12, color: 'var(--ink-soft)', padding: '7px 10px', borderRadius: 8, background: 'var(--surface)' }}>
          {activePreset.hint}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            模型 ID
            <input
              type="text"
              value={model}
              onChange={e => setModel(e.target.value)}
              placeholder={activePreset.defaultModel}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontFamily: 'monospace',
                fontSize: 12.5,
              }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
            接口 Base URL（SSRF 白名单校验）
            <input
              type="text"
              value={baseUrl}
              onChange={e => setBaseUrl(e.target.value)}
              placeholder={activePreset.baseUrl}
              style={{
                padding: '7px 10px',
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--surface)',
                color: 'var(--ink)',
                fontFamily: 'monospace',
                fontSize: 12,
              }}
            />
          </label>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-soft)' }}>
          API Key（{activePreset.isLocal ? '本机 Ollama / vLLM 可留空' : '仅内存会话传递，绝不写入服务端磁盘或日志'}）
          <input
            type="password"
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
            placeholder={activePreset.isLocal ? '本地环回端口可留空' : 'sk-...'}
            autoComplete="off"
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--line)',
              background: 'var(--surface)',
              color: 'var(--ink)',
              fontFamily: 'monospace',
              fontSize: 12.5,
            }}
          />
        </label>

        {status && (
          <div
            role="status"
            style={{
              padding: '9px 12px',
              borderRadius: 9,
              fontSize: 12.5,
              background: status.ok ? 'rgba(15,118,110,0.12)' : 'rgba(185,28,28,0.12)',
              color: status.ok ? '#0F766E' : '#B91C1C',
            }}
          >
            {status.msg}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            {enabled && (
              <button
                type="button"
                onClick={handleClear}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(185,28,28,0.35)',
                  background: 'transparent',
                  color: '#B91C1C',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                清除密钥
              </button>
            )}
            {onOpenHostedServices && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenHostedServices();
                }}
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--ink-soft)',
                  fontSize: 12,
                  textDecoration: 'underline',
                  cursor: 'pointer',
                }}
              >
                查看赛队托管账号页
              </button>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTest()}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: '1px solid var(--line-strong)',
                background: 'transparent',
                color: 'var(--ink)',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: testing ? 'wait' : 'pointer',
              }}
            >
              {testing ? '连通检测中…' : '测试连通性'}
            </button>
            <button
              type="button"
              data-testid="evix-save-byok"
              onClick={handleSave}
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--accent)',
                color: '#FFFFFF',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              启用主权算力
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
