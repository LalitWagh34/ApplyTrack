import React from 'react';
import { KeyRound, LockKeyhole, Sparkles } from 'lucide-react';
import type { AiOptions, AiProvider } from './aiSettings.js';

export interface AiUsage { used: number; limit: number }
export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  groq: 'Groq', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', compatible: 'Compatible API'
};
export function parseAiUsage(value: unknown): AiUsage | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  return typeof data.used === 'number' && Number.isSafeInteger(data.used) && data.used >= 0
    && typeof data.limit === 'number' && Number.isSafeInteger(data.limit) && data.limit >= 0
    ? { used: data.used, limit: data.limit } : null;
}

export function AiAllowanceCard({ usage, loading }: { usage: AiUsage | null; loading: boolean }) {
  const remaining = usage ? Math.max(0, usage.limit - usage.used) : 0;
  const percent = usage && usage.limit > 0 ? Math.min(100, Math.round(usage.used / usage.limit * 100)) : 0;
  return <div className="ai-allowance-card" data-exhausted={Boolean(usage && remaining === 0)}>
    <div className="ai-card-heading"><span><Sparkles size={14} />Your daily allowance</span><span>SHARED AI</span></div>
    {usage ? <>
      <div className="ai-allowance-count"><strong>{remaining}</strong><span>{remaining === 1 ? 'request remaining' : 'requests remaining'}</span><small>{usage.used} / {usage.limit} used</small></div>
      <div className="ai-allowance-meter" role="progressbar" aria-label="Daily shared AI requests used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${usage.used} of ${usage.limit} requests used`}><span style={{ width: `${percent}%` }} /></div>
      <p>{usage.limit === 0 ? 'Shared AI is disabled. Use your own key or templates.' : remaining === 0 ? 'Allowance used. Choose your own key or templates to continue.' : 'Drafts and resume parsing share this allowance.'}</p>
    </> : <div className="ai-allowance-placeholder" role="status">{loading ? 'Loading your allowance…' : 'Allowance unavailable. Your settings are still available.'}</div>}
    <span className="ai-card-footnote">Resets at 00:00 UTC. Shared capacity also applies.</span>
  </div>;
}

export function AiKeyStatus({ mode, provider, saved }: { mode: AiOptions['mode']; provider?: AiProvider; saved: boolean }) {
  const unlocked = mode === 'byok';
  const providerLabel = unlocked && provider ? AI_PROVIDER_LABELS[provider] : mode === 'free' ? 'ApplyTrack · Groq' : 'Templates only';
  return <div className="ai-key-status" data-unlocked={unlocked}>
    <span className="ai-key-status-icon" aria-hidden="true">{unlocked ? <KeyRound size={18} /> : <LockKeyhole size={18} />}</span>
    <div><span className="ai-card-eyebrow">CURRENTLY APPLIED</span><strong>{providerLabel}</strong>
      <p>{unlocked ? saved ? 'Key active in this tab. Device vault stays encrypted.' : 'Key held in this tab. No device vault saved.' : saved ? 'Your device vault is locked. Unlock it to use that key.' : 'No personal API key is saved on this device.'}</p>
    </div>
    <span className="ai-key-badge">{unlocked ? 'Key active' : saved ? 'Vault locked' : 'No saved key'}</span>
  </div>;
}
