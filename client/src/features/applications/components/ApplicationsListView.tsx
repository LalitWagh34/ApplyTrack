/**
 * Applications List View Component
 * Linear-style clean tabular list view of all tracked applications
 * Includes responsive cards, accessible selection, and confirmed bulk archiving.
 */
import React, { useEffect, useState } from 'react';
import { Application } from '../types/application.types.js';
import { Clock, CheckCircle2, ChevronRight, AlertCircle, Trash2, CheckSquare } from 'lucide-react';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';
import { applicationAge, formatApplicationDate, nextApplicationAction } from '../listPresentation.js';

interface ApplicationsListViewProps {
  applications: Application[];
  onSelectApplication: (app: Application) => void;
  onArchive?: (id: string) => void | Promise<void>;
  onBatchArchive?: (ids: string[]) => void | Promise<void>;
  selectionScope?: string;
  archiving?: boolean;
  hasFilters?: boolean;
  onClearFilters?: () => void;
  onAddApplication?: () => void;
}

export const ApplicationsListView: React.FC<ApplicationsListViewProps> = ({
  applications,
  onSelectApplication,
  onArchive,
  onBatchArchive,
  hasFilters = false,
  onClearFilters,
  onAddApplication,
  selectionScope = '',
  archiving = false
}) => {
  const [selection, setSelectedIds] = useState<Set<string>>(new Set());
  const selectedIds = new Set(applications.filter(application => selection.has(application.id)).map(application => application.id));
  const [archivePending, setIsArchiving] = useState(false);
  const isArchiving = archivePending || archiving;
  const [archiveError, setArchiveError] = useState('');
  useEffect(() => { setSelectedIds(new Set()); setArchiveError(''); }, [selectionScope]);
  useEffect(() => { setSelectedIds(previous => new Set(applications.filter(application => previous.has(application.id)).map(application => application.id))); }, [applications]);

  if (applications.length === 0) {
    return (
      <div
        className="applications-empty"
        style={{
          padding: '60px 24px',
          textAlign: 'center',
          color: 'var(--text-muted)',
          fontSize: '0.9rem'
        }}
      >
        <img className="workspace-empty-illustration" src={hasFilters ? '/empty-states/no-search-results.png' : '/empty-states/application-list.png'} width={176} height={176} alt="" aria-hidden="true" decoding="async" />
        <p style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{hasFilters ? 'No matching applications' : 'No applications yet'}</p>
        <p style={{ fontSize: '0.8rem', marginTop: '4px' }}>
          {hasFilters ? 'Try another search or clear your filters.' : 'Add your first application or connect Gmail from your profile.'}
        </p>
        {hasFilters && onClearFilters ? <button type="button" onClick={onClearFilters}>Clear filters</button> : onAddApplication && <button type="button" onClick={onAddApplication}>Add application</button>}
      </div>
    );
  }

  const allSelected = applications.length > 0 && selectedIds.size === applications.length;
  const someSelected = selectedIds.size > 0 && !allSelected;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(applications.map((a) => a.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const archiveApplications = async (ids: string[]) => {
    if (isArchiving || ids.length === 0 || (!onArchive && !onBatchArchive)) return;
    const visibleIds = ids.filter(id => applications.some(application => application.id === id));
    if (visibleIds.length !== ids.length) return;
    const company = applications.find(application => application.id === ids[0])?.companyName || 'this application';
    if (!window.confirm(ids.length === 1 ? `Archive "${company}"?` : `Archive ${ids.length} selected applications?`)) return;
    setIsArchiving(true); setArchiveError('');
    try {
      if (onBatchArchive && (ids.length > 1 || !onArchive)) await onBatchArchive(ids);
      else if (onArchive) for (const id of ids) await onArchive(id);
      setSelectedIds(previous => new Set([...previous].filter(id => !ids.includes(id))));
    } catch { setArchiveError('Could not archive the applications. Your selection is kept. Please try again.'); }
    finally { setIsArchiving(false); }
  };

  const getPriorityBadge = (priority: string) => {
    switch (priority) {
      case 'HIGH':
        return (
          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--stage-rejected)', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--stage-rejected)' }} />
            High
          </span>
        );
      case 'MEDIUM':
        return (
          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--stage-oa)', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--stage-oa)' }} />
            Medium
          </span>
        );
      default:
        return (
          <span style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--text-muted)' }} />
            Low
          </span>
        );
    }
  };

  const getStatusPill = (status: string) => {
    switch (status) {
      case 'GHOSTED':
        return <span className="badge" style={{ color: 'var(--stage-ghosted)', backgroundColor: 'var(--bg-subtle)' }}>Ghosted</span>;
      case 'OFFER':
        return <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--stage-offer)', backgroundColor: 'rgba(16, 185, 129, 0.12)' }}>Offer</span>;
      case 'INTERVIEW':
        return <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--stage-interview)', backgroundColor: 'rgba(6, 182, 212, 0.12)' }}>Interview</span>;
      case 'OA_TEST':
        return <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--stage-oa)', backgroundColor: 'rgba(245, 158, 11, 0.12)' }}>Assessment</span>;
      case 'REJECTED':
        return <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--stage-rejected)', backgroundColor: 'rgba(244, 63, 94, 0.12)' }}>Rejected</span>;
      default:
        return <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.74rem', fontWeight: 600, color: 'var(--stage-applied)', backgroundColor: 'rgba(59, 130, 246, 0.12)' }}>Applied</span>;
    }
  };

  const renderNextAction = (application: Application) => {
    const next = nextApplicationAction(application);
    if (next) return <span className="applications-next-action" data-overdue={next.overdue}>{next.overdue ? <AlertCircle size={13} /> : <Clock size={13} />}<span>{next.label}{next.overdue ? ' due' : ''} · {formatApplicationDate(next.date)}</span></span>;
    if (application.hasReply) return <span className="applications-next-action applications-replied"><CheckCircle2 size={13} />Replied</span>;
    return <span className="applications-secondary">{application.status === 'OFFER' || application.status === 'REJECTED' ? 'No follow-up needed' : 'Awaiting reply'}</span>;
  };

  return (
    <div className="applications-list" aria-busy={isArchiving} style={{ padding: '16px', overflowX: 'hidden' }}>
      {archiveError && <div className="pipeline-feedback" role="alert"><span>{archiveError}</span><button type="button" onClick={() => setArchiveError('')}>Dismiss</button></div>}
      {/* Floating Bulk Action Bar when 1+ applications selected */}
      {selectedIds.size > 0 && (
        <div
          className="applications-selection-bar"
          role="region"
          aria-label="Selected applications"
          style={{
            marginBottom: '14px',
            padding: '10px 18px',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--accent)',
            borderRadius: '8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: 'var(--shadow-md)',
            gap: '12px',
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '0.84rem',
                fontWeight: 600,
                color: 'var(--text-primary)'
              }}
            >
              <CheckSquare size={16} style={{ color: 'var(--accent)' }} />
              <span role="status" aria-live="polite">{selectedIds.size} of {applications.length} selected</span>
            </div>

            {!allSelected && (
              <button
                disabled={isArchiving}
                onClick={toggleSelectAll}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--accent)',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: 0,
                  textDecoration: 'underline'
                }}
              >
                Select all {applications.length} shown
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              disabled={isArchiving}
              onClick={() => setSelectedIds(new Set())}
              style={{
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary)',
                fontSize: '0.78rem',
                cursor: 'pointer'
              }}
            >
              Clear Selection
            </button>

            <button
              disabled={isArchiving}
              onClick={() => { void archiveApplications([...selectedIds]); }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 14px',
                borderRadius: '6px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--stage-rejected)',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                minHeight: '40px'
              }}
            >
              <Trash2 size={14} />
              <span>{isArchiving ? 'Archiving…' : `Archive selected (${selectedIds.size})`}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Table */}
      <div
        className="applications-desktop-table"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: '10px',
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          boxShadow: 'var(--shadow-sm)'
        }}
      >
        <table style={{ width: '100%', minWidth: '860px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
          <caption className="pipeline-sr-only">Applications matching your current filters</caption>
          <thead>
            <tr
              style={{
                borderBottom: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-secondary)',
                fontSize: '0.72rem',
                textTransform: 'uppercase',
                letterSpacing: '0.06em'
              }}
            >
              {/* Select All Checkbox */}
              <th style={{ padding: '12px 14px', width: '40px', textAlign: 'center' }}>
                <label className="applications-select-target">
                <input
                  type="checkbox"
                  disabled={isArchiving}
                  aria-label="Select all shown applications"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  onChange={toggleSelectAll}
                  style={{
                    cursor: 'pointer',
                    accentColor: 'var(--accent)',
                    width: '15px',
                    height: '15px'
                  }}
                  title={allSelected ? 'Deselect all' : 'Select all'}
                /></label>
              </th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Company & Role</th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Status</th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Priority</th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Location / Salary</th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Applied Date</th>
              <th style={{ padding: '12px 16px', fontWeight: 600 }}>Next action</th>
              <th style={{ padding: '12px 16px', textAlign: 'right' }}></th>
            </tr>
          </thead>
          <tbody>
            {applications.map((app) => {
              const isSelected = selectedIds.has(app.id);

              return (
                <tr
                  key={app.id}
                  onClick={() => { if (!isArchiving) onSelectApplication(app); }}
                  style={{
                    borderBottom: '1px solid var(--border-color)',
                    cursor: 'pointer',
                    transition: 'background-color 0.12s ease',
                    backgroundColor: isSelected ? 'var(--accent-subtle)' : 'transparent'
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected) e.currentTarget.style.backgroundColor = 'var(--bg-subtle)';
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                >
                  {/* Row Checkbox */}
                  <td
                    onClick={(e) => {
                      e.stopPropagation();
                    }}
                    style={{ padding: '12px 14px', textAlign: 'center', width: '40px', cursor: 'pointer' }}
                  >
                    <label className="applications-select-target">
                    <input
                      type="checkbox"
                      disabled={isArchiving}
                      aria-label={`Select ${app.companyName}`}
                      checked={isSelected}
                      onChange={() => toggleSelectOne(app.id)}
                      style={{
                        cursor: 'pointer',
                        accentColor: 'var(--accent)',
                        width: '16px',
                        height: '16px'
                      }}
                    /></label>
                  </td>

                  {/* Company & Role */}
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <CompanyLogo
                        companyName={app.companyName}
                        domain={app.companyDomain}
                        size={28}
                      />
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button type="button" disabled={isArchiving} className="applications-open" aria-label={`Open ${app.companyName}, ${app.roleTitle}`} onClick={event => { event.stopPropagation(); onSelectApplication(app); }}>
                            {app.companyName}
                          </button>
                          {app.companyDomain && (
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                              @{app.companyDomain}
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)', fontSize: '0.75rem', marginTop: '2px' }}>
                          <span>{app.roleTitle}</span>
                          {app.notes && app.notes.startsWith('Source: ') && (
                            <span
                              style={{
                                fontSize: '0.68rem',
                                padding: '1px 6px',
                                borderRadius: '4px',
                                backgroundColor: 'var(--bg-subtle)',
                                border: '1px solid var(--border-color)',
                                color: 'var(--text-muted)'
                              }}
                            >
                              {app.notes.replace('Source: ', '')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>

                  {/* Status */}
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                      {getStatusPill(app.status)}
                      {app.stageDueDate && ['OA_TEST', 'INTERVIEW'].includes(app.status) && Number.isFinite(Date.parse(app.stageDueDate)) && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '0.68rem',
                            color: 'var(--text-secondary)',
                            backgroundColor: 'var(--bg-subtle)',
                            padding: '1px 6px',
                            borderRadius: '4px',
                            border: '1px solid var(--border-color)',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          <Clock size={10} style={{ opacity: 0.7 }} />
                          {app.status === 'INTERVIEW' ? 'Interview' : 'Assessment'} {formatApplicationDate(app.stageDueDate)}
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Priority */}
                  <td style={{ padding: '12px 16px' }}>
                    {getPriorityBadge(app.priority)}
                  </td>

                  {/* Location & Salary */}
                  <td style={{ padding: '12px 16px', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    <div>{app.location || 'Not specified'}</div>
                    {app.salaryRange && (
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem', marginTop: '2px' }}>
                        {app.salaryRange}
                      </div>
                    )}
                  </td>

                  {/* Applied Date */}
                  <td style={{ padding: '12px 16px', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    {formatApplicationDate(app.appliedDate)}
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{applicationAge(app.appliedDate)}</div>
                  </td>

                  {/* Recruiter Activity */}
                  <td style={{ padding: '12px 16px' }}>
                    {renderNextAction(app)}
                  </td>

                  {/* Actions (Delete/Archive & Chevron Right) */}
                  <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      {onArchive && (
                        <button
                          type="button"
                          disabled={isArchiving}
                          onClick={(e) => {
                            e.stopPropagation();
                            void archiveApplications([app.id]);
                          }}
                          title="Archive application"
                          aria-label={`Archive ${app.companyName}`}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-muted)',
                            cursor: 'pointer',
                            padding: '4px',
                            borderRadius: '4px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            transition: 'color 0.12s ease'
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--stage-rejected)')}
                          onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                      <ChevronRight size={16} aria-hidden="true" style={{ color: 'var(--text-muted)' }} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="applications-mobile-cards">
        {applications.map((app) => {
          const isSelected = selectedIds.has(app.id);

          return (
            <article
              className="applications-mobile-card"
              key={app.id}
              onClick={() => { if (!isArchiving) onSelectApplication(app); }}
              style={{
                padding: '13px',
                border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border-color)'}`,
                borderRadius: '10px',
                backgroundColor: isSelected ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                boxShadow: 'var(--shadow-sm)',
                cursor: 'pointer'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                  <label className="applications-select-target" onClick={event => event.stopPropagation()}><input
                    type="checkbox"
                    disabled={isArchiving}
                    checked={isSelected}
                    aria-label={`Select ${app.companyName}`}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggleSelectOne(app.id)}
                    style={{ width: '16px', height: '16px', accentColor: 'var(--accent)', flexShrink: 0 }}
                  /></label>
                  <CompanyLogo companyName={app.companyName} domain={app.companyDomain} size={30} />
                  <div style={{ minWidth: 0 }}>
                    <button type="button" disabled={isArchiving} className="applications-open" aria-label={`Open ${app.companyName}, ${app.roleTitle}`} onClick={event => { event.stopPropagation(); onSelectApplication(app); }}>{app.companyName}</button>
                    <div className="applications-card-role">{app.roleTitle}</div>
                  </div>
                </div>
              </div>
              <div className="applications-card-meta">{getStatusPill(app.status)}{getPriorityBadge(app.priority)}<span>{app.location || 'Not specified'}</span>{app.salaryRange && <span>{app.salaryRange}</span>}</div>
              <div className="applications-card-next">{renderNextAction(app)}</div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '12px', color: 'var(--text-secondary)', fontSize: '0.74rem' }}>
                <span>Applied {formatApplicationDate(app.appliedDate)} <span className="applications-secondary">· {applicationAge(app.appliedDate)}</span></span>
                {onArchive && (
                  <button
                    type="button"
                    disabled={isArchiving}
                    onClick={(event) => {
                      event.stopPropagation();
                      void archiveApplications([app.id]);
                    }}
                    aria-label={`Archive ${app.companyName}`}
                    style={{ border: 'none', background: 'none', color: 'var(--text-muted)', padding: '4px', cursor: 'pointer', display: 'flex' }}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};

export default ApplicationsListView;
