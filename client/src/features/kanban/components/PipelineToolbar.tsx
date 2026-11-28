import React from 'react';
import { ArrowDownUp, Filter, Plus, Search, X } from 'lucide-react';
import type { PipelineSort } from '../pipelinePresentation.js';

interface PipelineToolbarProps {
  count: number;
  total: number;
  search: string;
  onSearch: (value: string) => void;
  priority: string | null;
  onPriority: (value: string | null) => void;
  sort: PipelineSort;
  onSort: (value: PipelineSort) => void;
  onAdd: () => void;
  loading?: boolean;
}

export function PipelineToolbar({ count, total, search, onSearch, priority, onPriority, sort, onSort, onAdd, loading = false }: PipelineToolbarProps) {
  const filtered = Boolean(search.trim() || priority);
  return <section className="pipeline-toolbar" aria-label="Pipeline controls">
    <div className="pipeline-heading-row">
      <div><span className="pipeline-eyebrow">YOUR JOB SEARCH</span><h1>Pipeline <span>{loading ? '…' : filtered ? `${count} of ${total}` : total}</span></h1><p>Every opportunity. One clear view.</p></div>
      <button type="button" className="pipeline-add" onClick={onAdd}><Plus size={17} /><span>Add application</span></button>
    </div>
    <div className="pipeline-controls">
      <label className="pipeline-search"><Search size={16} aria-hidden="true" /><span className="pipeline-sr-only">Search pipeline</span><input type="search" value={search} onChange={event => onSearch(event.target.value)} placeholder="Search company, role or location" /></label>
      <label className="pipeline-select"><Filter size={14} aria-hidden="true" /><span className="pipeline-sr-only">Filter by priority</span><select value={priority || ''} onChange={event => onPriority(event.target.value || null)}><option value="">All priorities</option><option value="HIGH">High priority</option><option value="MEDIUM">Medium priority</option><option value="LOW">Low priority</option></select></label>
      <label className="pipeline-select"><ArrowDownUp size={14} aria-hidden="true" /><span className="pipeline-sr-only">Sort applications</span><select value={sort} onChange={event => {
        const value = event.target.value;
        if (value === 'newest' || value === 'oldest' || value === 'company' || value === 'deadline') onSort(value);
      }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="company">Company A–Z</option><option value="deadline">Deadline first</option></select></label>
    </div>
    {filtered && <div className="pipeline-filter-chips" aria-label="Active filters">
      {search.trim() && <button type="button" onClick={() => onSearch('')} aria-label="Clear search"><span>Search: {search.trim()}</span><X size={13} /></button>}
      {priority && <button type="button" onClick={() => onPriority(null)} aria-label="Clear priority filter"><span>{priority.toLowerCase()} priority</span><X size={13} /></button>}
      <button type="button" className="pipeline-clear" onClick={() => { onSearch(''); onPriority(null); }}>Clear all</button>
    </div>}
  </section>;
}
