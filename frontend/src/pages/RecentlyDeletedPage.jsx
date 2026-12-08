import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import AppShell from '../components/AppShell';
import ConfirmDeleteDialog from '../components/ConfirmDeleteDialog';
import ErrorBanner from '../components/ErrorBanner';
import StatusPill from '../components/StatusPill';
import { useToast } from '../context/ToastContext';
import {
  bulkPermanentDeleteReceipts,
  bulkRestoreReceipts,
  getReceiptsPage,
  permanentDeleteReceipt,
  restoreReceipt,
} from '../services/api';
import { formatShortReceiptId } from '../utils/duplicateHelpers';
import { formatReviewedDateShort } from '../utils/formatDate';
import { formatMoney, getFieldInfo } from '../utils/formatters';

export default function RecentlyDeletedPage() {
  const { showToast } = useToast();
  const [data, setData] = useState({ items: [], total: 0, page: 1, page_size: 25 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [partialError, setPartialError] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [restoringId, setRestoringId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null); // { ids: string[], label: string }

  const loadDeleted = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getReceiptsPage({
        status: 'deleted',
        page,
        pageSize: 25,
      });
      setData(res);
      const validSet = new Set((res.items || []).map((it) => it.receipt_id));
      setSelectedIds((prev) => prev.filter((id) => validSet.has(id)));
    } catch (err) {
      console.error('Failed to load deleted receipts:', err);
      setError(
        err?.message || 'We could not load deleted receipts right now. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    loadDeleted();
  }, [loadDeleted]);

  const rows = data.items || [];
  const allOnPageSelected = rows.length > 0 && rows.every((r) => selectedIds.includes(r.receipt_id));

  function toggleSelectAll() {
    if (allOnPageSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(rows.slice(0, 100).map((r) => r.receipt_id));
    }
  }

  function toggleRowSelection(receiptId) {
    setSelectedIds((prev) =>
      prev.includes(receiptId) ? prev.filter((id) => id !== receiptId) : [...prev, receiptId]
    );
  }

  async function handleRestore(receiptId) {
    if (!receiptId || restoringId || deletingId) return;
    setRestoringId(receiptId);
    setPartialError('');
    try {
      await restoreReceipt(receiptId);
      setSelectedIds((prev) => prev.filter((id) => id !== receiptId));
      showToast('Restored');
      await loadDeleted();
    } catch (err) {
      showToast(err?.message || 'Could not restore receipt.', 'error');
    } finally {
      setRestoringId(null);
    }
  }

  async function handleBulkRestore() {
    if (selectedIds.length === 0 || restoringId || deletingId) return;
    const idsToRestore = selectedIds.slice(0, 100);
    setRestoringId('__bulk__');
    setPartialError('');
    try {
      const res = await bulkRestoreReceipts(idsToRestore);
      const failedItems = (res?.results || []).filter((r) => r.status === 'failed');
      const failedSet = new Set(failedItems.map((r) => r.receipt_id));
      setSelectedIds(failedItems.map((r) => r.receipt_id));

      if (failedItems.length === 0) {
        showToast(
          res.succeeded === 1 ? 'Restored' : `Restored ${res.succeeded} receipts`
        );
      } else {
        const msg = failedItems
          .map((f) => `${formatShortReceiptId(f.receipt_id)}: ${f.detail || 'Failed'}`)
          .join(' · ');
        setPartialError(`Restored ${res.succeeded} of ${res.total}. Failed: ${msg}`);
        showToast(`Restored ${res.succeeded} of ${res.total}; ${failedItems.length} failed.`, 'error');
      }
      if ((res?.succeeded || 0) > 0 || failedSet.size < idsToRestore.length) {
        await loadDeleted();
      }
    } catch (err) {
      showToast(err?.message || 'Could not restore selected receipts.', 'error');
    } finally {
      setRestoringId(null);
    }
  }

  async function handleConfirmDeleteForever() {
    const ids = deleteTarget?.ids || [];
    if (ids.length === 0 || deletingId) return;
    setDeletingId(ids.length === 1 ? ids[0] : '__bulk__');
    setPartialError('');
    try {
      if (ids.length === 1) {
        await permanentDeleteReceipt(ids[0]);
        setDeleteTarget(null);
        setSelectedIds((prev) => prev.filter((id) => id !== ids[0]));
        showToast('Deleted forever');
        await loadDeleted();
      } else {
        const res = await bulkPermanentDeleteReceipts(ids.slice(0, 100));
        setDeleteTarget(null);
        const failedItems = (res?.results || []).filter((r) => r.status === 'failed');
        setSelectedIds(failedItems.map((r) => r.receipt_id));

        if (failedItems.length === 0) {
          showToast(`Deleted ${res.succeeded} receipts forever`);
        } else {
          const msg = failedItems
            .map((f) => `${formatShortReceiptId(f.receipt_id)}: ${f.detail || 'Failed'}`)
            .join(' · ');
          setPartialError(`Deleted ${res.succeeded} of ${res.total}. Failed: ${msg}`);
          showToast(
            `Deleted ${res.succeeded} of ${res.total}; ${failedItems.length} failed.`,
            'error'
          );
        }
        await loadDeleted();
      }
    } catch (err) {
      showToast(err?.message || 'Could not permanently delete receipt.', 'error');
    } finally {
      setDeletingId(null);
    }
  }

  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.page_size || 25)));

  return (
    <AppShell
      title="Recently deleted"
      subtitle="Deleted receipts are removed for good after 30 days."
    >
      <div className="space-y-5">
        {error && (
          <ErrorBanner
            title="Could not load Recently deleted"
            message={error}
            onRetry={loadDeleted}
          />
        )}

        {partialError && (
          <div
            role="alert"
            className="rounded-[14px] border border-[var(--dot-red)]/35 bg-[var(--danger-bg)] px-4 py-3 text-[13px] font-medium text-[var(--danger-text)] flex items-center justify-between gap-3"
          >
            <span>{partialError}</span>
            <button
              type="button"
              onClick={() => setPartialError('')}
              className="text-[12px] font-bold underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {selectedIds.length > 0 && (
          <div className="rs-card px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 border-primary/40">
            <div className="flex items-center gap-3">
              <span className="text-[13px] font-bold text-ink tabular-nums">
                {selectedIds.length} selected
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
              <button
                type="button"
                disabled={Boolean(restoringId) || Boolean(deletingId)}
                onClick={handleBulkRestore}
                className="inline-flex items-center gap-1.5 rounded-[10px] border border-line bg-card px-3 py-1.5 text-[13px] font-semibold text-ink hover:bg-soft disabled:opacity-50"
              >
                {restoringId === '__bulk__' ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                )}
                Restore
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId) || Boolean(restoringId)}
                onClick={() =>
                  setDeleteTarget({
                    ids: selectedIds.slice(0, 100),
                    label: '',
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--danger-bg)] px-3 py-1.5 text-[13px] font-semibold text-[var(--danger-text)] hover:opacity-90 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Delete forever
              </button>
            </div>
          </div>
        )}

        <section className="rs-card overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3" aria-label="Loading deleted receipts">
              {[1, 2, 3].map((row) => (
                <div key={row} className="h-12 rounded-[12px] bg-soft animate-pulse" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <div className="mx-auto h-11 w-11 rounded-[14px] bg-soft flex items-center justify-center text-muted">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-[18px] font-bold text-ink">Nothing deleted</h2>
              <p className="text-[14px] text-muted">
                Deleted receipts are removed for good after 30 days.
              </p>
              <div className="pt-3">
                <Link to="/receipts" className="rs-btn-secondary">
                  Back to receipts
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-semibold uppercase tracking-[0.04em] text-muted">
                      <th scope="col" className="w-10 px-4 py-3.5">
                        <input
                          type="checkbox"
                          checked={allOnPageSelected}
                          onChange={toggleSelectAll}
                          aria-label="Select all deleted receipts on page"
                          className="h-4 w-4 accent-[var(--primary)]"
                        />
                      </th>
                      <th className="px-4 sm:px-6 py-3.5">Merchant</th>
                      <th className="px-4 sm:px-6 py-3.5">Amount</th>
                      <th className="px-4 sm:px-6 py-3.5 hidden sm:table-cell">Deleted on</th>
                      <th className="px-4 sm:px-6 py-3.5">Days left</th>
                      <th className="px-4 sm:px-6 py-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[14px]">
                    {rows.map((row) => {
                      const rec = row.receipt || {};
                      const merchant = row.merchant ?? getFieldInfo(rec.merchant).value ?? '';
                      const total = row.total ?? getFieldInfo(rec.total).value ?? null;
                      const currency = row.currency ?? getFieldInfo(rec.currency).value ?? null;
                      const currencySymbol = row.currency_symbol ?? rec.currency_symbol ?? null;
                      const daysLeft = row.days_left ?? 0;
                      const deletedOn = row.deleted_at
                        ? formatReviewedDateShort(row.deleted_at)
                        : '—';
                      const checked = selectedIds.includes(row.receipt_id);

                      return (
                        <tr
                          key={row.receipt_id}
                          className={`transition-colors ${checked ? 'bg-soft/70' : 'hover:bg-soft/40'}`}
                        >
                          <td className="px-4 py-4">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRowSelection(row.receipt_id)}
                              aria-label={`Select ${merchant || formatShortReceiptId(row.receipt_id)}`}
                              className="h-4 w-4 accent-[var(--primary)]"
                            />
                          </td>
                          <td className="px-4 sm:px-6 py-4">
                            <Link
                              to={`/receipts/${row.receipt_id}`}
                              className="font-semibold text-ink hover:text-primary dark:hover:text-active-nav-text block"
                            >
                              {merchant || 'Not found'}
                            </Link>
                            <span className="text-[12px] font-mono text-muted">
                              {formatShortReceiptId(row.receipt_id)}
                            </span>
                            <div className="mt-1 text-[12px] text-muted sm:hidden">
                              Deleted on {deletedOn}
                            </div>
                          </td>
                          <td className="px-4 sm:px-6 py-4 font-medium text-ink whitespace-nowrap">
                            {formatMoney(total, currency, {
                              includeCode: Boolean(currency),
                              printedSymbol: currencySymbol,
                            }) || 'Not found'}
                          </td>
                          <td className="px-4 sm:px-6 py-4 text-muted whitespace-nowrap hidden sm:table-cell">
                            {deletedOn}
                          </td>
                          <td className="px-4 sm:px-6 py-4 whitespace-nowrap">
                            <StatusPill
                              label={daysLeft === 1 ? '1 day left' : `${daysLeft} days left`}
                              tone="amber"
                            />
                          </td>
                          <td className="px-4 sm:px-6 py-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={Boolean(restoringId) || Boolean(deletingId)}
                                onClick={() => handleRestore(row.receipt_id)}
                                className="inline-flex items-center gap-1.5 rounded-[10px] border border-line bg-card px-3 py-1.5 text-[12px] font-semibold text-ink hover:bg-soft disabled:opacity-50"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                Restore
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(deletingId) || Boolean(restoringId)}
                                onClick={() =>
                                  setDeleteTarget({
                                    ids: [row.receipt_id],
                                    label: merchant || formatShortReceiptId(row.receipt_id),
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-[10px] bg-[var(--danger-bg)] px-3 py-1.5 text-[12px] font-semibold text-[var(--danger-text)] hover:opacity-90 disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete forever
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <div className="px-6 py-4 border-t border-line flex items-center justify-between text-[13px] text-muted">
                  <span>
                    Page {page} of {totalPages}
                  </span>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="rs-btn-secondary !py-1.5 !px-3 text-[12px] disabled:opacity-50"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="rs-btn-secondary !py-1.5 !px-3 text-[12px] disabled:opacity-50"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmDeleteDialog
        open={Boolean(deleteTarget)}
        receiptLabel={deleteTarget?.label || ''}
        count={deleteTarget?.ids?.length || 1}
        mode="permanent"
        submitting={Boolean(deletingId)}
        onCancel={() => {
          if (!deletingId) setDeleteTarget(null);
        }}
        onConfirm={handleConfirmDeleteForever}
      />
    </AppShell>
  );
}
