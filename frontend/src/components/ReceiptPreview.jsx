import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, EyeOff, FileText, RefreshCw } from 'lucide-react';
import { fetchReceiptFileBlobUrl } from '../services/api';
import {
  computeDrawnImageRect,
  isFractionalBbox,
  mergeTouchingRegions,
  resolveReferenceDimensions,
  scaleRegionToRenderedBox,
} from '../utils/regionOverlay';

export default function ReceiptPreview({
  receiptId,
  pages = [],
  suspiciousRegions = [],
  tampering = null,
}) {
  const hasRealPages = Array.isArray(pages) && pages.length > 0;
  const normalizedPages = hasRealPages ? pages : [{ page: 1, width: null, height: null }];

  const [activePage, setActivePage] = useState(normalizedPages[0].page || 1);
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [showRegions, setShowRegions] = useState(true);
  const [drawnRect, setDrawnRect] = useState(null);
  const [blobState, setBlobState] = useState({
    url: '',
    contentType: '',
    loading: true,
    error: '',
  });

  const wrapperRef = useRef(null);
  const imgRef = useRef(null);

  const loadPreview = useCallback(async () => {
    let active = true;
    let createdUrl = '';
    setBlobState({ url: '', contentType: '', loading: true, error: '' });
    setDrawnRect(null);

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

  const measureDrawnImage = useCallback(() => {
    const wrapper = wrapperRef.current;
    const img = imgRef.current;
    if (!wrapper || !img) {
      setDrawnRect(null);
      return;
    }
    const wrapperRect = wrapper.getBoundingClientRect();
    const imgRect = img.getBoundingClientRect();
    const computedStyle = window.getComputedStyle(img);
    const objectFit = computedStyle?.objectFit || 'contain';

    const next = computeDrawnImageRect({
      wrapperRect,
      imgRect,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      objectFit,
    });
    setDrawnRect(next);
  }, []);

  useEffect(() => {
    if (blobState.loading || blobState.error || blobState.contentType.includes('pdf')) return undefined;

    const rafId = window.requestAnimationFrame(measureDrawnImage);
    const handleResize = () => measureDrawnImage();
    window.addEventListener('resize', handleResize);

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measureDrawnImage());
      if (wrapperRef.current) resizeObserver.observe(wrapperRef.current);
      if (imgRef.current) resizeObserver.observe(imgRef.current);
    }

    // Recompute on theme/class changes (e.g. light/dark toggle)
    let mutationObserver = null;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        window.requestAnimationFrame(measureDrawnImage);
      });
      mutationObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme'],
      });
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      if (resizeObserver) resizeObserver.disconnect();
      if (mutationObserver) mutationObserver.disconnect();
    };
  }, [blobState.loading, blobState.error, blobState.contentType, blobState.url, measureDrawnImage]);

  const currentPageMeta = hasRealPages
    ? normalizedPages.find((p) => p.page === activePage) || normalizedPages[0]
    : null;

  const pageRegions = useMemo(() => {
    const raw = (suspiciousRegions || []).filter(
      (region) => (region.page ?? 1) === activePage
    );
    return mergeTouchingRegions(raw);
  }, [suspiciousRegions, activePage]);

  const refDims = useMemo(
    () =>
      resolveReferenceDimensions({
        tampering,
        pageMeta: currentPageMeta,
        regions: pageRegions,
      }),
    [tampering, currentPageMeta, pageRegions]
  );

  const needsReferenceForPixels = pageRegions.some((r) => !isFractionalBbox(r.bbox));
  const cannotDisplayRegions =
    pageRegions.length > 0 && needsReferenceForPixels && !refDims.hasReferenceSize;

  const isPdf = blobState.contentType.includes('pdf');

  return (
    <div className="rs-card p-6">
      <div className="mb-4 flex items-center justify-between gap-3 flex-wrap">
        {normalizedPages.length > 1 ? (
          <div className="flex items-center justify-between gap-3 flex-1">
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
        ) : (
          <span className="text-[13px] font-semibold text-muted">Uploaded receipt</span>
        )}

        {!isPdf && pageRegions.length > 0 && !cannotDisplayRegions && (
          <button
            type="button"
            aria-pressed={showRegions}
            onClick={() => {
              setHoveredIdx(null);
              setShowRegions((prev) => !prev);
            }}
            className="rs-btn-secondary !py-1.5 !px-3 text-[12px]"
          >
            {showRegions ? (
              <>
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                Hide flagged areas ({pageRegions.length})
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                Show flagged areas ({pageRegions.length})
              </>
            )}
          </button>
        )}
      </div>

      <div
        ref={wrapperRef}
        className="relative w-full overflow-hidden rounded-[14px] border border-line bg-soft"
      >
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
            ref={imgRef}
            src={blobState.url}
            alt={`Uploaded receipt preview page ${activePage}`}
            onLoad={measureDrawnImage}
            className="block w-full h-auto max-h-[820px] object-contain select-none"
          />
        )}

        {!blobState.loading &&
          !blobState.error &&
          !isPdf &&
          showRegions &&
          !cannotDisplayRegions &&
          drawnRect &&
          drawnRect.width > 0 &&
          drawnRect.height > 0 && (
            <div
              aria-label="Flagged regions overlay"
              style={{
                left: `${drawnRect.left}px`,
                top: `${drawnRect.top}px`,
                width: `${drawnRect.width}px`,
                height: `${drawnRect.height}px`,
              }}
              className="absolute pointer-events-none"
            >
              {pageRegions.map((region, idx) => {
                const scaled = scaleRegionToRenderedBox(region, {
                  referenceWidth: refDims.width,
                  referenceHeight: refDims.height,
                  drawnWidth: drawnRect.width,
                  drawnHeight: drawnRect.height,
                });
                if (!scaled) return null;

                const isActive = hoveredIdx === idx;
                const reasonText =
                  region.reason || region.explanation || 'Flagged visual irregularity';
                const indLabel = region.indicator
                  ? String(region.indicator).replace(/_/g, ' ')
                  : null;
                const scoreVal = region.score ?? region.severity ?? null;

                return (
                  <div
                    key={`${activePage}-${idx}`}
                    style={{
                      left: `${scaled.left}px`,
                      top: `${scaled.top}px`,
                      width: `${scaled.width}px`,
                      height: `${scaled.height}px`,
                    }}
                    className="absolute pointer-events-auto"
                  >
                    <button
                      type="button"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onFocus={() => setHoveredIdx(idx)}
                      onBlur={() => setHoveredIdx(null)}
                      onClick={() => setHoveredIdx((curr) => (curr === idx ? null : idx))}
                      aria-label={indLabel ? `${indLabel}: ${reasonText}` : reasonText}
                      className="h-full w-full rounded-[6px] border-2 border-[var(--dot-red)] bg-[var(--dot-red)]/15 hover:bg-[var(--dot-red)]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-150 cursor-pointer"
                    />
                    {isActive && reasonText && (
                      <div
                        role="tooltip"
                        className="absolute z-20 bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 max-w-[80vw] rounded-[12px] bg-ink px-3 py-2 text-[12px] leading-[17px] font-medium text-card shadow-lg pointer-events-none"
                      >
                        {indLabel && (
                          <p className="font-bold uppercase tracking-wide text-[11px] mb-0.5">
                            {indLabel}
                            {scoreVal !== null && scoreVal !== undefined
                              ? ` · Score ${scoreVal}`
                              : ''}
                          </p>
                        )}
                        <p>{reasonText}</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
      </div>

      {!blobState.loading && !blobState.error && !isPdf && cannotDisplayRegions && (
        <p className="mt-3 text-[13px] font-medium text-[var(--warning-text)]">
          Flagged areas can&apos;t be displayed for this receipt.
        </p>
      )}

      {!blobState.loading &&
        !blobState.error &&
        !isPdf &&
        showRegions &&
        !cannotDisplayRegions &&
        pageRegions.length > 0 && (
          <p className="mt-3 text-[13px] text-muted">
            Hover or focus a red-outlined area to inspect why it was flagged.
          </p>
        )}
    </div>
  );
}
