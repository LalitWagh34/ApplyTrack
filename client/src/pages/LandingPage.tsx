import React, { useState } from 'react';
import { Bookmark, Check, LayoutPanelLeft, List, Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext.js';
import '../styles/landing.css';

interface LandingPageProps {
  onStartTracking: () => void;
}

const examples = [
  { company: 'Northstar Studio', role: 'Product Designer', stage: 'Applied', date: 'Applied recently', initials: 'N', tone: 'teal' },
  { company: 'Fieldwork', role: 'Frontend Engineer', stage: 'Assessment', date: 'Assessment to prepare', initials: 'F', tone: 'ochre' },
  { company: 'Meridian', role: 'Software Engineer', stage: 'Interview', date: 'Conversation ahead', initials: 'M', tone: 'rose' }
] as const;

const questions = [
  { question: 'Can I track applications without Gmail?', answer: 'Yes. Add applications yourself, save interesting job postings, and manage your pipeline. Gmail sync is available when your account has a Google connection.' },
  { question: 'How does Gmail sync work?', answer: 'Connect Gmail with optional read-only access, then use Sync Gmail to check application emails and replies. Relevant reply text is processed temporarily to detect stage changes; email bodies are not stored. Uncertain matches can be reviewed before you link them.' },
  { question: 'Does ApplyTrack send follow-up emails for me?', answer: 'You stay in control. Prepare a draft, edit it, then open Gmail and send it yourself. Mark it as sent in ApplyTrack to keep your timeline up to date.' },
  { question: 'What happens when I apply to a saved job?', answer: 'Mark the saved job as applied. If an application may already exist, review the matches and choose whether to link one or create a separate application.' }
];

function WorkspacePreview() {
  const [view, setView] = useState<'board' | 'list'>('board');
  return <div className="landing-workspace" aria-label="Illustrative application workspace">
    <div className="landing-workspace-top">
      <span className="landing-workspace-brand"><img src="/branding/applytrack-mark.svg" width={24} height={24} alt="" />ApplyTrack</span>
      <span className="landing-example-label">Example workspace</span>
    </div>
    <div className="landing-workspace-content">
      <div className="landing-workspace-heading"><div><p className="landing-kicker">A PLACE FOR YOUR NEXT MOVE</p><h3>My applications</h3></div>
        <div className="landing-preview-tabs" role="group" aria-label="Example workspace view">
          <button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')}><LayoutPanelLeft size={15} />Board</button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15} />List</button>
        </div>
      </div>
      {view === 'board' ? <div className="landing-demo-columns">{examples.map(example => <div className="landing-demo-column" key={example.company}>
        <div className="landing-demo-column-heading"><span>{example.stage}</span><span>1</span></div>
        <div className="landing-demo-card"><span className={`landing-company-mark landing-company-mark--${example.tone}`}>{example.initials}</span><h4>{example.company}</h4><p>{example.role}</p><div className="landing-demo-card-footer">{example.date}</div></div>
      </div>)}</div> : <div className="landing-demo-list" role="table" aria-label="Example applications">
        <div className="landing-demo-list-heading" role="row"><span role="columnheader">Company & role</span><span role="columnheader">Stage</span></div>
        {examples.map(example => <div className="landing-demo-list-row" role="row" key={example.company}><div role="cell"><span className={`landing-company-mark landing-company-mark--${example.tone}`}>{example.initials}</span><span><strong>{example.company}</strong><small>{example.role}</small></span></div><span role="cell" className="landing-demo-stage">{example.stage}</span></div>)}
      </div>}
      <p className="landing-preview-note">Illustrative data. Your workspace starts with your own applications.</p>
    </div>
  </div>;
}

export function LandingPage({ onStartTracking }: LandingPageProps) {
  const { theme, toggleTheme } = useTheme();
  return <div className="landing-page" id="top">
    <a className="landing-skip" href="#landing-main">Skip to content</a>
    <header className="landing-header">
      <a className="landing-brand" href="#top" aria-label="ApplyTrack home"><img src="/branding/applytrack-mark.svg" width={34} height={34} alt="" /><span>ApplyTrack<span className="landing-brand-period">.</span></span></a>
      <nav className="landing-navigation" aria-label="Main navigation"><a href="#features">Features</a><a href="#how-it-works">How it works</a><a href="#questions">Questions</a></nav>
      <div className="landing-header-actions"><button className="landing-theme" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}>{theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}</button><button className="landing-sign-in" type="button" onClick={onStartTracking}>Sign in</button><button className="landing-button landing-button--small" type="button" onClick={onStartTracking}>Start tracking</button></div>
    </header>

    <main id="landing-main">
      <section className="landing-hero" aria-labelledby="landing-title">
        <div className="landing-hero-copy"><p className="landing-eyebrow"><span /> A LITTLE ORDER FOR YOUR NEXT CHAPTER</p>
          <h1 id="landing-title">Big plans.<br />Fewer <span className="landing-hand-underline">loose ends.</span></h1>
          <p className="landing-hero-description">The saved job. The application. The follow-up you meant to send. Give your job search a place to come together.</p>
          <div className="landing-hero-actions"><button className="landing-button" type="button" onClick={onStartTracking}>Start tracking your next move</button><a className="landing-text-link" href="#how-it-works">See how it works</a></div>
          <p className="landing-hero-footnote">For the applications you care about. And the opportunities still to come.</p>
        </div>
        <div className="landing-hero-art"><span className="landing-hand-note landing-hero-note">a little less scattered</span><img src="/landing/job-search-sketch-960.png" srcSet="/landing/job-search-sketch-480.png 480w, /landing/job-search-sketch-960.png 960w, /landing/job-search-sketch-1440.png 1440w" sizes="(max-width: 760px) min(530px, calc(100vw - 48px)), (max-width: 1240px) 50vw, 630px" width={900} height={600} alt="Hand-drawn application board with pinned cards, an envelope and a calendar." fetchPriority="high" decoding="async" /><span className="landing-art-caption">your next chapter, taking shape</span></div>
      </section>

      <div className="landing-value-strip" aria-label="What you can organize"><span><Bookmark size={18} />Opportunities worth saving</span><span><LayoutPanelLeft size={18} />Applications in one view</span><span><Check size={18} />Thoughtful follow-ups</span></div>

      <section className="landing-preview-section" id="workspace" aria-labelledby="landing-workspace-title"><div className="landing-section-heading"><p className="landing-kicker">FROM SCATTERED TO SORTED</p><h2 id="landing-workspace-title">A clearer view of<br />where things stand.</h2><p>Your applications, their current stages, and the details that help you decide what comes next.</p></div><WorkspacePreview /></section>

      <section className="landing-features" id="features" aria-label="ApplyTrack features">
        <article className="landing-feature-row"><div className="landing-feature-art"><img src="/landing/saved-opportunities-sketch-640.png" srcSet="/landing/saved-opportunities-sketch-320.png 320w, /landing/saved-opportunities-sketch-640.png 640w, /landing/saved-opportunities-sketch-960.png 960w" sizes="(max-width: 760px) min(300px, calc(100vw - 48px)), (max-width: 1050px) 40vw, 420px" width={520} height={520} alt="Hand-drawn folder holding saved job postings." loading="lazy" decoding="async" /><span className="landing-hand-note">a good one for later</span></div><div className="landing-feature-copy"><p className="landing-kicker">SAVED JOBS</p><h2>Found something?<br />Keep it close.</h2><p>Save the link, the description, and the little details that caught your eye. When you apply, move it into your pipeline or link it to an application already there.</p><ul><li><Check size={17} />Keep the original job details</li><li><Check size={17} />Separate saved opportunities from applications</li><li><Check size={17} />Review existing matches before linking</li></ul></div></article>

        <aside className="landing-gmail-note" aria-labelledby="landing-gmail-title"><div className="landing-note-icon">@</div><div><p className="landing-kicker">A LITTLE HELP FROM YOUR INBOX</p><h3 id="landing-gmail-title">Let application emails join the picture.</h3><p>Connect Google and use Gmail sync to check recent application messages and replies. Review uncertain matches, then link them to the right application.</p></div><span className="landing-note-tag">You decide what belongs.</span></aside>

        <article className="landing-feature-row landing-feature-row--reverse"><div className="landing-feature-art"><img src="/landing/thoughtful-followup-sketch-640.png" srcSet="/landing/thoughtful-followup-sketch-320.png 320w, /landing/thoughtful-followup-sketch-640.png 640w, /landing/thoughtful-followup-sketch-960.png 960w" sizes="(max-width: 760px) min(300px, calc(100vw - 48px)), (max-width: 1050px) 40vw, 420px" width={520} height={520} alt="Hand-drawn calendar and envelope for a timely follow-up." loading="lazy" decoding="async" /><span className="landing-hand-note">the next small step</span></div><div className="landing-feature-copy"><p className="landing-kicker">FOLLOW-UPS, WITH CONTEXT</p><h2>A gentle nudge.<br />At the right time.</h2><p>See which applications are due for a follow-up. Prepare a draft, make it sound like you, and open Gmail when you are ready to send it.</p><ul><li><Check size={17} />Real reminder dates, in one place</li><li><Check size={17} />Editable drafts for your next message</li><li><Check size={17} />You review and send every email</li></ul></div></article>
      </section>

      <section className="landing-how" id="how-it-works" aria-labelledby="landing-how-title"><div className="landing-section-heading"><p className="landing-kicker">A SIMPLE RHYTHM</p><h2 id="landing-how-title">Less juggling.<br />More moving forward.</h2></div><div className="landing-how-grid">
        <article><span className="landing-step-doodle"><Bookmark size={26} /></span><h3>Save what interests you.</h3><p>Collect job postings and their details so a good opportunity does not get lost in another tab.</p></article>
        <article><span className="landing-step-doodle"><LayoutPanelLeft size={26} /></span><h3>Track what you apply to.</h3><p>Add an application yourself or use Gmail sync. Keep its stage, dates and notes together.</p></article>
        <article><span className="landing-step-doodle"><Check size={26} /></span><h3>Take the next small step.</h3><p>Prepare for an assessment, follow up, or review your progress. Pick up where you left off.</p></article>
      </div></section>

      <section className="landing-faq" id="questions" aria-labelledby="landing-faq-title"><div className="landing-faq-heading"><p className="landing-kicker">A FEW THINGS TO KNOW</p><h2 id="landing-faq-title">Good questions.</h2><p>A clearer picture before you get started.</p></div><div className="landing-faq-items">{questions.map(item => <details key={item.question}><summary>{item.question}<span aria-hidden="true">+</span></summary><p>{item.answer}</p></details>)}</div></section>

      <section className="landing-final-cta" aria-labelledby="landing-start-title"><span className="landing-hand-note">make a little room for what's next</span><h2 id="landing-start-title">Your next move<br />deserves a place.</h2><button className="landing-button" type="button" onClick={onStartTracking}>Start tracking with ApplyTrack</button><p>Saved opportunities. Clearer applications. One place to return to.</p></section>
    </main>

    <footer className="landing-footer"><a className="landing-brand" href="#top"><img src="/branding/applytrack-mark.svg" width={27} height={27} alt="" /><span>ApplyTrack<span className="landing-brand-period">.</span></span></a><p>A little structure for a big next step.</p><nav aria-label="Legal"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><button type="button" onClick={onStartTracking}>Sign in</button></nav><span className="landing-copyright">© {new Date().getFullYear()} ApplyTrack</span></footer>
  </div>;
}
