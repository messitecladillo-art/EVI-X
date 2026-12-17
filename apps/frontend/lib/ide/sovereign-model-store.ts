/**
 * Browser sessionStorage-only Sovereign BYOK (Bring-Your-Own-Key) Model Store.
 *
 * Security invariants:
 * - Strictly stored in `window.sessionStorage` (cleared automatically on tab close).
 * - Never persisted to `localStorage`, IndexedDB, Postgres, or project JSON exports.
 * - Transmitted only to same-origin stateless routes (`/api/reports/byok-*`).
 */

export type SovereignProviderId =
  | 'deepseek'
  | 'gemini'
  | 'openai'
  | 'qwen'
  | 'openrouter'
  | 'moonshot'
  | 'zhipu'
  | 'siliconflow'
  | 'ollama'
  | 'vllm-local';

export interface SovereignByokConfig {
  enabled: boolean;
  provider: SovereignProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
  label: string;
}

export interface SovereignProviderPreset {
  id: SovereignProviderId;
  name: string;
  baseUrl: string;
  defaultModel: string;
  isLocal: boolean;
  hint: string;
}

export const SOVEREIGN_PROVIDER_PRESETS: ReadonlyArray<SovereignProviderPreset> = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    isLocal: false,
    hint: '高性价比中文学术长文精修首选（deepseek-chat / deepseek-reasoner）',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    isLocal: false,
    hint: '超长上下文多章统筹与红队严苛审稿（OpenAI 兼容接口）',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    isLocal: false,
    hint: '结构化方法论推演与英文文献综译',
  },
  {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    isLocal: false,
    hint: '国内高速直连，擅长中文政策语境与国赛学术范式',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat',
    isLocal: false,
    hint: '单密钥自由切换 Claude / GPT / Gemini / DeepSeek 旗舰集群',
  },
  {
    id: 'ollama',
    name: '本地 Ollama (零费用)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:14b',
    isLocal: true,
    hint: '100% 离线隐私零外泄，仅连接本机环回 127.0.0.1',
  },
  {
    id: 'vllm-local',
    name: '本地 vLLM + 国赛 LoRA',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'evix-core-14b',
    isLocal: true,
    hint: '挂载自训练正大杯国奖风格 LoRA 权重直出',
  },
];

const SESSION_KEY = 'evix.sovereign.byok.v1';

export function loadSovereignByokConfig(): SovereignByokConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SovereignByokConfig>;
    if (!parsed || typeof parsed.provider !== 'string' || typeof parsed.model !== 'string') {
      return null;
    }
    return {
      enabled: Boolean(parsed.enabled),
      provider: parsed.provider as SovereignProviderId,
      baseUrl: String(parsed.baseUrl || ''),
      model: String(parsed.model || ''),
      apiKey: String(parsed.apiKey || ''),
      label: String(parsed.label || parsed.model || parsed.provider),
    };
  } catch {
    return null;
  }
}

export function saveSovereignByokConfig(cfg: SovereignByokConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore private-mode storage quota errors
  }
}

export function clearSovereignByokConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore
  }
}

export function getActiveSovereignByok(): SovereignByokConfig | null {
  const cfg = loadSovereignByokConfig();
  if (!cfg || !cfg.enabled || !cfg.model.trim() || !cfg.baseUrl.trim()) return null;
  const preset = SOVEREIGN_PROVIDER_PRESETS.find(p => p.id === cfg.provider);
  if (!preset?.isLocal && cfg.apiKey.trim().length < 8) return null;
  return cfg;
}

export async function pingSovereignByok(cfg: Pick<SovereignByokConfig, 'provider' | 'baseUrl' | 'model' | 'apiKey'>): Promise<{
  ok: boolean;
  latencyMs?: number;
  message: string;
}> {
  try {
    const res = await fetch('/api/reports/byok-ping', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ byok: cfg }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      latencyMs?: number;
      replyPreview?: string;
      error?: { message?: string };
    };
    if (!res.ok || !json.ok) {
      return { ok: false, message: json.error?.message || `连通性校验失败（HTTP ${res.status}）` };
    }
    return {
      ok: true,
      latencyMs: json.latencyMs,
      message: `已连通 ${cfg.model}（耗时 ${json.latencyMs ?? 0} ms，响应：${json.replyPreview || 'OK'}）`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '网络请求异常' };
  }
}

export async function runByokSelectionViaBackend(params: {
  byok: SovereignByokConfig;
  action: 'rewrite' | 'deai' | 'qa';
  sectionTitle: string;
  selectedText: string;
  topic?: string;
  userInstruction?: string;
  lockedStatsSummary?: string;
  signal?: AbortSignal;
}): Promise<{
  applied: boolean;
  rewrittenText: string;
  critique: string;
  summary: string;
  engine: string;
} | null> {
  try {
    const res = await fetch('/api/reports/byok-selection', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        byok: {
          provider: params.byok.provider,
          baseUrl: params.byok.baseUrl,
          model: params.byok.model,
          apiKey: params.byok.apiKey,
        },
        action: params.action,
        sectionTitle: params.sectionTitle,
        selectedText: params.selectedText,
        topic: params.topic ?? '',
        userInstruction: params.userInstruction ?? '',
        lockedStatsSummary: params.lockedStatsSummary ?? '',
      }),
      signal: params.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      applied?: boolean;
      rewrittenText?: string;
      critique?: string;
      summary?: string;
      engine?: string;
    };
    return {
      applied: Boolean(data.applied),
      rewrittenText: String(data.rewrittenText ?? ''),
      critique: String(data.critique ?? ''),
      summary: String(data.summary ?? ''),
      engine: String(data.engine ?? 'byok'),
    };
  } catch {
    return null;
  }
}
