import React, { useEffect, useState } from 'react';
import { aiSettings, AiOptions, AiProvider } from './aiSettings.js';
import { API_BASE_URL } from '../../config/api.config.js';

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
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const load = (value: AiOptions) => {
    setMode(value.mode); setApiKey(value.mode === 'byok' ? value.apiKey : '');
    setModel(value.mode === 'byok' ? value.model : ''); setProvider(value.mode === 'byok' ? value.provider : 'groq');
    setBaseUrl(value.mode === 'byok' ? value.baseUrl || '' : '');
  };
  useEffect(() => {
    load(aiSettings.get()); setSaved(aiSettings.hasSaved()); setPassphrase(''); setNotice('');
    let current = true;
    setUsage(null);
    const refresh = () => { void fetch(`${API_BASE_URL}/ai/usage`, { cache: 'no-store', headers: { Authorization: `Bearer ${localStorage.getItem('applytrack_token') || ''}` } })
      .then(async response => {
        if (!response.ok) return;
        const result = await response.json() as { data?: { used: number; limit: number } };
        if (current && result.data) setUsage(result.data);
      }).catch(() => {}); };
    refresh();
    window.addEventListener('applytrack-ai-usage-changed', refresh);
    return () => { current = false; window.removeEventListener('applytrack-ai-usage-changed', refresh); };
  }, [userId]);
  const options = (): AiOptions => mode === 'byok'
    ? { mode, provider, model: model.trim(), apiKey: apiKey.trim(), ...(provider === 'compatible' && { baseUrl: baseUrl.trim() }) } : { mode };
  const run = async (action: () => Promise<string>) => {
    setBusy(true); setNotice('');
    try { setNotice(await action()); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Unable to update AI settings.'); }
    finally { setBusy(false); }
  };
  return <section className="ai-settings" aria-labelledby="ai-settings-title">
    <h3 id="ai-settings-title">AI provider & allowance</h3>
    <p>{usage ? `${usage.used} / ${usage.limit} shared AI requests used today (UTC).` : 'Shared AI usage is currently unavailable.'} Drafts and resume parsing share this allowance.</p>
    <label>Generation mode<select value={mode} onChange={event => setMode(event.target.value as AiOptions['mode'])}>
      <option value="free">ApplyTrack allowance (Groq)</option><option value="byok">Use my own API key</option><option value="template">Templates only — no AI calls</option>
    </select></label>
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
    <button type="button" disabled={busy} onClick={() => { void run(async () => {
      aiSettings.set(options()); return 'Generation settings applied for this tab.';
    }); }}>Apply for this tab</button>
    <div className="ai-vault">
      <h4>Optional: remember on this device</h4>
      <p>Keys are encrypted with a separate passphrase. Unlock after a reload. Encryption cannot protect an unlocked key from malicious scripts. Locking selects templates, never the shared key.</p>
      <label>Vault passphrase<input type="password" autoComplete="off" value={passphrase} onChange={event => setPassphrase(event.target.value)} /></label>
      <div className="ai-settings-actions">
        <button type="button" disabled={busy || mode !== 'byok'} onClick={() => { void run(async () => {
          aiSettings.set(options()); await aiSettings.saveEncrypted(passphrase); setPassphrase(''); setSaved(true); return 'Encrypted key saved on this device.';
        }); }}>Save encrypted</button>
        <button type="button" disabled={busy || !saved} onClick={() => { void run(async () => {
          load(await aiSettings.unlock(passphrase)); setPassphrase(''); return 'Saved key unlocked for this tab.';
        }); }}>Unlock saved key</button>
        <button type="button" disabled={busy} onClick={() => { aiSettings.lock(); load(aiSettings.get()); setPassphrase(''); setNotice('Key locked. Templates selected.'); }}>Lock key</button>
        {saved && <button type="button" disabled={busy} onClick={() => { void run(async () => {
          aiSettings.forget(); load(aiSettings.get()); setSaved(false); setPassphrase(''); return 'Saved key removed from this device.';
        }); }}>Forget saved key</button>}
      </div>
    </div>
    {notice && <p role="status">{notice}</p>}
  </section>;
}
