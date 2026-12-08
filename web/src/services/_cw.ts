// CloudWatch helpers: types, alarm labels, time ranges and dashboard widget parsing.
import type { DateRangePickerProps } from '@cloudscape-design/components/date-range-picker';
import type { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';

export interface Dimension { Name: string; Value: string }
export interface Metric { Namespace: string; MetricName: string; Dimensions?: Dimension[] }

export interface MetricAlarm {
  AlarmName: string;
  AlarmArn?: string;
  AlarmDescription?: string;
  ActionsEnabled?: boolean;
  OKActions?: string[];
  AlarmActions?: string[];
  InsufficientDataActions?: string[];
  StateValue?: 'OK' | 'ALARM' | 'INSUFFICIENT_DATA';
  StateReason?: string;
  StateUpdatedTimestamp?: string;
  AlarmConfigurationUpdatedTimestamp?: string;
  MetricName?: string;
  Namespace?: string;
  Statistic?: string;
  ExtendedStatistic?: string;
  Dimensions?: Dimension[];
  Period?: number;
  Unit?: string;
  EvaluationPeriods?: number;
  DatapointsToAlarm?: number;
  Threshold?: number;
  ComparisonOperator?: string;
  TreatMissingData?: string;
  Metrics?: unknown[];
  /** Composite alarms only. */
  AlarmRule?: string;
  kind?: 'metric' | 'composite';
}

export interface AlarmHistoryItem { AlarmName?: string; Timestamp?: string; HistoryItemType?: string; HistorySummary?: string; HistoryData?: string }
export interface DashboardEntry { DashboardName: string; DashboardArn?: string; LastModified?: string; Size?: number }

export const STATE: Record<string, { type: StatusIndicatorProps.Type; label: string }> = {
  OK: { type: 'success', label: 'OK' },
  ALARM: { type: 'error', label: 'In alarm' },
  INSUFFICIENT_DATA: { type: 'info', label: 'Insufficient data' },
};

export const STATISTICS = ['Average', 'Sum', 'Minimum', 'Maximum', 'SampleCount'];

export const COMPARISONS: Array<{ value: string; label: string; symbol: string }> = [
  { value: 'GreaterThanThreshold', label: 'Greater', symbol: '>' },
  { value: 'GreaterThanOrEqualToThreshold', label: 'Greater/Equal', symbol: '>=' },
  { value: 'LessThanThreshold', label: 'Lower', symbol: '<' },
  { value: 'LessThanOrEqualToThreshold', label: 'Lower/Equal', symbol: '<=' },
];

export const TREAT_MISSING: Array<{ value: string; label: string }> = [
  { value: 'missing', label: 'Treat missing data as missing' },
  { value: 'notBreaching', label: 'Treat missing data as good (not breaching threshold)' },
  { value: 'breaching', label: 'Treat missing data as bad (breaching threshold)' },
  { value: 'ignore', label: 'Ignore (maintain the alarm state)' },
];

export const PERIODS: Array<{ value: string; label: string }> = [
  { value: '10', label: '10 seconds' },
  { value: '30', label: '30 seconds' },
  { value: '60', label: '1 minute' },
  { value: '300', label: '5 minutes' },
  { value: '900', label: '15 minutes' },
  { value: '3600', label: '1 hour' },
  { value: '21600', label: '6 hours' },
  { value: '86400', label: '1 day' },
];

export const UNITS = ['None', 'Count', 'Percent', 'Seconds', 'Milliseconds', 'Microseconds', 'Bytes', 'Kilobytes', 'Megabytes', 'Gigabytes', 'Bits', 'Count/Second', 'Bytes/Second'];

export function periodLabel(seconds?: number): string {
  if (!seconds) return '—';
  const p = PERIODS.find((x) => Number(x.value) === seconds);
  if (p) return p.label;
  if (seconds % 3600 === 0) return `${seconds / 3600} hours`;
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

export function conditionText(a: MetricAlarm): string {
  if (a.kind === 'composite') return a.AlarmRule ?? '—';
  const sym = COMPARISONS.find((c) => c.value === a.ComparisonOperator)?.symbol ?? a.ComparisonOperator ?? '?';
  const n = a.EvaluationPeriods ?? 1;
  const m = a.DatapointsToAlarm ?? n;
  return `${a.MetricName ?? 'metric'} ${sym} ${a.Threshold ?? '?'} for ${m} datapoint${m === 1 ? '' : 's'} within ${periodLabel((a.Period ?? 60) * n)}`;
}

export const dimsText = (d?: Dimension[]) => (d?.length ? d.map((x) => `${x.Name}=${x.Value}`).join(', ') : '');
export const metricKey = (m: Metric) => `${m.Namespace}|${m.MetricName}|${[...(m.Dimensions ?? [])].sort((a, b) => a.Name.localeCompare(b.Name)).map((d) => `${d.Name}=${d.Value}`).join(',')}`;
export const dimSetKey = (m: Metric) => [...(m.Dimensions ?? [])].map((d) => d.Name).sort().join(', ');

// ---------------------------------------------------------------------------
// Time ranges

export const RELATIVE_OPTIONS: DateRangePickerProps.RelativeOption[] = [
  { key: '5m', amount: 5, unit: 'minute', type: 'relative' },
  { key: '15m', amount: 15, unit: 'minute', type: 'relative' },
  { key: '1h', amount: 1, unit: 'hour', type: 'relative' },
  { key: '3h', amount: 3, unit: 'hour', type: 'relative' },
  { key: '12h', amount: 12, unit: 'hour', type: 'relative' },
  { key: '1d', amount: 1, unit: 'day', type: 'relative' },
  { key: '3d', amount: 3, unit: 'day', type: 'relative' },
  { key: '1w', amount: 1, unit: 'week', type: 'relative' },
];

export const DEFAULT_RANGE: DateRangePickerProps.RelativeValue = { key: '3h', amount: 3, unit: 'hour', type: 'relative' };

const UNIT_MS: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000, year: 31_536_000_000 };

export function rangeOf(v: DateRangePickerProps.Value | null, now: number): { start: Date; end: Date } {
  if (v?.type === 'absolute') return { start: new Date(v.startDate), end: new Date(v.endDate) };
  const r = (v ?? DEFAULT_RANGE) as DateRangePickerProps.RelativeValue;
  return { start: new Date(now - r.amount * (UNIT_MS[r.unit] ?? 3_600_000)), end: new Date(now) };
}

/** Picks a period that keeps graphs at a readable number of points, like the console's "Auto". */
export function autoPeriod(start: Date, end: Date): number {
  const span = (end.getTime() - start.getTime()) / 1000;
  if (span <= 3 * 3600) return 60;
  if (span <= 24 * 3600) return 300;
  if (span <= 7 * 86400) return 3600;
  return 86400;
}

export function formatRelative(v: DateRangePickerProps.RelativeValue): string {
  const unit = v.amount === 1 ? v.unit : `${v.unit}s`;
  return `Last ${v.amount} ${unit}`;
}

export const DATE_RANGE_I18N: DateRangePickerProps.I18nStrings = {
  ariaLabel: 'Time range',
  todayAriaLabel: 'Today',
  nextMonthAriaLabel: 'Next month',
  previousMonthAriaLabel: 'Previous month',
  customRelativeRangeDurationLabel: 'Duration',
  customRelativeRangeDurationPlaceholder: 'Enter duration',
  customRelativeRangeOptionLabel: 'Custom range',
  customRelativeRangeOptionDescription: 'Set a custom range in the past',
  customRelativeRangeUnitLabel: 'Unit of time',
  formatRelativeRange: formatRelative,
  formatUnit: (unit, value) => (value === 1 ? unit : `${unit}s`),
  dateTimeConstraintText: 'For date, use YYYY/MM/DD. For time, use 24-hour format.',
  relativeModeTitle: 'Relative range',
  absoluteModeTitle: 'Absolute range',
  relativeRangeSelectionHeading: 'Choose a range',
  startDateLabel: 'Start date',
  endDateLabel: 'End date',
  startTimeLabel: 'Start time',
  endTimeLabel: 'End time',
  clearButtonLabel: 'Clear and dismiss',
  cancelButtonLabel: 'Cancel',
  applyButtonLabel: 'Apply',
  modeSelectionLabel: 'Date range mode',
};

export function validRange(v: DateRangePickerProps.Value | null): DateRangePickerProps.ValidationResult {
  if (!v) return { valid: false, errorMessage: 'Choose a time range.' };
  if (v.type === 'absolute') {
    if (!v.startDate || !v.endDate) return { valid: false, errorMessage: 'Enter a start and end date.' };
    if (new Date(v.startDate) >= new Date(v.endDate)) return { valid: false, errorMessage: 'The end must be after the start.' };
  } else if (!v.amount || v.amount <= 0) {
    return { valid: false, errorMessage: 'Enter a duration greater than zero.' };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Dashboards

export interface Widget {
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  properties?: Record<string, unknown>;
}

export interface WidgetQuery { metric: Metric; stat: string; period?: number; label?: string }

/**
 * Parses a metric widget's `metrics` array: [namespace, name, dimName, dimValue, ..., {options}].
 * "." repeats the value at the same position in the previous row. Math expressions are skipped.
 */
export function widgetQueries(props: Record<string, unknown> | undefined): { queries: WidgetQuery[]; skipped: number } {
  const rows = Array.isArray(props?.metrics) ? props.metrics as unknown[] : [];
  const defStat = typeof props?.stat === 'string' ? props.stat : 'Average';
  const defPeriod = typeof props?.period === 'number' ? props.period : undefined;
  const queries: WidgetQuery[] = [];
  let skipped = 0;
  let prev: string[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) { skipped++; continue; }
    const opts = (row.find((x) => typeof x === 'object' && x !== null) ?? {}) as Record<string, unknown>;
    const raw = row.filter((x): x is string => typeof x === 'string');
    if (opts.expression || raw.length < 2) { skipped++; continue; }
    const vals: string[] = [];
    raw.forEach((v, i) => {
      if (v === '...') vals.push(...prev.slice(vals.length, prev.length - (raw.length - i - 1)));
      else vals.push(v === '.' ? prev[vals.length] ?? '' : v);
    });
    prev = vals;
    if (opts.visible === false) continue;
    const dims: Dimension[] = [];
    for (let i = 2; i + 1 < vals.length; i += 2) dims.push({ Name: vals[i], Value: vals[i + 1] });
    queries.push({
      metric: { Namespace: vals[0], MetricName: vals[1], Dimensions: dims },
      stat: typeof opts.stat === 'string' ? opts.stat : defStat,
      period: typeof opts.period === 'number' ? opts.period : defPeriod,
      label: typeof opts.label === 'string' ? opts.label : undefined,
    });
  }
  return { queries, skipped };
}

export function sampleDashboard(metric?: Metric): string {
  const m = metric ?? { Namespace: 'EmulatorConsole/Test', MetricName: 'Latency', Dimensions: [{ Name: 'Api', Value: 'get' }] };
  return JSON.stringify({
    widgets: [
      {
        type: 'metric', x: 0, y: 0, width: 12, height: 6,
        properties: { metrics: [[m.Namespace, m.MetricName, ...(m.Dimensions ?? []).flatMap((d) => [d.Name, d.Value])]], stat: 'Average', period: 60, view: 'timeSeries', title: m.MetricName, region: 'us-east-1' },
      },
      { type: 'text', x: 12, y: 0, width: 12, height: 6, properties: { markdown: '# Notes\nEdit the source to add widgets.' } },
    ],
  }, null, 2);
}

export const DASHBOARD_NAME = /^[A-Za-z0-9_-]{1,255}$/;
export const ALARM_NAME = /^[^\x00-\x1f]{1,255}$/;
