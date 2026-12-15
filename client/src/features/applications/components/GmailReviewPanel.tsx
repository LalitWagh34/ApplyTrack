import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, RefreshCw } from 'lucide-react';
import { useDialogFocus } from '../../../hooks/useDialogFocus.js';
import { gmailReviewApi, GMAIL_REVIEW_STAGES, isGmailConfirmedStage, type GmailConfirmedStage, type GmailReviewAction, type GmailReviewItem, type GmailReviewPage } from '../sync/gmailReviewApi.js';
import type { Application } from '../types/application.types.js';

function EmailReview({ item, applications, disabled, onAction }: { item: GmailReviewItem; applications: Application[]; disabled: boolean; onAction: (id: string, action: GmailReviewAction) => Promise<void> }) {
  const [mode, setMode] = useState<'link' | 'create'>('link');
  const [applicationId, setApplicationId] = useState(item.suggestedApplicationId || '');
  const [companyName, setCompanyName] = useState(item.companyName);
  const [roleTitle, setRoleTitle] = useState(item.roleTitle);
  const [appliedDate, setAppliedDate] = useState('');
  const detected = item.detectedStage;
  const [confirmedStage, setConfirmedStage] = useState<GmailConfirmedStage | ''>(detected && isGmailConfirmedStage(detected) ? detected : '');
  const [separateConfirmed, setSeparateConfirmed] = useState(false);
  const dateLimit = item.receivedAt?.slice(0, 10);
  const outbound = item.direction === 'sent';
  return <article className="gmail-review-card">
    <div className="gmail-review-email-heading"><h3>{item.subject}</h3><span className="gmail-review-stage">{item.detectedStage?.replace(/_/g, ' ') || 'Needs review'}</span></div>
    {item.from && <p className="gmail-review-from">{item.from}</p>}
    {item.receivedAt && <p className="gmail-review-date">{outbound ? 'Sent' : 'Received'} {new Date(item.receivedAt).toLocaleDateString()} · Review expires {new Date(item.expiresAt).toLocaleDateString()}</p>}
    {item.threadId && <a className="gmail-review-date" href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(item.threadId)}`} target="_blank" rel="noreferrer">Open this conversation in Gmail</a>}
    {outbound && <p className="gmail-review-notice">This records an email you sent. It keeps an existing application's stage and reply history.</p>}
    {item.snippet && <p className="gmail-review-snippet">{item.snippet}</p>}
    {item.recovery && <p className="gmail-review-notice">This earlier review left the application as Applied. Confirm the email’s status for the existing card below.</p>}
    {item.reason === 'possible_duplicate' && <p className="gmail-review-notice">This confirmation may belong to an application already on your board. Link it to keep one card, or confirm that it represents a separate application.</p>}
    {item.reason === 'unknown_company' && <p className="gmail-review-notice">Gmail did not identify the company. Link an existing application or enter the company before creating a card.</p>}
    {item.error && <p role="alert" className="gmail-review-error">{item.error}</p>}
    <fieldset disabled={disabled || Boolean(item.error)} className="gmail-review-fields">
      <legend className="pipeline-sr-only">Resolve {item.subject}</legend>
      <div className="gmail-review-choices">
        <button type="button" aria-pressed={mode === 'link'} onClick={() => setMode('link')}>Link existing</button>
        <button type="button" aria-pressed={mode === 'create'} disabled={Boolean(item.recovery)} onClick={() => setMode('create')}>Create application</button>
      </div>
      {mode === 'link' ? <label>Matching application<select value={applicationId} disabled={Boolean(item.recovery)} onChange={event => setApplicationId(event.target.value)}>
        {item.recovery && item.suggestedApplicationId ? <option value={item.suggestedApplicationId}>{item.companyName} · {item.roleTitle}</option> : <><option value="">Choose an application</option>{applications.map(app => <option key={app.id} value={app.id}>{app.companyName} · {app.roleTitle}</option>)}</>}
      </select></label> : <div className="gmail-review-create">
        <label>Company<input value={companyName} maxLength={200} onChange={event => setCompanyName(event.target.value)} /></label>
        <label>Role<input value={roleTitle} maxLength={200} onChange={event => setRoleTitle(event.target.value)} /></label>
        <label>Original applied date<input type="date" value={appliedDate} max={dateLimit} onChange={event => setAppliedDate(event.target.value)} /></label>
        <p className="gmail-review-date">Confirm when you applied. The received date above is the email date.</p>
      </div>}
      {mode === 'create' && item.reason === 'possible_duplicate' && <label><span><input type="checkbox" checked={separateConfirmed} onChange={event => setSeparateConfirmed(event.target.checked)} /> This is a separate application</span></label>}
      {!outbound && <label>Status from this email<select value={confirmedStage} onChange={event => { const value = event.target.value; setConfirmedStage(isGmailConfirmedStage(value) ? value : ''); }}>
        <option value="">Confirm the status</option>{GMAIL_REVIEW_STAGES.map(stage => <option key={stage} value={stage}>{stage.replace(/_/g, ' ')}</option>)}
      </select></label>}
      {!outbound && <p className="gmail-review-explanation">Check the original email if this preview does not show its decision. Confirming applies your selected status when it is newer than the last stage change. Deleted applications stay protected.</p>}
      <button className="gmail-review-confirm" type="button" disabled={disabled || !outbound && !confirmedStage || (mode === 'link' ? !applicationId : !companyName.trim() || !roleTitle.trim() || !appliedDate || item.reason === 'possible_duplicate' && !separateConfirmed)}
        onClick={() => { const selectedStage = outbound ? 'APPLIED' : confirmedStage; if (!selectedStage) return; void onAction(item.id, mode === 'link' ? { action: 'link', applicationId, confirmedStage: selectedStage } : { action: 'create', companyName: companyName.trim(), roleTitle: roleTitle.trim(), appliedDate, confirmedStage: selectedStage, ...(item.reason === 'possible_duplicate' && { separateApplicationConfirmed: separateConfirmed }) }); }}>Confirm {mode === 'link' ? 'link' : 'application'}</button>
    </fieldset>
    <button type="button" className="gmail-review-ignore" disabled={disabled} onClick={() => { void onAction(item.id, { action: 'ignore' }); }}>Ignore this email</button>
  </article>;
}

export function GmailReviewPanel({ applications, onClose, onResolved }: { applications: Application[]; onClose: () => void; onResolved: () => void }) {
  const [page, setPage] = useState<GmailReviewPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const submitting = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
  const dialog = useDialogFocus(true, close, !busy);
  useEffect(() => {
    let active = true; setLoading(true); setError(null);
    void gmailReviewApi.list(offset, revision > 0).then(data => {
      if (!active) return;
      if (offset && !data.items.length && !data.hasMore) { setOffset(Math.max(0, offset - 10)); return; }
      setPage(data);
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load Gmail review.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [offset, revision]);
  const resolve = async (id: string, action: GmailReviewAction) => {
    if (submitting.current) return; submitting.current = true; setBusy(true); setError(null); setNotice(null);
    try { const result = await gmailReviewApi.resolve(id, action); if (!alive.current) return; setNotice(result.message); setPage(null); onResolved(); setRevision(value => value + 1); }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : 'Unable to review this email.'); }
    finally { submitting.current = false; if (alive.current) setBusy(false); }
  };
  return <div className="gmail-review-overlay" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <div ref={dialog} className="gmail-review-panel" role="dialog" aria-modal="true" aria-labelledby="gmail-review-title" aria-busy={busy || loading} tabIndex={-1}>
      <header className="gmail-review-header"><div><h2 id="gmail-review-title">Review Gmail emails</h2><p>Link status updates to the right application.</p></div><button type="button" aria-label="Close Gmail review" disabled={busy} onClick={close}><X size={20} /></button></header>
      <div className="gmail-review-body">
        <p className="gmail-review-explanation">Email Preview will be kept here for the 90 days. </p>
        {notice && <p role="status" className="gmail-review-notice">{notice}</p>}
        {error && <div role="alert" className="gmail-review-error"><p>{error}</p><button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Retry review</button></div>}
        {loading ? <p role="status"><RefreshCw size={16} /> Loading email previews…</p> : page && <>
          {!error && page.total === 0 && <div className="gmail-review-empty-illustration"><img className="workspace-empty-illustration workspace-empty-illustration--compact" src="/empty-states/gmail-review-complete.png" width={128} height={128} alt="" aria-hidden="true" decoding="async" /></div>}
          <p className="gmail-review-date">{page.total ? `${page.total} email(s) need review` : 'No emails need review.'}</p>
          {page.items.map(item => <EmailReview key={item.id} item={item} applications={applications} disabled={busy} onAction={resolve} />)}
          <nav className="gmail-review-pagination" aria-label="Review pages"><button type="button" disabled={busy || !offset} onClick={() => setOffset(Math.max(0, offset - 10))}>Previous</button><button type="button" disabled={busy || !page.hasMore} onClick={() => { if (page.items.length) setOffset(offset + page.items.length); else setRevision(value => value + 1); }}>{page.items.length ? 'Next' : 'Continue review'}</button></nav>
        </>}
      </div>
    </div>
  </div>;
}
