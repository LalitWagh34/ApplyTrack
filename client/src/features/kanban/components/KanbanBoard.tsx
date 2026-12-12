/**
 * Kanban Board Component
 * Linear-inspired minimal horizontal multi-column board with drag-and-drop state updates
 */
import React, { useState } from 'react';
import { Application, ApplicationStatus } from '../../applications/types/application.types.js';
import { KanbanColumn } from './KanbanColumn.js';
import { Plus } from 'lucide-react';
import { PIPELINE_STAGES, sortPipelineApplications, PipelineSort } from '../pipelinePresentation.js';

interface KanbanBoardProps {
  applications: Application[];
  onCardClick: (app: Application) => void;
  onStatusChange: (id: string, newStatus: ApplicationStatus) => void;
  onAssessmentSubmission?: (application: Application) => void;
  onArchive?: (id: string) => void;
  sortBy?: PipelineSort;
  hasFilters?: boolean;
  onClearFilters?: () => void;
  onAddApplication?: () => void;
  mobileStage?: ApplicationStatus | 'ALL';
  onMobileStageChange?: (stage: ApplicationStatus | 'ALL') => void;
}

const COLUMNS = PIPELINE_STAGES;

export const KanbanBoard: React.FC<KanbanBoardProps> = ({
  applications,
  onCardClick,
  onStatusChange,
  onAssessmentSubmission,
  onArchive,
  sortBy = 'newest',
  hasFilters = false,
  onClearFilters,
  onAddApplication,
  mobileStage,
  onMobileStageChange
}) => {
  const [draggedAppId, setDraggedAppId] = useState<string | null>(null);
  const [localMobileStage, setLocalMobileStage] = useState<ApplicationStatus | 'ALL'>('ALL');
  const mobileSelectedStage = mobileStage ?? localMobileStage;
  const setMobileSelectedStage = onMobileStageChange ?? setLocalMobileStage;

  const handleDragStart = (_e: React.DragEvent, id: string) => {
    setDraggedAppId(id);
  };

  const handleDrop = (_e: React.DragEvent, targetStatus: ApplicationStatus) => {
    if (!draggedAppId) return;

    const currentApp = applications.find((a) => a.id === draggedAppId);
    if (currentApp && currentApp.status !== targetStatus) {
      onStatusChange(draggedAppId, targetStatus);
    }
    setDraggedAppId(null);
  };

  // Responsive CSS limits the mobile stage without hiding desktop columns.
  const displayedColumns = COLUMNS;

  return (
    <div>
      {/* Mobile Stage Selector Pill Strip */}
      <div
        className="mobile-only pipeline-stage-tabs"
        role="group"
        aria-label="Filter pipeline by stage"
        style={{
          display: 'flex',
          gap: '8px',
          overflowX: 'auto',
          padding: '10px 16px',
          borderBottom: '1px solid var(--border-color)',
          backgroundColor: 'var(--bg-app)',
          WebkitOverflowScrolling: 'touch'
        }}
      >
        <button
          type="button"
          aria-pressed={mobileSelectedStage === 'ALL'}
          onClick={() => setMobileSelectedStage('ALL')}
          style={{
            padding: '5px 12px',
            borderRadius: '9999px',
            border: '1px solid var(--border-color)',
            backgroundColor: mobileSelectedStage === 'ALL' ? 'var(--action-bg)' : 'var(--bg-surface)',
            color: mobileSelectedStage === 'ALL' ? '#ffffff' : 'var(--text-secondary)',
            fontSize: '0.74rem',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            cursor: 'pointer',
            transition: 'all 0.15s ease'
          }}
        >
          All ({applications.length})
        </button>
        {COLUMNS.map((col) => {
          const count = applications.filter((a) => a.status === col.id).length;
          const isSelected = mobileSelectedStage === col.id;
          return (
            <button
              key={col.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => setMobileSelectedStage(col.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                padding: '5px 12px',
                borderRadius: '9999px',
                border: '1px solid var(--border-color)',
                backgroundColor: isSelected ? 'var(--action-bg)' : 'var(--bg-surface)',
                color: isSelected ? '#ffffff' : 'var(--text-secondary)',
                fontSize: '0.74rem',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
            >
              <span>{col.title}</span>
              <span
                style={{
                  padding: '1px 5px',
                  borderRadius: '9999px',
                  fontSize: '0.66rem',
                  backgroundColor: isSelected ? 'rgba(255,255,255,0.25)' : 'var(--bg-subtle)',
                  color: isSelected ? '#ffffff' : 'var(--text-muted)'
                }}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Columns Container */}
      <div
        className="kanban-scroll-container pipeline-board"
        style={{
          minHeight: 'calc(100vh - 120px)',
          alignItems: 'flex-start'
        }}
      >
        {applications.length === 0 ? <div className="pipeline-empty">
          <img className="workspace-empty-illustration" src={hasFilters ? '/empty-states/no-search-results.png' : '/empty-states/application-board.png'} width={176} height={176} alt="" aria-hidden="true" decoding="async" />
          <h2>{hasFilters ? 'No matching applications' : 'Your next opportunity starts here'}</h2>
          <p>{hasFilters ? 'Try another search or clear your filters to see your pipeline.' : 'Add your first application, or connect Gmail from your profile to bring in recent applications.'}</p>
          {hasFilters && onClearFilters ? <button type="button" onClick={onClearFilters}>Clear filters</button>
            : onAddApplication && <button type="button" onClick={onAddApplication}><Plus size={16} />Add application</button>}
        </div> : displayedColumns.map((col) => {
          const colApps = sortPipelineApplications(applications.filter((app) => app.status === col.id), sortBy);
          return (
            <KanbanColumn
              key={col.id}
              id={col.id}
              title={col.title}
              accentColor={col.colorVar}
              applications={colApps}
              onCardClick={onCardClick}
              onDragStart={handleDragStart}
              onDrop={handleDrop}
              onArchive={onArchive}
              onStatusChange={onStatusChange}
              onAssessmentSubmission={onAssessmentSubmission}
              mobileHidden={mobileSelectedStage === 'ALL' ? colApps.length === 0 : mobileSelectedStage !== col.id}
            />
          );
        })}
      </div>
    </div>
  );
};

export default KanbanBoard;
