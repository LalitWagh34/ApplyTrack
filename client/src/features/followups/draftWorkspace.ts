import { applicationsCache } from '../applications/cache/applicationsCache.js';
import type { FollowUpDraft } from './types/followup.types.js';

export type DraftTone = 'polite_nudge' | 'value_add' | 'polite_breakup';
export interface DraftSnapshot {
  draft: FollowUpDraft;
  tone: DraftTone;
  edited: boolean;
  requestId: string;
  expectedFollowUpCount: number;
  expectedVersion?: number;
}
let owner: ReturnType<typeof applicationsCache.getSession> = null;
const drafts = new Map<string, DraftSnapshot>();
function current() {
  if (!owner || !applicationsCache.isSameSession(owner)) {
    drafts.clear();
    owner = applicationsCache.getSession();
  }
  return owner;
}
export const draftWorkspace = {
  read(id: string): DraftSnapshot | null {
    return current() ? drafts.get(id) ?? null : null;
  },
  save(id: string, snapshot: DraftSnapshot): void {
    if (!current()) return;
    drafts.delete(id);
    drafts.set(id, snapshot);
    if (drafts.size > 20) drafts.delete(drafts.keys().next().value as string);
  },
  forget(id: string): void { current(); drafts.delete(id); }
};

export function templateDraft(company: string, role: string, tone: DraftTone, threadId = ''): FollowUpDraft {
  const subject = tone === 'polite_breakup' ? `Final check-in: ${role} at ${company}` : `Following up: ${role} at ${company}`;
  const message = tone === 'value_add'
    ? `I’m following up on my application for the ${role} role at ${company}. I’d welcome the opportunity to discuss how my experience could contribute to your team. Please let me know if any additional information would help your review.`
    : tone === 'polite_breakup'
      ? `I wanted to check in one last time on my application for the ${role} role at ${company}. If there are any updates, I’d appreciate hearing from you. Thank you for your time and consideration.`
      : `I’m following up on my application for the ${role} role at ${company}. Are there any updates on the review process or next steps? Please let me know if you need any additional information.`;
  return { subject, body: `Hi team,\n\n${message}\n\nBest regards,`, threadId, isAiGenerated: false };
}

export async function copyDraftText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* Use the clipboard fallback below. */ }
  const previous = document.activeElement;
  const input = document.createElement('textarea');
  input.value = text; input.readOnly = true;
  input.style.cssText = 'position:fixed;left:-9999px;opacity:0';
  try {
    document.body.appendChild(input); input.focus(); input.select(); input.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch { return false; }
  finally { input.remove(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); }
}
