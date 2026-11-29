import React from 'react';
import { Plus, Search, X } from 'lucide-react';
import type { ApplicationStatus } from '../types/application.types.js';
import { PIPELINE_STAGES, PipelineSort } from '../../kanban/pipelinePresentation.js';

interface ListToolbarProps {
  count: number; total: number; search: string; priority: string | null; status: ApplicationStatus | 'ALL'; sort: PipelineSort;
  onSearch: (value: string) => void; onPriority: (value: string | null) => void; onStatus: (value: ApplicationStatus | 'ALL') => void;
  onSort: (value: PipelineSort) => void; onClear: () => void; onAdd: () => void; loading?: boolean; busy?: boolean; contextLabel?: string;
}
export function ApplicationsListToolbar(props: ListToolbarProps) {
  const filtered = Boolean(props.search.trim() || props.priority || props.status !== 'ALL' || props.contextLabel);
  return <section className="pipeline-toolbar applications-list-toolbar" aria-label="Application list controls">
    <div className="pipeline-heading-row"><div><span className="pipeline-eyebrow">ALL YOUR APPLICATIONS</span><h1>Applications <span>{props.loading ? '…' : filtered ? `${props.count} of ${props.total}` : props.total}</span></h1><p>Search, compare, and manage your applications.</p></div><button type="button" className="pipeline-add" disabled={props.busy} onClick={props.onAdd}><Plus size={17} />Add application</button></div>
    <fieldset className="pipeline-controls" disabled={props.busy}>
      <label className="pipeline-search"><Search size={16} /><span className="pipeline-sr-only">Search applications</span><input type="search" value={props.search} placeholder="Search company, role or location" onChange={event => props.onSearch(event.target.value)} /></label>
      <label className="pipeline-select"><span className="pipeline-sr-only">Filter applications by status</span><select value={props.status} onChange={event => { const value = event.target.value; if (value === 'ALL' || PIPELINE_STAGES.some(stage => stage.id === value)) props.onStatus(value as ApplicationStatus | 'ALL'); }}><option value="ALL">All statuses</option>{PIPELINE_STAGES.map(stage => <option key={stage.id} value={stage.id}>{stage.title}</option>)}</select></label>
      <label className="pipeline-select"><span className="pipeline-sr-only">Filter applications by priority</span><select value={props.priority || ''} onChange={event => props.onPriority(event.target.value || null)}><option value="">All priorities</option><option value="HIGH">High priority</option><option value="MEDIUM">Medium priority</option><option value="LOW">Low priority</option></select></label>
      <label className="pipeline-select"><span className="pipeline-sr-only">Sort application list</span><select value={props.sort} onChange={event => { const value = event.target.value; if (['newest', 'oldest', 'company', 'deadline'].includes(value)) props.onSort(value as PipelineSort); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="company">Company A–Z</option><option value="deadline">Next deadline</option></select></label>
    </fieldset>
    {filtered && <div className="pipeline-filter-chips"><span>{props.contextLabel ? props.contextLabel + ' · ' : ''}{props.count} matching applications</span><button type="button" disabled={props.busy} onClick={props.onClear}><X size={14} />Clear filters</button></div>}
  </section>;
}
