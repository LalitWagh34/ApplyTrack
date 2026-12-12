/**
 * Application Detail Modal
 * Full inspection of job application, stage switcher, editable notes, activity timeline, and soft-archive
 */
import React, { useState } from 'react';
import { Application, ApplicationStatus, PriorityLevel, type InterviewProgress } from '../types/application.types.js';
import { applicationsApi } from '../api/applicationsApi.js';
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
}

export const ApplicationModal: React.FC<ApplicationModalProps> = props => {
  if (!props.isOpen || !props.application) return null;
  return <ApplicationModalContent key={props.application.id} application={props.application} onClose={props.onClose} onUpdateSuccess={props.onUpdateSuccess} onAssessmentSubmission={props.onAssessmentSubmission} onInterviewProgress={props.onInterviewProgress} assessmentError={props.assessmentError} />;
};

const ApplicationModalContent: React.FC<Omit<ApplicationModalProps, 'application' | 'isOpen'> & { application: Application }> = ({
  application,
  onClose,
  onUpdateSuccess,
  onAssessmentSubmission,
  onInterviewProgress,
  assessmentError
}) => {
  useModalScrollLock(true);

  const [notes, setNotes] = useState(application.notes || '');
  const [status, setStatus] = useState<ApplicationStatus>(application.status);
  const [priority, setPriority] = useState<PriorityLevel>(application.priority);
  const [stageDueDate, setStageDueDate] = useState(() => {
    if (!application.stageDueDate) return '';
    try {
      const d = new Date(application.stageDueDate);
      return !isNaN(d.getTime()) ? d.toISOString().split('T')[0] : '';
    } catch {
      return '';
    }
  });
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
    try {
      await applicationsApi.update(application.id, {
        notes,
        ...(status !== application.status && { status }),
        priority,
        ...(deadlineEdited && { stageDueDate: stageDueDate ? new Date(stageDueDate).toISOString() : null })
      });
      onUpdateSuccess();
      onClose();
    } finally {
      setIsSaving(false);
    }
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
                  setStageDueDate(application.stageDueDate?.slice(0, 10) ?? '');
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

            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                {status === 'INTERVIEW' ? 'Interview Date' : 'Assessment Due Date'}
              </label>
              <input
                type="date"
                value={status !== application.status && !deadlineEdited ? '' : stageDueDate}
                onChange={(e) => { setDeadlineEdited(true); setStageDueDate(e.target.value); }}
                disabled={status === application.status && Boolean(application.assessmentSubmittedAt || application.interviewCompletedAt)}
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
              />
            </div>
          </div>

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
            disabled={isArchiving}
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
              disabled={isSaving}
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
