import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Coins,
  CopyCheck,
  Eye,
  FileSearch,
  Flag,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import { ReceiptDates } from '../components/ReceiptDates';
import ErrorBanner from '../components/ErrorBanner';
import DashboardCharts from '../components/DashboardCharts';
import {
  getPeriodStats,
  getReceipts,
  getStatsFlagReasons,
  getStatsTimeseries,
} from '../services/api';
import { formatMoney, getFieldInfo } from '../utils/formatters';
import { DOT_COLORS, extractReceiptDecision } from '../utils/statusMappings';
import { formatShortReceiptId, normalizeDuplicateInfo } from '../utils/duplicateHelpers';
import {
  computePeriodDelta,
  computePeriodRange,
  extractRowFlags,
  formatDurationSeconds,
} from '../utils/receiptFilters';
import { useAuth } from '../context/AuthContext';

const PERIOD_PRESETS = [
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: '90d', label: '90d' },
  { id: 'custom', label: 'Custom' },
];

function deriveRecentActivity(receipts) {
  return receipts.slice(0, 5).map((item) => {
    const dupInfo = normalizeDuplicateInfo(item);
    const decInfo = extractReceiptDecision(item);
    const merchant = item.merchant ?? getFieldInfo(item.receipt?.merchant).value ?? 'Receipt';
    const total = item.total ?? getFieldInfo(item.receipt?.total).value ?? null;
    const currency = item.currency ?? getFieldInfo(item.receipt?.currency).value ?? null;
    const printedSymbol = item.currency_symbol ?? item.receipt?.currency_symbol ?? null;
    const formattedTotal = formatMoney(total, currency, { printedSymbol });

    let label = 'Needs review';
    let dot = DOT_COLORS.amber;

    if (decInfo.finalDecision === 'rejected' && decInfo.duplicateOf) {
      label = `Rejected · duplicate of ${formatShortReceiptId(decInfo.duplicateOf)}`;
      dot = DOT_COLORS.red;
    } else if (decInfo.finalDecision === 'rejected') {
      label = decInfo.decisionSource === 'system' ? 'Rejected automatically' : 'Rejected';
      dot = DOT_COLORS.red;
    } else if (decInfo.finalDecision === 'passed') {
      label = decInfo.spotCheck ? 'Passed · Spot check' : 'Passed';
      dot = DOT_COLORS.green;
    } else if (dupInfo.isUnresolved) {
      label = 'Possible duplicate';
      dot = DOT_COLORS.amber;
    }

    return {
      id: item.receipt_id,
      label,
      merchant,
      formattedTotal,
      raw: item,
      dot,
    };
  });
}

function isEndpointUnavailable(err) {
  return err?.status === 404 || err?.status === 405;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [preset, setPreset] = useState('30d');
  const [customFrom, setCustomFrom] = useState(() => computePeriodRange('30d').from);
  const [customTo, setCustomTo] = useState(() => computePeriodRange('30d').to);

  const periodRange = useMemo(
    () => computePeriodRange(preset, customFrom, customTo),
    [preset, customFrom, customTo]
  );

  const [stats, setStats] = useState(null);
  const [statsUnavailable, setStatsUnavailable] = useState(false);
  const [timeseries, setTimeseries] = useState(null);
  const [timeseriesUnavailable, setTimeseriesUnavailable] = useState(false);
  const [flagReasons, setFlagReasons] = useState(null);
  const [flagReasonsUnavailable, setFlagReasonsUnavailable] = useState(false);

  const [recentReceipts, setRecentReceipts] = useState([]);
  const [needsReviewQueue, setNeedsReviewQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    setStatsUnavailable(false);
    setTimeseriesUnavailable(false);
    setFlagReasonsUnavailable(false);

    const { from, to, bucket } = periodRange;

    const [statsRes, tsRes, flagsRes, recentRes, reviewRes] = await Promise.allSettled([
      getPeriodStats({ from, to, compare: true }),
      getStatsTimeseries({ from, to, bucket, groupBy: 'decision' }),
      getStatsFlagReasons({ from, to }),
      getReceipts({ checkedFrom: from, checkedTo: to, sort: 'checked_at' }),
      getReceipts({
        status: 'needs_review',
        checkedFrom: from,
        checkedTo: to,
        sort: 'checked_at',
      }),
    ]);

    let firstFailure = null;
    const recordFailure = (res) => {
      if (res.status === 'rejected' && !isEndpointUnavailable(res.reason) && !firstFailure) {
        firstFailure = res.reason;
      }
    };
    recordFailure(statsRes);
    recordFailure(tsRes);
    recordFailure(flagsRes);
    recordFailure(recentRes);
    recordFailure(reviewRes);

    if (statsRes.status === 'fulfilled') {
      setStats(statsRes.value);
    } else if (isEndpointUnavailable(statsRes.reason)) {
      setStats(null);
      setStatsUnavailable(true);
    } else {
      setStats(null);
    }

    if (tsRes.status === 'fulfilled') {
      setTimeseries(tsRes.value);
    } else if (isEndpointUnavailable(tsRes.reason)) {
      setTimeseries(null);
      setTimeseriesUnavailable(true);
    } else {
      setTimeseries(null);
    }

    if (flagsRes.status === 'fulfilled') {
      setFlagReasons(Array.isArray(flagsRes.value) ? flagsRes.value : []);
    } else if (isEndpointUnavailable(flagsRes.reason)) {
      setFlagReasons(null);
      setFlagReasonsUnavailable(true);
    } else {
      setFlagReasons([]);
    }

    if (recentRes.status === 'fulfilled') {
      const list = Array.isArray(recentRes.value) ? recentRes.value : [];
      setRecentReceipts(list.slice(0, 5));
    } else {
      setRecentReceipts([]);
    }

    if (reviewRes.status === 'fulfilled') {
      const qList = Array.isArray(reviewRes.value) ? reviewRes.value : [];
      setNeedsReviewQueue(qList.slice(0, 5));
    } else {
      setNeedsReviewQueue([]);
    }

    if (firstFailure) {
      const refSuffix = firstFailure?.requestId ? ` (Ref: ${firstFailure.requestId})` : '';
      setError({
        title: 'Unable to load dashboard',
        message: `${firstFailure?.message || 'We could not reach the verification service right now. Please try again.'}${refSuffix}`,
      });
    }

    setLoading(false);
  }, [periodRange]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const activityItems = useMemo(() => deriveRecentActivity(recentReceipts), [recentReceipts]);

  const prev = stats?.previous_period || null;
  const attention = stats?.attention || null;

  const attentionCards = [
    {
      key: 'needs_review',
      label: 'Needs review',
      count: attention?.needs_review,
      to: '/receipts?status=needs_review',
      icon: AlertTriangle,
      toneClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      key: 'unresolved_duplicates',
      label: 'Unresolved duplicates',
      count: attention?.unresolved_duplicates,
      to: '/receipts?status=duplicates&flag_reason=unresolved_duplicate',
      icon: CopyCheck,
      toneClass: 'bg-[var(--warning-bg)] text-[var(--warning-text)]',
    },
    {
      key: 'unconfirmed_currency',
      label: 'Unconfirmed currency',
      count: attention?.unconfirmed_currency,
      to: '/receipts?flag_reason=unconfirmed_currency',
      icon: Coins,
      toneClass: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
    },
    {
      key: 'spot_checks',
      label: 'Spot-checks',
      count: attention?.spot_checks,
      to: '/receipts?flag_reason=spot_check',
      icon: Eye,
      toneClass: 'bg-soft text-primary dark:text-active-nav-text',
    },
  ];

  const protectedCurrencies = useMemo(() => {
    const map = stats?.amount_protected;
    if (!map || typeof map !== 'object') return [];
    return Object.values(map);
  }, [stats]);

  const spendCurrencies = useMemo(() => {
    const map = stats?.totals_by_currency;
    if (!map || typeof map !== 'object') return [];
    return Object.values(map);
  }, [stats]);

  const avgReviewDisplay = formatDurationSeconds(stats?.avg_time_to_review_seconds);
  const checkedDelta = computePeriodDelta(stats?.receipts_checked, prev?.receipts_checked);
  const autoPassDelta = computePeriodDelta(stats?.auto_pass_rate, prev?.auto_pass_rate, {
    suffix: '%',
    decimals: 1,
  });
  const rejectedDelta = computePeriodDelta(stats?.rejected, prev?.rejected);
  const reviewTimeDelta =
    stats?.avg_time_to_review_seconds != null && prev?.avg_time_to_review_seconds != null
      ? computePeriodDelta(
          Math.round(stats.avg_time_to_review_seconds / 60),
          Math.round(prev.avg_time_to_review_seconds / 60),
          { suffix: 'm' }
        )
      : null;

  const periodControls = (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label="Dashboard time period"
        className="inline-flex rounded-[12px] bg-soft p-1 gap-1"
      >
        {PERIOD_PRESETS.map((opt) => {
          const active = preset === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              onClick={() => setPreset(opt.id)}
              className={`rounded-[10px] px-3 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                active ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {preset === 'custom' && (
        <div className="flex items-center gap-2 flex-wrap">
          <label htmlFor="dash-from" className="sr-only">
            Start date
          </label>
          <input
            id="dash-from"
            type="date"
            value={customFrom}
            max={customTo || undefined}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="rs-input !w-auto !py-1.5 !px-3 text-[13px]"
          />
          <span className="text-[12px] text-muted">to</span>
          <label htmlFor="dash-to" className="sr-only">
            End date
          </label>
          <input
            id="dash-to"
            type="date"
            value={customTo}
            min={customFrom || undefined}
            onChange={(e) => setCustomTo(e.target.value)}
            className="rs-input !w-auto !py-1.5 !px-3 text-[13px]"
          />
        </div>
      )}
    </div>
  );

  return (
    <AppShell
      title="Dashboard"
      subtitle={`Verification overview · ${periodRange.label}`}
      headerActions={periodControls}
    >
      <div className="space-y-6">
        {error && (
          <ErrorBanner title={error.title} message={error.message} onRetry={loadDashboard} />
        )}

        {!(error && !loading && !stats) && (
          <>
            {/* 1. Needs your attention panel */}
        <section className="rs-card p-5 sm:p-6" aria-labelledby="attention-heading">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[var(--dot-amber)]" aria-hidden="true" />
              <h2 id="attention-heading" className="text-[15px] font-bold text-ink">
                Needs your attention
              </h2>
            </div>
            <span className="text-[12px] text-muted inline-flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              {periodRange.from} to {periodRange.to}
            </span>
          </div>

          {statsUnavailable ? (
            <p className="mt-4 text-[13px] text-muted">
              Not available yet — waiting for `/api/stats` support on the server.
            </p>
          ) : (
            <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {attentionCards.map((card) => {
                const Icon = card.icon;
                return (
                  <Link
                    key={card.key}
                    to={card.to}
                    className="group rounded-[14px] border border-line bg-bg/60 hover:bg-soft/70 p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`h-8 w-8 rounded-[10px] flex items-center justify-center shrink-0 ${card.toneClass}`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <ArrowRight
                        className="h-4 w-4 text-muted group-hover:text-ink group-hover:translate-x-0.5 transition-all"
                        aria-hidden="true"
                      />
                    </div>
                    {loading ? (
                      <div className="mt-3 h-7 w-12 rounded-full bg-soft animate-pulse" />
                    ) : (
                      <p className="mt-3 text-[24px] font-extrabold text-ink tabular-nums">
                        {card.count ?? '—'}
                      </p>
                    )}
                    <p className="mt-0.5 text-[13px] font-medium text-muted">{card.label}</p>
                  </Link>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. KPI Cards */}
        <section
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4"
          aria-label="Key metrics"
        >
          {/* Receipts checked */}
          <div className="rs-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-muted">Receipts checked</p>
              <span className="h-8 w-8 rounded-[10px] bg-soft text-primary dark:text-active-nav-text flex items-center justify-center">
                <FileSearch className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : statsUnavailable ? (
              <p className="mt-3 text-[13px] text-muted">Not available yet</p>
            ) : (
              <>
                <p className="mt-3 text-[28px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                  {stats?.receipts_checked ?? 0}
                </p>
                {checkedDelta && (
                  <p className="mt-1 text-[12px] text-muted">{checkedDelta.formatted}</p>
                )}
              </>
            )}
          </div>

          {/* Auto-pass rate */}
          <div className="rs-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-muted">Auto-pass rate</p>
              <span className="h-8 w-8 rounded-[10px] bg-[var(--success-bg)] text-[var(--success-text)] flex items-center justify-center">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : statsUnavailable ? (
              <p className="mt-3 text-[13px] text-muted">Not available yet</p>
            ) : stats?.auto_pass_rate === null || stats?.auto_pass_rate === undefined ? (
              <p className="mt-3 text-[14px] font-semibold text-muted">Not available yet</p>
            ) : (
              <>
                <p className="mt-3 text-[28px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                  {stats.auto_pass_rate}%
                </p>
                {autoPassDelta && (
                  <p className="mt-1 text-[12px] text-muted">{autoPassDelta.formatted}</p>
                )}
              </>
            )}
          </div>

          {/* Rejected + duplicates */}
          <div className="rs-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-muted">Rejected</p>
              <span className="h-8 w-8 rounded-[10px] bg-[var(--danger-bg)] text-[var(--danger-text)] flex items-center justify-center">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-16 rounded-full bg-soft animate-pulse" />
            ) : statsUnavailable ? (
              <p className="mt-3 text-[13px] text-muted">Not available yet</p>
            ) : (
              <>
                <p className="mt-3 text-[28px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                  {stats?.rejected ?? 0}
                </p>
                <p className="mt-1 text-[12px] text-muted">
                  Includes {stats?.duplicates ?? 0} duplicate
                  {(stats?.duplicates ?? 0) === 1 ? '' : 's'}
                </p>
                {rejectedDelta && (
                  <p className="mt-0.5 text-[11px] text-muted">{rejectedDelta.formatted}</p>
                )}
              </>
            )}
          </div>

          {/* Average time to review */}
          <div className="rs-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-muted">Avg. time to review</p>
              <span className="h-8 w-8 rounded-[10px] bg-soft text-ink flex items-center justify-center">
                <Clock className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-20 rounded-full bg-soft animate-pulse" />
            ) : statsUnavailable || !avgReviewDisplay ? (
              <p className="mt-3 text-[14px] font-semibold text-muted">Not available yet</p>
            ) : (
              <>
                <p className="mt-3 text-[28px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                  {avgReviewDisplay}
                </p>
                <p className="mt-1 text-[12px] text-muted">
                  Across {stats?.reviewed_count ?? 0} reviewed receipt
                  {(stats?.reviewed_count ?? 0) === 1 ? '' : 's'}
                </p>
                {reviewTimeDelta && (
                  <p className="mt-0.5 text-[11px] text-muted">{reviewTimeDelta.formatted}</p>
                )}
              </>
            )}
          </div>

          {/* Amount protected per currency */}
          <div className="rs-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-muted">Amount protected</p>
              <span className="h-8 w-8 rounded-[10px] bg-[var(--success-bg)] text-[var(--success-text)] flex items-center justify-center">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            {loading ? (
              <div className="mt-3 h-8 w-24 rounded-full bg-soft animate-pulse" />
            ) : statsUnavailable ? (
              <p className="mt-3 text-[13px] text-muted">Not available yet</p>
            ) : protectedCurrencies.length === 0 ? (
              <p className="mt-3 text-[14px] font-semibold text-muted">No blocked payouts yet</p>
            ) : (
              <ul className="mt-3 space-y-1.5">
                {protectedCurrencies.map((entry) => {
                  const prevTotal = prev?.amount_protected?.[entry.currency]?.total;
                  const diff =
                    prevTotal !== undefined && prevTotal !== null
                      ? Number((entry.total - prevTotal).toFixed(2))
                      : null;
                  return (
                    <li key={entry.currency} className="flex items-baseline justify-between gap-2">
                      <span className="text-[16px] font-extrabold text-ink tabular-nums">
                        {formatMoney(entry.total, entry.currency)}
                      </span>
                      <span className="text-[11px] font-mono text-muted">
                        {entry.currency}
                        {diff !== null
                          ? ` (${diff >= 0 ? '+' : ''}${diff})`
                          : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {!loading && stats?.unconfirmed_currency_protected_count > 0 && (
              <p className="mt-2 text-[11px] text-[var(--warning-text)]">
                +{stats.unconfirmed_currency_protected_count} with unconfirmed currency
              </p>
            )}
          </div>
        </section>

        {/* 3. Stacked Time-Series & Compact Decision Donut */}
        <DashboardCharts
          stats={stats}
          receipts={recentReceipts}
          timeseries={timeseries}
          timeseriesUnavailable={timeseriesUnavailable}
          loading={loading}
        />

        {/* 4. Top Flag Reasons + Spend by Currency */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Top Flag Reasons */}
          <section
            className="rs-card p-6 sm:p-7 lg:col-span-7"
            aria-labelledby="flag-reasons-heading"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Flag className="h-4 w-4 text-primary dark:text-active-nav-text" aria-hidden="true" />
                <h2 id="flag-reasons-heading" className="text-[16px] font-bold text-ink">
                  Top flag reasons
                </h2>
              </div>
              <Link
                to="/receipts?status=needs_review"
                className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline"
              >
                Explore all
              </Link>
            </div>

            {loading ? (
              <div className="mt-4 space-y-3">
                {[1, 2, 3].map((idx) => (
                  <div key={idx} className="h-9 rounded-[10px] bg-soft animate-pulse" />
                ))}
              </div>
            ) : flagReasonsUnavailable ? (
              <p className="mt-4 text-[14px] text-muted">Not available yet</p>
            ) : !flagReasons || flagReasons.length === 0 ? (
              <p className="mt-4 text-[14px] text-muted">
                No flagged issues detected in this period.
              </p>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {flagReasons.slice(0, 6).map((item) => {
                  const maxCount = Math.max(1, flagReasons[0]?.count || 1);
                  const barWidth = Math.max(8, Math.round((item.count / maxCount) * 100));
                  return (
                    <li key={item.reason_key}>
                      <Link
                        to={`/receipts?flag_reason=${encodeURIComponent(item.reason_key)}`}
                        className="block rounded-[12px] border border-line/70 hover:border-primary/40 hover:bg-soft/40 p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <div className="flex items-center justify-between gap-3 text-[13px]">
                          <span className="font-semibold text-ink">{item.label}</span>
                          <span className="font-bold text-ink tabular-nums">
                            {item.count} receipt{item.count === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full rounded-full bg-soft overflow-hidden">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Spend by Currency */}
          <section
            className="rs-card p-6 sm:p-7 lg:col-span-5"
            aria-labelledby="spend-currency-heading"
          >
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-primary dark:text-active-nav-text" aria-hidden="true" />
              <h2 id="spend-currency-heading" className="text-[16px] font-bold text-ink">
                Spend by currency
              </h2>
            </div>
            <p className="mt-1 text-[13px] text-muted">
              Verified non-rejected totals kept separate per currency.
            </p>

            {loading ? (
              <div className="mt-4 grid grid-cols-2 gap-3">
                {[1, 2].map((idx) => (
                  <div key={idx} className="h-20 rounded-[14px] bg-soft animate-pulse" />
                ))}
              </div>
            ) : statsUnavailable ? (
              <p className="mt-4 text-[14px] text-muted">Not available yet</p>
            ) : spendCurrencies.length === 0 ? (
              <p className="mt-4 text-[14px] text-muted">
                No verified currency totals in this period.
              </p>
            ) : (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                {spendCurrencies.map((grp) => (
                  <Link
                    key={grp.currency}
                    to={`/receipts?currency=${encodeURIComponent(grp.currency)}`}
                    className="rounded-[14px] border border-line bg-bg/60 hover:bg-soft/60 p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-muted">
                        {grp.currency}
                      </span>
                      <span className="text-[11px] text-muted">
                        {grp.count} receipt{grp.count === 1 ? '' : 's'}
                      </span>
                    </div>
                    <p className="mt-2 text-[20px] font-extrabold text-ink tabular-nums">
                      {formatMoney(grp.total, grp.currency)}
                    </p>
                  </Link>
                ))}
              </div>
            )}

            {!loading && stats?.unconfirmed_currency_count > 0 && (
              <Link
                to="/receipts?flag_reason=unconfirmed_currency"
                className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-3 py-1 text-[12px] font-semibold hover:opacity-90"
              >
                {stats.unconfirmed_currency_count} with unconfirmed currency · Review
              </Link>
            )}
          </section>
        </div>

        {/* 5. Action Queue (max 5 Needs Review rows) & Recent Activity (max 5 items) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Needs review queue */}
          <section
            className="rs-card p-6 sm:p-7 lg:col-span-7"
            aria-labelledby="needs-review-queue-heading"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="needs-review-queue-heading" className="text-[16px] font-bold text-ink">
                Needs review queue
              </h2>
              <Link
                to="/receipts?status=needs_review"
                className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline inline-flex items-center gap-1"
              >
                View all
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            {loading ? (
              <div className="mt-4 space-y-3">
                {[1, 2, 3].map((idx) => (
                  <div key={idx} className="h-14 rounded-[12px] bg-soft animate-pulse" />
                ))}
              </div>
            ) : needsReviewQueue.length === 0 ? (
              <p className="mt-4 text-[14px] text-muted">
                No receipts currently awaiting review in this period.
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-line">
                {needsReviewQueue.map((row) => {
                  const merchant =
                    row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? 'Not found';
                  const total = row.total ?? getFieldInfo(row.receipt?.total).value ?? null;
                  const currency = row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
                  const symbol = row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
                  const flags = extractRowFlags(row);
                  const decInfo = extractReceiptDecision(row);
                  return (
                    <li key={row.receipt_id}>
                      <Link
                        to={`/receipts/${row.receipt_id}`}
                        className="flex items-center justify-between gap-3 py-3 px-2 -mx-2 rounded-[12px] hover:bg-soft/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <div className="min-w-0">
                          <p className="text-[14px] font-semibold text-ink truncate">{merchant}</p>
                          <ReceiptDates item={row} variant="inline" className="mt-0.5 text-[12px]" />
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right">
                            <p className="text-[14px] font-semibold text-ink tabular-nums">
                              {formatMoney(total, currency, { printedSymbol: symbol }) || 'Not found'}
                            </p>
                            <p className="text-[11px] text-muted">
                              {flags.count} flag{flags.count === 1 ? '' : 's'}
                            </p>
                          </div>
                          <DecisionStatusBadges
                            decisionInfo={decInfo}
                            currentUser={user}
                            compact
                          />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Recent activity (max 5 items) */}
          <section
            className="rs-card p-6 sm:p-7 lg:col-span-5"
            aria-labelledby="recent-activity-heading"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="recent-activity-heading" className="text-[16px] font-bold text-ink">
                Recent activity
              </h2>
              <Link
                to="/receipts"
                className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline inline-flex items-center gap-1"
              >
                View all
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            {loading ? (
              <div className="mt-4 space-y-3">
                {[1, 2, 3].map((idx) => (
                  <div key={idx} className="h-12 rounded-[12px] bg-soft animate-pulse" />
                ))}
              </div>
            ) : activityItems.length === 0 ? (
              <p className="mt-4 text-[14px] text-muted">No recent receipts in this period.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {activityItems.map((entry) => (
                  <li key={entry.id}>
                    <Link
                      to={`/receipts/${entry.id}`}
                      className="flex items-start gap-3 rounded-[12px] -mx-2 px-2 py-2 hover:bg-soft/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <span
                        className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${entry.dot}`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-semibold text-ink">{entry.label}</p>
                        <p className="text-[12px] text-muted truncate">
                          {entry.merchant}
                          {entry.formattedTotal ? ` · ${entry.formattedTotal}` : ''}
                        </p>
                        <ReceiptDates item={entry.raw} variant="stacked" className="mt-1" />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
