import React, { useEffect, useState } from 'react';
import { Check, CircleAlert, RefreshCw, X } from 'lucide-react';

export interface GmailSyncFeedbackState {
  kind: 'progress' | 'busy' | 'success' | 'error' | 'partial' | 'review';
  message: string;
  needsReview?: boolean;
}

export function GmailSyncFeedback({ feedback, onDismiss, onSettings, onReview }: {
  feedback: GmailSyncFeedbackState;
  onDismiss: () => void;
  onSettings: () => void;
  onReview?: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const { kind, message } = feedback;
  const moving = kind === 'progress' || kind === 'busy';
  useEffect(() => {
    if (kind === 'progress' || kind === 'error' || kind === 'partial' || kind === 'review') return;
    const timer = window.setTimeout(() => setLeaving(true), kind === 'busy' ? 6000 : 4500);
    return () => window.clearTimeout(timer);
  }, [kind]);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(onDismiss, 220);
    return () => window.clearTimeout(timer);
  }, [leaving, onDismiss]);
  const title = kind === 'progress' ? 'Checking your Gmail'
    : kind === 'busy' ? 'Sync in progress'
      : kind === 'review' ? 'Some emails need matching'
      : kind === 'partial' ? 'Gmail check needs another step'
        : kind === 'success' ? 'Gmail is up to date' : 'Gmail needs attention';

  return <aside className={`gmail-feedback gmail-feedback--${kind}${leaving ? ' gmail-feedback--leaving' : ''}`}
    role={kind === 'error' ? 'alert' : 'status'} aria-live={kind === 'error' ? 'assertive' : 'polite'} aria-atomic="true">
    <span className="gmail-feedback-icon" aria-hidden="true">
      {moving ? <RefreshCw size={19} /> : kind === 'success' ? <Check size={21} /> : <CircleAlert size={20} />}
    </span>
    <div className="gmail-feedback-content">
      <strong>{title}</strong>
      <p>{message}</p>
      {kind === 'error' && <button type="button" className="gmail-feedback-settings" onClick={() => { onDismiss(); onSettings(); }}>View Gmail settings</button>}
      {(kind === 'review' || feedback.needsReview) && onReview && <button type="button" className="gmail-feedback-settings" onClick={() => { onDismiss(); onReview(); }}>Review emails</button>}
    </div>
    <button type="button" className="gmail-feedback-dismiss" aria-label="Dismiss Gmail sync notification" onClick={() => setLeaving(true)}><X size={15} /></button>
    {moving && <span className="gmail-feedback-track" aria-hidden="true"><span /></span>}
  </aside>;
}
