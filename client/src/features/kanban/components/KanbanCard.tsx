/**
 * Kanban Card Component
 * Linear-inspired minimal card with drag handle, status badges, and overdue follow-up indicators
 */
import React, { useState } from 'react';
import { Application, ApplicationStatus } from '../../applications/types/application.types.js';
import { MapPin, DollarSign, Clock, Calendar, AlertCircle, Trash2, MoreHorizontal, ArrowUpRight } from 'lucide-react';
import { PIPELINE_STAGES, recruiterFollowUpEligible } from '../pipelinePresentation.js';
import { CalendarPickerModal } from './CalendarPickerModal.js';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';

interface KanbanCardProps {
  application: Application;
  onClick: (app: Application) => void;
  onDragStart: (e: React.DragEvent, id: string) => void;
  onArchive?: (id: string, e: React.MouseEvent) => void;
  onStatusChange?: (id: string, status: ApplicationStatus) => void;
  onAssessmentSubmission?: (application: Application) => void;
}

export const KanbanCard: React.FC<KanbanCardProps> = ({
  application,
  onClick,
  onDragStart,
  onArchive,
  onStatusChange,
  onAssessmentSubmission
}) => {
  const [isCalendarPickerOpen, setIsCalendarPickerOpen] = useState(false);
  const isOverdue =
    application.nextFollowUpDate &&
    new Date(application.nextFollowUpDate) <= new Date() &&
    recruiterFollowUpEligible(application);

  const formatDueDate = (dateStr: string, status: string) => {
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return 'Due soon';
      const formatted = d.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric'
      });
      return status === 'INTERVIEW' ? `Interview ${formatted}` : `Due ${formatted}`;
    } catch {
      return 'Due date set';
    }
  };

  const formatRelativeDate = (dateStr: string) => {
    const timestamp = Date.parse(dateStr);
    if (!Number.isFinite(timestamp)) return 'Date unavailable';
    const diffDays = Math.floor(
      (Date.now() - timestamp) / (1000 * 60 * 60 * 24)
    );
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 0) return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `${diffDays}d ago`;
  };

  return (
    <article
      draggable
      onDragStart={(e) => {
        if (e.target instanceof HTMLElement && e.target.closest('button, select, summary, details')) { e.preventDefault(); return; }
        onDragStart(e, application.id);
      }}
      onClick={() => onClick(application)}
      onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onClick(application); } }}
      tabIndex={0}
      aria-label={`${application.companyName}, ${application.roleTitle}. Open application details`}
      className="card-hover pipeline-card"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-color)',
        borderRadius: '14px',
        padding: '16px',
        cursor: 'grab',
        position: 'relative',
        userSelect: 'none'
      }}
    >
      {/* Top Header: Company Name & Overdue Badge */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <CompanyLogo
            companyName={application.companyName}
            domain={application.companyDomain}
            size={30}
          />
          <h4
            style={{
              fontSize: '0.92rem',
              fontWeight: 600,
              color: 'var(--text-primary)',
              letterSpacing: '-0.01em',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis'
            }}
          >
            {application.companyName}
          </h4>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {isOverdue && (
            <span
              className="badge"
              style={{
                backgroundColor: 'rgba(245, 158, 11, 0.15)',
                color: 'var(--stage-oa)',
                border: '1px solid var(--stage-oa)'
              }}
              title="Follow-up due. Review this application in Radar."
            >
              <AlertCircle size={11} />
              Follow-up
            </span>
          )}

          <details className="pipeline-card-menu" onClick={event => event.stopPropagation()}
            onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.stopPropagation(); } }}
            onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) event.currentTarget.open = false; }}>
            <summary aria-label={`Actions for ${application.companyName}`}><MoreHorizontal size={18} /></summary>
            <div className="pipeline-card-actions">
              <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); onClick(application); }}><ArrowUpRight size={15} />Open details</button>
              {onStatusChange && <label>Move to stage<select aria-label={`Move ${application.companyName} to stage`} value={application.status} onChange={event => {
                const stage = PIPELINE_STAGES.find(item => item.id === event.target.value);
                if (stage && stage.id !== application.status) onStatusChange(application.id, stage.id);
                event.currentTarget.closest('details')?.removeAttribute('open');
              }}>{PIPELINE_STAGES.map(stage => <option key={stage.id} value={stage.id}>{stage.title}</option>)}</select></label>}
              {onArchive && <button type="button" className="pipeline-archive" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); onArchive(application.id, event); }}><Trash2 size={14} />Archive application</button>}
            </div>
          </details>
        </div>
      </div>

      {/* Role Title */}
      <p
        className="pipeline-card-role"
        style={{
          fontSize: '0.82rem',
          color: 'var(--text-secondary)',
          marginTop: '4px',
          fontWeight: 400
        }}
      >
        {application.roleTitle}
      </p>

      {/* Meta Pills (Domain, Due Date, Source, Location, Salary) */}
      <div className="pipeline-card-meta" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '12px' }}>
        {application.stageDueDate && !['OFFER', 'REJECTED', 'GHOSTED'].includes(application.status) && !application.assessmentSubmittedAt && !application.interviewCompletedAt && (
          <button
            className="pipeline-deadline"
            data-overdue={(application.status === 'OA_TEST' || application.status === 'INTERVIEW') && Date.parse(application.stageDueDate) < Date.now()}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsCalendarPickerOpen(true);
            }}
            title="Click to add deadline to Google Calendar or Apple Calendar (.ics)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: '4px',
              padding: '2px 6px',
              fontSize: '0.68rem',
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'background-color 0.12s ease'
            }}
            onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--border-color)')}
            onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-subtle)')}
          >
            <Calendar size={10} />
            <span>{formatDueDate(application.stageDueDate, application.status)}</span>
            <span style={{ fontSize: '0.62rem', opacity: 0.65, marginLeft: '2px' }}>📅+</span>
          </button>
        )}

        {application.companyDomain && (
          <span
            className="badge"
            style={{
              backgroundColor: 'var(--accent-subtle)',
              color: 'var(--accent)',
              border: '1px solid var(--accent-border)',
              fontSize: '0.68rem',
              fontWeight: 500
            }}
          >
            @{application.companyDomain}
          </span>
        )}

        {application.notes && application.notes.startsWith('Source: ') && (
          <span
            className="badge"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-color)',
              fontSize: '0.68rem'
            }}
          >
            {application.notes.replace('Source: ', '')}
          </span>
        )}

        {application.location && (
          <span
            className="badge"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-color)'
            }}
          >
            <MapPin size={10} />
            {application.location}
          </span>
        )}

        {application.salaryRange && (
          <span
            className="badge"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-color)'
            }}
          >
            <DollarSign size={10} />
            {application.salaryRange}
          </span>
        )}
      </div>
      {application.status === 'OA_TEST' && <div className="application-progress">
        {application.assessmentSubmittedAt ? <span className="application-progress-status">Submitted · Waiting for feedback</span>
          : onAssessmentSubmission && <button type="button" className="application-progress-action"
            onClick={event => { event.stopPropagation(); onAssessmentSubmission(application); }}>Mark submitted</button>}
      </div>}
      {application.status === 'INTERVIEW' && <div className="application-progress">
        {application.interviewCompletedAt && <span className="application-progress-status">Completed · Waiting for feedback</span>}
        <button type="button" className="application-progress-action" onClick={event => { event.stopPropagation(); onClick(application); }}>
          {application.interviewCompletedAt ? 'Manage interview' : 'Mark completed'}
        </button>
      </div>}

      {/* Footer Info: Applied Date & Follow-up countdown */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: '12px',
          paddingTop: '8px',
          borderTop: '1px solid var(--border-color)',
          fontSize: '0.74rem',
          color: 'var(--text-muted)'
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <Clock size={11} />
          <span>Applied</span>
          {formatRelativeDate(application.appliedDate)}
        </span>

        {application.hasReply ? (
          <span style={{ color: 'var(--stage-offer)', fontWeight: 500 }}>
            Replied
          </span>
        ) : application.followUpCount > 0 ? (
          <span>{application.followUpCount} sent</span>
        ) : <span className={`pipeline-priority pipeline-priority--${application.priority.toLowerCase()}`}>{application.priority.toLowerCase()} priority</span>}
      </div>

      {/* Calendar Picker Modal */}
      {application.stageDueDate && !['OFFER', 'REJECTED', 'GHOSTED'].includes(application.status) && !application.assessmentSubmittedAt && !application.interviewCompletedAt && (
        <CalendarPickerModal
          isOpen={isCalendarPickerOpen}
          onClose={() => setIsCalendarPickerOpen(false)}
          companyName={application.companyName}
          event={{
            title: `[${application.status === 'INTERVIEW' ? 'Interview' : 'OA Due'}] ${application.roleTitle} at ${application.companyName}`,
            description: `Application details:\nCompany: ${application.companyName}\nRole: ${application.roleTitle}\nStatus: ${application.status}\n${application.jobUrl ? `Job Link: ${application.jobUrl}\n` : ''}${application.notes ? `Notes: ${application.notes}` : ''}`,
            startDate: new Date(application.stageDueDate),
            durationMinutes: application.status === 'INTERVIEW' ? 60 : 120
          }}
        />
      )}
    </article>
  );
};

export default KanbanCard;
