import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, MapPin, X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { TOUR_STEPS, TourDestination } from './onboardingState.js';
import './onboarding.css';

interface OnboardingTourProps {
  gmailConnected: boolean;
  onDismiss: () => void;
  onNavigate: (destination: TourDestination) => void;
}

export function OnboardingTour({ gmailConnected, onDismiss, onNavigate }: OnboardingTourProps) {
  const [index, setIndex] = useState(0);
  const dialog = useDialogFocus(true, onDismiss);
  const heading = useRef<HTMLHeadingElement>(null);
  const step = TOUR_STEPS[index];
  const last = index === TOUR_STEPS.length - 1;
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [index]);

  return createPortal(<div className="onboarding-overlay">
    <div className="onboarding-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="onboarding-title" aria-describedby="onboarding-description" tabIndex={-1}>
      <header className="onboarding-header"><span>A LITTLE TOUR OF APPLYTRACK</span><button type="button" onClick={onDismiss}>Skip tour <X size={15} aria-hidden="true" /></button></header>
      <div className="onboarding-body">
        <div className="onboarding-art"><img src={step.image} srcSet={step.imageSet} sizes="(max-width: 600px) 135px, 224px" width={224} height={224} alt="" decoding="async" /><span>{step.note}</span></div>
        <section className="onboarding-copy">
          <p className="onboarding-step-count" role="status">Step {index + 1} of {TOUR_STEPS.length}</p>
          <h2 id="onboarding-title" ref={heading} tabIndex={-1}>{step.title}</h2>
          <p id="onboarding-description">{step.id === 'gmail' && gmailConnected ? 'Gmail is already connected. Use Sync Gmail to check for application emails and replies whenever you are ready.' : step.description}</p>
          <div className="onboarding-location"><span><MapPin size={14} aria-hidden="true" />Where to find it</span><ul>{step.locations.map(location => <li key={location}>{location}</li>)}</ul></div>
          <button className="onboarding-feature-action" type="button" onClick={() => onNavigate(step.destination)}>{step.id === 'gmail' && gmailConnected ? 'Open Connections' : step.action}<ArrowRight size={15} aria-hidden="true" /></button>
          {last && <button className="onboarding-feature-action" type="button" onClick={() => onNavigate('analytics')}>Explore Insights<ArrowRight size={15} aria-hidden="true" /></button>}
        </section>
      </div>
      <footer className="onboarding-footer">
        <div className="onboarding-progress" aria-label={'Step ' + (index + 1) + ' of ' + TOUR_STEPS.length}>{TOUR_STEPS.map((item, position) => <span key={item.id} data-active={index === position} />)}</div>
        <div className="onboarding-navigation">{index > 0 && <button type="button" className="onboarding-back" onClick={() => setIndex(index - 1)}><ArrowLeft size={15} aria-hidden="true" />Back</button>}
          <button type="button" className="onboarding-next" onClick={() => last ? onDismiss() : setIndex(index + 1)}>{last ? 'Get started' : step.id === 'gmail' && !gmailConnected ? 'Maybe later' : 'Next'}{!last && <ArrowRight size={15} aria-hidden="true" />}</button>
        </div>
      </footer>
      <p className="onboarding-reopen">You can revisit this guide from Help &amp; quick tour.</p>
    </div>
  </div>, document.body);
}
