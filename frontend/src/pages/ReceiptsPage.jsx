import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  BookmarkPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  ExternalLink,
  Eye,
  MoreVertical,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import AppShell from '../components/AppShell';
import BulkDecisionModal from '../components/BulkDecisionModal';
import ConfirmDeleteDialog from '../components/ConfirmDeleteDialog';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import ErrorBanner from '../components/ErrorBanner';
import {
  CheckedOnCell,
  ReceiptDateCell,
  ReceiptDates,
  ReviewedByLine,
} from '../components/ReceiptDates';
import ReceiptQuickDrawer from '../components/ReceiptQuickDrawer';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  bulkDecideReceipts,
  exportReceiptsCsv,
  deleteReceipt,
  getReceiptsPage,
  permanentDeleteReceipt,
  restoreReceipt,
  undoReceiptDecision,
} from '../services/api';
import { formatShortReceiptId, normalizeDuplicateInfo } from '../utils/duplicateHelpers';
import { getCheckedTimestampValue, resolveReceiptDateDisplay } from '../utils/formatDate';
import { formatMoney, getFieldInfo } from '../utils/formatters';
import {
  countActiveFilters,
  DEFAULT_RECEIPTS_FILTERS,
  deleteSavedView,
  extractRowFlags,
  loadSavedViews,
  parseReceiptsQueryParams,
  saveNamedView,
  serializeReceiptsQueryParams,
} from '../utils/receiptFilters';
import { extractReceiptDecision, getRiskLevelBadge } from '../utils/statusMappings';

const DEFAULT_COLUMNS = {
  receiptDate: true,
  checkedOn: true,
  decision: true,
  risk: true,
  flags: true,
};

const COLUMN_LABELS = [
  { key: 'receiptDate', label: 'Receipt date' },
  { key: 'checkedOn', label: 'Checked on' },
  { key: 'decision', label: 'Decision' },
  { key: 'risk', label: 'Risk score' },
  { key: 'flags', label: 'Flags count' },
];

const SORT_COLUMN_MAP = {
  merchant: { asc: 'merchant_asc', desc: 'merchant_desc', defaultDir: 'asc' },
  amount: { asc: 'amount_asc', desc: 'amount_desc', defaultDir: 'desc' },
  receipt_date: { asc: 'receipt_date_asc', desc: 'receipt_date_desc', defaultDir: 'desc' },
  checked_at: { asc: 'checked_at_asc', desc: 'checked_at', defaultDir: 'desc' },
  risk: { asc: 'risk_asc', desc: 'risk_desc', defaultDir: 'desc' },
  flags: { asc: 'flags_asc', desc: 'flags_desc', defaultDir: 'desc' },
};

function getColumnAriaSort(colKey, currentSort) {
  const cfg = SORT_COLUMN_MAP[colKey];
  if (!cfg) return undefined;
  if (currentSort === cfg.asc) return 'ascending';
  if (currentSort === cfg.desc || (colKey === 'receipt_date' && currentSort === 'receipt_date')) {
    return 'descending';
  }
  return undefined;
}

export default function ReceiptsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo(() => parseReceiptsQueryParams(searchParams), [searchParams]);

  // Local debounced search input synced with URL q
  const [searchInput, setSearchInput] = useState(filters.q);
  useEffect(() => {
    setSearchInput(filters.q);
  }, [filters.q]);

  const [filtersExpanded, setFiltersExpanded] = useState(
    () => countActiveFilters(parseReceiptsQueryParams(searchParams)) > 0
  );
  const [visibleColumns, setVisibleColumns] = useState(DEFAULT_COLUMNS);
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  const [viewsMenuOpen, setViewsMenuOpen] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [savedViews, setSavedViews] = useState(() => loadSavedViews());

  const [data, setData] = useState({
    items: [],
    total: 0,
    page: 1,
    page_size: 15,
    counts: null,
    facets: null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sortStatusAnnouncement, setSortStatusAnnouncement] = useState('');

  const [selectedIds, setSelectedIds] = useState([]);
  const [drawerReceiptId, setDrawerReceiptId] = useState(null);
  const [openMenu, setOpenMenu] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [bulkModal, setBulkModal] = useState({ open: false, action: 'approved' });
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkReport, setBulkReport] = useState(null);
  const [exporting, setExporting] = useState(false);

  const toolbarRef = useRef(null);

  const updateFilters = useCallback(
    (patch, { resetPage = true } = {}) => {
      const next = {
        ...filters,
        ...patch,
        ...(resetPage ? { page: 1 } : {}),
      };
      setSearchParams(serializeReceiptsQueryParams(next), { replace: false });
    },
    [filters, setSearchParams]
  );

  // Debounce free-text search -> URL query param `q`
  useEffect(() => {
    if (searchInput === filters.q) return undefined;
    const timer = window.setTimeout(() => {
      updateFilters({ q: searchInput });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput, filters.q, updateFilters]);

  // Close menus on outside click, Escape, or scroll
  useEffect(() => {
    const handleOutside = (e) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target)) {
        setColumnsMenuOpen(false);
        setViewsMenuOpen(false);
      }
      if (!e.target.closest?.('[data-row-menu]')) {
        setOpenMenu(null);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const handleScroll = () => setOpenMenu(null);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, []);

  const fetchList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getReceiptsPage(filters);
      setData(res);
    } catch (err) {
      console.error('Failed to load receipts worklist:', err);
      setError({
        title: 'Unable to load receipts',
        message: err?.message || 'We could not reach the server right now. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  // Drop stale selections when page results reload
  useEffect(() => {
    const currentSet = new Set((data.items || []).map((it) => it.receipt_id));
    setSelectedIds((prev) => prev.filter((id) => currentSet.has(id)));
  }, [data.items]);

  const normalizedRows = useMemo(() => {
    const items = Array.isArray(data.items) ? data.items : [];
    const byId = new Map();
    items.forEach((r) => {
      if (r?.receipt_id) byId.set(r.receipt_id, r);
    });
    return items.map((row) => {
      const merchant = row.merchant ?? getFieldInfo(row.receipt?.merchant).value ?? '';
      const invoice =
        row.invoice_number ?? getFieldInfo(row.receipt?.invoice_number).value ?? '';
      const total = row.total ?? getFieldInfo(row.receipt?.total).value ?? null;
      const currency = row.currency ?? getFieldInfo(row.receipt?.currency).value ?? null;
      const currencySymbol = row.currency_symbol ?? row.receipt?.currency_symbol ?? null;
      const currencyNeedsReview = Boolean(
        row.currency_needs_review ?? row.receipt?.currency_needs_review ?? !currency
      );
      const dateInfo = resolveReceiptDateDisplay(row);
      const checkedTs = getCheckedTimestampValue(row);
      const dupInfo = normalizeDuplicateInfo(row, byId);
      const decisionInfo = extractReceiptDecision(row);
      const flags = extractRowFlags(row);
      const riskScore = Number(row.risk?.score ?? 0);
      const originalDuplicateId =
        decisionInfo.duplicateOf ||
        dupInfo.originalId ||
        dupInfo.matches?.[0]?.matched_receipt_id ||
        null;

      return {
        receipt_id: row.receipt_id,
        merchant,
        invoice_number: invoice,
        receiptDateIso: dateInfo.status === 'valid' ? dateInfo.iso : null,
        checkedTs: checkedTs || '',
        total,
        currency,
        currencySymbol,
        currencyNeedsReview,
        dupInfo,
        decisionInfo,
        flags,
        risk: row.risk,
        riskScore,
        originalDuplicateId,
        daysLeft: row.days_left ?? null,
        deletedAt: row.deleted_at || null,
        raw: row,
      };
    });
  }, [data.items]);

  const counts = data.counts || null;
  const facets = data.facets || null;
  const activeFilterCount = countActiveFilters(filters);
  const isDeletedTab = filters.status === 'deleted';

  const statusTabs = [
    { id: 'all', label: 'All', count: counts?.all },
    { id: 'passed', label: 'Passed', count: counts?.passed },
    { id: 'needs_review', label: 'Needs review', count: counts?.needs_review },
    { id: 'rejected', label: 'Rejected', count: counts?.rejected },
    { id: 'duplicates', label: 'Duplicates', count: counts?.duplicates },
    { id: 'deleted', label: 'Deleted', count: counts?.deleted },
  ];

  const allOnPageSelected =
    normalizedRows.length > 0 && selectedIds.length === normalizedRows.length;

  function toggleSelectAll() {
    if (allOnPageSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(normalizedRows.map((r) => r.receipt_id));
    }
  }

  function toggleRowSelection(id) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function handleSortColumn(colKey, label) {
    const cfg = SORT_COLUMN_MAP[colKey];
    if (!cfg) return;
    const currentAria = getColumnAriaSort(colKey, filters.sort);
    const nextDir = currentAria === 'ascending' ? 'descending' : currentAria === 'descending' ? 'ascending' : cfg.defaultDir === 'asc' ? 'ascending' : 'descending';
    const nextSort = nextDir === 'ascending' ? cfg.asc : cfg.desc;
    updateFilters({ sort: nextSort }, { resetPage: true });
    setSortStatusAnnouncement(`Sorted by ${label}, ${nextDir}`);
  }

  function handleClearFilters() {
    setSearchInput('');
    setSearchParams(
      serializeReceiptsQueryParams({
        ...DEFAULT_RECEIPTS_FILTERS,
        pageSize: filters.pageSize,
      })
    );
  }

  function handleSaveView(e) {
    e.preventDefault();
    if (!newViewName.trim()) return;
    const updated = saveNamedView(newViewName.trim(), filters);
    setSavedViews(updated);
    setNewViewName('');
    showToast('Saved filter view.');
  }

  function handleLoadView(view) {
    if (!view?.filters) return;
    setSearchInput(view.filters.q || '');
    setSearchParams(serializeReceiptsQueryParams({ ...DEFAULT_RECEIPTS_FILTERS, ...view.filters, page: 1 }));
    setViewsMenuOpen(false);
    setFiltersExpanded(countActiveFilters(view.filters) > 0);
  }

  function handleDeleteView(viewId) {
    setSavedViews(deleteSavedView(viewId));
  }

  async function handleExportCsv(onlySelected = false) {
    if (exporting) return;
    setExporting(true);
    try {
      const targetRows = onlySelected
        ? normalizedRows.filter((r) => selectedIds.includes(r.receipt_id))
        : normalizedRows;
      const res = await exportReceiptsCsv(
        {
          ...filters,
          ...(onlySelected && selectedIds.length > 0 ? { ids: selectedIds } : {}),
        },
        targetRows
      );
      if (res?.fallbackUsed) {
        showToast(`Server export unavailable — exported ${res.count} loaded rows instead.`);
      } else {
        showToast('Receipts CSV exported.');
      }
    } catch (err) {
      showToast(err?.message || 'Could not export receipts right now.', 'error');
    } finally {
      setExporting(false);
    }
  }

  async function handleBulkConfirm(note) {
    if (selectedIds.length === 0 || bulkSubmitting) return;
    setBulkSubmitting(true);
    try {
      const res = await bulkDecideReceipts({
        ids: selectedIds,
        decision: bulkModal.action,
        note,
      });
      setBulkModal((prev) => ({ ...prev, open: false }));
      setBulkReport(res);
      setSelectedIds([]);
      if (res.failed === 0) {
        showToast(
          `Updated ${res.succeeded} receipt${res.succeeded === 1 ? '' : 's'}.`
        );
      } else {
        showToast(
          `Updated ${res.succeeded} of ${res.total}; ${res.failed} failed.`,
          'error'
        );
      }
      await fetchList();
    } catch (err) {
      showToast(err?.message || 'Bulk action failed.', 'error');
    } finally {
      setBulkSubmitting(false);
    }
  }

  async function handleRestoreAutoDecision(row) {
    setOpenMenu(null);
    try {
      await undoReceiptDecision(row.receipt_id);
      showToast('Restored automatic system decision.');
      await fetchList();
    } catch (err) {
      showToast(err?.message || 'Could not restore automatic decision.', 'error');
    }
  }

  const [deletingId, setDeletingId] = useState(null);
  const [restoringId, setRestoringId] = useState(null);

  function requestDeleteReceipt(row) {
    setOpenMenu(null);
    setDeleteTarget({
      ids: [row.receipt_id],
      label: row.merchant || formatShortReceiptId(row.receipt_id),
      mode: isDeletedTab ? 'permanent' : 'soft',
    });
  }

  function requestBulkDelete() {
    if (selectedIds.length === 0) return;
    setOpenMenu(null);
    const mode = isDeletedTab ? 'permanent' : 'soft';
    if (selectedIds.length === 1) {
      const id = selectedIds[0];
      const match = normalizedRows.find((r) => r.receipt_id === id);
      setDeleteTarget({
        ids: [id],
        label: match?.merchant || formatShortReceiptId(id),
        mode,
      });
    } else {
      setDeleteTarget({
        ids: [...selectedIds],
        label: '',
        mode,
      });
    }
  }

  async function handleRestoreIds(idsToRestore) {
    const cleanIds = (Array.isArray(idsToRestore) ? idsToRestore : [idsToRestore]).filter(Boolean);
    if (cleanIds.length === 0 || restoringId) return;
    setRestoringId(cleanIds.length === 1 ? cleanIds[0] : '__bulk__');
    try {
      const results = await Promise.allSettled(cleanIds.map((id) => restoreReceipt(id)));
      const restored = [];
      let firstError = null;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          restored.push(cleanIds[idx]);
        } else if (!firstError) {
          firstError = res.reason;
        }
      });

      if (restored.length > 0) {
        const restoredSet = new Set(restored);
        setSelectedIds((prev) => prev.filter((id) => !restoredSet.has(id)));
        showToast('Restored');
        await fetchList();
      } else {
        showToast(firstError?.message || 'Could not restore receipt.', 'error');
      }
    } catch (err) {
      showToast(err?.message || 'Could not restore receipt.', 'error');
    } finally {
      setRestoringId(null);
    }
  }

  async function handleConfirmDeleteReceipt() {
    const ids = deleteTarget?.ids || [];
    const mode = deleteTarget?.mode || 'soft';
    if (ids.length === 0 || deletingId) return;
    setDeletingId(ids.length === 1 ? ids[0] : '__bulk__');
    try {
      const deleteFn = mode === 'permanent' ? permanentDeleteReceipt : deleteReceipt;
      const results = await Promise.allSettled(ids.map((id) => deleteFn(id)));
      const deletedIds = [];
      let firstError = null;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          deletedIds.push(ids[idx]);
        } else if (!firstError) {
          firstError = res.reason;
        }
      });
      const deletedSet = new Set(deletedIds);

      setDeleteTarget(null);
      if (deletedSet.size > 0) {
        setSelectedIds((prev) => prev.filter((id) => !deletedSet.has(id)));
        if (drawerReceiptId && deletedSet.has(drawerReceiptId)) {
          setDrawerReceiptId(null);
        }
      }

      if (deletedSet.size === ids.length) {
        if (mode === 'permanent') {
          showToast('Deleted forever');
        } else {
          showToast('Moved to Recently deleted', 'success', {
            duration: 6000,
            actionLabel: 'Undo',
            onAction: () => handleRestoreIds(deletedIds),
          });
        }
      } else if (deletedSet.size > 0) {
        showToast(
          `Processed ${deletedSet.size} of ${ids.length} receipts; ${ids.length - deletedSet.size} failed.`,
          'error'
        );
      } else {
        showToast(firstError?.message || 'Could not delete receipt.', 'error');
      }

      if (deletedSet.size > 0) {
        await fetchList();
      }
    } catch (err) {
      showToast(err?.message || 'Could not delete receipt.', 'error');
    } finally {
      setDeletingId(null);
    }
  }


  const drawerSummary = useMemo(
    () => normalizedRows.find((r) => r.receipt_id === drawerReceiptId)?.raw || null,
    [normalizedRows, drawerReceiptId]
  );

  const selectedUnresolvedDupCount = useMemo(
    () =>
      normalizedRows.filter(
        (r) => selectedIds.includes(r.receipt_id) && r.dupInfo?.isUnresolved
      ).length,
    [normalizedRows, selectedIds]
  );

  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.page_size || filters.pageSize)));
  const safePage = Math.min(filters.page, totalPages);
  const startIdx = data.total === 0 ? 0 : (safePage - 1) * filters.pageSize + 1;
  const endIdx = Math.min(data.total, safePage * filters.pageSize);

  const totalVisibleCols =
    3 + // checkbox, merchant, amount
    (visibleColumns.receiptDate ? 1 : 0) +
    (visibleColumns.checkedOn ? 1 : 0) +
    (visibleColumns.decision ? 1 : 0) +
    (visibleColumns.risk ? 1 : 0) +
    (visibleColumns.flags ? 1 : 0) +
    1; // row menu

  return (
    <AppShell
      title="Receipts"
      subtitle="Filter, inspect, and resolve receipts across verification states."
    >
      <div className="space-y-5">
        <div role="status" className="sr-only">
          {sortStatusAnnouncement}
        </div>

        {/* 1. Slim Status Tab Row */}
        <div
          role="tablist"
          aria-label="Receipt status tabs"
          className="inline-flex flex-wrap rounded-[14px] bg-soft p-1 gap-1 border border-line/60"
        >
          {statusTabs.map((tab) => {
            const active = filters.status === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => updateFilters({ status: tab.id })}
                className={`inline-flex items-center gap-2 rounded-[10px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${active ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink'
                  }`}
              >
                <span>{tab.label}</span>
                {tab.count !== null && tab.count !== undefined && (
                  <span className="rounded-full bg-soft px-2 py-0.5 text-[11px] font-bold text-muted tabular-nums">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 2. Search + Filter Controls + Saved Views + Columns + Export */}
        <div ref={toolbarRef} className="rs-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
            <div className="relative flex-1">
              <Search
                className="h-4 w-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="worklist-search" className="sr-only">
                Search merchant, invoice number, or receipt ID
              </label>
              <input
                id="worklist-search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search merchant, invoice #, or receipt ID..."
                className="rs-input !pl-10"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-expanded={filtersExpanded}
                onClick={() => setFiltersExpanded((v) => !v)}
                className={`rs-btn-secondary !py-2 !px-3.5 text-[13px] ${activeFilterCount > 0
                    ? 'border-primary/50 text-primary dark:text-active-nav-text'
                    : ''
                  }`}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-primary text-white px-1.5 py-0.2 text-[11px] font-bold">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              {/* Saved Views */}
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={viewsMenuOpen}
                  onClick={() => {
                    setViewsMenuOpen((v) => !v);
                    setColumnsMenuOpen(false);
                  }}
                  className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
                >
                  <Bookmark className="h-4 w-4" aria-hidden="true" />
                  <span>Views</span>
                </button>

                {viewsMenuOpen && (
                  <div className="absolute right-0 mt-2 w-72 rounded-[16px] border border-line bg-card p-3.5 shadow-xl z-30 space-y-3">
                    <form onSubmit={handleSaveView} className="flex gap-2">
                      <label htmlFor="save-view-name" className="sr-only">
                        View name
                      </label>
                      <input
                        id="save-view-name"
                        type="text"
                        value={newViewName}
                        onChange={(e) => setNewViewName(e.target.value)}
                        placeholder="Save current view..."
                        className="rs-input !py-1.5 !px-2.5 text-[13px]"
                      />
                      <button
                        type="submit"
                        disabled={!newViewName.trim()}
                        className="rs-btn-primary !py-1.5 !px-2.5 text-[12px] shrink-0"
                        title="Save current filter view"
                      >
                        <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </form>

                    {savedViews.length === 0 ? (
                      <p className="text-[12px] text-muted">No saved views yet.</p>
                    ) : (
                      <ul className="space-y-1 max-h-48 overflow-y-auto">
                        {savedViews.map((v) => (
                          <li key={v.id} className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => handleLoadView(v)}
                              className="flex-1 text-left rounded-[8px] px-2.5 py-1.5 text-[13px] font-medium text-ink hover:bg-soft truncate"
                            >
                              {v.name}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteView(v.id)}
                              aria-label={`Delete view ${v.name}`}
                              className="p-1 text-muted hover:text-[var(--danger-text)] rounded"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Column Visibility */}
              <div className="relative hidden md:block">
                <button
                  type="button"
                  aria-expanded={columnsMenuOpen}
                  onClick={() => {
                    setColumnsMenuOpen((v) => !v);
                    setViewsMenuOpen(false);
                  }}
                  className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
                >
                  <Columns3 className="h-4 w-4" aria-hidden="true" />
                  <span>Columns</span>
                </button>

                {columnsMenuOpen && (
                  <div className="absolute right-0 mt-2 w-52 rounded-[16px] border border-line bg-card p-3 shadow-xl z-30 space-y-2">
                    <p className="text-[12px] font-bold text-muted uppercase tracking-wider px-1">
                      Visible columns
                    </p>
                    {COLUMN_LABELS.map((col) => (
                      <label
                        key={col.key}
                        className="flex items-center gap-2.5 px-1.5 py-1 rounded-[8px] hover:bg-soft cursor-pointer text-[13px] text-ink"
                      >
                        <input
                          type="checkbox"
                          checked={visibleColumns[col.key]}
                          onChange={() =>
                            setVisibleColumns((prev) => ({
                              ...prev,
                              [col.key]: !prev[col.key],
                            }))
                          }
                          className="accent-[var(--primary)]"
                        />
                        <span>{col.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={exporting || normalizedRows.length === 0}
                onClick={() => handleExportCsv(false)}
                className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
              </button>

              {(activeFilterCount > 0 || filters.status !== 'all') && (
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline px-2 py-1"
                >
                  Clear filters
                </button>
              )}
            </div>
          </div>

          {/* Expanded Advanced Filter Grid */}
          {filtersExpanded && (
            <div className="border-t border-line pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-[13px]">
              {/* Receipt Date Range */}
              <div className="space-y-1">
                <span className="block text-[12px] font-semibold text-muted">
                  Receipt date range
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="date"
                    aria-label="Receipt date from"
                    value={filters.receiptDateFrom}
                    onChange={(e) => updateFilters({ receiptDateFrom: e.target.value })}
                    className="rs-input !py-1.5 !px-2 text-[12px]"
                  />
                  <input
                    type="date"
                    aria-label="Receipt date to"
                    value={filters.receiptDateTo}
                    onChange={(e) => updateFilters({ receiptDateTo: e.target.value })}
                    className="rs-input !py-1.5 !px-2 text-[12px]"
                  />
                </div>
              </div>

              {/* Checked Date Range */}
              <div className="space-y-1">
                <span className="block text-[12px] font-semibold text-muted">
                  Checked date range
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="date"
                    aria-label="Checked date from"
                    value={filters.checkedFrom}
                    onChange={(e) => updateFilters({ checkedFrom: e.target.value })}
                    className="rs-input !py-1.5 !px-2 text-[12px]"
                  />
                  <input
                    type="date"
                    aria-label="Checked date to"
                    value={filters.checkedTo}
                    onChange={(e) => updateFilters({ checkedTo: e.target.value })}
                    className="rs-input !py-1.5 !px-2 text-[12px]"
                  />
                </div>
              </div>

              {/* Currency */}
              <div className="space-y-1">
                <label htmlFor="filter-currency" className="block text-[12px] font-semibold text-muted">
                  Currency
                </label>
                <select
                  id="filter-currency"
                  value={filters.currency}
                  onChange={(e) => updateFilters({ currency: e.target.value })}
                  className="rs-input !py-1.5 !px-2.5 text-[13px]"
                >
                  <option value="">All currencies</option>
                  {(facets?.currencies || ['INR', 'USD', 'EUR', 'GBP']).map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                  <option value="UNCONFIRMED">Unconfirmed only</option>
                </select>
              </div>

              {/* Amount Range */}
              <div className="space-y-1">
                <span className="block text-[12px] font-semibold text-muted">
                  Amount range
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    step="any"
                    aria-label="Minimum amount"
                    placeholder="Min"
                    value={filters.amountMin}
                    onChange={(e) => updateFilters({ amountMin: e.target.value })}
                    className="rs-input !py-1.5 !px-2.5 text-[13px]"
                  />
                  <input
                    type="number"
                    step="any"
                    aria-label="Maximum amount"
                    placeholder="Max"
                    value={filters.amountMax}
                    onChange={(e) => updateFilters({ amountMax: e.target.value })}
                    className="rs-input !py-1.5 !px-2.5 text-[13px]"
                  />
                </div>
              </div>

              {/* Decision Source */}
              <div className="space-y-1">
                <label htmlFor="filter-source" className="block text-[12px] font-semibold text-muted">
                  Decision source
                </label>
                <select
                  id="filter-source"
                  value={filters.decisionSource}
                  onChange={(e) => updateFilters({ decisionSource: e.target.value })}
                  className="rs-input !py-1.5 !px-2.5 text-[13px]"
                >
                  <option value="">All sources</option>
                  <option value="system">Auto (System)</option>
                  <option value="user">Person (Reviewed)</option>
                </select>
              </div>

              {/* Flag Reason */}
              <div className="space-y-1">
                <label htmlFor="filter-flag-reason" className="block text-[12px] font-semibold text-muted">
                  Flag reason
                </label>
                <select
                  id="filter-flag-reason"
                  value={filters.flagReason}
                  onChange={(e) => updateFilters({ flagReason: e.target.value })}
                  className="rs-input !py-1.5 !px-2.5 text-[13px]"
                >
                  <option value="">All flag reasons</option>
                  <option value="unresolved_duplicate">Unresolved duplicate</option>
                  <option value="unconfirmed_currency">Unconfirmed currency</option>
                  <option value="spot_check">Spot check</option>
                  {(facets?.flag_reasons || []).map((fr) => (
                    <option key={fr.reason_key} value={fr.reason_key}>
                      {fr.label} ({fr.count})
                    </option>
                  ))}
                </select>
              </div>

              {/* Reviewer */}
              <div className="space-y-1">
                <label htmlFor="filter-reviewer" className="block text-[12px] font-semibold text-muted">
                  Reviewer
                </label>
                <select
                  id="filter-reviewer"
                  value={filters.reviewer}
                  onChange={(e) => updateFilters({ reviewer: e.target.value })}
                  className="rs-input !py-1.5 !px-2.5 text-[13px]"
                >
                  <option value="">Any reviewer</option>
                  {(facets?.reviewers || []).map((rev) => (
                    <option key={rev} value={rev}>
                      {rev}
                    </option>
                  ))}
                </select>
              </div>

              {/* Mobile Sort Control */}
              <div className="space-y-1">
                <label htmlFor="filter-sort" className="block text-[12px] font-semibold text-muted">
                  Sort order
                </label>
                <select
                  id="filter-sort"
                  value={filters.sort}
                  onChange={(e) => updateFilters({ sort: e.target.value })}
                  className="rs-input !py-1.5 !px-2.5 text-[13px]"
                >
                  <option value="checked_at">Checked on (newest)</option>
                  <option value="checked_at_asc">Checked on (oldest)</option>
                  <option value="receipt_date_desc">Receipt date (newest)</option>
                  <option value="receipt_date_asc">Receipt date (oldest)</option>
                  <option value="amount_desc">Amount (highest)</option>
                  <option value="amount_asc">Amount (lowest)</option>
                  <option value="risk_desc">Risk score (highest)</option>
                  <option value="risk_asc">Risk score (lowest)</option>
                  <option value="flags_desc">Flags count (highest)</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Partial-failure bulk action report */}
        {bulkReport && (
          <div
            role="status"
            className={`rs-card p-4 border ${bulkReport.failed > 0
                ? 'border-[var(--dot-amber)] bg-[var(--warning-bg)]/40'
                : 'border-[var(--dot-green)] bg-[var(--success-bg)]/30'
              }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[14px] font-bold text-ink">
                  Bulk decision complete: {bulkReport.succeeded} succeeded, {bulkReport.failed}{' '}
                  failed
                </p>
                {bulkReport.failed > 0 && (
                  <ul className="mt-2 space-y-1 text-[12px] text-ink">
                    {bulkReport.results
                      .filter((r) => r.status === 'failed')
                      .map((r) => (
                        <li key={r.receipt_id}>
                          <span className="font-mono font-semibold">
                            {formatShortReceiptId(r.receipt_id)}
                          </span>
                          : {r.detail}
                        </li>
                      ))}
                  </ul>
                )}
              </div>
              <button
                type="button"
                onClick={() => setBulkReport(null)}
                aria-label="Dismiss bulk result"
                className="text-muted hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Contextual Bulk Action Bar */}
        {selectedIds.length > 0 && (
          <div className="rs-card px-5 py-3 flex items-center justify-between gap-3 flex-wrap border-primary/40 bg-soft/70 sticky top-3 z-20 shadow-md">
            <div className="flex items-center gap-3">
              <span className="text-[13px] font-bold text-ink">
                {selectedIds.length} receipt{selectedIds.length === 1 ? '' : 's'} selected
              </span>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="text-[12px] font-semibold text-muted hover:text-ink underline"
              >
                Clear selection
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {isDeletedTab ? (
                <>
                  <button
                    type="button"
                    disabled={Boolean(restoringId) || selectedIds.length === 0}
                    onClick={() => handleRestoreIds(selectedIds)}
                    className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--success-bg)] text-[var(--success-text)] px-3 py-1.5 text-[13px] font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    Restore
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(deletingId) || selectedIds.length === 0}
                    onClick={requestBulkDelete}
                    className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--danger-bg)] text-[var(--danger-text)] px-3 py-1.5 text-[13px] font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Delete forever
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setBulkModal({ open: true, action: 'approved' })}
                    className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--success-bg)] text-[var(--success-text)] px-3 py-1.5 text-[13px] font-semibold hover:opacity-90"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkModal({ open: true, action: 'rejected' })}
                    className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--danger-bg)] text-[var(--danger-text)] px-3 py-1.5 text-[13px] font-semibold hover:opacity-90"
                  >
                    <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(deletingId) || selectedIds.length === 0}
                    onClick={requestBulkDelete}
                    className="inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--danger-border)] bg-card text-[var(--danger-text)] px-3 py-1.5 text-[13px] font-semibold hover:bg-[var(--danger-bg)] disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Delete
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => handleExportCsv(true)}
                    className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Export selected
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {error && <ErrorBanner title={error.title} message={error.message} onRetry={fetchList} />}

        {/* 3. Data Table (Desktop) + Card List (Mobile) */}
        {loading ? (
          <div className="rs-card p-6 space-y-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-12 rounded-[10px] bg-soft animate-pulse" />
            ))}
          </div>
        ) : normalizedRows.length === 0 ? (
          <div className="rs-card p-10 text-center">
            <h2 className="text-[17px] font-bold text-ink">No receipts match these filters</h2>
            <p className="mt-1 text-[14px] text-muted">
              Try clearing or adjusting your search, date range, or status filter.
            </p>
            <button
              type="button"
              onClick={handleClearFilters}
              className="mt-5 rs-btn-secondary !py-2 !px-4 text-[13px]"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="rs-card overflow-hidden">
            {/* Mobile Cards (< md) */}
            <div className="md:hidden divide-y divide-line">
              {normalizedRows.map((row) => {
                const checked = selectedIds.includes(row.receipt_id);
                const riskBadge = getRiskLevelBadge(row.risk?.level, {
                  finalDecision: row.decisionInfo.finalDecision,
                });
                return (
                  <div
                    key={row.receipt_id}
                    className="p-4 space-y-2.5 hover:bg-soft/40 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`Select ${row.merchant || row.receipt_id}`}
                          onChange={() => toggleRowSelection(row.receipt_id)}
                          className="mt-1 h-4 w-4 accent-[var(--primary)]"
                        />
                        <div className="min-w-0">
                          {isDeletedTab ? (
                            <span className="text-left text-[15px] font-bold text-ink truncate block">
                              {row.merchant || 'Not found'}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setDrawerReceiptId(row.receipt_id)}
                              className="text-left text-[15px] font-bold text-ink hover:text-primary dark:hover:text-active-nav-text truncate block w-full"
                            >
                              {row.merchant || 'Not found'}
                            </button>
                          )}
                          <p className="text-[12px] text-muted font-mono truncate">
                            {row.invoice_number || formatShortReceiptId(row.receipt_id)}
                          </p>
                        </div>
                      </div>
                      <span className="text-[14px] font-bold text-ink tabular-nums shrink-0">
                        {formatMoney(row.total, row.currency, {
                          printedSymbol: row.currencySymbol,
                        }) || 'Not found'}
                      </span>
                    </div>

                    <ReceiptDates item={row.raw} variant="stacked" />

                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isDeletedTab ? (
                          <StatusPill
                            label={
                              row.daysLeft === 1
                                ? '1 day left'
                                : `${row.daysLeft ?? 0} days left`
                            }
                            tone="amber"
                          />
                        ) : (
                          <>
                            <DecisionStatusBadges
                              decisionInfo={row.decisionInfo}
                              currentUser={user}
                              compact
                            />
                            <StatusPill label={`Risk ${row.riskScore}`} tone={riskBadge.tone} />
                            <StatusPill
                              label={`${row.flags.count} flag${row.flags.count === 1 ? '' : 's'}`}
                              tone={row.flags.count > 0 ? 'amber' : 'neutral'}
                            />
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        {isDeletedTab ? (
                          <>
                            <button
                              type="button"
                              disabled={restoringId === row.receipt_id}
                              onClick={() => handleRestoreIds([row.receipt_id])}
                              className="text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              Restore
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === row.receipt_id}
                              onClick={() => requestDeleteReceipt(row)}
                              className="text-[12px] font-semibold text-[var(--danger-text)] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Delete forever
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => requestDeleteReceipt(row)}
                              className="text-[12px] font-semibold text-[var(--danger-text)] hover:underline inline-flex items-center gap-1"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Delete
                            </button>
                            <Link
                              to={`/receipts/${row.receipt_id}`}
                              className="text-[12px] font-semibold text-primary dark:text-active-nav-text hover:underline"
                            >
                              Details
                            </Link>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Work Table (>= md) with Sticky Header */}
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="receipts-table-caption"
              className="hidden md:block overflow-auto max-h-[68vh]"
            >
              <table className="w-full min-w-[820px] border-separate border-spacing-0 text-left">
                <caption id="receipts-table-caption" className="sr-only">
                  Receipts verification worklist
                </caption>
                <thead className="sticky top-0 z-10 bg-card shadow-[0_1px_0_0_var(--border)]">
                  <tr className="text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                    <th scope="col" className="w-10 px-4 py-3.5">
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        aria-label="Select all receipts on this page"
                        onChange={toggleSelectAll}
                        className="h-4 w-4 accent-[var(--primary)]"
                      />
                    </th>
                    <SortTh
                      colKey="merchant"
                      label="Merchant"
                      currentSort={filters.sort}
                      onSort={handleSortColumn}
                    />
                    <SortTh
                      colKey="amount"
                      label="Amount"
                      currentSort={filters.sort}
                      onSort={handleSortColumn}
                    />
                    {visibleColumns.receiptDate && (
                      <SortTh
                        colKey="receipt_date"
                        label="Receipt date"
                        currentSort={filters.sort}
                        onSort={handleSortColumn}
                      />
                    )}
                    {visibleColumns.checkedOn && (
                      <SortTh
                        colKey="checked_at"
                        label="Checked on"
                        currentSort={filters.sort}
                        onSort={handleSortColumn}
                      />
                    )}
                    {visibleColumns.decision && (
                      <th scope="col" className="px-4 py-3.5">
                        Decision
                      </th>
                    )}
                    {visibleColumns.risk && (
                      <SortTh
                        colKey="risk"
                        label="Risk"
                        currentSort={filters.sort}
                        onSort={handleSortColumn}
                      />
                    )}
                    {visibleColumns.flags && (
                      <SortTh
                        colKey="flags"
                        label="Flags"
                        currentSort={filters.sort}
                        onSort={handleSortColumn}
                      />
                    )}
                    <th scope="col" className="w-12 px-3 py-3.5 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {normalizedRows.map((row) => {
                    const checked = selectedIds.includes(row.receipt_id);
                    const riskBadge = getRiskLevelBadge(row.risk?.level, {
                      finalDecision: row.decisionInfo.finalDecision,
                    });
                    const menuOpen = openMenu?.row?.receipt_id === row.receipt_id;

                    return (
                      <tr
                        key={row.receipt_id}
                        onClick={() => {
                          if (!isDeletedTab) setDrawerReceiptId(row.receipt_id);
                        }}
                        className={`${isDeletedTab ? '' : 'cursor-pointer '}transition-colors ${checked ? 'bg-soft/70' : 'hover:bg-soft/50'
                          }`}
                      >
                        <td
                          className="px-4 py-3.5 align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-label={`Select ${row.merchant || row.receipt_id}`}
                            onChange={() => toggleRowSelection(row.receipt_id)}
                            className="h-4 w-4 accent-[var(--primary)]"
                          />
                        </td>

                        <td className="px-4 py-3.5 align-middle">
                          <div className="font-semibold text-ink">
                            {row.merchant || 'Not found'}
                          </div>
                          <div className="text-[11px] text-muted font-mono">
                            {row.invoice_number || formatShortReceiptId(row.receipt_id)}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 whitespace-nowrap align-middle font-semibold text-ink tabular-nums">
                          <div className="inline-flex items-center gap-1.5">
                            <span>
                              {formatMoney(row.total, row.currency, {
                                printedSymbol: row.currencySymbol,
                              }) || 'Not found'}
                            </span>
                            {row.currencyNeedsReview && (
                              <span
                                title="Currency needs confirmation"
                                className="rounded-full bg-[var(--warning-bg)] text-[var(--warning-text)] px-1.5 py-0.5 text-[10px] font-bold"
                              >
                                ?
                              </span>
                            )}
                          </div>
                        </td>

                        {visibleColumns.receiptDate && (
                          <td className="px-4 py-3.5 whitespace-nowrap align-middle">
                            <ReceiptDateCell item={row.raw} />
                          </td>
                        )}

                        {visibleColumns.checkedOn && (
                          <td className="px-4 py-3.5 whitespace-nowrap align-middle">
                            <CheckedOnCell item={row.raw} />
                          </td>
                        )}

                        {visibleColumns.decision && (
                          <td className="px-4 py-3.5 align-middle">
                            {isDeletedTab ? (
                              <StatusPill
                                label={
                                  row.daysLeft === 1
                                    ? '1 day left'
                                    : `${row.daysLeft ?? 0} days left`
                                }
                                tone="amber"
                              />
                            ) : (
                              <div className="inline-flex flex-col items-start gap-1">
                                <div className="inline-flex items-center gap-1.5 flex-wrap">
                                  <DecisionStatusBadges
                                    decisionInfo={row.decisionInfo}
                                    currentUser={user}
                                    compact
                                  />
                                  {row.dupInfo?.isUnresolved && (
                                    <StatusPill
                                      label="Possible duplicate"
                                      tone="amber"
                                      showIcon
                                    />
                                  )}
                                </div>
                                <ReviewedByLine item={row.raw} currentUser={user} />
                              </div>
                            )}
                          </td>
                        )}

                        {visibleColumns.risk && (
                          <td className="px-4 py-3.5 whitespace-nowrap align-middle">
                            <StatusPill label={`${row.riskScore}`} tone={riskBadge.tone} />
                          </td>
                        )}

                        {visibleColumns.flags && (
                          <td className="px-4 py-3.5 whitespace-nowrap align-middle">
                            <span
                              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-bold tabular-nums ${row.flags.count > 0
                                  ? 'bg-[var(--warning-bg)] text-[var(--warning-text)]'
                                  : 'bg-soft text-muted'
                                }`}
                            >
                              {row.flags.count}
                            </span>
                          </td>
                        )}

                        <td
                          className="px-3 py-3.5 text-right align-middle whitespace-nowrap"
                          data-row-menu
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isDeletedTab ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={restoringId === row.receipt_id}
                                onClick={() => handleRestoreIds([row.receipt_id])}
                                className="inline-flex items-center gap-1 rounded-[8px] border border-line bg-card px-2.5 py-1 text-[12px] font-semibold text-ink hover:bg-soft disabled:opacity-50"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                Restore
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === row.receipt_id}
                                onClick={() => requestDeleteReceipt(row)}
                                className="inline-flex items-center gap-1 rounded-[8px] bg-[var(--danger-bg)] px-2.5 py-1 text-[12px] font-semibold text-[var(--danger-text)] hover:opacity-90 disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete forever
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              aria-label={`Actions for ${row.merchant || row.receipt_id}`}
                              aria-expanded={menuOpen}
                              onClick={(e) => {
                                if (menuOpen) {
                                  setOpenMenu(null);
                                  return;
                                }
                                const rect = e.currentTarget.getBoundingClientRect();
                                const menuWidth = 216;
                                const estHeight = 230;
                                const left = Math.max(
                                  12,
                                  Math.min(window.innerWidth - menuWidth - 12, rect.right - menuWidth)
                                );
                                const spaceBelow = window.innerHeight - rect.bottom;
                                const flipUp = spaceBelow < estHeight && rect.top >= estHeight;
                                setOpenMenu({
                                  row,
                                  left,
                                  top: flipUp ? undefined : rect.bottom + 6,
                                  bottom: flipUp ? window.innerHeight - rect.top + 6 : undefined,
                                });
                              }}
                              className="h-8 w-8 rounded-[8px] text-muted hover:text-ink hover:bg-soft inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              <MoreVertical className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {normalizedRows.length === 0 && (
                    <tr>
                      <td colSpan={totalVisibleCols} className="p-8 text-center text-muted">
                        No receipts match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="border-t border-line px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 text-[13px] text-muted">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Showing {startIdx}–{endIdx} of {data.total}
                </span>
                <label htmlFor="page-size-select" className="sr-only">
                  Rows per page
                </label>
                <select
                  id="page-size-select"
                  value={filters.pageSize}
                  onChange={(e) =>
                    updateFilters({ pageSize: Number(e.target.value) }, { resetPage: true })
                  }
                  className="rs-input !w-auto !py-1 !px-2 text-[12px]"
                >
                  <option value={15}>15 / page</option>
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                </select>
              </div>

              <div className="inline-flex items-center gap-2">
                <span className="text-[12px] tabular-nums mr-1">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => updateFilters({ page: Math.max(1, safePage - 1) }, { resetPage: false })}
                  aria-label="Previous page"
                  className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  Previous
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() =>
                    updateFilters({ page: Math.min(totalPages, safePage + 1) }, { resetPage: false })
                  }
                  aria-label="Next page"
                  className="rs-btn-secondary !py-1.5 !px-3 text-[13px]"
                >
                  Next
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Quick Preview Slide-over Drawer (Native Modal Dialog) */}
      <ReceiptQuickDrawer
        receiptId={drawerReceiptId}
        initialSummary={drawerSummary}
        onClose={() => setDrawerReceiptId(null)}
        onReceiptUpdated={() => {
          fetchList();
        }}
      />

      {/* Unclipped Row Action Menu */}
      {openMenu?.row && (
        <div
          data-row-menu
          role="menu"
          style={{
            position: 'fixed',
            left: `${openMenu.left}px`,
            ...(openMenu.top !== undefined ? { top: `${openMenu.top}px` } : {}),
            ...(openMenu.bottom !== undefined ? { bottom: `${openMenu.bottom}px` } : {}),
          }}
          className="w-52 rounded-[14px] border border-line bg-card p-1.5 shadow-xl z-50 text-left text-[13px]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = openMenu.row.receipt_id;
              setOpenMenu(null);
              setDrawerReceiptId(targetId);
            }}
            className="w-full flex items-center gap-2 rounded-[10px] px-3 py-2 text-ink hover:bg-soft"
          >
            <Eye className="h-4 w-4 text-muted" aria-hidden="true" />
            Quick preview
          </button>
          <Link
            to={`/receipts/${openMenu.row.receipt_id}`}
            role="menuitem"
            onClick={() => setOpenMenu(null)}
            className="w-full flex items-center gap-2 rounded-[10px] px-3 py-2 text-ink hover:bg-soft"
          >
            <ExternalLink className="h-4 w-4 text-muted" aria-hidden="true" />
            View details
          </Link>
          {openMenu.row.originalDuplicateId && (
            <Link
              to={`/receipts/${openMenu.row.originalDuplicateId}`}
              role="menuitem"
              onClick={() => setOpenMenu(null)}
              className="w-full flex items-center gap-2 rounded-[10px] px-3 py-2 text-ink hover:bg-soft"
            >
              <ExternalLink
                className="h-4 w-4 text-primary dark:text-active-nav-text"
                aria-hidden="true"
              />
              Open original
            </Link>
          )}
          {openMenu.row.decisionInfo?.decisionSource === 'user' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => handleRestoreAutoDecision(openMenu.row)}
              className="w-full flex items-center gap-2 rounded-[10px] px-3 py-2 text-ink hover:bg-soft"
            >
              <RotateCcw className="h-4 w-4 text-muted" aria-hidden="true" />
              Restore auto decision
            </button>
          )}
          <div className="my-1 border-t border-line" />
          <button
            type="button"
            role="menuitem"
            disabled={deletingId === openMenu.row.receipt_id}
            onClick={() => requestDeleteReceipt(openMenu.row)}
            className="w-full flex items-center gap-2 rounded-[10px] px-3 py-2 text-[var(--danger-text)] hover:bg-[var(--danger-bg)]/60 disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {deletingId === openMenu.row.receipt_id ? 'Deleting...' : 'Delete receipt'}
          </button>
        </div>
      )}

      {/* Bulk Confirmation Dialog */}
      <BulkDecisionModal
        open={bulkModal.open}
        action={bulkModal.action}
        selectedCount={selectedIds.length}
        unresolvedDupCount={selectedUnresolvedDupCount}
        submitting={bulkSubmitting}
        onCancel={() => setBulkModal((prev) => ({ ...prev, open: false }))}
        onConfirm={handleBulkConfirm}
      />

      {/* Delete Confirmation Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(deleteTarget)}
        receiptLabel={deleteTarget?.label || ''}
        count={deleteTarget?.ids?.length || 1}
        mode={deleteTarget?.mode || 'soft'}
        submitting={Boolean(deletingId)}
        onCancel={() => {
          if (!deletingId) setDeleteTarget(null);
        }}
        onConfirm={handleConfirmDeleteReceipt}
      />
    </AppShell>
  );
}

function SortTh({ colKey, label, currentSort, onSort }) {
  const ariaSort = getColumnAriaSort(colKey, currentSort);
  const Icon =
    ariaSort === 'ascending' ? ArrowUp : ariaSort === 'descending' ? ArrowDown : ArrowUpDown;
  return (
    <th scope="col" aria-sort={ariaSort} className="p-0">
      <button
        type="button"
        aria-description="Sortable"
        onClick={() => onSort(colKey, label)}
        className="w-full h-full min-h-[40px] px-4 py-3.5 inline-flex items-center gap-1.5 text-left uppercase tracking-[0.04em] font-semibold hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <span>{label}</span>
        <Icon
          className={`h-3.5 w-3.5 shrink-0 ${ariaSort ? 'text-primary dark:text-active-nav-text' : 'opacity-50'
            }`}
          aria-hidden="true"
        />
      </button>
    </th>
  );
}
