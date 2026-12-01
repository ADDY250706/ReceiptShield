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

export default function DashboardCharts({ stats, receipts = [] }) {
  const { isDark } = useTheme();

  // Verification status colors stay independent of brand theme (#16A34A, #D97706, #DC2626)
  const riskData = [
    {
      name: 'Low risk',
      count: Number(stats?.low_risk ?? 0),
      color: '#16A34A',
    },
    {
      name: 'Needs review',
      count: Number(stats?.needs_review ?? 0),
      color: '#D97706',
    },
    {
      name: 'High risk',
      count: Number(stats?.high_risk ?? 0),
      color: '#DC2626',
    },
  ];

  // Group real receipts by date for the timeline chart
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

  const axisColor = isDark ? '#CBD5E1' : '#475569';
  const gridColor = isDark ? '#2B374B' : '#E7E2D8';
  const brandLineColor = isDark ? '#D6B36A' : '#17233B';
  const tooltipStyle = {
    backgroundColor: isDark ? '#162238' : '#FFFFFF',
    borderColor: isDark ? '#2B374B' : '#E7E2D8',
    borderRadius: '8px',
    color: isDark ? '#F8FAFC' : '#0F172A',
    fontSize: '13px',
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Risk distribution chart */}
      <section className="rs-card p-6 sm:p-7" aria-labelledby="risk-chart-heading">
        <h2
          id="risk-chart-heading"
          className="text-[16px] font-bold text-text-primary"
        >
          Receipts by risk level
        </h2>
        <p className="mt-1 text-[13px] text-text-secondary">
          Low risk: {riskData[0].count}, Needs review: {riskData[1].count}, High risk:{' '}
          {riskData[2].count}
        </p>

        <div className="mt-4 h-[230px] w-full" aria-hidden="true">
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
                cursor={{ fill: isDark ? '#1D2A40' : '#F3F0E9', opacity: 0.6 }}
              />
              <Bar dataKey="count" name="Receipts" radius={[6, 6, 0, 0]} maxBarSize={56}>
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
        <h2
          id="timeline-chart-heading"
          className="text-[16px] font-bold text-text-primary"
        >
          Receipts over time
        </h2>
        <p className="mt-1 text-[13px] text-text-secondary">
          {timelineData.length > 0
            ? `Showing ${receipts.length} receipt${receipts.length === 1 ? '' : 's'} across ${timelineData.length} date${timelineData.length === 1 ? '' : 's'}`
            : 'No dated receipts available yet'}
        </p>

        {timelineData.length === 0 ? (
          <div className="mt-4 h-[230px] flex items-center justify-center rounded-[10px] border border-dashed border-input-border text-[14px] text-text-secondary">
            No date timeline available yet.
          </div>
        ) : (
          <div className="mt-4 h-[230px] w-full" aria-hidden="true">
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
