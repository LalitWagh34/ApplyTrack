/**
 * Add Application Modal
 * Ultra-Fast 5-Second Linear-style dialog to track job applications
 * Employer domains are entered or explicitly confirmed before email matching.
 */
import React, { useState, useEffect } from 'react';
import { applicationsApi } from '../api/applicationsApi.js';
import { PriorityLevel } from '../types/application.types.js';
import { X, Plus, Sparkles, Globe, Link2, Building2, Briefcase, ChevronDown, ChevronUp, Calendar } from 'lucide-react';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';
import { useDialogFocus } from '../../../hooks/useDialogFocus.js';
import { browserTimeZone, localDateFields, serializeAppliedDate, serializeStageDate } from '../utils/applicationDates.js';
import { jobDomainSuggestion, normalizeCompanyDomain } from '../utils/companyDomain.js';

export interface AddApplicationModalInitialData {
  companyName?: string;
  roleTitle?: string;
  jobUrl?: string;
  source?: string;
  companyDomain?: string;
}

interface AddApplicationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialData?: AddApplicationModalInitialData | null;
}

const SOURCES = [
  'LinkedIn',
  'Internshala',
  'Careers Page',
  'Cold Mail',
  'Indeed / Naukri',
  'Other'
] as const;

type ApplicationSource = typeof SOURCES[number];

export const AddApplicationModal: React.FC<AddApplicationModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  initialData
}) => {
  const [companyName, setCompanyName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [appliedOn, setAppliedOn] = useState(() => localDateFields(new Date().toISOString()).date);
  const [source, setSource] = useState<ApplicationSource>('LinkedIn');
  const [jobUrl, setJobUrl] = useState('');
  const [companyDomain, setCompanyDomain] = useState('');
  const [isDomainManuallyEdited, setIsDomainManuallyEdited] = useState(false);

  // Optional fields (collapsible)
  const [showMore, setShowMore] = useState(false);
  const [location, setLocation] = useState('');
  const [salaryRange, setSalaryRange] = useState('');
  const [priority, setPriority] = useState<PriorityLevel>('MEDIUM');
  const [stageDueDate, setStageDueDate] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useDialogFocus(isOpen, onClose, !isSubmitting);

  useEffect(() => {
    if (isOpen) setAppliedOn(localDateFields(new Date().toISOString()).date);
  }, [isOpen]);

  // Auto-populate when opened with initialData (e.g. from Mobile Share Target or LinkedIn)
  useEffect(() => {
    if (isOpen && initialData) {
      if (initialData.companyName) setCompanyName(initialData.companyName);
      if (initialData.roleTitle) setRoleTitle(initialData.roleTitle);
      if (initialData.source) setSource(initialData.source as ApplicationSource);
      if (!isDomainManuallyEdited) setCompanyDomain(initialData.companyDomain || '');
      if (initialData.jobUrl) {
        setJobUrl(initialData.jobUrl);
        const extracted = jobDomainSuggestion(initialData.jobUrl);
        if (extracted?.detectedSource && !initialData.source) {
          setSource(extracted.detectedSource);
        }
      }
    }
  }, [isOpen, initialData]);

  // Detect the source, but never save a job site's hostname as the employer.
  const handleJobUrlChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setJobUrl(val);

    const extracted = jobDomainSuggestion(val);
    if (extracted) {
      if (extracted.detectedSource) {
        setSource(extracted.detectedSource);
      }
    }
    if (!isDomainManuallyEdited) setCompanyDomain('');
  };

  // A company name does not establish its email domain.
  const handleCompanyNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const name = e.target.value;
    setCompanyName(name);

  };

  const handleDomainChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setIsDomainManuallyEdited(true);
    setCompanyDomain(e.target.value.trim().toLowerCase());
  };

  // Reset fields on close
  useEffect(() => {
    if (!isOpen) {
      setCompanyName('');
      setRoleTitle('');
      setSource('LinkedIn');
      setJobUrl('');
      setCompanyDomain('');
      setIsDomainManuallyEdited(false);
      setLocation('');
      setSalaryRange('');
      setPriority('MEDIUM');
      setStageDueDate('');
      setShowMore(false);
      setError('');
    }
  }, [isOpen]);

  if (!isOpen) return null;
  const suggestedDomain = jobDomainSuggestion(jobUrl)?.domain;
  const confirmDomain = (value: string) => {
    const normalized = normalizeCompanyDomain(value);
    if (!normalized) { setError('Enter a valid employer domain, such as company.in or company.io.'); return; }
    setCompanyDomain(normalized);
    setIsDomainManuallyEdited(true);
    setError('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!companyName.trim() || !roleTitle.trim()) {
      setError('Company name and Role title are required');
      return;
    }
    if (jobUrl.trim()) {
      try {
        const parsedUrl = new URL(jobUrl.trim());
        if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') throw new Error('Unsupported link');
      } catch { setError('Enter a full http:// or https:// job URL.'); return; }
    }
    const normalizedDomain = companyDomain.trim() ? normalizeCompanyDomain(companyDomain) : null;
    if (companyDomain.trim() && !normalizedDomain) { setError('Enter a valid employer domain, such as company.in or company.io.'); return; }
    if (normalizedDomain && !isDomainManuallyEdited) { setError('Confirm the imported employer domain below, or clear it to save without one.'); return; }

    setIsSubmitting(true);
    setError('');

    try {
      await applicationsApi.create({
        appliedDate: serializeAppliedDate(appliedOn),
        companyName: companyName.trim(),
        roleTitle: roleTitle.trim(),
        companyDomain: normalizedDomain || undefined,
        jobUrl: jobUrl.trim() || undefined,
        source,
        location: location.trim() || undefined,
        salaryRange: salaryRange.trim() || undefined,
        priority,
        stageDueDate: serializeStageDate(stageDueDate, '', false) || undefined
      });

      onSuccess();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create application. Check network or server.');
    } finally {
      setIsSubmitting(false);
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
        padding: '16px',
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(4px)'
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-application-title"
        tabIndex={-1}
        style={{
          width: '100%',
          maxWidth: '500px',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: '12px',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              style={{
                width: '28px',
                height: '28px',
                borderRadius: '6px',
                backgroundColor: 'var(--accent-subtle)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <Plus size={16} />
            </div>
            <div>
              <h3 id="add-application-title" style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Track New Application
              </h3>
              <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                Quick entry • Optional employer domain
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            type="button"
            aria-label="Close new application dialog"
            disabled={isSubmitting}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '4px',
              borderRadius: '4px',
              display: 'flex'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} aria-busy={isSubmitting} aria-describedby={error ? 'application-form-error' : undefined} style={{ padding: '20px', maxHeight: 'calc(88vh - 70px)', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
          {error && (
            <div
              id="application-form-error"
              role="alert"
              style={{
                marginBottom: '14px',
                padding: '8px 12px',
                borderRadius: '6px',
                backgroundColor: 'rgba(244, 63, 94, 0.1)',
                border: '1px solid var(--stage-rejected)',
                color: 'var(--stage-rejected)',
                fontSize: '0.8rem'
              }}
            >
              {error}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* 1. Company Identity (Logo + Name) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                padding: '12px 14px',
                borderRadius: '10px',
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--border-color)'
              }}
            >
              <div
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <CompanyLogo
                  companyName={companyName || 'Company'}
                  domain={companyDomain}
                  size={42}
                />
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <label
                  htmlFor="application-company"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    color: 'var(--text-secondary)',
                    marginBottom: '4px'
                  }}
                >
                  <Building2 size={13} />
                  Company Name *
                </label>
                <input
                  id="application-company"
                  type="text"
                  required
                  autoFocus
                  value={companyName}
                  onChange={handleCompanyNameChange}
                  placeholder="e.g. Swiggy, Google, Amazon"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    fontSize: '0.88rem',
                    fontWeight: 600,
                    outline: 'none'
                  }}
                />
              </div>
            </div>

            {/* 2. Company Domain (Clean, Dedicated Field) */}
            <div>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  marginBottom: '5px'
                }}
                htmlFor="application-domain"
                title="An optional employer email domain can help match incoming emails"
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <Globe size={13} />
                  Company Domain / Website
                </span>
                <span
                  style={{
                    fontSize: '0.68rem',
                    color: 'var(--accent)',
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: '4px',
                    backgroundColor: 'var(--accent-subtle)'
                  }}
                >
                  Optional
                </span>
              </label>
              <input
                id="application-domain"
                type="text"
                value={companyDomain}
                onChange={handleDomainChange}
                placeholder="e.g. company.in or company.io"
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: '0.84rem',
                  outline: 'none'
                }}
              />
              <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '6px' }}>Use the employer's email domain, which may differ from the job website. Leave blank if unsure.</p>
              {companyDomain.trim() && !isDomainManuallyEdited && <div style={{ fontSize: '0.75rem', marginTop: '8px' }}>
                <span>Imported domain — confirm it before saving. </span>
                <button type="button" className="application-progress-action" onClick={() => confirmDomain(companyDomain)}>Confirm domain</button>
              </div>}
              {!companyDomain.trim() && !isDomainManuallyEdited && suggestedDomain && <div style={{ fontSize: '0.75rem', marginTop: '8px', overflowWrap: 'anywhere' }}>
                <span>Website host from your link: {suggestedDomain}. </span>
                <button type="button" className="application-progress-action" onClick={() => confirmDomain(suggestedDomain)}>Use this domain</button>
              </div>}
            </div>

            {/* 2. Role Title */}
            <div>
              <label htmlFor="application-role" style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                <Briefcase size={13} />
                Role Title *
              </label>
              <input
                id="application-role"
                type="text"
                required
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="e.g. SDE Intern, Frontend Engineer, React Dev"
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-color)',
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: '0.84rem',
                  outline: 'none'
                }}
              />
            </div>

            {/* 3. Source Selector (Linear-Style Pill Strip) */}
            <div>
              <label htmlFor="application-applied-on" style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}><Calendar size={13} />Applied on</label>
              <input id="application-applied-on" type="date" required value={appliedOn} max={localDateFields(new Date().toISOString()).date}
                onChange={event => setAppliedOn(event.target.value)} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-color)', backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)', fontSize: '0.84rem' }} />
              <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '6px' }}>Defaults to today. Choose the original date if you applied earlier.</p>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                Application Source
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {SOURCES.map((src) => {
                  const isSelected = source === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setSource(src)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: isSelected ? '1px solid var(--accent)' : '1px solid var(--border-color)',
                        backgroundColor: isSelected ? 'var(--accent-subtle)' : 'var(--bg-subtle)',
                        color: isSelected ? 'var(--accent)' : 'var(--text-secondary)',
                        fontSize: '0.76rem',
                        fontWeight: isSelected ? 600 : 400,
                        cursor: 'pointer',
                        transition: 'all 0.12s ease'
                      }}
                    >
                      {src}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Job Link (Optional with auto-extract) */}
            <div>
              <label htmlFor="application-url" style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                <Link2 size={13} />
                Job URL (Optional)
              </label>
              <input
                id="application-url"
                type="url"
                value={jobUrl}
                onChange={handleJobUrlChange}
                placeholder="https://careers.swiggy.com/job/123 or LinkedIn link"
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

            {/* Collapsible: More Details (Location, Salary, Priority) */}
            <div>
              <button
                type="button"
                onClick={() => setShowMore(!showMore)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-muted)',
                  fontSize: '0.74rem',
                  cursor: 'pointer',
                  padding: '2px 0'
                }}
              >
                <span>{showMore ? 'Hide extra details' : '+ Add Location, Salary & Priority'}</span>
                {showMore ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>

              {showMore && (
                <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Location
                      </label>
                      <input
                        type="text"
                        value={location}
                        onChange={(e) => setLocation(e.target.value)}
                        placeholder="e.g. Remote, Bangalore"
                        style={{
                          width: '100%',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border-color)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-primary)',
                          fontSize: '0.8rem',
                          outline: 'none'
                        }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                        Salary Range
                      </label>
                      <input
                        type="text"
                        value={salaryRange}
                        onChange={(e) => setSalaryRange(e.target.value)}
                        placeholder="e.g. ₹15-20 LPA"
                        style={{
                          width: '100%',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--border-color)',
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-primary)',
                          fontSize: '0.8rem',
                          outline: 'none'
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                      Priority
                    </label>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      {(['LOW', 'MEDIUM', 'HIGH'] as PriorityLevel[]).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => setPriority(lvl)}
                          style={{
                            flex: 1,
                            padding: '5px 8px',
                            borderRadius: '6px',
                            border: priority === lvl ? '1px solid var(--accent)' : '1px solid var(--border-color)',
                            backgroundColor: priority === lvl ? 'var(--accent-subtle)' : 'var(--bg-subtle)',
                            color: priority === lvl ? 'var(--accent)' : 'var(--text-secondary)',
                            fontSize: '0.74rem',
                            fontWeight: priority === lvl ? 600 : 400,
                            cursor: 'pointer'
                          }}
                        >
                          {lvl === 'HIGH' ? 'P1 High' : lvl === 'MEDIUM' ? 'P2 Medium' : 'P3 Low'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.74rem', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                      <Calendar size={12} />
                      Stage Due Date / Deadline (Optional)
                    </label>
                    <input
                      type="date"
                      value={stageDueDate}
                      onChange={(e) => setStageDueDate(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '7px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--text-primary)',
                        fontSize: '0.8rem',
                        outline: 'none'
                      }}
                    />
                    <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '2px', display: 'block' }}>
                      Due by end of the selected day in {browserTimeZone()}. Set an interview time from the Interview stage.
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer Actions */}
          <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
            <button
              type="button"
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
              type="submit"
              disabled={isSubmitting}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 16px',
                borderRadius: '6px',
                border: 'none',
                backgroundColor: 'var(--action-bg)',
                color: '#ffffff',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <Plus size={15} />
              <span>{isSubmitting ? 'Saving...' : 'Track Application'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddApplicationModal;
