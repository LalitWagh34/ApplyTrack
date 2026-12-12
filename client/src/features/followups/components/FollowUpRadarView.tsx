/**
 * Follow-Up Radar Dedicated View
 * Displays all overdue applications needing follow-up with snooze, company logos, and draft triggers
 */
import React, { useRef, useState } from 'react';
import { PendingFollowUp } from '../types/followup.types.js';
import { Clock, Send, BellOff, CheckCircle, ArrowRight, RefreshCw, Search, X } from 'lucide-react';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';
import { WorkspaceLoading } from '../../../components/ui/WorkspaceLoading.js';
import { filterFollowUps, followUpDueLabel } from '../followupsPresentation.js';
import type { Application } from '../../applications/types/application.types.js';

interface FollowUpRadarViewProps {
  pendingFollowUps: PendingFollowUp[];
  assessments?: Application[];
  onAssessmentSubmission?: (application: Application) => void;
  assessmentError?: string | null;
  onOpenInterview?: (application: Application) => void;
  loading?: boolean;
  error?: string | null;
  search: string;
  onSearch: (value: string) => void;
  onRefresh: () => void;
  onOpenDraft: (applicationId: string, companyName: string, roleTitle: string) => void;
  onDismiss: (applicationId: string) => Promise<void>;
  onNavigateToBoard?: () => void;
}

export const FollowUpRadarView: React.FC<FollowUpRadarViewProps> = ({
  pendingFollowUps, loading, error, search, onSearch, onRefresh,
  onOpenDraft, onDismiss, onNavigateToBoard, assessments = [], onAssessmentSubmission, assessmentError, onOpenInterview
}) => {
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const pending = useRef(false);
  const rows = filterFollowUps(pendingFollowUps, search);
  const assessmentDeadlines = assessments.filter(application =>
    application.status === 'OA_TEST' && !application.assessmentSubmittedAt && application.stageDueDate &&
    Number.isFinite(Date.parse(application.stageDueDate)))
    .sort((first, second) => Date.parse(first.stageDueDate!) - Date.parse(second.stageDueDate!));
  const interviewActions = assessments.flatMap(application => {
    if (application.status !== 'INTERVIEW') return [];
    const date = application.interviewCompletedAt ? application.interviewFollowUpAt : application.stageDueDate;
    if (!date || !Number.isFinite(Date.parse(date))) return [];
    return [{ application, date: new Date(date), followUp: Boolean(application.interviewCompletedAt) }];
  }).sort((first, second) => first.date.getTime() - second.date.getTime());

  const handleSnooze = async (item: PendingFollowUp) => {
    if (pending.current) return;
    pending.current = true;
    setBusyId(item.applicationId);
    setNotice(null);
    setActionError(null);
    try {
      await onDismiss(item.applicationId);
      setNotice(`Follow-up for ${item.companyName} snoozed for 7 days.`);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Unable to snooze this follow-up. Please try again.');
    } finally {
      pending.current = false;
      setBusyId(null);
    }
  };

  return <div className="followups-page">
    <header className="followups-heading">
      <div><span className="pipeline-eyebrow">KEEP THE CONVERSATION GOING</span><h1>Follow-ups</h1><p>Due reminders for applications without a detected reply. Prepare a draft, then send it yourself.</p></div>
      <button type="button" className="followups-button" onClick={onRefresh} disabled={loading || busyId !== null}><RefreshCw size={15} className={loading ? 'followups-refreshing' : undefined} />{loading ? 'Refreshing…' : 'Refresh'}</button>
    </header>
    {assessmentError && <p className="pipeline-feedback" role="alert">{assessmentError}</p>}
    {assessmentDeadlines.length > 0 && <section aria-label="Assessment deadlines">
      <h2>Assessment deadlines</h2>
      <ul className="followups-list">{assessmentDeadlines.map(application => {
        const due = new Date(application.stageDueDate!);
        return <li key={application.id} className="followups-row">
          <div className="followups-identity"><CompanyLogo companyName={application.companyName} size={34} /><div><h3>{application.companyName}</h3><p>{application.roleTitle}</p></div></div>
          <span className="followups-due"><Clock size={13} />{due.getTime() < Date.now() ? 'Overdue · ' : 'Due '}{due.toLocaleString()}</span>
          {onAssessmentSubmission && <button type="button" className="followups-button" onClick={() => onAssessmentSubmission(application)}>Mark assessment submitted</button>}
        </li>;
      })}</ul>
    </section>}
    {interviewActions.length > 0 && <section aria-label="Interviews and check-ins">
      <h2>Interviews and check-ins</h2>
      <ul className="followups-list">{interviewActions.map(({ application, date, followUp }) => <li key={application.id} className="followups-row">
        <div className="followups-identity"><CompanyLogo companyName={application.companyName} size={34} /><div><h3>{application.companyName}</h3><p>{application.roleTitle}</p></div></div>
        <span className="followups-due"><Clock size={13} />{followUp ? 'Follow up ' + date.toLocaleDateString() : 'Interview ' + date.toLocaleString()}</span>
        {onOpenInterview && <button type="button" className="followups-button" onClick={() => onOpenInterview(application)}>{followUp ? 'Manage check-in' : 'Open interview'}</button>}
      </li>)}</ul>
    </section>}
    {notice && <div className="followups-notice" role="status"><CheckCircle size={17} /><span>{notice}</span><button type="button" aria-label="Dismiss confirmation" onClick={() => setNotice(null)}><X size={16} /></button></div>}
    {actionError && <div className="pipeline-feedback" role="alert"><span>{actionError}</span><button type="button" onClick={() => setActionError(null)}>Dismiss</button></div>}
    {error && <div className="pipeline-feedback" role="alert"><span>{error}{pendingFollowUps.length > 0 ? ' Showing previously loaded reminders.' : ''}</span><button type="button" onClick={onRefresh} disabled={loading || busyId !== null}>Try again</button></div>}
    {loading && pendingFollowUps.length === 0 ? <WorkspaceLoading view="followups" />
      : error && pendingFollowUps.length === 0 ? null
      : <>
        {pendingFollowUps.length > 0 && <div className="followups-toolbar">
          <label className="followups-search"><Search size={17} aria-hidden="true" /><span className="pipeline-sr-only">Search follow-ups</span><input type="search" value={search} onChange={event => onSearch(event.target.value)} placeholder="Search company or role…" /></label>
          <span role="status">{search.trim() ? `${rows.length} of ${pendingFollowUps.length} matching` : `${pendingFollowUps.length} follow-up${pendingFollowUps.length === 1 ? '' : 's'} due`}</span>
          <span className="followups-sort">Oldest due first</span>
        </div>}
        {pendingFollowUps.length === 0 ? <section className="followups-empty">
          <img className="workspace-empty-illustration" src="/empty-states/followups-calendar-envelope.png" width={176} height={176} alt="" aria-hidden="true" decoding="async" /><h2>No follow-ups due</h2><p>No scheduled follow-up reminders are due right now. Future reminders will appear when their date arrives.</p>
          {onNavigateToBoard && <button type="button" className="followups-button" onClick={onNavigateToBoard}>Open pipeline<ArrowRight size={15} /></button>}
        </section>
          : rows.length === 0 ? <section className="followups-empty"><img className="workspace-empty-illustration" src="/empty-states/no-search-results.png" width={176} height={176} alt="" aria-hidden="true" decoding="async" /><h2>No matching follow-ups</h2><p>Try another company or role.</p><button type="button" className="followups-button" onClick={() => onSearch('')}>Clear search</button></section>
          : <ul className="followups-list" aria-label="Due follow-ups">{rows.map(item => <li key={item.applicationId} className="followups-row" aria-busy={busyId === item.applicationId}>
            <div className="followups-identity"><CompanyLogo companyName={item.companyName} size={34} /><div><h2>{item.companyName}</h2><p>{item.roleTitle}</p></div></div>
            <div className="followups-details">
              <span className="followups-due"><Clock size={13} />{followUpDueLabel(item.nextFollowUpDate)}</span>
              <span>{item.nextFollowUpDate && Number.isFinite(Date.parse(item.nextFollowUpDate)) ? new Date(item.nextFollowUpDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Refresh to check the date'} · Follow-up #{item.followUpCount + 1}</span>
            </div>
            <div className="followups-actions">
              <button type="button" className="followups-button" disabled={busyId !== null || loading} aria-label={'Snooze ' + item.companyName + ' for 7 days'} onClick={() => { void handleSnooze(item); }}><BellOff size={15} />{busyId === item.applicationId ? 'Snoozing…' : 'Snooze 7 days'}</button>
              <button type="button" className="followups-button followups-button--primary" disabled={busyId !== null || loading} aria-label={'Prepare draft for ' + item.companyName} onClick={() => { setNotice(null); setActionError(null); onOpenDraft(item.applicationId, item.companyName, item.roleTitle); }}><Send size={15} />Prepare draft</button>
            </div>
          </li>)}</ul>}
      </>}
  </div>;
};

export default FollowUpRadarView;
