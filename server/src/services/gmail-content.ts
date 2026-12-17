import type { gmail_v1 } from 'googleapis';

export const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_CONTENT_VERSION = 3;
export const MAX_GMAIL_TEXT = 16_000;

export function gmailDecisionText(meta: { snippet: string; classificationText?: string }): string {
  return meta.classificationText ?? meta.snippet;
}

export function hasGmailReadAccess(preferences: unknown): boolean {
  return Boolean(preferences && typeof preferences === 'object'
    && 'gmailReadAccessVersion' in preferences && preferences.gmailReadAccessVersion === 1);
}

function decodeEntities(text: string): string {
  const names: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (original: string, name: string) => {
    if (!name.startsWith('#')) return names[name.toLowerCase()] || original;
    const point = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  });
}

/** Bounded, in-memory MIME extraction. Attachment data is never requested. */
export function gmailMessageText(payload: gmail_v1.Schema$MessagePart | undefined): string {
  let parts = 0;
  const walk = (part: gmail_v1.Schema$MessagePart, depth: number): { plain: string; html: string } => {
    if (++parts > 100 || depth > 10 || part.filename
      || part.headers?.some(header => header.name?.toLowerCase() === 'content-disposition' && /^attachment\b/i.test(header.value || ''))) return { plain: '', html: '' };
    if (part.mimeType?.startsWith('multipart/')) {
      const texts = (part.parts || []).slice(0, 100).map(child => walk(child, depth + 1));
      return { plain: texts.map(text => text.plain).filter(Boolean).join('\n').slice(0, MAX_GMAIL_TEXT),
        html: texts.map(text => text.html).filter(Boolean).join('\n').slice(0, MAX_GMAIL_TEXT) };
    }
    if (!['text/plain', 'text/html'].includes(part.mimeType || '') || !part.body?.data || part.body.data.length > 256_000) return { plain: '', html: '' };
    const charset = part.headers?.find(header => header.name?.toLowerCase() === 'content-type')?.value?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1] || 'utf-8';
    let text: string;
    try { text = new TextDecoder(charset).decode(Buffer.from(part.body.data, 'base64url')).slice(0, MAX_GMAIL_TEXT); }
    catch { return { plain: '', html: '' }; }
    if (part.mimeType === 'text/plain') return { plain: text, html: '' };
    text = text.split(/<blockquote\b|<(?:div|section)\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:gmail_quote|yahoo_quoted)\b/i)[0];
    text = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<(?:br\b[^>]*|\/\s*(?:p|div|li|tr|h[1-6]))\s*>/gi, '\n').replace(/<[^>]*>/g, ' ');
    return { plain: '', html: decodeEntities(text) };
  };
  if (!payload) return '';
  const text = walk(payload, 0);
  return (text.plain.trim() || text.html.trim()).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').slice(0, MAX_GMAIL_TEXT);
}
