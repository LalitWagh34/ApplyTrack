import React from 'react';
import { ArrowUpRight, Clock } from 'lucide-react';
import type { Application } from '../types/application.types.js';
import { getInsightsActions, actionTiming } from '../../analytics/insightsPresentation.js';
import { formatApplicationDate } from '../listPresentation.js';
import { CompanyLogo } from '../../../components/ui/CompanyLogo.js';

interface ActionFirstDashboardProps {
  applications: Application[];
  now?: number;
  onOpenPipeline: () => void;
  onOpenApplication: (application: Application) => void;
}
export function ActionFirstDashboard({ applications, now = Date.now(), onOpenPipeline, onOpenApplication }: ActionFirstDashboardProps) {
  const summary = getInsightsActions(applications, now);
  return <section className="insights-panel insights-actions" aria-labelledby="insights-actions-heading">
    <div className="insights-section-heading"><div><h2 id="insights-actions-heading">Next actions</h2><p className="insights-secondary">Overdue and upcoming dates for the next 7 days, across all tracked applications.</p></div>
    </div>
    {summary.actions.length === 0 ? <div className="insights-action-empty"><Clock size={21} /><div><strong>No dated actions for the next 7 days</strong><p>Add follow-up or stage dates in application details to keep track of your next steps.</p></div><button type="button" onClick={onOpenPipeline}>Open pipeline<ArrowUpRight size={14} /></button></div>
      : <ul className="insights-action-list">{summary.actions.map(item => <li key={item.application.id}>
        <div className="insights-action-title"><CompanyLogo companyName={item.application.companyName} domain={item.application.companyDomain} size={30} /><div><strong>{item.application.companyName}</strong><p>{item.application.roleTitle}</p></div></div>
        <div className="insights-action-date" data-overdue={item.overdue}><span>{actionTiming(item.date, now)}</span><p>{item.label} · {formatApplicationDate(item.date)}</p></div>
        <button type="button" className="insights-secondary-button" aria-label={'Open ' + item.application.companyName + ', ' + item.application.roleTitle} onClick={() => onOpenApplication(item.application)}>Open application<ArrowUpRight size={14} /></button>
      </li>)}</ul>}
    {summary.total > 3 && <p className="insights-chart-caption">Showing the 3 earliest actions of {summary.total}. Open the pipeline or Follow-ups to review the rest.</p>}
  </section>;
}
