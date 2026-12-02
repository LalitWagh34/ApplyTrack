import React from 'react';
import { ArrowUpRight, Award, Briefcase, Calendar, MessageSquare, RefreshCw } from 'lucide-react';
import type { Application } from '../../applications/types/application.types.js';
import type { ApplicationListReadState } from '../../applications/api/applicationsApi.js';
import { WorkspaceLoading, WorkspaceLoadError } from '../../../components/ui/WorkspaceLoading.js';
import { getInsights, InsightsRange, InsightsMetric, InsightsCohort } from '../insightsPresentation.js';
import { InsightsCharts } from './InsightsCharts.js';

interface AnalyticsViewProps {
  applications: Application[];
  range: InsightsRange;
  onRangeChange: (range: InsightsRange) => void;
  loading?: boolean;
  error?: boolean;
  readState?: ApplicationListReadState | null;
  gmailConnected?: boolean;
  gmailLastSyncedAt?: string | null;
  onRefresh: () => void;
  onOpenList: (metric: InsightsMetric, cohort: InsightsCohort) => void;
  onNavigateToBoard: () => void;
  onAddApplication: () => void;
}
function timestamp(value: string | null | undefined): string | null {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
}
export const AnalyticsView: React.FC<AnalyticsViewProps> = props => {
  const now = Date.now();
  const data = getInsights(props.applications, props.range, now);
  const checkedAt = timestamp(props.readState?.verifiedAt);
  const gmailAt = timestamp(props.gmailLastSyncedAt);
  const error = props.error || props.readState?.failedRefresh;
  const metrics = [
    { label: 'Tracked applications', value: String(data.total), detail: data.cohort.label + ' · application dates', icon: Briefcase, target: 'ALL' as const },
    { label: 'Reply rate', value: data.replyRate === null ? '—' : data.replyRate + '%', detail: data.replies + ' of ' + data.total + ' have a detected reply', icon: MessageSquare, target: 'REPLIED' as const },
    { label: 'Interviews', value: String(data.interviews), detail: 'Currently in the interview stage', icon: Calendar, target: 'INTERVIEW' as const },
    { label: 'Offers', value: String(data.offers), detail: 'Currently in the offer stage', icon: Award, target: 'OFFER' as const }
  ];
  return <div className="insights-page">
    <header className="insights-header"><div><span className="pipeline-eyebrow">YOUR JOB SEARCH AT A GLANCE</span><h1>Insights</h1><p>Progress and trends from your latest available application data.</p></div>
      <div className="insights-header-controls"><label><span className="pipeline-sr-only">Application date range</span><select value={props.range} onChange={event => { const value = event.target.value; if (value === '7' || value === '30' || value === 'all') props.onRangeChange(value); }}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="all">All time</option></select></label>
        <button type="button" className="insights-secondary-button" disabled={props.loading} onClick={props.onRefresh} aria-label="Refresh Insights data" title="Refresh application data. Use Sync Gmail to check for new emails."><RefreshCw size={15} />{props.loading ? 'Refreshing…' : 'Refresh data'}</button>
      </div>
    </header>
    <div className="insights-freshness" role="status">
      <span>{props.loading ? 'Refreshing application data…' : error && props.applications.length === 0 ? 'Application data is unavailable.' : error || props.readState?.source === 'cache' ? checkedAt ? 'Saved browser data · last checked ' + checkedAt : 'Showing saved browser data.' : props.readState?.source === 'server' && checkedAt ? 'Data checked ' + checkedAt : props.applications.length ? 'Refresh to verify the latest application data.' : 'Waiting for application data.'}</span>
      {props.gmailConnected && <span>{gmailAt ? 'Gmail last synced ' + gmailAt : 'Gmail has not synced yet.'}</span>}
    </div>
    {props.loading && props.applications.length === 0 ? <WorkspaceLoading view="insights" />
      : error && props.applications.length === 0 ? <WorkspaceLoadError onRetry={props.onRefresh} />
      : <>
        {error && !props.loading && <div className="pipeline-feedback" role="alert"><span>Could not refresh Insights. Showing previously loaded application data.</span><button type="button" onClick={props.onRefresh}>Try again</button></div>}
        {props.applications.length === 0 ? <div className="pipeline-empty"><img className="workspace-empty-illustration" src="/empty-states/insights-chart.png" width={176} height={176} alt="" aria-hidden="true" decoding="async" /><h2>Your insights start with an application</h2><p>Add an application or connect Gmail to begin tracking your progress.</p><button type="button" onClick={props.onAddApplication}>Add application</button></div>
          : <>
            {data.total === 0 ? <div className="insights-empty-period"><img className="workspace-empty-illustration workspace-empty-illustration--compact" src="/empty-states/insights-chart.png" width={128} height={128} alt="" aria-hidden="true" decoding="async" /><h2>No applications in this period</h2><p>Statistics use valid application dates through today.</p>{props.range !== 'all' && <button type="button" className="insights-secondary-button" onClick={() => props.onRangeChange('all')}>View all time</button>}<button type="button" className="insights-secondary-button" onClick={props.onNavigateToBoard}>Open pipeline<ArrowUpRight size={14} /></button></div>
              : <div className="insights-metrics">{metrics.map(metric => <button type="button" key={metric.target} className="insights-metric" aria-label={'View ' + metric.label.toLowerCase() + ' for ' + data.cohort.label.toLowerCase()} onClick={() => props.onOpenList(metric.target, data.cohort)}>
                <span><metric.icon size={16} /><span>{metric.label}</span><ArrowUpRight size={13} /></span><strong>{metric.value}</strong><small>{metric.detail}</small>
              </button>)}</div>}
            {data.excludedDates > 0 && <p className="insights-data-note">{data.excludedDates} application{data.excludedDates === 1 ? ' has' : 's have'} a future or invalid application date and {data.excludedDates === 1 ? 'is' : 'are'} excluded from these statistics.</p>}
            {data.total > 0 && <InsightsCharts data={data} onOpenList={props.onOpenList} />}
            <p className="insights-chart-caption">Statistics show current stages, not historical stage changes. Archived applications and Saved Jobs are not included.</p>
          </>}
      </>}
  </div>;
};
export default AnalyticsView;
