import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Camera, FileText, Loader2, Trash2, Upload } from 'lucide-react';
import AppNavbar from '../components/AppNavbar';
import StatusPill from '../components/StatusPill';
import ErrorBanner from '../components/ErrorBanner';
import { analyzeReceipt, getReceipts, MAX_FILE_MB, validateReceiptFile } from '../services/api';
import { getRiskLevelBadge } from '../utils/statusMappings';
import { formatReceiptDate, getFieldInfo } from '../utils/formatters';
import { useToast } from '../context/ToastContext';

export default function UploadPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const fileInputRef = useRef(null);
  const cameraInputRef = useRef(null);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [processingStatus, setProcessingStatus] = useState(null);
  const [error, setError] = useState(null);

  const [recentReceipts, setRecentReceipts] = useState([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [recentError, setRecentError] = useState('');

  const loadRecent = useCallback(async () => {
    setLoadingRecent(true);
    setRecentError('');
    try {
      const items = await getReceipts();
      setRecentReceipts(items.slice(0, 3));
    } catch (err) {
      setRecentReceipts([]);
      setRecentError(
        err?.message || 'Service unavailable. Unable to load recent receipts.'
      );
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

  async function handleFileSelect(file) {
    if (!file) return;
    setError(null);

    try {
      await validateReceiptFile(file);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const isImage = file.type.startsWith('image/');
      setPreviewUrl(isImage ? URL.createObjectURL(file) : '');
      setSelectedFile(file);
    } catch (err) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
      setSelectedFile(null);
      const msg = err?.message || 'Unsupported or unreadable file.';
      setError({ title: 'Invalid receipt file', message: msg });
      showToast(msg, 'error');
    }
  }

  function clearSelectedFile() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setSelectedFile(null);
    setError(null);
    setProcessingStatus(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
  }

  async function handleUploadSubmit() {
    if (!selectedFile) return;
    setError(null);
    setProcessingStatus('UPLOADED');

    try {
      const result = await analyzeReceipt(selectedFile, {
        onStatusChange: (nextStatus) => setProcessingStatus(nextStatus),
      });
      showToast('Receipt analysis complete.');
      navigate(`/receipts/${result.receipt_id}`);
    } catch (err) {
      setProcessingStatus('FAILED');
      const msg =
        err?.message ||
        'We could not complete the receipt check right now. Please try again.';
      setError({
        title:
          err?.code === 'SERVICE_UNAVAILABLE'
            ? 'Service unavailable'
            : 'Could not verify receipt',
        message: msg,
      });
      showToast(msg, 'error');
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

  const isAnalyzing = processingStatus === 'UPLOADED' || processingStatus === 'PROCESSING';

  return (
    <div className="min-h-screen flex flex-col bg-background text-text-primary">
      <AppNavbar />

      <main className="flex-1">
        <div className="max-w-[820px] mx-auto px-5 sm:px-8 py-10 sm:py-12">
          <h1 className="text-[28px] sm:text-[32px] font-bold tracking-[-0.02em]">
            Upload a receipt
          </h1>
          <p className="mt-1.5 text-[15px] text-text-secondary">
            We&apos;ll check it in a few seconds.
          </p>

          {/* Upload / Preview / Analyzing / Error area */}
          {error ? (
            <div className="mt-7">
              <ErrorBanner
                title={error.title}
                message={error.message}
                onRetry={clearSelectedFile}
              />
            </div>
          ) : isAnalyzing ? (
            <div
              className="mt-7 rs-card px-6 py-16 text-center"
              role="status"
              aria-live="polite"
            >
              <div className="mx-auto h-14 w-14 rounded-full bg-accent-background text-accent-foreground border border-border flex items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
              </div>
              <p className="mt-4 text-[17px] font-bold">Analyzing receipt</p>
              <p className="mt-1 text-[14px] text-text-secondary">
                {processingStatus === 'UPLOADED'
                  ? 'Uploading your file...'
                  : 'Checking details and totals...'}
              </p>
            </div>
          ) : selectedFile ? (
            <div className="mt-7 rs-card p-6 sm:p-7">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-5 border-b border-border">
                <div className="min-w-0">
                  <p className="text-[16px] font-bold truncate">{selectedFile.name}</p>
                  <p className="mt-0.5 text-[13px] text-text-secondary">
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

              <div className="mt-5 rounded-[10px] border border-border bg-surface-secondary p-4 flex items-center justify-center">
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt="Selected receipt preview"
                    className="max-h-[360px] w-auto rounded-[8px] object-contain"
                  />
                ) : (
                  <div className="py-10 flex flex-col items-center text-center">
                    <FileText
                      className="h-10 w-10 text-accent-hover dark:text-accent"
                      aria-hidden="true"
                    />
                    <p className="mt-2 text-[14px] font-medium">PDF ready to verify</p>
                  </div>
                )}
              </div>

              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={handleUploadSubmit}
                  className="rs-btn-primary w-full sm:w-auto"
                >
                  Analyze receipt
                </button>
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`mt-7 border-2 border-dashed rounded-[12px] px-6 py-16 sm:py-20 text-center transition-colors duration-150 ${
                dragActive
                  ? 'border-accent bg-accent-background/50'
                  : 'border-input-border bg-surface'
              }`}
            >
              <div className="mx-auto h-14 w-14 rounded-full bg-accent-background text-accent-foreground border border-border flex items-center justify-center">
                <Upload className="h-6 w-6" aria-hidden="true" />
              </div>

              <p className="mt-4 text-[17px] font-bold">Drag a receipt here</p>
              <p className="mt-1 text-[14px] text-text-secondary">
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

              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rs-btn-primary"
                >
                  Choose file
                </button>
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="rs-btn-secondary sm:hidden"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  Take photo
                </button>
              </div>
            </div>
          )}

          {/* Recent list */}
          <section className="mt-7 rs-card p-7 sm:p-8" aria-labelledby="recent-heading">
            <div className="flex items-center justify-between gap-3">
              <h2 id="recent-heading" className="text-[16px] font-bold">
                Recent
              </h2>
              <Link
                to="/receipts"
                className="text-[13px] font-semibold text-accent-hover dark:text-accent hover:underline"
              >
                View all
              </Link>
            </div>

            {loadingRecent ? (
              <div className="mt-4 space-y-3" aria-label="Loading recent receipts">
                {[1, 2, 3].map((row) => (
                  <div
                    key={row}
                    className="h-9 rounded-[8px] bg-surface-secondary animate-pulse"
                  />
                ))}
              </div>
            ) : recentError ? (
              <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[10px] border border-border bg-surface-secondary p-4">
                <p className="text-[14px] text-text-secondary">{recentError}</p>
                <button
                  type="button"
                  onClick={loadRecent}
                  className="rs-btn-secondary !py-2 !px-3.5 text-[13px] shrink-0"
                >
                  Retry
                </button>
              </div>
            ) : recentReceipts.length === 0 ? (
              <p className="mt-4 text-[14px] text-text-secondary">
                No receipts yet. Upload a receipt above to start verification.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {recentReceipts.map((item) => {
                  const badge = getRiskLevelBadge(item.risk?.level);
                  const merchantName =
                    item.merchant ?? getFieldInfo(item.receipt?.merchant).value;
                  const rawDate = item.date ?? getFieldInfo(item.receipt?.date).value;
                  const dateLabel = formatReceiptDate(rawDate) || '—';
                  return (
                    <li key={item.receipt_id}>
                      <Link
                        to={`/receipts/${item.receipt_id}`}
                        className="py-3.5 grid grid-cols-[1fr_auto_auto] sm:grid-cols-3 items-center gap-3 hover:bg-hover-background -mx-3 px-3 rounded-[8px] transition-colors duration-150"
                      >
                        <span className="text-[14px] font-semibold truncate min-w-0">
                          {merchantName || 'Not found'}
                        </span>
                        <span className="text-[13px] text-text-secondary sm:text-center whitespace-nowrap">
                          {dateLabel}
                        </span>
                        <span className="justify-self-end">
                          <StatusPill label={badge.label} tone={badge.tone} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
