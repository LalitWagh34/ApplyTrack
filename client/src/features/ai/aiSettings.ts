import { applicationsCache } from '../applications/cache/applicationsCache.js';

export type AiProvider = 'groq' | 'openai' | 'anthropic' | 'gemini' | 'compatible';
export type AiOptions = { mode: 'free' | 'template' } | {
  mode: 'byok'; provider: AiProvider; apiKey: string; model: string; baseUrl?: string;
};
let active: { session: NonNullable<ReturnType<typeof applicationsCache.getSession>>; options: AiOptions } | undefined;
function owner() {
  const session = applicationsCache.getSession();
  if (!session) throw new Error('Sign in before configuring AI.');
  return session;
}
function vaultKey(userId: string) { return `applytrack_ai_vault:v1:${encodeURIComponent(userId)}`; }
function modeKey(userId: string) { return `applytrack_ai_mode:v1:${encodeURIComponent(userId)}`; }
function base64(value: Uint8Array) { return btoa(String.fromCharCode(...value)); }
function bytes(value: string) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
async function keyFor(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  if (!globalThis.crypto?.subtle) throw new Error('Encrypted device storage requires HTTPS or localhost.');
  if (passphrase.length < 10) throw new Error('Use a separate passphrase with at least 10 characters.');
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
function validOptions(value: unknown): value is Extract<AiOptions, { mode: 'byok' }> {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return item.mode === 'byok' && ['groq', 'openai', 'anthropic', 'gemini', 'compatible'].includes(String(item.provider))
    && typeof item.apiKey === 'string' && item.apiKey.length > 0 && item.apiKey.length <= 2048
    && typeof item.model === 'string' && item.model.length > 0 && item.model.length <= 150
    && (item.baseUrl === undefined || typeof item.baseUrl === 'string');
}
export const aiSettings = {
  notifyUsageUpdated(): void {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('applytrack-ai-usage-changed'));
  },
  get(): AiOptions {
    if (active && !applicationsCache.isSameSession(active.session)) active = undefined;
    if (active) return { ...active.options };
    try {
      const mode = localStorage.getItem(modeKey(owner().userId));
      return { mode: mode === 'byok' || mode === 'template' || this.hasSaved() ? 'template' : 'free' };
    } catch { return { mode: 'template' }; }
  },
  set(options: AiOptions): void {
    if (options.mode === 'byok' && !validOptions(options)) throw new Error('Enter a provider, model, and API key.');
    active = { session: owner(), options: { ...options } };
    try { localStorage.setItem(modeKey(active.session.userId), options.mode); } catch { /* Tab-only settings still work. */ }
  },
  lock(): void {
    const session = applicationsCache.getSession();
    active = session ? { session, options: { mode: 'template' } } : undefined;
  },
  hasSaved(): boolean {
    try { return Boolean(localStorage.getItem(vaultKey(owner().userId))); } catch { return false; }
  },
  forget(): void {
    localStorage.removeItem(vaultKey(owner().userId));
    this.lock();
  },
  async saveEncrypted(passphrase: string): Promise<void> {
    const session = owner();
    const options = this.get();
    if (options.mode !== 'byok') throw new Error('Apply your BYOK settings first.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFor(passphrase, salt);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv,
      additionalData: new TextEncoder().encode(session.userId) }, key, new TextEncoder().encode(JSON.stringify(options)));
    if (!applicationsCache.isSameSession(session)) throw new Error('Account changed. Settings were not saved.');
    localStorage.setItem(vaultKey(session.userId), JSON.stringify({ v: 1, salt: base64(salt), iv: base64(iv), data: base64(new Uint8Array(data)) }));
  },
  async unlock(passphrase: string): Promise<AiOptions> {
    const session = owner();
    try {
      const raw = localStorage.getItem(vaultKey(session.userId));
      if (!raw || raw.length > 20_000) throw new Error();
      const vault = JSON.parse(raw) as { v: number; salt: string; iv: string; data: string };
      if (vault.v !== 1) throw new Error();
      const key = await keyFor(passphrase, bytes(vault.salt));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(vault.iv),
        additionalData: new TextEncoder().encode(session.userId) }, key, bytes(vault.data));
      const options = JSON.parse(new TextDecoder().decode(plain)) as unknown;
      if (!validOptions(options) || !applicationsCache.isSameSession(session)) throw new Error();
      this.set(options);
      return options;
    } catch { throw new Error('Unable to unlock. Check the passphrase and current account.'); }
  }
};
