import React, { useEffect, useState } from 'react';
import { aiSettings, AiOptions, AiProvider } from './aiSettings.js';
import { API_BASE_URL } from '../../config/api.config.js';
import { AiAllowanceCard, AiKeyStatus, AiUsage, parseAiUsage } from './AiStatusCards.js';
import { FileText, KeyRound, LockKeyhole, Sparkles } from 'lucide-react';

export function AiSettingsPanel({ userId }: { userId: string }) {
  const [mode, setMode] = useState<AiOptions['mode']>('free');
  const [provider, setProvider] = useState<AiProvider>('groq');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeKind, setNoticeKind] = useState<'success' | 'error'>('success');
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const load = (value: AiOptions) => {
    setMode(value.mode); setApiKey(value.mode === 'byok' ? value.apiKey : '');
    setModel(value.mode === 'byok' ? value.model : ''); setProvider(value.mode === 'byok' ? value.provider : 'groq');
    setBaseUrl(value.mode === 'byok' ? value.baseUrl || '' : '');
  };
  useEffect(() => {
    load(aiSettings.get()); setSaved(aiSettings.hasSaved()); setPassphrase(''); setNotice('');
    let current = true;
    let latestRefresh = 0;
    setUsage(null);
    setUsageLoading(true);
    const refresh = () => { const token = localStorage.getItem('applytrack_token'); const refreshId = ++latestRefresh; void fetch(`${API_BASE_URL}/ai/usage`, { cache: 'no-store', headers: { Authorization: `Bearer ${token || ''}` } })
      .then(async response => {
        if (!response.ok) return;
        const result = await response.json() as { data?: unknown };
        if (current && refreshId === latestRefresh && token === localStorage.getItem('applytrack_token')) setUsage(parseAiUsage(result.data));
      }).catch(() => {}).finally(() => { if (current && refreshId === latestRefresh && token === localStorage.getItem('applytrack_token')) setUsageLoading(false); }); };
    refresh();
    window.addEventListener('applytrack-ai-usage-changed', refresh);
    return () => { current = false; window.removeEventListener('applytrack-ai-usage-changed', refresh); };
  }, [userId]);
  const options = (): AiOptions => mode === 'byok'
    ? { mode, provider, model: model.trim(), apiKey: apiKey.trim(), ...(provider === 'compatible' && { baseUrl: baseUrl.trim() }) } : { mode };
  const run = async (action: () => Promise<string>) => {
    setBusy(true); setNotice('');
    try { setNotice(await action()); setNoticeKind('success'); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to update AI settings.'); setNoticeKind('error'); }
    finally { setBusy(false); }
  };
  const active = aiSettings.get();
  return <section className="ai-settings" aria-labelledby="ai-settings-title" aria-busy={busy}>
    <div className="ai-settings-heading"><span className="ai-section-icon"><Sparkles size={18} /></span><div><h3 id="ai-settings-title">Make every follow-up yours</h3><p>Choose how ApplyTrack helps you write.</p></div></div>
    <AiAllowanceCard usage={usage} loading={usageLoading} />
    <AiKeyStatus mode={active.mode} provider={active.mode === 'byok' ? active.provider : undefined} saved={saved} />
    <div className="ai-mode-heading"><h4>Generation mode</h4><p>Your selection takes effect when you apply it.</p></div>
    <div className="ai-mode-options" role="group" aria-label="Generation mode">
      <button type="button" className="ai-mode-option" aria-pressed={mode === 'free'} disabled={busy} onClick={() => setMode('free')}><Sparkles size={17} /><strong>Free allowance</strong><span>Shared Groq access</span></button>
      <button type="button" className="ai-mode-option" aria-pressed={mode === 'byok'} disabled={busy} onClick={() => setMode('byok')}><KeyRound size={17} /><strong>My own key</strong><span>Your provider & model</span></button>
      <button type="button" className="ai-mode-option" aria-pressed={mode === 'template'} disabled={busy} onClick={() => setMode('template')}><FileText size={17} /><strong>Templates</strong><span>No AI requests</span></button>
    </div>
    {mode === 'byok' && <>
      <label>Provider<select value={provider} onChange={event => { setProvider(event.target.value as AiProvider); setApiKey(''); setModel(''); setBaseUrl(''); }}>
        <option value="groq">Groq</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Google Gemini</option><option value="compatible">OpenAI-compatible API</option>
      </select></label>
      <label>Model ID<input value={model} maxLength={150} onChange={event => setModel(event.target.value)} placeholder="Exact model ID from your provider" /></label>
      {provider === 'compatible' && <label>HTTPS API base URL<input type="url" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} placeholder="https://provider.example/v1" /></label>}
      <label>API key<input type="password" autoComplete="off" spellCheck={false} value={apiKey} maxLength={2048} onChange={event => setApiKey(event.target.value)} /></label>
      <p>Your key passes through ApplyTrack’s backend to your selected provider for each request and is not saved on the server. Provider charges may apply.</p>
      <button type="button" disabled={busy || !apiKey || !model} onClick={() => { void run(async () => {
        const response = await fetch(`${API_BASE_URL}/ai/test`, { method: 'POST', headers: {
          'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('applytrack_token') || ''}`
        }, body: JSON.stringify(options()) });
        const result = await response.json() as { error?: string; message?: string };
        if (!response.ok) throw new Error(result.message || result.error || 'Connection test failed.');
        return 'Provider connection verified.';
      }); }}>Test connection (uses your provider)</button>
    </>}
    <button type="button" className="ai-apply-button" disabled={busy} onClick={() => { void run(async () => {
      aiSettings.set(options()); return 'Generation settings applied for this tab.';
    }); }}>Apply for this tab</button>
    <details className="ai-vault" open={saved || mode === 'byok'}>
      <summary><LockKeyhole size={15} />Device key vault <span>Optional</span></summary>
      <p>Keys are encrypted with a separate passphrase. Unlock after a reload. Encryption cannot protect an unlocked key from malicious scripts. Locking selects templates, never the shared key.</p>
      <label>Vault passphrase<input type="password" autoComplete="off" value={passphrase} onChange={event => setPassphrase(event.target.value)} /></label>
      <p className="ai-vault-hint">Use a separate passphrase with at least 10 characters.</p>
      <div className="ai-settings-actions">
        <button type="button" disabled={busy || mode !== 'byok' || passphrase.length < 10} onClick={() => { void run(async () => {
          aiSettings.set(options()); await aiSettings.saveEncrypted(passphrase); setPassphrase(''); setSaved(true); return 'Encrypted key saved on this device.';
        }); }}>Save encrypted</button>
        <button type="button" disabled={busy || !saved || passphrase.length < 10} onClick={() => { void run(async () => {
          load(await aiSettings.unlock(passphrase)); setPassphrase(''); return 'Saved key unlocked for this tab.';
        }); }}>Unlock saved key</button>
        <button type="button" disabled={busy || active.mode !== 'byok'} onClick={() => { aiSettings.lock(); load(aiSettings.get()); setPassphrase(''); setNoticeKind('success'); setNotice('Key locked. Templates selected.'); }}>Lock key</button>
        {saved && <button type="button" disabled={busy} onClick={() => { void run(async () => {
          aiSettings.forget(); load(aiSettings.get()); setSaved(false); setPassphrase(''); return 'Saved key removed from this device.';
        }); }}>Forget saved key</button>}
      </div>
    </details>
    {notice && <p className="ai-settings-notice" data-kind={noticeKind} role={noticeKind === 'error' ? 'alert' : 'status'}>{notice}</p>}
  </section>;
}
