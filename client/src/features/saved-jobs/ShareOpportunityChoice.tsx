import React from 'react';
import { Bookmark, Check, X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';

export function ShareOpportunityChoice({ title, onChoose, onClose }: { title?: string; onChoose: (kind: 'saved' | 'application') => void; onClose: () => void }) {
  const dialog = useDialogFocus(true, onClose);
  return <div className="modal-overlay saved-job-overlay"><div ref={dialog} className="saved-job-dialog saved-job-share-choice" role="dialog" aria-modal="true" aria-labelledby="share-opportunity-title" tabIndex={-1}>
    <header><div><span className="saved-jobs-eyebrow">CAPTURE AN OPPORTUNITY</span><h2 id="share-opportunity-title">Where should this job go?</h2></div><button className="saved-job-icon-button" type="button" aria-label="Close shared job" onClick={onClose}><X size={18} /></button></header>
    <div className="saved-job-share-body">{title && <p>{title}</p>}<button type="button" onClick={() => onChoose('saved')}><Bookmark size={21} /><span><strong>Save for later</strong><small>Keep it in your wishlist until you apply.</small></span></button><button type="button" onClick={() => onChoose('application')}><Check size={21} /><span><strong>Already applied</strong><small>Add it to your application pipeline.</small></span></button></div>
  </div></div>;
}
