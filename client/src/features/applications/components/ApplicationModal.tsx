/**
 * Application Detail Modal
 * Full inspection of job application, stage switcher, editable notes, activity timeline, and soft-archive
 */
import React, { useRef, useState } from 'react';
import { Application, ApplicationStatus, PriorityLevel, type InterviewProgress } from '../types/application.types.js';
import { applicationsApi, ApplicationConflictError } from '../api/applicationsApi.js';
import { draftFromApplication, reviewApplicationDraft, type ApplicationDraft } from './applicationDraft.js';
import { StageDateFields } from './StageDateFields.js';
import { localDateFields, serializeAppliedDate, serializeStageDate } from '../utils/applicationDates.js';
import { X, Trash2, Save, Calendar, CheckCircle2 } from 'lucide-react';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';
import { useModalScrollLock } from '../../../hooks/useDialogFocus.js';

interface ApplicationModalProps {
  application: Application | null;
  isOpen: boolean;
  onClose: () => void;
  onUpdateSuccess: () => void;
  onAssessmentSubmission?: (application: Application) => void;
  onInterviewProgress?: (application: Application, progress: InterviewProgress) => void;
  assessmentError?: string | null;
  initialStatus?: ApplicationStatus;
}

export const ApplicationModal: React.FC<ApplicationModalProps> = props => {
  if (!props.isOpen || !props.application) return null;
  return <ApplicationModalContent key={props.application.id} application={props.application} initialStatus={props.initialStatus} onClose={props.onClose} onUpdateSuccess={props.onUpdateSuccess} onAssessmentSubmission={props.onAssessmentSubmission} onInterviewProgress={props.onInterviewProgress} assessmentError={props.assessmentError} />;
};

const ApplicationModalContent: React.FC<Omit<ApplicationModalProps, 'application' | 'isOpen'> & { application: Application }> = ({
  application: incomingApplication,
  onClose,
  onUpdateSuccess,
  onAssessmentSubmission,
  onInterviewProgress,
  assessmentError,
  initialStatus
}) => {
  useModalScrollLock(true);
  const [reviewedApplication, setReviewedApplication] = useState<Application | null>(null);
  const application = reviewedApplication && (reviewedApplication.version ?? -1) >= (incomingApplication.version ?? -1)
    ? reviewedApplication : incomingApplication;
  const baseline = useRef(application);
  const linkedThreads = [...new Set([application.gmailThreadId, ...(application.emailThreads?.map(link => link.threadId) || [])].filter((id): id is string => Boolean(id)))];
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ latest: Application | null } | null>(null);

  const [notes, setNotes] = useState(application.notes || '');
  const [appliedOn, setAppliedOn] = useState(() => draftFromApplication(application).appliedOn);
  const [status, setStatus] = useState<ApplicationStatus>(initialStatus || application.status);
  const [reopenFollowUp, setReopenFollowUp] = useState('');
  const reopening = ['OFFER', 'REJECTED', 'GHOSTED'].includes(baseline.current.status) && !['OFFER', 'REJECTED', 'GHOSTED'].includes(status);
  const [priority, setPriority] = useState<PriorityLevel>(application.priority);
  const [stageDueDate, setStageDueDate] = useState(() => initialStatus && initialStatus !== application.status ? '' : draftFromApplication(application).stageDueDate);
  const [stageTime, setStageTime] = useState(() => initialStatus && initialStatus !== application.status ? '' : draftFromApplication(application).stageTime);
  const [stageInstant, setStageInstant] = useState(application.stageDueDate || '');
  const [isSaving, setIsSaving] = useState(false);
  const [deadlineEdited, setDeadlineEdited] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [interviewFollowUpDraft, setInterviewFollowUpDraft] = useState<string | null>(null);
  const savedInterviewFollowUp = application.interviewFollowUpAt ? new Date(application.interviewFollowUpAt).toLocaleDateString('sv-SE') : '';
  const interviewFollowUp = interviewFollowUpDraft ?? savedInterviewFollowUp;
  const changeInterview = (action: InterviewProgress['action']) => {
    onInterviewProgress?.(application, {
      action,
      ...(action !== 'undo' && { followUpAt: interviewFollowUp ? new Date(interviewFollowUp + 'T00:00:00').toISOString() : null })
    });
    if (action === 'undo') setInterviewFollowUpDraft(null);
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await applicationsApi.update(application.id, {
        expectedVersion: baseline.current.version,
        ...(appliedOn !== draftFromApplication(baseline.current).appliedOn && { appliedDate: serializeAppliedDate(appliedOn) }),
        notes,
        ...(status !== baseline.current.status && { status }),
        ...(reopening && { nextFollowUpDate: serializeStageDate(reopenFollowUp, '', false) }),
        priority,
        ...(deadlineEdited && { stageDueDate: serializeStageDate(stageDueDate, stageTime, status === 'INTERVIEW', stageInstant) })
      });
      onUpdateSuccess();
      onClose();
    } catch (error: unknown) {
      setSaveError(error instanceof Error ? error.message : 'Unable to save this application. Your edits are kept.');
      if (error instanceof ApplicationConflictError) setConflict({ latest: error.currentApplication });
    } finally {
      setIsSaving(false);
    }
  };

  const resolveConflict = (keepEdits: boolean) => {
    if (!conflict?.latest) return;
    const latest = conflict.latest;
    const draft: ApplicationDraft = { notes, appliedOn, status, priority, stageDueDate, stageTime, stageInstant, deadlineEdited };
    const reviewed = keepEdits ? reviewApplicationDraft(baseline.current, latest, draft) : draftFromApplication(latest);
    baseline.current = latest;
    setReviewedApplication(latest);
    setNotes(reviewed.notes);
    setAppliedOn(reviewed.appliedOn);
    setStatus(reviewed.status);
    setPriority(reviewed.priority);
    setStageDueDate(reviewed.stageDueDate);
    setStageTime(reviewed.stageTime);
    setStageInstant(reviewed.stageInstant);
    setDeadlineEdited(reviewed.deadlineEdited);
    setConflict(null);
    if (!keepEdits) setReopenFollowUp('');
    setSaveError(keepEdits ? 'Your edits are kept. Review the stage and deadline, then save when ready.' : null);
  };

  const handleArchive = async () => {
    if (!window.confirm(`Are you sure you want to archive ${application.companyName}?`)) return;
    setIsArchiving(true);
    try {
      await applicationsApi.archive(application.id);
      onUpdateSuccess();
      onClose();
    } finally {
      setIsArchiving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '620px',
          maxHeight: '85vh',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: '12px',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '18px 22px',
            borderBottom: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <CompanyLogo
              companyName={application.companyName}
              domain={application.companyDomain}
              size={40}
            />
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {application.companyName}
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px', flexWrap: 'wrap' }}>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  {application.roleTitle}
                </p>
                {application.companyDomain && (
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                    • {application.companyDomain}
                  </span>
                )}
                {application.jobUrl && (
                  <a
                    href={application.jobUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      fontSize: '0.74rem',
                      color: 'var(--accent)',
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px'
                    }}
                  >
                    ↗ Link
                  </a>
                )}
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 22px' }}>
          {saveError && <div role="alert" style={{ marginBottom: '16px', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            <p>{saveError}</p>
            {conflict && <>
              <p style={{ marginTop: '6px' }}>{conflict.latest ? `Latest stage: ${conflict.latest.status.replace(/_/g, ' ')}. Your unsaved edits are kept until you choose how to continue.` : 'This card is no longer available. Your unsaved edits remain here so you can copy them.'}</p>
              {conflict.latest && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}>
                <button type="button" className="application-progress-action" disabled={isSaving || isArchiving} onClick={() => resolveConflict(false)}>Load latest values</button>
                <button type="button" className="application-progress-action" disabled={isSaving || isArchiving} onClick={() => resolveConflict(true)}>Review my edits</button>
              </div>}
            </>}
          </div>}
          {/* Controls: Stage, Priority & Due Date */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '14px', marginBottom: '20px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                Stage Status
              </label>
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as ApplicationStatus);
                  setDeadlineEdited(false);
                  const original = draftFromApplication(baseline.current);
                  const sameStage = e.target.value === baseline.current.status;
                  setStageDueDate(sameStage ? original.stageDueDate : '');
                  setStageTime(sameStage ? original.stageTime : '');
                  setStageInstant(sameStage ? original.stageInstant : '');
                }}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: '0.82rem',
                  outline: 'none'
                }}
              >
                <option value="APPLIED">Applied</option>
                <option value="OA_TEST">OA / Assessment</option>
                <option value="INTERVIEW">Interview</option>
                <option value="OFFER">Offer</option>
                <option value="REJECTED">Rejected</option>
                <option value="GHOSTED">Ghosted</option>
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: '0.82rem',
                  outline: 'none'
                }}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </div>

            <StageDateFields date={stageDueDate} time={stageTime} selectedInstant={stageInstant} interview={status === 'INTERVIEW'}
              disabled={isSaving || isArchiving || ['OFFER', 'REJECTED', 'GHOSTED'].includes(status) || status === application.status && Boolean(application.assessmentSubmittedAt || application.interviewCompletedAt)}
              onChange={fields => { setDeadlineEdited(true); setStageDueDate(fields.date); setStageTime(fields.time); setStageInstant(fields.selectedInstant); }} />
          </div>

          {reopening && <div style={{ marginBottom: '20px' }}>
            <label htmlFor="reopen-follow-up" style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '6px' }}>Recruiter follow-up date (optional)</label>
            <input id="reopen-follow-up" type="date" value={reopenFollowUp} disabled={isSaving || isArchiving}
              onChange={event => setReopenFollowUp(event.target.value)} style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-subtle)', color: 'var(--text-primary)' }} />
            <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '6px' }}>Choose the next recruiter check-in. Leave blank to reopen with recruiter reminders off. Assessment and interview dates are managed separately.</p>
          </div>}

          {application.status === 'OA_TEST' && status === application.status && onAssessmentSubmission && <div className="application-progress application-progress--details">
            {application.assessmentSubmittedAt ? <span className="application-progress-status">Submitted {new Date(application.assessmentSubmittedAt).toLocaleString()} · Waiting for feedback</span>
              : <button type="button" className="application-progress-action" onClick={() => onAssessmentSubmission(application)} disabled={isSaving || isArchiving || deadlineEdited}>Mark submitted</button>}
          </div>}
          {application.status === 'INTERVIEW' && status === application.status && onInterviewProgress && <section className="application-progress application-progress--details" aria-label="Interview progress">
            {application.interviewCompletedAt && <p>Completed {new Date(application.interviewCompletedAt).toLocaleString()} · Waiting for feedback</p>}
            <label>Follow-up date (optional) <input type="date" value={interviewFollowUp}
              onChange={event => setInterviewFollowUpDraft(event.target.value)} /></label>
            {application.interviewCompletedAt ? <>
              <button type="button" className="application-progress-action" disabled={isSaving || isArchiving || interviewFollowUp === savedInterviewFollowUp} onClick={() => changeInterview('follow-up')}>Save follow-up date</button>
              <button type="button" className="application-progress-action" disabled={isSaving || isArchiving} onClick={() => changeInterview('undo')}>Undo completion</button>
            </> : <button type="button" className="application-progress-action" disabled={isSaving || isArchiving || deadlineEdited} onClick={() => changeInterview('complete')}>Mark completed</button>}
          </section>}
          {assessmentError && <p role="alert">{assessmentError}</p>}
          {/* Notes Editor */}
          <div style={{ marginBottom: '20px' }}>
            <label htmlFor="application-original-applied-on" style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Applied on</label>
            <input id="application-original-applied-on" type="date" value={appliedOn} max={localDateFields(new Date().toISOString()).date} disabled={isSaving || isArchiving}
              onChange={event => setAppliedOn(event.target.value)} style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)', fontSize: '0.82rem' }} />
            <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '6px' }}>Date corrections are recorded in the timeline. Custom reminders and sent-email history are preserved.</p>
          </div>
          {linkedThreads.length > 0 && <section aria-label="Linked Gmail conversations" style={{ marginBottom: '20px' }}>
            <h3 style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '8px' }}>Linked Gmail conversations</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>{linkedThreads.map((threadId, index) =>
              <a key={threadId} href={`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}`} target="_blank" rel="noreferrer"
                className="application-progress-action">{threadId === application.gmailThreadId ? 'Primary conversation' : `Conversation ${index + 1}`}</a>)}</div>
          </section>}
          <div style={{ marginBottom: '20px' }}>
            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
              Notes & Next Steps
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add recruiter details, interview prep notes, or referral info..."
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: '0.82rem',
                outline: 'none',
                resize: 'vertical',
                fontFamily: 'inherit'
              }}
            />
          </div>

          {/* Activity Timeline */}
          <div>
            <h4 style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Activity Timeline
            </h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {application.timeline && application.timeline.length > 0 ? (
                application.timeline.map((evt) => (
                  <div
                    key={evt.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      fontSize: '0.8rem',
                      color: 'var(--text-secondary)'
                    }}
                  >
                    <CheckCircle2 size={15} style={{ color: 'var(--accent)', marginTop: '2px', flexShrink: 0 }} />
                    <div style={{ flex: 1 }}>
                      <p style={{ color: 'var(--text-primary)' }}>{evt.description}</p>
                      {evt.eventType === 'APPLIED_DATE_CHANGED' && typeof evt.metadata?.previousAppliedDate === 'string' && typeof evt.metadata?.newAppliedDate === 'string'
                        && Number.isFinite(Date.parse(evt.metadata.previousAppliedDate)) && Number.isFinite(Date.parse(evt.metadata.newAppliedDate)) &&
                        <p>{new Date(evt.metadata.previousAppliedDate).toLocaleDateString()} → {new Date(evt.metadata.newAppliedDate).toLocaleDateString()}</p>}
                      {typeof evt.metadata?.originalDeadline === 'string' && Number.isFinite(Date.parse(evt.metadata.originalDeadline)) &&
                        <p>Original deadline {new Date(evt.metadata.originalDeadline).toLocaleString()}</p>}
                      {typeof evt.metadata?.followUpAt === 'string' && Number.isFinite(Date.parse(evt.metadata.followUpAt)) &&
                        <p>Follow up on {new Date(evt.metadata.followUpAt).toLocaleDateString()}</p>}
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                        {new Date(evt.createdAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  <Calendar size={14} />
                  <span>Applied on {new Date(application.appliedDate).toLocaleDateString()}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div
          style={{
            padding: '14px 22px',
            borderTop: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <button
            onClick={handleArchive}
            disabled={isArchiving || isSaving}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 12px',
              borderRadius: '6px',
              border: '1px solid rgba(244, 63, 94, 0.3)',
              backgroundColor: 'rgba(244, 63, 94, 0.08)',
              color: 'var(--stage-rejected)',
              fontSize: '0.8rem',
              fontWeight: 600,
              cursor: isArchiving ? 'not-allowed' : 'pointer',
              transition: 'all 0.15s ease'
            }}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'rgba(244, 63, 94, 0.16)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'rgba(244, 63, 94, 0.08)')}
          >
            <Trash2 size={14} />
            <span>{isArchiving ? 'Deleting...' : 'Delete / Archive'}</span>
          </button>

          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              onClick={onClose}
              style={{
                padding: '7px 14px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary)',
                fontSize: '0.8rem',
                cursor: 'pointer'
              }}
            >
              Cancel
            </button>

            <button
              onClick={handleSave}
              disabled={isSaving || isArchiving || Boolean(conflict)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 16px',
                borderRadius: '6px',
                border: 'none',
                backgroundColor: 'var(--action-bg)',
                color: '#ffffff',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <Save size={14} />
              <span>{isSaving ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ApplicationModal;
