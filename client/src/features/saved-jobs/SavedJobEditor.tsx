import React, { useEffect, useRef, useState } from 'react';
import { Bookmark, ExternalLink, Link2, Loader2, Sparkles, X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { savedJobsApi, SavedJobsApiError } from './savedJobsApi.js';
import { savedJobsCache } from './savedJobsCache.js';
import type { SavedJob, SavedJobInput, SavedJobMatch } from './savedJobs.types.js';
import { clearImportedJobFields, JobFormFields, JobFieldSuggestions, jobPreviewCoverage, mergeJobPreview } from './jobCapture.js';
import { safeSavedJobUrl } from './savedJobs.types.js';
import { detectJobProvider, parsePastedJobText } from './jobTextCapture.js';

type Fields = JobFormFields;
export function SavedJobMatches({ matches, onOpen, disabled = false }: { matches: SavedJobMatch[]; onOpen: (match: SavedJobMatch) => void; disabled?: boolean }) {
  return <div className="saved-job-matches"><strong>Review existing records</strong>{matches.map(match => <button type="button" disabled={disabled} key={`${match.kind}:${match.id}`} onClick={() => onOpen(match)}><span>{match.companyName} · {match.roleTitle}</span><small>Open {match.kind === 'saved' ? 'saved job' : 'application'}</small></button>)}</div>;
}

export function SavedJobEditor({ job, initial, onClose, onSaved, onOpenMatch }: {
  job: SavedJob | null; initial?: SavedJobInput; onClose: () => void; onSaved: () => void; onOpenMatch: (match: SavedJobMatch) => void;
}) {
  const [fields, setFields] = useState<Fields>(() => ({ companyName: job?.companyName || initial?.companyName || '', roleTitle: job?.roleTitle || initial?.roleTitle || '',
    jobUrl: job?.jobUrl || initial?.jobUrl || '', location: job?.location || initial?.location || '', salaryRange: job?.salaryRange || initial?.salaryRange || '',
    priority: job?.priority || initial?.priority || 'MEDIUM', deadline: (job?.deadline || initial?.deadline || '').slice(0, 10),
    jobDescription: job?.jobDescription || initial?.jobDescription || '', notes: job?.notes || initial?.notes || '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [matches, setMatches] = useState<SavedJobMatch[]>([]);
  const [importing, setImporting] = useState(false);
  const [aiImporting, setAiImporting] = useState(false);
  const [importNotice, setImportNotice] = useState('');
  const [importRecovery, setImportRecovery] = useState(false);
  const [importCoverage, setImportCoverage] = useState<ReturnType<typeof jobPreviewCoverage> | null>(null);
  const [showPastedText, setShowPastedText] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const dirty = useRef(new Set<keyof Fields>());
  const importedFields = useRef<Partial<Fields>>(job ? {} : { companyName: fields.companyName, roleTitle: fields.roleTitle, location: fields.location, salaryRange: fields.salaryRange, deadline: fields.deadline, jobDescription: fields.jobDescription });
  const importSequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const detailsRef = useRef<HTMLFieldSetElement>(null);
  const editorSession = useRef(savedJobsCache.capture());
  useEffect(() => () => { importSequence.current++; controller.current?.abort(); }, []);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const dialog = useDialogFocus(true, onClose, !busy);
  const readonly = Boolean(job?.appliedAt);
  const provider = detectJobProvider(fields.jobUrl);
  const originalPostingUrl = safeSavedJobUrl(fields.jobUrl);
  const aiText = pastedText.trim() || fields.jobDescription.trim();
  const applySuggestions = (preview: { fields: JobFieldSuggestions; message: string }, missingOnly = false) => {
    const protectedFields = new Set(dirty.current);
    if (missingOnly) for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) if (fields[key].trim()) protectedFields.add(key);
    for (const key of ['companyName', 'roleTitle', 'location', 'salaryRange', 'deadline', 'jobDescription'] as const) {
      if (!protectedFields.has(key) && preview.fields[key]) importedFields.current[key] = preview.fields[key];
    }
    setFields(current => mergeJobPreview(current, preview, protectedFields));
    setImportCoverage(jobPreviewCoverage(preview.fields));
    setImportNotice(preview.message);
    setImportRecovery(false);
  };
  const importPastedText = () => {
    if (busy || readonly || !pastedText.trim() || !savedJobsCache.sameSession(editorSession.current)) return;
    importSequence.current++; controller.current?.abort(); setImporting(false); setAiImporting(false);
    setMatches([]); setError('');
    applySuggestions(parsePastedJobText(pastedText));
  };
  const change = <Key extends keyof Fields>(key: Key, value: Fields[Key]) => {
    const previousImport = importedFields.current;
    dirty.current.add(key); setFields(previous => ({ ...(key === 'jobUrl' ? clearImportedJobFields(previous, previousImport, dirty.current) : previous), [key]: value })); setMatches([]); setError('');
    if (key === 'jobUrl') { importedFields.current = {}; importSequence.current++; controller.current?.abort(); setImporting(false); setAiImporting(false); setImportNotice(''); setImportRecovery(false); setImportCoverage(null); setPastedText(''); }
    else if (key === 'jobDescription' && aiImporting) { importSequence.current++; controller.current?.abort(); setImporting(false); setAiImporting(false); setImportNotice('Text changed. Run extraction again when ready.'); }
  };
  const importWithAi = async () => {
    if (busy || importing || readonly || aiText.length < 20 || !savedJobsCache.sameSession(editorSession.current)) return;
    const snapshot = savedJobsCache.capture(); const sequence = ++importSequence.current;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    setImporting(true); setAiImporting(true); setImportCoverage(null); setImportNotice('Extracting suggestions with AI…');
    try {
      const preview = await savedJobsApi.previewTextWithAi(aiText, abort.signal);
      if (sequence !== importSequence.current || !savedJobsCache.sameSession(snapshot)) return;
      applySuggestions(preview, true);
    } catch (value) {
      if (sequence !== importSequence.current || !savedJobsCache.sameSession(snapshot) || abort.signal.aborted) return;
      setImportNotice(value instanceof Error ? value.message : 'AI extraction failed. Your edits are kept; use the local extractor.');
    } finally { if (sequence === importSequence.current && savedJobsCache.sameSession(snapshot)) { setImporting(false); setAiImporting(false); } }
  };
  const importLink = async () => {
    if (importing || busy || !safeSavedJobUrl(fields.jobUrl) || !savedJobsCache.sameSession(editorSession.current)) return;
    const snapshot = savedJobsCache.capture(); const sequence = ++importSequence.current;
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort;
    setImporting(true); setImportRecovery(false); setImportCoverage(null); setImportNotice('Reading the job page…');
    try {
      const preview = await savedJobsApi.preview(fields.jobUrl.trim(), abort.signal);
      if (sequence !== importSequence.current || !savedJobsCache.sameSession(snapshot)) return;
      applySuggestions(preview);
      if (preview.status !== 'extracted') { setShowPastedText(true); setImportRecovery(true); }
    } catch (value) {
      if (sequence !== importSequence.current || !savedJobsCache.sameSession(snapshot) || abort.signal.aborted) return;
      setImportNotice(value instanceof Error ? value.message : 'Details could not be read. Keep the link and fill in the missing fields.');
      setShowPastedText(true);
      setImportRecovery(true);
    } finally { if (sequence === importSequence.current && savedJobsCache.sameSession(snapshot)) setImporting(false); }
  };
  const save = async (allowDuplicate = false) => {
    if (busy || readonly || importing || !savedJobsCache.sameSession(editorSession.current)) return;
    const snapshot = savedJobsCache.capture();
    const input: SavedJobInput = { ...fields, companyName: fields.companyName.trim(), roleTitle: fields.roleTitle.trim(), deadline: fields.deadline || null, allowDuplicate };
    if (!input.companyName || !input.roleTitle) { setError('Company and role are required.'); return; }
    setBusy(true); setError('');
    try {
      if (job) await savedJobsApi.update(job.id, input);
      else {
        const signature = JSON.stringify(fields);
        const attempt = request.current?.signature === signature ? request.current : { signature, id: crypto.randomUUID() };
        request.current = attempt;
        await savedJobsApi.create(input, attempt.id);
      }
      if (savedJobsCache.sameSession(snapshot)) onSaved();
    } catch (value) {
      if (!savedJobsCache.sameSession(snapshot)) return;
      setError(value instanceof Error ? value.message : 'Unable to save this job.');
      if (value instanceof SavedJobsApiError) setMatches(value.matches);
    } finally { if (savedJobsCache.sameSession(snapshot)) setBusy(false); }
  };
  const input = (key: Exclude<keyof Fields, 'priority' | 'jobDescription' | 'notes'>, label: string, maxLength: number, type = 'text', required = false) => <label>{label}<input type={type} required={required} maxLength={maxLength} value={fields[key]} onChange={event => change(key, event.target.value)} /></label>;
  return <div className="modal-overlay saved-job-overlay"><div ref={dialog} className="saved-job-dialog" role="dialog" aria-modal="true" aria-labelledby="saved-job-editor-title" tabIndex={-1}>
    <header><div><span className="saved-jobs-eyebrow">YOUR WISHLIST</span><h2 id="saved-job-editor-title">{readonly ? 'Saved job details' : job ? 'Edit saved job' : 'Save an opportunity'}</h2></div><button type="button" className="saved-job-icon-button" aria-label="Close saved job" disabled={busy} onClick={onClose}><X size={19} /></button></header>
    <form onSubmit={event => { event.preventDefault(); void save(); }} aria-busy={busy}>
      {!job && <section className="saved-job-link-capture" aria-label="Save from a job link">
        <label>Paste a job link<input type="url" inputMode="url" autoCapitalize="none" autoComplete="off" maxLength={2048} value={fields.jobUrl} disabled={busy} placeholder="https://company.com/careers/job" onChange={event => change('jobUrl', event.target.value)} /></label>
        {provider && <p className="saved-job-provider"><span>{provider.name} link</span>Review imported details before saving.</p>}
        <div className="saved-job-import-actions">
          <button type="button" disabled={busy || importing || !originalPostingUrl} onClick={() => { void importLink(); }}>{importing && !aiImporting ? <Loader2 size={16} className="job-import-spinner" /> : <Link2 size={16} />}{importing && !aiImporting ? 'Getting details…' : 'Get job details'}</button>
          {originalPostingUrl && <a href={originalPostingUrl} target="_blank" rel="noopener noreferrer" className="saved-job-open-posting">Open original posting<ExternalLink size={14} aria-hidden="true" /><span className="pipeline-sr-only"> (opens in a new tab)</span></a>}
          <button type="button" disabled={busy} className="saved-job-paste-toggle" aria-expanded={showPastedText} aria-controls="saved-job-pasted-details" onClick={() => setShowPastedText(previous => !previous)}>{showPastedText ? 'Hide pasted details' : 'Paste job details instead'}</button>
        </div>
        <p className="saved-job-secondary">Import available details, review, then save.</p>
        {importNotice && <p className="saved-job-notice" role="status" aria-live="polite">{importNotice}</p>}
        {importRecovery && <div className="saved-job-recovery">
          <p>Paste the posting text, or enter the details yourself. Your edits are kept.</p>
          <button type="button" disabled={busy || importing} onClick={() => {
            setShowPastedText(false);
            const target = detailsRef.current?.querySelector<HTMLInputElement>('input[required]:invalid') || detailsRef.current?.querySelector<HTMLInputElement>('input');
            target?.scrollIntoView({ block: 'center' }); target?.focus({ preventScroll: true });
          }}>Enter details manually</button>
        </div>}
        {importCoverage && importCoverage.found.length > 0 && <div className="saved-job-secondary" aria-label="Imported job fields">
          <p>Found: {importCoverage.found.length ? importCoverage.found.join(', ') : 'None'}</p>
          {importCoverage.missing.length > 0 && <p>Not found: {importCoverage.missing.join(', ')}. Your own entries are kept.</p>}
        </div>}
        {showPastedText && <div id="saved-job-pasted-details" className="saved-job-pasted-details">
          <label htmlFor="saved-job-pasted-text">Paste the job posting text<textarea id="saved-job-pasted-text" rows={6} maxLength={20000} value={pastedText} disabled={busy} onChange={event => { setPastedText(event.target.value); if (aiImporting) { importSequence.current++; controller.current?.abort(); setImporting(false); setAiImporting(false); setImportNotice('Text changed. Run extraction again when ready.'); } }} placeholder={'Copy the title, company, location and description from the job page.\n\nJob title: Software Engineer\nCompany: Example\nLocation: Remote'} /></label>
          <p className="saved-job-secondary">Local extraction stays on this device and keeps your edits. Review before saving.</p>
          <div className="saved-job-paste-actions"><span>{pastedText.length.toLocaleString()} / 20,000 characters</span><button type="button" disabled={busy || !pastedText.trim()} onClick={importPastedText}>Use pasted details</button></div>
        </div>}
        <div className="saved-job-pasted-details">
          <p className="saved-job-secondary" id="saved-job-ai-notice">Optional AI sends the pasted text, or the description, to your provider selected in Profile. Shared AI uses your allowance; your own provider may charge.</p>
          <button type="button" aria-describedby="saved-job-ai-notice" disabled={busy || importing || aiText.length < 20} onClick={() => { void importWithAi(); }}>
            {aiImporting ? <Loader2 size={16} className="job-import-spinner" /> : <Sparkles size={16} />}{aiImporting ? 'Extracting with AI…' : 'Use AI for missing details'}
          </button>
        </div>
      </section>}
      {readonly && <p className="saved-job-notice">This job is already linked to an application. Its original details are kept here for reference.</p>}
      {!readonly && <p className="saved-job-secondary">Company and role are required. Other details are optional.</p>}
      <fieldset ref={detailsRef} disabled={busy || readonly}>
        {input('companyName', 'Company *', 200, 'text', true)}
        {input('roleTitle', 'Role *', 300, 'text', true)}
        {job && input('jobUrl', 'Job URL', 2048, 'url')}
        <div className="saved-job-form-grid">{input('location', 'Location', 300)}{input('salaryRange', 'Salary range', 200)}</div>
        <div className="saved-job-form-grid">{input('deadline', 'Application deadline', 10, 'date')}<label>Priority<select value={fields.priority} onChange={event => { const value = event.target.value; if (value === 'LOW' || value === 'MEDIUM' || value === 'HIGH') change('priority', value); }}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option></select></label></div>
        <label>Job description<textarea rows={5} maxLength={20000} value={fields.jobDescription} onChange={event => change('jobDescription', event.target.value)} placeholder="Paste the original description so you can refer to it later." /></label>
        <label>Notes<textarea rows={3} maxLength={5000} value={fields.notes} onChange={event => change('notes', event.target.value)} /></label>
      </fieldset>
      {error && <p className="saved-job-error" role="alert">{error}</p>}
      {matches.length > 0 && <SavedJobMatches matches={matches} onOpen={onOpenMatch} disabled={busy} />}
      <footer><button type="button" disabled={busy} onClick={onClose}>{readonly ? 'Done' : 'Cancel'}</button>{!readonly && <>
        {matches.length > 0 && <button type="button" disabled={busy} onClick={() => { void save(true); }}>Save separately</button>}
        <button type="submit" className="saved-job-primary" disabled={busy || importing}><Bookmark size={15} />{busy ? 'Saving…' : job ? 'Save changes' : 'Save job'}</button>
      </>}</footer>
    </form>
  </div></div>;
}
