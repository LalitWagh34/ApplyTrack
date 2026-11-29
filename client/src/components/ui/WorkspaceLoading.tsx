import React from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';

export function WorkspaceLoading({ view = 'board' }: { view?: 'board' | 'list' | 'profile' | 'saved' | 'insights' | 'followups' }) {
  const label = view === 'profile' ? 'Loading your profile' : view === 'saved' ? 'Loading your saved jobs' : view === 'insights' ? 'Loading your insights' : view === 'followups' ? 'Loading your follow-ups' : 'Loading your applications';
  return <section className={`workspace-loading workspace-loading--${view}`} role="status" aria-busy="true" aria-label={label}>
    <span className="pipeline-sr-only">{label}…</span>
    <div className="workspace-loading-content" aria-hidden="true">
      {[0, 1, 2].map(column => <div className="workspace-loading-column" key={column}>
        <span className="skeleton-bar skeleton-bar--heading" />
        {[0, 1, 2].map(card => <div className="skeleton-card" key={card}><span className="skeleton-avatar" /><div><span className="skeleton-bar" /><span className="skeleton-bar skeleton-bar--short" /></div><span className="skeleton-bar skeleton-bar--footer" /></div>)}
      </div>)}
    </div>
  </section>;
}

export function WorkspaceLoadError({ onRetry }: { onRetry: () => void }) {
  return <section className="workspace-load-error" role="alert">
    <CircleAlert size={25} aria-hidden="true" /><h2>Unable to load your workspace</h2>
    <p>Check your connection and try again.</p>
    <button type="button" onClick={onRetry}><RefreshCw size={15} />Try again</button>
  </section>;
}
