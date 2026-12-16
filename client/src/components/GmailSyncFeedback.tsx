import React, { useEffect, useState } from 'react';
import { Check, CircleAlert, RefreshCw, X } from 'lucide-react';
import type { GmailSyncResult } from '../features/applications/api/applicationsApi.js';

export function formatGmailSyncMessage(result: GmailSyncResult): string {
  if (result.skipped) return result.reason === 'busy' ? 'Already syncing.' : 'Checked recently. Try again shortly.';
  const parts: string[] = [];
  const add = (count: number | undefined, singular: string, plural = singular) => {
    if (count !== undefined && Number.isSafeInteger(count) && count > 0) parts.push(`${count} ${count === 1 ? singular : plural}`);
  };
  add(result.createdCount, 'new');
  add(result.statusChangedCount, 'update', 'updates');
  add(result.linkedCount, 'linked');
  add(result.replyCount, 'reply', 'replies');
  if (!parts.length) add(result.syncedCount, 'update', 'updates');
  const lines = [parts.length ? `${parts.join(' · ')}.` : 'No new updates.'];
  if (result.partial || (result.failedCount || 0) > 0) {
    const count = result.failedCount;
    lines.push(count && Number.isSafeInteger(count) && count > 0
      ? `${count} email${count === 1 ? '' : 's'} failed. Sync again to retry.`
      : 'Some emails could not be processed. Sync again to retry.');
  }
  if (result.hasMore) lines.push('More emails remain. Sync again to continue.');
  if (result.failures?.some(failure => failure.category === 'access')) lines.push('Reconnect Gmail in Settings.');
  if (result.needsReview || (result.unmatchedCount || 0) > 0) {
    const count = result.unmatchedCount;
    lines.push(count && Number.isSafeInteger(count) && count > 0 ? `${count} email${count === 1 ? ' needs' : 's need'} review.` : 'Some emails need review.');
  }
  if (result.message.includes('Initial import checked up to 500 messages')) lines.push('Initial import: last 45 days, up to 500 emails.');
  return lines.join(' ');
}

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
  const title = kind === 'progress' ? 'Checking Gmail'
    : kind === 'busy' ? 'Already syncing'
      : kind === 'review' ? 'Some emails need matching'
      : kind === 'partial' ? 'Sync incomplete'
        : kind === 'success' ? 'Gmail synced' : 'Gmail needs attention';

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
