import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDrawnImageRect,
  mergeTouchingRegions,
  resolveReferenceDimensions,
  scaleRegionToRenderedBox,
} from './regionOverlay.js';

test('resolveReferenceDimensions uses API tampering dimensions and never guesses 800x1120', () => {
  const fromTampering = resolveReferenceDimensions({
    tampering: { image_dimensions: { width: 415, height: 739, analyzed_width: 415, analyzed_height: 739 } },
    pageMeta: null,
  });
  assert.deepEqual(fromTampering, { width: 415, height: 739, hasReferenceSize: true });

  const missing = resolveReferenceDimensions({ tampering: {}, pageMeta: null, regions: [{ bbox: [10, 10, 50, 50] }] });
  assert.deepEqual(missing, { width: null, height: null, hasReferenceSize: false });
});

test('scaleRegionToRenderedBox scales pixel coordinates and fractional coordinates accurately', () => {
  const pixelBox = scaleRegionToRenderedBox(
    { bbox: [49, 108, 358, 576] },
    { referenceWidth: 415, referenceHeight: 739, drawnWidth: 415, drawnHeight: 739 }
  );
  assert.deepEqual(pixelBox, { left: 49, top: 108, width: 309, height: 468 });

  const scaledHalf = scaleRegionToRenderedBox(
    { bbox: [100, 200, 300, 400] },
    { referenceWidth: 400, referenceHeight: 800, drawnWidth: 200, drawnHeight: 400 }
  );
  assert.deepEqual(scaledHalf, { left: 50, top: 100, width: 100, height: 100 });

  const frac = scaleRegionToRenderedBox(
    { bbox: [0.1, 0.2, 0.6, 0.7] },
    { referenceWidth: null, referenceHeight: null, drawnWidth: 500, drawnHeight: 1000 }
  );
  assert.equal(Math.round(frac.left), 50);
  assert.equal(Math.round(frac.top), 200);
  assert.equal(Math.round(frac.width), 250);
  assert.equal(Math.round(frac.height), 500);
});

test('computeDrawnImageRect accounts for object-fit contain letterboxing', () => {
  const rect = computeDrawnImageRect({
    wrapperRect: { left: 100, top: 200 },
    imgRect: { left: 100, top: 200, width: 400, height: 400 },
    naturalWidth: 200,
    naturalHeight: 400,
    objectFit: 'contain',
  });
  assert.deepEqual(rect, { left: 100, top: 0, width: 200, height: 400 });
});

test('mergeTouchingRegions merges contiguous grid cells of the same indicator', () => {
  const merged = mergeTouchingRegions([
    { indicator: 'ELA', bbox: [0, 0, 50, 50], score: 0.6 },
    { indicator: 'ELA', bbox: [50, 0, 100, 50], score: 0.8 },
    { indicator: 'CLONE', bbox: [150, 150, 200, 200], score: 0.9 },
  ]);
  assert.equal(merged.length, 2);
  const ela = merged.find((r) => r.indicator === 'ELA');
  assert.deepEqual(ela.bbox, [0, 0, 100, 50]);
  assert.equal(ela.score, 0.8);
});
