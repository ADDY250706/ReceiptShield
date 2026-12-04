import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTheme } from '../context/ThemeContext';
import { formatReceiptDate, getFieldInfo } from '../utils/formatters';
import { getStatusLabel } from '../utils/statusMappings';

export default function DashboardCharts({ stats, receipts = [] }) {
  const { isDark } = useTheme();

  const passedLabel = getStatusLabel('LOW_RISK');
  const reviewLabel = getStatusLabel('REVIEW_REQUIRED');
  const highLabel = getStatusLabel('HIGH_RISK');

  // Status colors stay independent of brand gradient (#2E9E5B, #E0A100, #D64545)
  const riskData = [
    {
      name: passedLabel,
      count: Number(stats?.low_risk ?? 0),
      color: '#2E9E5B',
    },
    {
      name: reviewLabel,
      count: Number(stats?.needs_review ?? 0),
      color: '#E0A100',
    },
    {
      name: highLabel,
      count: Number(stats?.high_risk ?? 0),
      color: '#D64545',
    },
  ];

  const dateCountsMap = new Map();
  receipts.forEach((item) => {
    const rawDate = item.date ?? getFieldInfo(item.receipt?.date).value;
    if (!rawDate) return;
    const key = String(rawDate).slice(0, 10);
    dateCountsMap.set(key, (dateCountsMap.get(key) || 0) + 1);
  });

  const timelineData = Array.from(dateCountsMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([isoDate, count]) => ({
      date: formatReceiptDate(isoDate) || isoDate,
      count,
    }));

  const axisColor = isDark ? '#B4ADC4' : '#5B5668';
  const gridColor = isDark ? '#221B35' : '#ECE6DE';
  const brandLineColor = isDark ? '#8B5CF6' : '#6D28D9';
  const tooltipStyle = {
    backgroundColor: isDark ? '#191426' : '#FFFFFF',
    borderColor: isDark ? '#2B2440' : '#E6E0EC',
    borderRadius: '12px',
    color: isDark ? '#F8F7FC' : '#17151F',
    fontSize: '13px',
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Risk distribution chart */}
      <section className="rs-card p-6 sm:p-7" aria-labelledby="risk-chart-heading">
        <h2 id="risk-chart-heading" className="text-[16px] font-bold text-ink">
          Receipts by risk level
        </h2>
        <p className="mt-1 text-[13px] text-muted">
          {passedLabel}: {riskData[0].count}, {reviewLabel}: {riskData[1].count}, {highLabel}:{' '}
          {riskData[2].count}
        </p>

        <div className="mt-4 h-[220px] w-full" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={riskData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
              <XAxis
                dataKey="name"
                tick={{ fill: axisColor, fontSize: 12 }}
                axisLine={{ stroke: gridColor }}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: axisColor, fontSize: 12 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                cursor={{ fill: isDark ? '#2A2340' : '#EFE9F3', opacity: 0.6 }}
              />
              <Bar dataKey="count" name="Receipts" radius={[8, 8, 0, 0]} maxBarSize={52}>
                {riskData.map((entry) => (
                  <Cell key={entry.name} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Checked over time chart */}
      <section className="rs-card p-6 sm:p-7" aria-labelledby="timeline-chart-heading">
        <h2 id="timeline-chart-heading" className="text-[16px] font-bold text-ink">
          Receipts over time
        </h2>
        <p className="mt-1 text-[13px] text-muted">
          {timelineData.length > 0
            ? `Showing ${receipts.length} receipt${receipts.length === 1 ? '' : 's'} across ${timelineData.length} date${timelineData.length === 1 ? '' : 's'}`
            : 'No dated receipts available yet'}
        </p>

        {timelineData.length === 0 ? (
          <div className="mt-4 h-[220px] flex items-center justify-center rounded-[14px] border border-dashed border-line text-[14px] text-muted">
            No date timeline available yet.
          </div>
        ) : (
          <div className="mt-4 h-[220px] w-full" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={timelineData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="receiptAreaFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={brandLineColor} stopOpacity={0.28} />
                    <stop offset="95%" stopColor={brandLineColor} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fill: axisColor, fontSize: 12 }}
                  axisLine={{ stroke: gridColor }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: axisColor, fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip contentStyle={tooltipStyle} />
                <Area
                  type="monotone"
                  dataKey="count"
                  name="Receipts"
                  stroke={brandLineColor}
                  strokeWidth={2.5}
                  fill="url(#receiptAreaFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </div>
  );
}
