/**
 * Pure geometry helpers for scaling, merging, and positioning suspicious region boxes
 * over rendered receipt images without guessing reference dimensions.
 */

export function resolveReferenceDimensions({ tampering = null, pageMeta = null, regions = [] } = {}) {
  const firstReg = Array.isArray(regions) && regions.length > 0 ? regions[0] : null;
  const dims = tampering?.image_dimensions && typeof tampering.image_dimensions === 'object'
    ? tampering.image_dimensions
    : {};

  const candW =
    firstReg?.analyzed_width ??
    tampering?.analyzed_width ??
    dims.analyzed_width ??
    dims.width ??
    pageMeta?.width ??
    null;
  const candH =
    firstReg?.analyzed_height ??
    tampering?.analyzed_height ??
    dims.analyzed_height ??
    dims.height ??
    pageMeta?.height ??
    null;

  const width = Number(candW);
  const height = Number(candH);

  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    return { width, height, hasReferenceSize: true };
  }
  return { width: null, height: null, hasReferenceSize: false };
}

export function isFractionalBbox(bbox) {
  if (!Array.isArray(bbox) || bbox.length < 4) return false;
  const nums = bbox.slice(0, 4).map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return false;
  const maxVal = Math.max(...nums);
  const hasAnyPositive = nums.some((n) => n > 0);
  return hasAnyPositive && maxVal <= 1.0 && nums.some((n) => n > 0 && n < 1.0);
}

export function computeDrawnImageRect({
  wrapperRect,
  imgRect,
  naturalWidth,
  naturalHeight,
  objectFit = 'contain',
}) {
  if (!wrapperRect || !imgRect || imgRect.width <= 0 || imgRect.height <= 0) {
    return null;
  }

  const baseLeft = imgRect.left - wrapperRect.left;
  const baseTop = imgRect.top - wrapperRect.top;

  if (!naturalWidth || !naturalHeight || objectFit === 'fill') {
    return {
      left: baseLeft,
      top: baseTop,
      width: imgRect.width,
      height: imgRect.height,
    };
  }

  const boxRatio = imgRect.width / imgRect.height;
  const imgRatio = naturalWidth / naturalHeight;

  let drawnW = imgRect.width;
  let drawnH = imgRect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (objectFit === 'contain' || objectFit === 'scale-down') {
    if (imgRatio > boxRatio) {
      drawnW = imgRect.width;
      drawnH = imgRect.width / imgRatio;
      offsetY = (imgRect.height - drawnH) / 2;
    } else {
      drawnH = imgRect.height;
      drawnW = imgRect.height * imgRatio;
      offsetX = (imgRect.width - drawnW) / 2;
    }
    if (objectFit === 'scale-down' && naturalWidth < drawnW && naturalHeight < drawnH) {
      drawnW = naturalWidth;
      drawnH = naturalHeight;
      offsetX = (imgRect.width - drawnW) / 2;
      offsetY = (imgRect.height - drawnH) / 2;
    }
  } else if (objectFit === 'cover') {
    if (imgRatio > boxRatio) {
      drawnH = imgRect.height;
      drawnW = imgRect.height * imgRatio;
      offsetX = (imgRect.width - drawnW) / 2;
    } else {
      drawnW = imgRect.width;
      drawnH = imgRect.width / imgRatio;
      offsetY = (imgRect.height - drawnH) / 2;
    }
  }

  return {
    left: baseLeft + offsetX,
    top: baseTop + offsetY,
    width: drawnW,
    height: drawnH,
  };
}

export function mergeTouchingRegions(regions = [], gapTolerance = 4) {
  if (!Array.isArray(regions) || regions.length === 0) return [];

  const grouped = new Map();
  regions.forEach((reg) => {
    if (!reg || !Array.isArray(reg.bbox) || reg.bbox.length < 4) return;
    const [x1, y1, x2, y2] = reg.bbox.map(Number);
    if ([x1, y1, x2, y2].some((v) => !Number.isFinite(v)) || x2 <= x1 || y2 <= y1) return;
    const key = String(reg.indicator || 'FLAGGED');
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ ...reg, bbox: [x1, y1, x2, y2] });
  });

  const merged = [];
  grouped.forEach((list) => {
    const pending = list.map((item) => ({ ...item, bbox: [...item.bbox] }));
    let changed = true;
    while (changed) {
      changed = false;
      const next = [];
      while (pending.length > 0) {
        const curr = pending.shift();
        const [cx1, cy1, cx2, cy2] = curr.bbox;
        let matchIdx = -1;
        for (let i = 0; i < pending.length; i += 1) {
          const [ox1, oy1, ox2, oy2] = pending[i].bbox;
          const separated =
            cx2 + gapTolerance < ox1 ||
            ox2 + gapTolerance < cx1 ||
            cy2 + gapTolerance < oy1 ||
            oy2 + gapTolerance < cy1;
          if (!separated) {
            matchIdx = i;
            break;
          }
        }
        if (matchIdx !== -1) {
          const [other] = pending.splice(matchIdx, 1);
          const [ox1, oy1, ox2, oy2] = other.bbox;
          curr.bbox = [
            Math.min(cx1, ox1),
            Math.min(cy1, oy1),
            Math.max(cx2, ox2),
            Math.max(cy2, oy2),
          ];
          const sA = Number(curr.score ?? curr.severity ?? 0);
          const sB = Number(other.score ?? other.severity ?? 0);
          const maxScore = Math.max(
            Number.isFinite(sA) ? sA : 0,
            Number.isFinite(sB) ? sB : 0
          );
          curr.severity = maxScore;
          curr.score = maxScore;
          changed = true;
        }
        next.push(curr);
      }
      pending.push(...next);
    }
    merged.push(...pending);
  });

  return merged.sort(
    (a, b) => Number(b.score ?? b.severity ?? 0) - Number(a.score ?? a.severity ?? 0)
  );
}

export function scaleRegionToRenderedBox(region, { referenceWidth, referenceHeight, drawnWidth, drawnHeight }) {
  if (!region || !Array.isArray(region.bbox) || region.bbox.length < 4) return null;
  if (!Number.isFinite(drawnWidth) || drawnWidth <= 0 || !Number.isFinite(drawnHeight) || drawnHeight <= 0) {
    return null;
  }

  const [rx1, ry1, rx2, ry2] = region.bbox.map(Number);
  if ([rx1, ry1, rx2, ry2].some((v) => !Number.isFinite(v))) return null;

  let leftPx;
  let topPx;
  let widthPx;
  let heightPx;

  if (isFractionalBbox(region.bbox)) {
    leftPx = rx1 * drawnWidth;
    topPx = ry1 * drawnHeight;
    widthPx = (rx2 - rx1) * drawnWidth;
    heightPx = (ry2 - ry1) * drawnHeight;
  } else {
    if (!Number.isFinite(referenceWidth) || referenceWidth <= 0 || !Number.isFinite(referenceHeight) || referenceHeight <= 0) {
      return null;
    }
    const scaleX = drawnWidth / referenceWidth;
    const scaleY = drawnHeight / referenceHeight;
    leftPx = rx1 * scaleX;
    topPx = ry1 * scaleY;
    widthPx = (rx2 - rx1) * scaleX;
    heightPx = (ry2 - ry1) * scaleY;
  }

  const clampedLeft = Math.max(0, Math.min(drawnWidth, leftPx));
  const clampedTop = Math.max(0, Math.min(drawnHeight, topPx));
  const clampedW = Math.max(0, Math.min(drawnWidth - clampedLeft, widthPx));
  const clampedH = Math.max(0, Math.min(drawnHeight - clampedTop, heightPx));

  if (clampedW < 2 || clampedH < 2) return null;

  return {
    left: clampedLeft,
    top: clampedTop,
    width: clampedW,
    height: clampedH,
  };
}
