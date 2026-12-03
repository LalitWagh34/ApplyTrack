import React from 'react';
import { getInsights, InsightsCohort, InsightsMetric } from '../insightsPresentation.js';

interface InsightsChartsProps {
  data: ReturnType<typeof getInsights>;
  onOpenList: (metric: InsightsMetric, cohort: InsightsCohort) => void;
}
export function InsightsCharts({ data, onOpenList }: InsightsChartsProps) {
  let offset = 0;
  const slices = data.statuses.map(status => { const percent = data.total ? status.count / data.total * 100 : 0; const result = { ...status, percent, offset }; offset += percent; return result; });
  const maximum = Math.max(1, ...data.buckets.map(bucket => bucket.count));
  return <div className="insights-charts">
    <section className="insights-panel" aria-labelledby="insights-status-heading">
      <h2 id="insights-status-heading">Current application stages</h2><p className="insights-secondary">Applications submitted in the selected period.</p>
      <div className="insights-status-layout">
        <div className="insights-donut" aria-hidden="true">
          <svg viewBox="0 0 42 42"><circle cx="21" cy="21" r="16" pathLength="100" fill="none" stroke="var(--border-color)" strokeWidth="5" />
            {slices.filter(slice => slice.count > 0).map(slice => <circle key={slice.id} cx="21" cy="21" r="16" pathLength="100" fill="none" stroke={slice.colorVar} strokeWidth="5" strokeDasharray={slice.percent + ' ' + (100 - slice.percent)} strokeDashoffset={-slice.offset} />)}
          </svg><div><strong>{data.total}</strong><span>Tracked</span></div>
        </div>
        <ul className="insights-status-legend" aria-label="Applications by current stage">{slices.map(slice => <li key={slice.id}>
          <button type="button" disabled={slice.count === 0} onClick={() => onOpenList(slice.id, data.cohort)} aria-label={'View ' + slice.count + ' ' + slice.title.toLowerCase() + ' applications'}>
            <span className="insights-status-dot" style={{ background: slice.colorVar }} /><span>{slice.title}</span><strong>{slice.count}</strong><span>{data.total ? slice.percent > 0 && slice.percent < .1 ? '<0.1%' : Math.round(slice.percent * 10) / 10 + '%' : '0%'}</span>
          </button>
        </li>)}</ul>
      </div>
      <p className="insights-chart-caption">Percentages are rounded to one decimal place.</p>
    </section>
    <section className="insights-panel" aria-labelledby="insights-history-heading">
      <h2 id="insights-history-heading">Applications over time</h2><p className="insights-secondary">{data.cohort.label} · grouped by application date.</p>
      <ul className="insights-bars" aria-label="Application submissions by date range">{data.buckets.map(bucket => {
        const label = bucket.label + (bucket.partialLabel ? ' · ' + bucket.partialLabel : '');
        return <li key={bucket.from}>
          <button type="button" className="insights-bar-button" disabled={bucket.count === 0}
            aria-label={'View ' + bucket.count + ' application' + (bucket.count === 1 ? '' : 's') + ': ' + label}
            onClick={() => onOpenList('ALL', { from: bucket.from, through: bucket.through, label })}>
            <div className="insights-bar-track" aria-hidden="true"><span>{bucket.count}</span><div className="insights-bar" style={{ height: bucket.count / maximum * 112 + 'px' }} /></div>
            <span className="insights-bar-label">{bucket.label}{bucket.partialLabel && <span className="insights-bar-partial">{bucket.partialLabel}</span>}</span>
          </button>
        </li>;
      })}</ul>
      <p className="insights-chart-caption">{data.total} application{data.total === 1 ? '' : 's'} across the full selected period. Select a nonempty bar to view its applications.</p>
    </section>
  </div>;
}
