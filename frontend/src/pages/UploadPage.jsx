import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Camera, CheckCircle2, FileText, Loader2, Receipt, Trash2, Upload, X } from 'lucide-react';
import AppShell from '../components/AppShell';
import DecisionStatusBadges from '../components/DecisionStatusBadges';
import { ReceiptDates, ReviewedByLine } from '../components/ReceiptDates';
import ErrorBanner from '../components/ErrorBanner';
import { analyzeReceipt, getReceipts, MAX_FILE_MB, validateReceiptFile } from '../services/api';
import { extractReceiptDecision } from '../utils/statusMappings';
import { formatMoney, getFieldInfo } from '../utils/formatters';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const PROCESSING_STAGES = [
  { key: 'uploading', label: 'Uploading receipt' },
  { key: 'preprocessing', label: 'Preprocessing image' },
  { key: 'extracting', label: 'Extracting receipt details' },
  { key: 'verifying', label: 'Checking duplicates and arithmetic' },
  { key: 'tampering', label: 'Analyzing image integrity' },
  { key: 'finalizing', label: 'Finalizing verification' },
];

function createInitialStageStates() {
  const initial = {};
  for (const st of PROCESSING_STAGES) {
    initial[st.key] = { status: 'pending', meta: {} };
  }
  return initial;
}

function getFriendlyUploadError(err) {
  const refSuffix = err?.requestId ? ` (Ref: ${err.requestId})` : '';
  switch (err?.code) {
    case 'UNSUPPORTED_TYPE':
    case 'FILE_TOO_LARGE':
    case 'EMPTY_OR_CORRUPTED':
    case 'NO_FILE':
      return {
        title: 'File could not be accepted',
        message: err.message,
      };
    case 'TIMEOUT':
      return {
        title: 'Verification timed out',
        message: err.message || 'The verification request took too long. Please try again.',
      };
    case 'ABORTED':
      return {
        title: 'Upload cancelled',
        message: 'Receipt verification was cancelled.',
      };
    case 'RATE_LIMITED':
      return {
        title: 'Too many uploads',
        message: 'Please wait a moment before submitting another receipt.',
      };
    case 'SERVICE_UNAVAILABLE':
      return {
        title: 'Verification temporarily unavailable',
        message: `${err?.message || 'We could not reach the verification service right now. Please try again.'}${refSuffix}`,
      };
    default:
      return {
        title: 'Receipt check could not finish',
        message: `${err?.message || 'Something interrupted the verification. Please try again.'}${refSuffix}`,
      };
  }
}

export default function UploadPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);
  const submittingRef = useRef(false);
  const abortControllerRef = useRef(null);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [processingStatus, setProcessingStatus] = useState(null);
  const [stageStates, setStageStates] = useState(() => createInitialStageStates());
  const [error, setError] = useState(null);

  const [recentReceipts, setRecentReceipts] = useState([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [recentError, setRecentError] = useState(false);

  const loadRecent = useCallback(async () => {
    setLoadingRecent(true);
    setRecentError(false);
    try {
      const items = await getReceipts();
      setRecentReceipts(items.slice(0, 4));
    } catch (err) {
      console.error('Failed to load recent receipts:', err);
      setRecentReceipts([]);
      setRecentError(true);
    } finally {
      setLoadingRecent(false);
    }
  }, []);

  useEffect(() => {
    loadRecent();
  }, [loadRecent]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  async function handleFileSelect(file) {
    if (!file || submittingRef.current) return;
    setError(null);

    try {
      await validateReceiptFile(file);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const isImage = file.type.startsWith('image/');
      setPreviewUrl(isImage ? URL.createObjectURL(file) : '');
      setSelectedFile(file);
    } catch (err) {
      console.error('File validation failed:', err);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
      setSelectedFile(null);
      const friendly = getFriendlyUploadError(err);
      setError(friendly);
      showToast(friendly.message, 'error');
    }
  }

  function clearSelectedFile() {
    if (submittingRef.current) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setSelectedFile(null);
    setError(null);
    setProcessingStatus(null);
    setStageStates(createInitialStageStates());
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
  }

  function handleCancelUpload() {
    abortControllerRef.current?.abort();
  }

  async function handleUploadSubmit() {
    if (!selectedFile || isAnalyzing || submittingRef.current) return;
    submittingRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setError(null);
    setProcessingStatus('UPLOADED');
    setStageStates(createInitialStageStates());

    try {
      const result = await analyzeReceipt(selectedFile, {
        signal: controller.signal,
        timeoutMs: 120000,
        onStatusChange: (nextStatus) => setProcessingStatus(nextStatus),
        onStage: ({ stage, status, meta }) => {
          setStageStates((prev) => ({
            ...prev,
            [stage]: { status, meta: meta || {} },
          }));
        },
      });
      showToast('Receipt checked successfully.');
      navigate(`/receipts/${result.receipt_id}`);
    } catch (err) {
      console.error('Receipt upload failed:', err);
      setProcessingStatus('FAILED');
      const friendly = getFriendlyUploadError(err);
      setError(friendly);
      showToast(friendly.message, 'error');
    } finally {
      submittingRef.current = false;
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
    e.target.value = '';
  }

  function handleDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleFileSelect(file);
    }
  }

  function handleDropZoneKeyDown(e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  }

  const isAnalyzing = processingStatus === 'UPLOADED' || processingStatus === 'PROCESSING';

  return (
    <AppShell
      title="Upload a receipt"
      subtitle="We'll check totals, duplicates and image integrity in seconds."
    >
      <div className="max-w-[820px] space-y-7">
        {/* Drop zone / Preview / Progress / Error */}
        {error ? (
          <ErrorBanner
            title={error.title}
            message={error.message}
            onRetry={selectedFile ? handleUploadSubmit : clearSelectedFile}
          />
        ) : isAnalyzing ? (
          <div
            className="rs-card px-6 py-10 sm:px-8"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center text-center">
              <div className="h-12 w-12 rounded-full bg-active-nav-bg text-active-nav-text flex items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              </div>
              <p className="mt-4 text-[17px] font-bold text-ink">
                Checking your receipt…
              </p>
              <p className="mt-1 text-[13px] text-muted">
                {selectedFile?.name ? `${selectedFile.name} · ` : ''}Live verification stages below
              </p>
            </div>

            <ol className="mt-6 max-w-md mx-auto space-y-2.5 text-left">
              {PROCESSING_STAGES.map((stage, idx) => {
                const state = stageStates[stage.key] || { status: 'pending', meta: {} };
                const isDone = state.status === 'done';
                const isActive = state.status === 'active';
                const durSec =
                  typeof state.meta?.duration_ms === 'number'
                    ? `${(state.meta.duration_ms / 1000).toFixed(1)}s`
                    : null;

                return (
                  <li
                    key={stage.key}
                    className={`flex items-center justify-between gap-3 rounded-[12px] border px-3.5 py-2.5 text-[13px] transition-colors ${
                      isDone
                        ? 'border-[var(--dot-green)]/40 bg-[var(--success-bg)]/25 text-ink'
                        : isActive
                        ? 'border-primary/50 bg-active-nav-bg/40 text-ink font-semibold'
                        : 'border-line bg-bg/50 text-muted'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isDone ? (
                        <CheckCircle2
                          className="h-4 w-4 text-[var(--dot-green)] shrink-0"
                          aria-hidden="true"
                        />
                      ) : isActive ? (
                        <Loader2
                          className="h-4 w-4 animate-spin text-primary dark:text-active-nav-text shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <span
                          className="h-4 w-4 rounded-full border border-line text-[10px] font-bold flex items-center justify-center shrink-0"
                          aria-hidden="true"
                        >
                          {idx + 1}
                        </span>
                      )}
                      <span className="truncate">{stage.label}</span>
                    </div>
                    <span className="text-[11px] font-mono shrink-0">
                      {isDone && durSec
                        ? durSec
                        : isDone
                        ? 'Done'
                        : isActive
                        ? 'Running'
                        : 'Waiting'}
                    </span>
                  </li>
                );
              })}
            </ol>

            <div className="mt-6 flex justify-center">
              <button
                type="button"
                onClick={handleCancelUpload}
                className="rs-btn-secondary !py-1.5 !px-3.5 text-[13px]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                Cancel
              </button>
            </div>
          </div>
        ) : selectedFile ? (
          <div className="rs-card p-6 sm:p-7">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-5 border-b border-line">
              <div className="min-w-0">
                <p className="text-[16px] font-bold text-ink truncate">
                  {selectedFile.name}
                </p>
                <p className="mt-0.5 text-[13px] text-muted">
                  {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                </p>
              </div>
              <button
                type="button"
                onClick={clearSelectedFile}
                className="rs-btn-secondary !py-2 !px-3.5 text-[13px]"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove file
              </button>
            </div>

            <div className="mt-5 rounded-[14px] border border-line bg-soft p-4 flex items-center justify-center">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="Selected receipt preview"
                  className="max-h-[360px] w-auto rounded-[10px] object-contain"
                />
              ) : (
                <div className="py-10 flex flex-col items-center text-center">
                  <FileText className="h-10 w-10 text-primary" aria-hidden="true" />
                  <p className="mt-2 text-[14px] font-medium text-ink">
                    PDF ready to verify
                  </p>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={handleUploadSubmit}
                className="rs-btn-primary w-full sm:w-auto"
              >
                Check receipt
              </button>
            </div>
          </div>
        ) : (
          <div
            role="button"
            tabIndex={0}
            aria-label={`Drag a receipt here or press Enter to choose a JPG, PNG, or PDF file up to ${MAX_FILE_MB} MB`}
            onKeyDown={handleDropZoneKeyDown}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-[20px] px-6 py-16 sm:py-20 text-center transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
              dragActive
                ? 'border-primary bg-active-nav-bg/50'
                : 'border-line bg-card hover:bg-soft/40'
            }`}
          >
            <div className="mx-auto h-14 w-14 rounded-full bg-soft text-primary flex items-center justify-center">
              <Upload className="h-6 w-6" aria-hidden="true" />
            </div>

            <p className="mt-4 text-[18px] font-bold text-ink">Drag a receipt here</p>
            <p className="mt-1.5 text-[14px] text-muted">
              JPG, PNG or PDF · Up to {MAX_FILE_MB} MB
            </p>

            <label htmlFor="receipt-file-input" className="sr-only">
              Choose a receipt file (JPG, PNG, or PDF)
            </label>
            <input
              ref={fileInputRef}
              id="receipt-file-input"
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              onChange={handleFileChange}
              className="sr-only"
            />

            <label htmlFor="receipt-camera-input" className="sr-only">
              Take a photo of a receipt
            </label>
            <input
              ref={cameraInputRef}
              id="receipt-camera-input"
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFileChange}
              className="sr-only"
            />

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="rs-btn-primary"
              >
                Choose file
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  cameraInputRef.current?.click();
                }}
                className="rs-btn-secondary sm:hidden"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                Take photo
              </button>
            </div>
          </div>
        )}

        {/* Recent uploads card */}
        <section className="rs-card p-6 sm:p-7" aria-labelledby="recent-heading">
          <div className="flex items-center justify-between gap-3">
            <h2 id="recent-heading" className="text-[16px] font-bold text-ink">
              Recent
            </h2>
            <Link
              to="/receipts"
              className="text-[13px] font-semibold text-primary dark:text-active-nav-text hover:underline rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              View all
            </Link>
          </div>

          {loadingRecent ? (
            <div className="mt-4 space-y-3" aria-label="Loading recent receipts">
              {[1, 2, 3].map((row) => (
                <div
                  key={row}
                  className="h-10 rounded-[12px] bg-soft animate-pulse"
                />
              ))}
            </div>
          ) : recentError ? (
            <div className="mt-4">
              <ErrorBanner
                title="Unable to load recent receipts"
                message="We could not reach the verification service right now."
                onRetry={loadRecent}
              />
            </div>
          ) : recentReceipts.length === 0 ? (
            <div className="mt-5 py-6 text-center rounded-[14px] bg-soft/50 border border-line px-4">
              <div className="mx-auto h-10 w-10 rounded-full bg-card border border-line text-muted flex items-center justify-center">
                <Receipt className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="mt-3 text-[14px] font-semibold text-ink">No receipts yet</p>
              <p className="mt-1 text-[13px] text-muted">
                Upload your first receipt above to view recent verification results here.
              </p>
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {recentReceipts.map((item) => {
                const decInfo = extractReceiptDecision(item);
                const merchantName =
                  item.merchant ?? getFieldInfo(item.receipt?.merchant).value;
                const total = item.total ?? getFieldInfo(item.receipt?.total).value ?? null;
                const currency = item.currency ?? getFieldInfo(item.receipt?.currency).value ?? null;
                const printedSymbol = item.currency_symbol ?? item.receipt?.currency_symbol ?? null;
                const amountLabel = formatMoney(total, currency, { printedSymbol });
                return (
                  <li key={item.receipt_id}>
                    <Link
                      to={`/receipts/${item.receipt_id}`}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-soft -mx-3 px-3 rounded-[12px] transition-colors duration-150"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span className="text-[14px] font-semibold text-ink truncate">
                            {merchantName || 'Not found'}
                          </span>
                          {amountLabel && (
                            <span className="text-[13px] font-medium text-ink">
                              {amountLabel}
                            </span>
                          )}
                        </div>
                        <ReceiptDates item={item} variant="inline" className="text-[12px]" />
                      </div>
                      <div className="flex flex-col sm:items-end gap-1 shrink-0">
                        <DecisionStatusBadges decisionInfo={decInfo} currentUser={user} compact />
                        <ReviewedByLine item={item} currentUser={user} className="sm:text-right" />
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
