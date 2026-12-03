import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, RefreshCw } from 'lucide-react';
import { fetchReceiptFileBlobUrl } from '../services/api';

export default function ReceiptPreview({ receiptId, pages = [], suspiciousRegions = [] }) {
  const normalizedPages =
    Array.isArray(pages) && pages.length > 0
      ? pages
      : [{ page: 1, width: 800, height: 1120 }];

  const [activePage, setActivePage] = useState(normalizedPages[0].page || 1);
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [blobState, setBlobState] = useState({
    url: '',
    contentType: '',
    loading: true,
    error: '',
  });

  const loadPreview = useCallback(async () => {
    let active = true;
    let createdUrl = '';
    setBlobState({ url: '', contentType: '', loading: true, error: '' });

    try {
      const result = await fetchReceiptFileBlobUrl(receiptId, activePage);
      createdUrl = result.objectUrl;
      if (active) {
        setBlobState({
          url: result.objectUrl,
          contentType: result.contentType,
          loading: false,
          error: '',
        });
      } else {
        URL.revokeObjectURL(result.objectUrl);
      }
    } catch (err) {
      console.error('Failed to load receipt preview:', err);
      if (active) {
        setBlobState({
          url: '',
          contentType: '',
          loading: false,
          error: 'We could not display this receipt preview right now.',
        });
      }
    }

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [receiptId, activePage]);

  useEffect(() => {
    let cleanup = null;
    loadPreview().then((fn) => {
      cleanup = fn;
    });
    return () => {
      if (typeof cleanup === 'function') cleanup();
    };
  }, [loadPreview]);

  const currentPageMeta =
    normalizedPages.find((p) => p.page === activePage) || normalizedPages[0];
  const pageWidth = currentPageMeta.width || 800;
  const pageHeight = currentPageMeta.height || 1120;

  const pageRegions = (suspiciousRegions || []).filter(
    (region) => (region.page ?? 1) === activePage
  );

  const isPdf = blobState.contentType.includes('pdf');

  return (
    <div className="rs-card p-6">
      {normalizedPages.length > 1 && (
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-line pb-3">
          <div className="inline-flex items-center gap-2 text-[14px] font-medium text-muted">
            <FileText className="h-4 w-4" aria-hidden="true" />
            <span>
              Page {activePage} of {normalizedPages.length}
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5" role="group" aria-label="Receipt pages">
            <button
              type="button"
              disabled={activePage <= 1}
              onClick={() => {
                setHoveredIdx(null);
                setActivePage((p) => Math.max(1, p - 1));
              }}
              aria-label="Previous page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[12px] border border-line bg-card text-ink hover:bg-soft disabled:opacity-40 transition-colors duration-150"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            {normalizedPages.map((pg) => (
              <button
                key={pg.page}
                type="button"
                onClick={() => {
                  setHoveredIdx(null);
                  setActivePage(pg.page);
                }}
                aria-current={pg.page === activePage ? 'true' : undefined}
                className={`h-8 min-w-[32px] px-2.5 rounded-[12px] text-[13px] font-semibold transition-colors duration-150 ${
                  pg.page === activePage
                    ? 'bg-primary text-white'
                    : 'bg-card border border-line text-ink hover:bg-soft'
                }`}
              >
                {pg.page}
              </button>
            ))}
            <button
              type="button"
              disabled={activePage >= normalizedPages.length}
              onClick={() => {
                setHoveredIdx(null);
                setActivePage((p) => Math.min(normalizedPages.length, p + 1));
              }}
              aria-label="Next page"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[12px] border border-line bg-card text-ink hover:bg-soft disabled:opacity-40 transition-colors duration-150"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <div className="relative w-full overflow-hidden rounded-[14px] border border-line bg-soft">
        {blobState.loading ? (
          <div className="aspect-[5/7] w-full p-6 flex flex-col justify-between animate-pulse">
            <div className="space-y-3">
              <div className="h-5 w-40 mx-auto rounded-full bg-border" />
              <div className="h-3 w-28 mx-auto rounded-full bg-border" />
            </div>
            <div className="space-y-3">
              <div className="h-4 w-full rounded-full bg-border" />
              <div className="h-4 w-5/6 rounded-full bg-border" />
              <div className="h-4 w-4/6 rounded-full bg-border" />
            </div>
            <div className="h-6 w-32 ml-auto rounded-full bg-border" />
          </div>
        ) : blobState.error ? (
          <div className="aspect-[5/7] w-full flex flex-col items-center justify-center p-6 text-center">
            <p className="text-[14px] text-muted">{blobState.error}</p>
            <button
              type="button"
              onClick={loadPreview}
              className="mt-4 rs-btn-secondary !py-2 !px-4 text-[13px]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Try again
            </button>
          </div>
        ) : isPdf ? (
          <object
            data={blobState.url}
            type="application/pdf"
            aria-label={`Uploaded PDF receipt page ${activePage}`}
            className="w-full h-[540px]"
          >
            <div className="p-6 text-center text-[14px] text-muted">
              PDF preview is not supported in this browser. Use Download report to view the document.
            </div>
          </object>
        ) : (
          <img
            src={blobState.url}
            alt={`Uploaded receipt preview page ${activePage}`}
            className="block w-full h-auto select-none"
          />
        )}

        {!blobState.loading &&
          !blobState.error &&
          !isPdf &&
          pageRegions.map((region, idx) => {
            const bbox = Array.isArray(region.bbox) ? region.bbox : null;
            if (!bbox || bbox.length < 4) return null;
            const [x1, y1, x2, y2] = bbox;
            const leftPct = Math.max(0, Math.min(100, (x1 / pageWidth) * 100));
            const topPct = Math.max(0, Math.min(100, (y1 / pageHeight) * 100));
            const widthPct = Math.max(0, Math.min(100 - leftPct, ((x2 - x1) / pageWidth) * 100));
            const heightPct = Math.max(0, Math.min(100 - topPct, ((y2 - y1) / pageHeight) * 100));
            const isActive = hoveredIdx === idx;
            const reasonText = region.reason || region.explanation || 'Flagged region';

            return (
              <div
                key={`${activePage}-${idx}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
                className="absolute"
              >
                <button
                  type="button"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onFocus={() => setHoveredIdx(idx)}
                  onBlur={() => setHoveredIdx(null)}
                  onClick={() => setHoveredIdx((curr) => (curr === idx ? null : idx))}
                  aria-label={reasonText}
                  className="h-full w-full rounded-[6px] border-2 border-[var(--dot-red)] bg-[var(--dot-red)]/15 hover:bg-[var(--dot-red)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-150 cursor-pointer"
                />
                {isActive && reasonText && (
                  <div
                    role="tooltip"
                    className="absolute z-20 bottom-full right-0 mb-2 w-60 max-w-[80vw] rounded-[12px] bg-ink px-3 py-2 text-[12px] leading-[17px] font-medium text-card shadow-lg pointer-events-none"
                  >
                    {reasonText}
                  </div>
                )}
              </div>
            );
          })}
      </div>

      {pageRegions.length > 0 && (
        <p className="mt-3 text-[13px] text-muted">
          Hover or select a red-outlined area to inspect why it was flagged.
        </p>
      )}
    </div>
  );
}
