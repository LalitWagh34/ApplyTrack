/**
 * Editable follow-up workspace. Templates are local; AI runs only on request.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Copy, Check, X, Send, Sparkles, ExternalLink, RefreshCw } from 'lucide-react';
import { followupsApi, DraftAiUsage } from '../api/followupsApi.js';
import { aiSettings } from '../../ai/aiSettings.js';
import { applicationsCache } from '../../applications/cache/applicationsCache.js';
import { useDialogFocus } from '../../../hooks/useDialogFocus.js';
import { copyDraftText, draftWorkspace, DraftSnapshot, DraftTone, templateDraft } from '../draftWorkspace.js';

interface DraftModalProps {
  applicationId: string | null;
  companyName: string;
  roleTitle: string;
  followUpCount: number;
  applicationVersion?: number;
  threadId?: string;
  isOpen: boolean;
  onClose: () => void;
  onMarkSentSuccess: () => void;
}

function DraftEditor(props: DraftModalProps & { applicationId: string }) {
  const session = useRef(applicationsCache.getSession()).current;
  const alive = useRef(true);
  const [snapshot, setSnapshot] = useState<DraftSnapshot>(() => {
    const saved = draftWorkspace.read(props.applicationId);
    const value = saved
      ?? { draft: templateDraft(props.companyName, props.roleTitle, 'polite_nudge', props.threadId), tone: 'polite_nudge' as const, edited: false, requestId: crypto.randomUUID(), expectedFollowUpCount: props.followUpCount, expectedVersion: props.applicationVersion };
    draftWorkspace.save(props.applicationId, value);
    return value;
  });
  const [busy, setBusy] = useState<'ai' | 'sent' | null>(null);
  const busyRef = useRef(false);
  const [usage, setUsage] = useState<DraftAiUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [feedbackAction, setFeedbackAction] = useState<'ai' | 'copy' | 'sent' | null>(null);
  const [sent, setSent] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [replace, setReplace] = useState<{ kind: 'ai' } | { kind: 'tone'; tone: DraftTone } | { kind: 'new' } | null>(null);
  const mode = aiSettings.get();
  const dialog = useDialogFocus(true, props.onClose, !busy);
  const isCurrent = () => alive.current && applicationsCache.isSameSession(session);
  const persist = (value: DraftSnapshot) => { if (!isCurrent()) return; draftWorkspace.save(props.applicationId, value); setSnapshot(value); setConfirmed(false); };
  const remaining = usage ? Math.max(0, usage.limit - usage.used) : null;
  const draft = snapshot.draft;

  useEffect(() => {
    alive.current = true;
    let latest = 0;
    const refresh = () => {
      const request = ++latest;
      if (aiSettings.get().mode !== 'free') { setUsageLoading(false); return; }
      setUsageLoading(true);
      void followupsApi.getAiUsage().then(value => {
        if (alive.current && applicationsCache.isSameSession(session) && request === latest) setUsage(value);
      }).catch(() => {
        if (alive.current && applicationsCache.isSameSession(session) && request === latest) setUsage(null);
      }).finally(() => {
        if (alive.current && applicationsCache.isSameSession(session) && request === latest) setUsageLoading(false);
      });
    };
    refresh();
    window.addEventListener('applytrack-ai-usage-changed', refresh);
    return () => { alive.current = false; window.removeEventListener('applytrack-ai-usage-changed', refresh); };
  }, [session]);

  const generate = async () => {
    if (busyRef.current || sent) return;
    setFeedbackAction('ai');
    if (!isCurrent()) { setError('Your session changed or expired. Close this draft and sign in again.'); return; }
    if (aiSettings.get().mode === 'template') { setError('Apply an AI provider in Profile → AI settings before generating.'); return; }
    busyRef.current = true; setBusy('ai'); setError(''); setNotice(''); setReplace(null);
    try {
      const generated = await followupsApi.generateDraft(props.applicationId, snapshot.tone);
      if (!isCurrent()) return;
      if (!generated.isAiGenerated) throw new Error('AI did not return a generated draft. Your current text has been kept.');
      persist({ ...snapshot, draft: generated, edited: false });
      setNotice('AI draft ready. Review the details before sending.');
    } catch (reason) {
      if (isCurrent()) setError((reason instanceof Error ? reason.message : 'Unable to generate an AI draft.') + ' Your current draft has been kept.');
    } finally { busyRef.current = false; if (isCurrent()) setBusy(null); }
  };
  const selectTone = (tone: DraftTone) => {
    setFeedbackAction(null);
    persist({ ...snapshot, tone, edited: false, draft: templateDraft(props.companyName, props.roleTitle, tone, draft.threadId || props.threadId) });
    setReplace(null); setNotice('Basic template selected. No AI request was used.'); setError('');
  };
  const copy = async (full: boolean) => {
    setFeedbackAction('copy');
    setError(''); setNotice('');
    const copied = await copyDraftText(full ? `Subject: ${draft.subject}\n\n${draft.body}` : draft.body);
    if (!isCurrent()) return;
    if (copied) setNotice(full ? 'Subject and body copied.' : 'Message body copied.');
    else setError('Could not copy. Select the text and copy it manually.');
  };
  const markSent = async () => {
    setFeedbackAction('sent');
    if (busyRef.current || sent || !confirmed || !draft.body.trim() || !isCurrent()) return;
    busyRef.current = true; setBusy('sent'); setError(''); setNotice('');
    try {
      await followupsApi.markSent(props.applicationId, draft.body, snapshot.requestId, snapshot.expectedFollowUpCount, snapshot.expectedVersion);
      if (!isCurrent()) return;
      draftWorkspace.forget(props.applicationId); setSent(true);
      setNotice('Follow-up recorded. Your application stage is unchanged.');
      props.onMarkSentSuccess();
    } catch (reason) { if (isCurrent()) setError(reason instanceof Error ? reason.message : 'Unable to log this follow-up. Try again.'); }
    finally { busyRef.current = false; if (isCurrent()) setBusy(null); }
  };
  const disabled = Boolean(busy || sent);
  const replacementPrompt = replace && <div className="draft-replace" role="group" aria-label="Confirm draft replacement"><p>This will replace your current text{replace.kind === 'ai' ? ' and request a new AI draft' : replace.kind === 'new' ? ' and start a separate follow-up confirmation' : ' with a basic template'}. Continue?</p><div><button type="button" className="draft-button" autoFocus onClick={() => {
    if (replace.kind === 'ai') void generate();
    else if (replace.kind === 'tone') selectTone(replace.tone);
    else { persist({ ...snapshot, draft: templateDraft(props.companyName, props.roleTitle, snapshot.tone, draft.threadId || props.threadId), edited: false, requestId: crypto.randomUUID(), expectedFollowUpCount: props.followUpCount, expectedVersion: props.applicationVersion }); setReplace(null); setError(''); setNotice('A new follow-up template is ready.'); }
  }}>Replace draft</button><button type="button" className="draft-button" onClick={() => setReplace(null)}>Keep my draft</button></div></div>;
  return <div className="modal-overlay draft-overlay">
    <div ref={dialog} className="draft-dialog" role="dialog" aria-modal="true" aria-labelledby="draft-heading" aria-describedby="draft-instructions" tabIndex={-1} aria-busy={Boolean(busy)}>
      <header className="draft-header"><div><span className="pipeline-eyebrow">FOLLOW-UP WORKSPACE</span><h2 id="draft-heading">Prepare your follow-up</h2><p>{props.companyName} · {props.roleTitle}</p></div><button type="button" className="draft-icon-button" aria-label="Close draft" disabled={Boolean(busy)} onClick={props.onClose}><X size={19} /></button></header>
      <div className="draft-scroll">
        <p id="draft-instructions" className="draft-help">Review and edit your message, then copy it into your email. ApplyTrack does not send it for you.</p>
        <section className="draft-ai-panel" aria-label="Draft generation">
          <div className="draft-source"><span><Sparkles size={14} />{draft.isAiGenerated ? 'AI draft' : 'Basic template'}{snapshot.edited ? ' · edited' : ''}</span><span>Follow-up #{snapshot.expectedFollowUpCount + 1}</span></div>
          <p>{mode.mode === 'free' ? usageLoading ? 'Checking shared AI allowance…' : usage ? `${remaining} of ${usage.limit} shared AI requests remaining today. Resets at 00:00 UTC.` : 'Allowance unavailable. The server will check before generating.'
            : mode.mode === 'byok' ? `AI uses your ${mode.provider} key. Provider charges may apply.` : 'Templates only. Enable shared AI or your own key in Profile → AI settings.'}</p>
          {mode.mode === 'free' && remaining === 0 && <p className="draft-help">Shared AI allowance used. Keep using templates, or configure your own key in Profile → AI settings.</p>}
          <button type="button" className="draft-button" disabled={disabled || mode.mode === 'template' || mode.mode === 'free' && (usageLoading || remaining === 0)} onClick={() => {
            if (snapshot.edited || draft.isAiGenerated) setReplace({ kind: 'ai' }); else void generate();
          }}><Sparkles size={15} />{busy === 'ai' ? 'Generating…' : 'Generate with AI'}</button>
          {replace?.kind === 'ai' && replacementPrompt}
          {busy === 'ai' && <p role="status">Generating your draft. This can take up to 45 seconds.</p>}
          {feedbackAction === 'ai' && error && <p className="draft-error" role="alert">{error}</p>}
          {feedbackAction === 'ai' && notice && <p className="draft-notice" role="status">{notice}</p>}
          <p className="draft-help">Opening this editor or choosing a template uses no AI allowance. Shared provider attempts can use a request even if they fail.</p>
        </section>
        <div className="draft-tones" role="group" aria-label="Template tone">{([
          { id: 'polite_nudge', label: 'Check-in' }, { id: 'value_add', label: 'Express interest' }, { id: 'polite_breakup', label: 'Final check-in' }
        ] as const).map(item => <button type="button" key={item.id} aria-pressed={snapshot.tone === item.id} disabled={disabled || snapshot.tone === item.id} onClick={() => {
          if (snapshot.edited || draft.isAiGenerated) setReplace({ kind: 'tone', tone: item.id }); else selectTone(item.id);
        }}>{item.label}</button>)}</div>
        {(snapshot.expectedFollowUpCount !== props.followUpCount || snapshot.expectedVersion !== props.applicationVersion || Boolean(error && feedbackAction === 'sent')) && !sent && <div className="draft-replace"><p>This draft may refer to an older application state. Refresh the workspace before starting a new follow-up. Your edited message is kept until you confirm replacement.</p><button type="button" className="draft-button" disabled={disabled} onClick={() => setReplace({ kind: 'new' })}>Start a new follow-up</button></div>}
        {replace?.kind !== 'ai' && replacementPrompt}
        <label className="draft-field">Subject<input value={draft.subject} maxLength={300} disabled={disabled} onChange={event => persist({ ...snapshot, edited: true, draft: { ...draft, subject: event.target.value } })} /></label>
        <label className="draft-field">Message<textarea value={draft.body} maxLength={6000} disabled={disabled} onChange={event => persist({ ...snapshot, edited: true, draft: { ...draft, body: event.target.value } })} /></label>
        <p className="draft-help">Unsaved text is kept for up to 20 applications in this tab’s memory. Closing the tab or switching accounts clears it.</p>
        <div className="draft-copy-actions"><button type="button" className="draft-button" disabled={disabled || !draft.body.trim()} onClick={() => { void copy(true); }}><Copy size={15} />Copy full email</button><button type="button" className="draft-button" disabled={disabled || !draft.body.trim()} onClick={() => { void copy(false); }}><Copy size={15} />Copy body</button>
          <a className="draft-button" href={draft.threadId ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(draft.threadId)}` : `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(props.companyName)}`} target="_blank" rel="noreferrer"><ExternalLink size={15} />{draft.threadId ? 'Open Gmail thread' : 'Search Gmail'}</a></div>
        <p className="draft-help">The Gmail link opens your thread or search. Paste the copied text there and check the account and recipient before sending.</p>
        {!sent && <label className="draft-sent-confirm"><input type="checkbox" checked={confirmed} disabled={Boolean(busy)} onChange={event => setConfirmed(event.target.checked)} /><span>I sent this email myself. Record it in my timeline.</span></label>}
        {snapshot.expectedFollowUpCount >= 2 && !sent && <p className="draft-help">After this follow-up, automatic reminders stop. Your application stage stays unchanged.</p>}
        {feedbackAction !== 'ai' && error && <p className="draft-error" role="alert">{error}</p>}
        {feedbackAction !== 'ai' && notice && <p className="draft-notice" role="status"><Check size={16} />{notice}</p>}
      </div>
      <footer className="draft-footer"><button type="button" className="draft-button" disabled={Boolean(busy)} onClick={props.onClose}>{sent ? 'Done' : 'Close and keep draft'}</button>{!sent && <button type="button" className="draft-button draft-button--primary" disabled={Boolean(busy) || !confirmed || !draft.body.trim()} onClick={() => { void markSent(); }}>{busy === 'sent' ? <RefreshCw size={15} /> : <Send size={15} />}{busy === 'sent' ? 'Saving…' : 'Mark as sent'}</button>}</footer>
    </div>
  </div>;
}

export function DraftModal(props: DraftModalProps) {
  return props.isOpen && props.applicationId ? <DraftEditor key={props.applicationId} {...props} applicationId={props.applicationId} /> : null;
}
export default DraftModal;
