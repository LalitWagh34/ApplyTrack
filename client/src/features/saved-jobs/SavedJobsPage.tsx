import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark, Check, Download, ExternalLink, Link2, MapPin, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { WorkspaceLoading, WorkspaceLoadError } from '../../components/ui/WorkspaceLoading.js';
import { CompanyLogo } from '../../components/ui/CompanyLogo.js';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { savedJobsApi, SavedJobsApiError } from './savedJobsApi.js';
import { savedJobsCache } from './savedJobsCache.js';
import { SavedJobEditor } from './SavedJobEditor.js';
import { safeSavedJobUrl, SavedJob, SavedJobInput, SavedJobMatch, SavedJobSummary } from './savedJobs.types.js';
import { exportSavedJobsToCSV } from '../../utils/csvExport.utils.js';
import type { User } from '../auth/types/auth.types.js';
import { applicationsApi } from '../applications/api/applicationsApi.js';
import type { Application } from '../applications/types/application.types.js';

export function savedJobDate(value: string): string { return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value)); }
function today(): string { const value = new Date(); return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`; }
function ApplySavedJob({ job, onClose, onApplied, onOpenMatch }: { job: SavedJobSummary; onClose: () => void; onApplied: () => void; onOpenMatch: (match: SavedJobMatch) => void }) {
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [matches, setMatches] = useState<SavedJobMatch[]>(job.matches || []);
  const [applications, setApplications] = useState<Application[]>([]);
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState('');
  const [checkRevision, setCheckRevision] = useState(0);
  const [showSearch, setShowSearch] = useState(false);
  const [search, setSearch] = useState('');
  const [separateConfirmed, setSeparateConfirmed] = useState(false);
  const dialog = useDialogFocus(true, onClose, !busy);
  useEffect(() => {
    let active = true;
    const snapshot = savedJobsCache.capture();
    setChecking(true); setCheckError(''); setSeparateConfirmed(false);
    void Promise.all([savedJobsApi.list(), applicationsApi.list()]).then(([saved, pipeline]) => {
      if (!active || !savedJobsCache.sameSession(snapshot)) return;
      if (applicationsApi.getListReadState()?.source !== 'server') throw new Error('Existing applications could not be checked. Retry before continuing.');
      const current = saved.find(item => item.id === job.id);
      if (!current) throw new Error('This saved job is no longer available. Close this dialog and refresh Saved Jobs.');
      if (current.appliedAt && (!job.applicationUnavailable || !current.applicationUnavailable)) throw new Error('This job was already marked as applied. Close this dialog and refresh Saved Jobs.');
      setApplications(pipeline.applications);
      const available = new Map(pipeline.applications.map(application => [application.id, application]));
      setMatches((current.matches || []).filter(match => match.kind === 'application' && available.has(match.id))
        .map(match => ({ ...match, appliedDate: available.get(match.id)!.appliedDate })));
    }).catch(value => {
      if (active && savedJobsCache.sameSession(snapshot)) setCheckError(value instanceof Error ? value.message : 'Unable to check existing applications. Please retry.');
    }).finally(() => { if (active && savedJobsCache.sameSession(snapshot)) setChecking(false); });
    return () => { active = false; };
  }, [job.id, job.applicationUnavailable, checkRevision]);
  const apply = async (applicationId?: string, separate = false) => {
    if (busy || checking || checkError || job.applicationUnavailable && !applicationId) return;
    if (!applicationId && matches.length && (!separate || !separateConfirmed)) {
      setError('Link an existing application or confirm this is a separate application.'); return;
    }
    const snapshot = savedJobsCache.capture(); setBusy(true); setError('');
    try {
      if (applicationId) await savedJobsApi.link(job.id, applicationId);
      else await savedJobsApi.apply(job.id, date, separate);
      if (savedJobsCache.sameSession(snapshot)) onApplied();
    } catch (value) {
      if (!savedJobsCache.sameSession(snapshot)) return;
      setError(value instanceof Error ? value.message : 'Unable to update this job.');
      if (value instanceof SavedJobsApiError && value.status === 409 && value.matches.length) {
        setMatches(value.matches); setSeparateConfirmed(false); setShowSearch(false);
      }
    } finally { if (savedJobsCache.sameSession(snapshot)) setBusy(false); }
  };
  const query = search.normalize('NFKC').trim().toLowerCase();
  const searchResults = applications.filter(application => !query || [application.companyName, application.roleTitle]
    .some(value => value.normalize('NFKC').toLowerCase().includes(query)));
  const candidates: SavedJobMatch[] = showSearch
    ? searchResults.slice(0, 10).map(application => ({ id: application.id, kind: 'application', companyName: application.companyName,
      roleTitle: application.roleTitle, reason: 'company-role', appliedDate: application.appliedDate })) : matches;
  const disabled = busy || checking || Boolean(checkError);
  return <div className="modal-overlay saved-job-overlay"><div ref={dialog} className="saved-job-dialog saved-job-apply-dialog" role="dialog" aria-modal="true" aria-labelledby="saved-job-apply-title" tabIndex={-1}>
    <header><div><span className="saved-jobs-eyebrow">NEXT STEP</span><h2 id="saved-job-apply-title">{job.applicationUnavailable ? 'Relink application' : 'Mark as applied'}</h2></div><button type="button" className="saved-job-icon-button" disabled={busy} onClick={onClose} aria-label="Close apply dialog"><X size={18} /></button></header>
    <form onSubmit={event => { event.preventDefault(); void apply(undefined, matches.length > 0 && separateConfirmed); }} aria-busy={busy || checking}>
      <p><strong>{job.companyName}</strong> · {job.roleTitle}</p><p className="saved-job-secondary">Move this opportunity into your application pipeline. Its saved description and notes will be retained.</p>
      {checking && <p role="status">Checking existing applications…</p>}
      {checkError && <div className="saved-job-error" role="alert"><p>{checkError}</p><button type="button" disabled={busy || checking} onClick={() => setCheckRevision(value => value + 1)}>Retry check</button></div>}
      {!checking && !checkError && <>
        <p className="saved-job-secondary">{job.applicationUnavailable ? 'The previous application is unavailable. Choose an active application to link.' : matches.length ? 'A matching application may already exist. Choose whether to link it or create a separate application.' : 'No suggested matches found. You can search existing applications before creating a new one.'}</p>
        <button type="button" aria-expanded={showSearch} disabled={busy} onClick={() => setShowSearch(value => !value)}><Search size={14} />{showSearch ? 'Show suggested matches' : 'Search existing applications'}</button>
        {showSearch && <label className="saved-job-application-search">Find an existing application<input type="search" value={search} disabled={busy} placeholder="Search company or role" onChange={event => setSearch(event.target.value)} /></label>}
        {candidates.length > 0 && <div className="saved-job-matches"><strong>{showSearch ? 'Existing applications' : 'Suggested applications'}</strong>{candidates.map(match => <div key={match.id}>
          <span>{match.companyName} · {match.roleTitle}{match.fromGmail ? ' · Gmail import' : ''}</span>
          <small>{match.appliedDate ? `Applied ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(match.appliedDate))}` : 'Application date unavailable'}{applications.find(application => application.id === match.id)?.status ? ` · ${applications.find(application => application.id === match.id)!.status.replace(/_/g, ' ')}` : ''}</small>
          <div><button type="button" disabled={disabled} onClick={() => onOpenMatch(match)}>Review</button><button type="button" className="saved-job-primary" disabled={disabled} onClick={() => { void apply(match.id); }}>Link this application</button></div>
        </div>)}</div>}
        {showSearch && !candidates.length && <p role="status">No applications match your search.</p>}
        {showSearch && searchResults.length > 10 && <p className="saved-job-secondary">Showing 10 of {searchResults.length} applications. Refine your search to find another application.</p>}
        <p className="saved-job-secondary">Linking uses the existing application and its original applied date. It does not create another pipeline card.</p>
      </>}
      {!job.applicationUnavailable && <label>Application date for a new application<input type="date" required value={date} disabled={disabled} onChange={event => setDate(event.target.value)} /></label>}
      {!job.applicationUnavailable && matches.length > 0 && <label className="saved-job-separate-confirm"><input type="checkbox" checked={separateConfirmed} disabled={disabled} onChange={event => setSeparateConfirmed(event.target.checked)} /><span>This is a separate application, even if a similar one exists.</span></label>}
      {error && <p role="alert" className="saved-job-error">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>Cancel</button>{!job.applicationUnavailable && <button type="submit" className={matches.length ? undefined : 'saved-job-primary'} disabled={disabled || !date || matches.length > 0 && !separateConfirmed}><Check size={15} />{busy ? 'Updating…' : matches.length ? 'Create a separate application' : 'Add to Applied'}</button>}</footer>
    </form>
  </div></div>;
}

export function SavedJobsPage({ user, onSignIn, onApplied, onOpenApplication, sharedJob, onShareConsumed }: {
  user: User | null; onSignIn: () => void; onApplied: () => void; onOpenApplication: (id: string) => Promise<void>;
  sharedJob?: SavedJobInput | null; onShareConsumed?: () => void;
}) {
  const [jobs, setJobs] = useState<SavedJobSummary[]>(() => savedJobsCache.read() || []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [sort, setSort] = useState('newest');
  const [tab, setTab] = useState<'saved' | 'applied'>('saved');
  const [editor, setEditor] = useState<{ job: SavedJob | null; initial?: SavedJobInput } | null>(null);
  const [applying, setApplying] = useState<SavedJobSummary | null>(null);
  const [working, setWorking] = useState(false);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const snapshot = savedJobsCache.capture(); if (!snapshot) return;
    const id = ++sequence.current; setLoading(true); setError('');
    try { const rows = await savedJobsApi.list(); if (id === sequence.current && savedJobsCache.sameSession(snapshot)) setJobs(rows); }
    catch (value) { if (id === sequence.current && savedJobsCache.sameSession(snapshot)) setError(value instanceof Error ? value.message : 'Unable to load saved jobs.'); }
    finally { if (id === sequence.current && savedJobsCache.sameSession(snapshot)) setLoading(false); }
  }, []);
  useEffect(() => {
    sequence.current++; setJobs(savedJobsCache.read() || []); setEditor(null); setApplying(null); setNotice(''); setError(''); setWorking(false); setSearch(''); setPriority('');
    if (!user) { setLoading(false); return; }
    void reload();
    const refresh = () => { if (document.visibilityState !== 'hidden') void reload(); };
    const applicationsChanged = () => { savedJobsCache.invalidate(false); refresh(); };
    const storage = (event: StorageEvent) => { if (event.key === savedJobsCache.changeKey(user.id)) { savedJobsCache.invalidate(false); refresh(); } };
    window.addEventListener('applytrack-saved-jobs-changed', refresh); window.addEventListener('focus', refresh); window.addEventListener('online', refresh); window.addEventListener('storage', storage);
    window.addEventListener('applytrack-applications-changed', applicationsChanged);
    return () => { sequence.current++; window.removeEventListener('applytrack-saved-jobs-changed', refresh); window.removeEventListener('applytrack-applications-changed', applicationsChanged); window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh); window.removeEventListener('storage', storage); };
  }, [user?.id, reload]);
  useEffect(() => { if (user && sharedJob) { setEditor({ job: null, initial: sharedJob }); onShareConsumed?.(); } }, [user?.id, sharedJob]);
  const operate = async (operation: () => Promise<void>) => {
    if (working) return;
    const snapshot = savedJobsCache.capture(); setWorking(true); setError('');
    try { await operation(); }
    catch (value) { if (savedJobsCache.sameSession(snapshot)) setError(value instanceof Error ? value.message : 'Unable to update saved jobs.'); }
    finally { if (savedJobsCache.sameSession(snapshot)) setWorking(false); }
  };
  const openMatch = (match: SavedJobMatch) => { void operate(async () => {
    const snapshot = savedJobsCache.capture();
    if (match.kind === 'saved') { const job = await savedJobsApi.get(match.id); if (savedJobsCache.sameSession(snapshot)) setEditor({ job }); }
    else { await onOpenApplication(match.id); if (savedJobsCache.sameSession(snapshot)) { setEditor(null); setApplying(null); } }
  }); };
  if (!user) return <section className="saved-jobs-page"><div className="pipeline-empty"><Bookmark size={30} /><h1>Your next opportunity, saved</h1><p>Sign in to keep a wishlist of jobs you want to apply to.</p><button type="button" onClick={onSignIn}>Sign in</button></div></section>;
  const query = search.trim().toLowerCase();
  const visible = jobs.filter(job => Boolean(job.appliedAt) === (tab === 'applied') && (!priority || job.priority === priority) && (!query || [job.companyName, job.roleTitle, job.location || ''].some(value => value.toLowerCase().includes(query)))).sort((a, b) => {
    if (sort === 'company') return a.companyName.localeCompare(b.companyName);
    if (sort === 'deadline') return (a.deadline ? Date.parse(a.deadline) : Infinity) - (b.deadline ? Date.parse(b.deadline) : Infinity) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
  const filtered = Boolean(query || priority);
  return <section className="saved-jobs-page">
    <div className="saved-jobs-heading"><div><span className="saved-jobs-eyebrow">ROOM FOR YOUR NEXT MOVE</span><h1>Saved Jobs <span>{jobs.filter(job => !job.appliedAt).length}</span></h1><p>Keep the opportunities you want to come back to.</p></div><button type="button" className="saved-job-primary" onClick={() => setEditor({ job: null })}><Plus size={17} />Save a job</button></div>
    <p className="saved-jobs-capture-hint">Share a posting to the installed ApplyTrack app on supported mobile browsers, or paste its link here.</p>
    <div className="saved-jobs-toolbar"><button type="button" onClick={() => setEditor({ job: null })}><Link2 size={16} />Paste job link</button><label className="pipeline-search"><Search size={16} /><span className="pipeline-sr-only">Search saved jobs</span><input type="search" value={search} placeholder="Search company, role or location" onChange={event => setSearch(event.target.value)} /></label>
      <label><span className="pipeline-sr-only">Priority</span><select value={priority} onChange={event => setPriority(event.target.value)}><option value="">All priorities</option><option value="HIGH">High priority</option><option value="MEDIUM">Medium priority</option><option value="LOW">Low priority</option></select></label>
      <label><span className="pipeline-sr-only">Sort saved jobs</span><select value={sort} onChange={event => setSort(event.target.value)}><option value="newest">Newest first</option><option value="deadline">Deadline first</option><option value="company">Company A–Z</option></select></label>
      <button type="button" disabled={working || jobs.length === 0} onClick={() => { void operate(async () => { const snapshot = savedJobsCache.capture(); const rows = await savedJobsApi.export(); if (savedJobsCache.sameSession(snapshot)) exportSavedJobsToCSV(rows); }); }}><Download size={15} />Export all</button>
      <button type="button" disabled={loading} onClick={() => { void reload(); }} aria-label="Refresh saved jobs"><RefreshCw size={16} /></button>
    </div>
    <div className="saved-jobs-tabs" role="group" aria-label="Saved job state"><button type="button" aria-pressed={tab === 'saved'} onClick={() => setTab('saved')}>Saved <span>{jobs.filter(job => !job.appliedAt).length}</span></button><button type="button" aria-pressed={tab === 'applied'} onClick={() => setTab('applied')}>Applied <span>{jobs.filter(job => job.appliedAt).length}</span></button>{filtered && <button type="button" onClick={() => { setSearch(''); setPriority(''); }}>Clear filters</button>}</div>
    {error && jobs.length > 0 && <p role="alert" className="saved-job-error">{error}</p>}{notice && <p role="status" className="saved-job-notice">{notice}</p>}
    {loading && jobs.length === 0 ? <WorkspaceLoading view="saved" /> : error && jobs.length === 0 ? <WorkspaceLoadError onRetry={() => { void reload(); }} /> : visible.length === 0 ? <div className="pipeline-empty">{filtered || tab === 'saved' ? <img className="workspace-empty-illustration" src={filtered ? '/empty-states/no-search-results.png' : '/empty-states/saved-jobs-folders.png'} width={176} height={176} alt="" aria-hidden="true" decoding="async" /> : <Bookmark size={28} />}<h2>{filtered ? 'No matching saved jobs' : tab === 'applied' ? 'Your applied jobs will appear here' : 'Good opportunities deserve a place'}</h2><p>{filtered ? 'Try another search or priority.' : tab === 'applied' ? 'Mark a saved job as applied to connect it to your pipeline.' : 'Save a link and the original job description. Apply when you are ready.'}</p>{filtered ? <button type="button" onClick={() => { setSearch(''); setPriority(''); }}>Clear filters</button> : tab === 'saved' && <button type="button" onClick={() => setEditor({ job: null })}><Plus size={16} />Save your first job</button>}</div>
      : <div className="saved-jobs-grid">{visible.map(job => {
        const url = safeSavedJobUrl(job.jobUrl);
        const match = job.matches?.[0];
        return <article className="saved-job-card" key={job.id}>
          <div className="saved-job-card-heading"><CompanyLogo companyName={job.companyName} size={34} /><div><h2>{job.companyName}</h2><p>{job.roleTitle}</p></div><span className={`pipeline-priority pipeline-priority--${job.priority.toLowerCase()}`}>{job.priority.toLowerCase()}</span></div>
          <div className="saved-job-meta">{job.location && <span><MapPin size={13} />{job.location}</span>}{job.salaryRange && <span>{job.salaryRange}</span>}{job.deadline && <span data-overdue={!job.appliedAt && job.deadline.slice(0, 10) < today()}>Apply by {savedJobDate(job.deadline)}</span>}</div>
          {job.applicationUnavailable ? <div className="saved-job-suggestion"><span>Linked application unavailable</span><button type="button" disabled={working} onClick={() => setApplying(job)}>Relink application<ArrowUpRight size={13} /></button></div>
            : match && <div className="saved-job-suggestion"><span>{match.fromGmail ? 'Possible Gmail import match' : 'Possible pipeline match'}</span><button type="button" disabled={working} onClick={() => setApplying(job)}>Review & link<ArrowUpRight size={13} /></button></div>}
          <div className="saved-job-card-actions">{url && <a href={url} target="_blank" rel="noopener noreferrer">View job<ExternalLink size={13} /></a>}<button type="button" disabled={working} onClick={() => { void operate(async () => { const detail = await savedJobsApi.get(job.id); setEditor({ job: detail }); }); }}>{job.appliedAt ? 'Details' : 'Edit & details'}</button><button type="button" className="saved-job-icon-button" aria-label={`Archive ${job.companyName}`} disabled={working} onClick={() => { void operate(async () => { await savedJobsApi.archive(job.id); setNotice('Saved job archived.'); void reload(); }); }}><Trash2 size={14} /></button></div>
          <footer><span>{job.appliedAt ? `Applied ${savedJobDate(job.appliedAt)}` : `Saved ${savedJobDate(job.createdAt)}`}</span>{!job.appliedAt ? <button type="button" className="saved-job-primary" onClick={() => setApplying(job)}><Check size={14} />Mark as applied</button> : !job.applicationUnavailable && job.applicationId && <button type="button" disabled={working} onClick={() => { void operate(() => onOpenApplication(job.applicationId!)); }}>Open application<ArrowUpRight size={14} /></button>}</footer>
        </article>;
      })}</div>}
    {editor && <SavedJobEditor key={`${user.id}:${editor.job?.id || 'new'}`} job={editor.job} initial={editor.initial} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); setNotice('Job saved to your wishlist.'); void reload(); }} onOpenMatch={openMatch} />}
    {applying && <ApplySavedJob key={`${user.id}:${applying.id}`} job={applying} onClose={() => setApplying(null)} onApplied={() => { setApplying(null); setTab('applied'); setNotice('Job linked to your application pipeline.'); void reload(); onApplied(); }} onOpenMatch={openMatch} />}
  </section>;
}
