import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTheme } from '../context/ThemeContext';
import { formatCalendarDateString, getCheckedTimestampValue } from '../utils/formatDate';
import { extractReceiptDecision } from '../utils/statusMappings';

function formatBucketTick(rawDate, bucket = 'day') {
  if (!rawDate) return '';
  const formatted = formatCalendarDateString(rawDate);
  if (!formatted) return rawDate;
  // "4 Dec 2026" -> "4 Dec"
  const parts = formatted.split(' ');
  const shortLabel = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : formatted;
  return bucket === 'week' ? `Wk ${shortLabel}` : shortLabel;
}

function deriveLocalCheckedSeries(receipts = []) {
  const byDay = new Map();
  receipts.forEach((item) => {
    const chk = getCheckedTimestampValue(item);
    const day = chk ? String(chk).slice(0, 10) : null;
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const slot = byDay.get(day) || { date: day, passed: 0, needs_review: 0, rejected: 0, total: 0 };
    const dec = extractReceiptDecision(item).finalDecision;
    if (dec === 'passed') slot.passed += 1;
    else if (dec === 'rejected') slot.rejected += 1;
    else slot.needs_review += 1;
    slot.total += 1;
    byDay.set(day, slot);
  });
  return Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export default function DashboardCharts({
  stats,
  receipts = [],
  timeseries = null,
  timeseriesUnavailable = false,
  loading = false,
}) {
  const { isDark } = useTheme();

  const passedCount = Number(stats?.passed ?? stats?.low_risk ?? 0);
  const reviewCount = Number(stats?.needs_review ?? 0);
  const rejectedCount = Number(stats?.rejected ?? stats?.high_risk ?? 0);
  const totalDecisions = passedCount + reviewCount + rejectedCount;

  const decisionData = [
    { name: 'Passed', count: passedCount, color: '#2E9E5B' },
    { name: 'Needs review', count: reviewCount, color: '#E0A100' },
    { name: 'Rejected', count: rejectedCount, color: '#D64545' },
  ];

  const bucketType = timeseries?.bucket || 'day';
  const rawSeries = Array.isArray(timeseries?.series)
    ? timeseries.series
    : deriveLocalCheckedSeries(receipts);

  const chartSeries = rawSeries.map((pt) => ({
    ...pt,
    label: formatBucketTick(pt.date, bucketType),
    fullDate: formatCalendarDateString(pt.date) || pt.date,
  }));

  const axisColor = isDark ? '#B4ADC4' : '#5B5668';
  const gridColor = isDark ? '#221B35' : '#ECE6DE';
  const tooltipStyle = {
    backgroundColor: isDark ? '#191426' : '#FFFFFF',
    borderColor: isDark ? '#2B2440' : '#E6E0EC',
    borderRadius: '12px',
    color: isDark ? '#F8F7FC' : '#17151F',
    fontSize: '13px',
  };

  const nonZeroBuckets = chartSeries.filter((d) => Number(d.total || 0) > 0);
  const totalSeriesReceipts = nonZeroBuckets.reduce((sum, d) => sum + Number(d.total || 0), 0);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Stacked Receipts Checked Over Time */}
      <section
        className="rs-card p-6 sm:p-7 lg:col-span-7"
        aria-labelledby="timeline-chart-heading"
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 id="timeline-chart-heading" className="text-[16px] font-bold text-ink">
              Receipts checked over time
            </h2>
            <p className="mt-1 text-[13px] text-muted">
              {timeseriesUnavailable
                ? 'Time-series breakdown is not available yet from the server.'
                : nonZeroBuckets.length > 0
                ? `${totalSeriesReceipts} receipt${
                    totalSeriesReceipts === 1 ? '' : 's'
                  } grouped ${bucketType === 'week' ? 'weekly' : 'daily'} by checked date and final decision.`
                : 'No checked receipts in this date range.'}
            </p>
          </div>

          <div className="flex items-center gap-3 text-[12px] text-muted">
            {decisionData.map((d) => (
              <span key={d.name} className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: d.color }}
                  aria-hidden="true"
                />
                <span>{d.name}</span>
              </span>
            ))}
          </div>
        </div>

        {/* Accessible screen-reader summary of plotted values */}
        {!timeseriesUnavailable && nonZeroBuckets.length > 0 && (
          <p className="sr-only">
            Time series summary:{' '}
            {nonZeroBuckets
              .map(
                (pt) =>
                  `${pt.fullDate}: ${pt.passed} passed, ${pt.needs_review} needs review, ${pt.rejected} rejected`
              )
              .join('; ')}
            .
          </p>
        )}

        {loading ? (
          <div className="mt-5 h-[220px] rounded-[14px] bg-soft animate-pulse" />
        ) : timeseriesUnavailable ? (
          <div className="mt-5 h-[220px] flex items-center justify-center rounded-[14px] border border-dashed border-line text-[14px] text-muted">
            Not available yet
          </div>
        ) : nonZeroBuckets.length === 0 ? (
          <div className="mt-5 h-[220px] flex items-center justify-center rounded-[14px] border border-dashed border-line text-[14px] text-muted">
            No checked receipts in this period.
          </div>
        ) : (
          <div className="mt-5 h-[220px] w-full" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                accessibilityLayer={false}
                data={chartSeries}
                margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: axisColor, fontSize: 11 }}
                  axisLine={{ stroke: gridColor }}
                  tickLine={false}
                  minTickGap={18}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: axisColor, fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={(_, payload) =>
                    payload?.[0]?.payload?.fullDate || payload?.[0]?.payload?.label || ''
                  }
                  cursor={{ fill: isDark ? '#2A2340' : '#EFE9F3', opacity: 0.55 }}
                />
                <Bar dataKey="passed" stackId="decision" name="Passed" fill="#2E9E5B" />
                <Bar
                  dataKey="needs_review"
                  stackId="decision"
                  name="Needs review"
                  fill="#E0A100"
                />
                <Bar
                  dataKey="rejected"
                  stackId="decision"
                  name="Rejected"
                  fill="#D64545"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Compact Decision Donut */}
      <section
        className="rs-card p-6 sm:p-7 lg:col-span-5 flex flex-col justify-between"
        aria-labelledby="decision-donut-heading"
      >
        <div>
          <h2 id="decision-donut-heading" className="text-[16px] font-bold text-ink">
            Receipts by decision
          </h2>
          <p className="mt-1 text-[13px] text-muted">
            {totalDecisions > 0
              ? `Passed ${passedCount} · Needs review ${reviewCount} · Rejected ${rejectedCount}`
              : 'No decisions recorded in this period.'}
          </p>
        </div>

        {loading ? (
          <div className="mt-5 h-[220px] rounded-[14px] bg-soft animate-pulse" />
        ) : totalDecisions === 0 ? (
          <div className="mt-5 h-[220px] flex items-center justify-center rounded-[14px] border border-dashed border-line text-[14px] text-muted">
            No receipts checked yet.
          </div>
        ) : (
          <div className="mt-4 flex flex-col sm:flex-row items-center gap-4">
            <div className="h-[190px] w-[190px] shrink-0 relative" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart accessibilityLayer={false}>
                  <Pie
                    data={decisionData.filter((d) => d.count > 0)}
                    dataKey="count"
                    nameKey="name"
                    innerRadius={56}
                    outerRadius={82}
                    paddingAngle={2}
                    stroke="none"
                    rootTabIndex={-1}
                  >
                    {decisionData
                      .filter((d) => d.count > 0)
                      .map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-[22px] font-extrabold text-ink leading-none">
                  {totalDecisions}
                </span>
                <span className="text-[11px] font-medium text-muted mt-1">checked</span>
              </div>
            </div>

            <ul className="flex-1 w-full space-y-2.5 text-[13px]">
              {decisionData.map((item) => {
                const pct =
                  totalDecisions > 0 ? Math.round((item.count / totalDecisions) * 100) : 0;
                return (
                  <li
                    key={item.name}
                    className="flex items-center justify-between gap-2 rounded-[10px] bg-soft/60 px-3 py-2"
                  >
                    <span className="inline-flex items-center gap-2 font-medium text-ink">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                        aria-hidden="true"
                      />
                      {item.name}
                    </span>
                    <span className="font-semibold text-ink tabular-nums">
                      {item.count}{' '}
                      <span className="text-muted font-normal text-[12px]">({pct}%)</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
