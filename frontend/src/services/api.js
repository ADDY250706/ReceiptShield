import { auth } from './firebase';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/$/, '');
export const MAX_FILE_MB = Number(import.meta.env.VITE_MAX_FILE_MB || 10);

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.pdf'];
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];

// In-memory receipt cache (cleared on logout)
const receiptCache = new Map();
let unauthorizedHandler = null;

export function registerUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export function clearReceiptCache() {
  receiptCache.clear();
}

export class ApiError extends Error {
  constructor(code, message, status = null, requestId = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.requestId = requestId || null;
  }
}

export function sanitizeErrorMessage(raw, fallback = 'Something went wrong. Please try again.') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!trimmed || trimmed.length > 160) return fallback;
  // Block accidental paths, stack traces, or internal module names
  if (
    /(\/|\\)[a-zA-Z0-9._-]+(\/|\\)/.test(trimmed) ||
    /\b(Traceback|Exception|Error:|at\s+\S+\(|node_modules|\.py\b|\.jsx?\b)/i.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

async function checkFileSignatureBytes(file) {
  try {
    const slice = file.slice(0, 8);
    const buf = new Uint8Array(await slice.arrayBuffer());
    if (buf.length < 4) return false;
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isPdf =
      buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
    return isJpeg || isPng || isPdf;
  } catch {
    return false;
  }
}

export async function validateReceiptFile(file) {
  if (!file) {
    throw new ApiError('NO_FILE', 'Please select a receipt file to upload.');
  }

  const name = (file.name || '').toLowerCase();
  const hasValidExt = ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext));
  const mime = (file.type || '').toLowerCase();
  const hasValidMime = mime !== '' && ALLOWED_MIME_TYPES.includes(mime);

  if (!hasValidExt || (mime && !hasValidMime)) {
    throw new ApiError(
      'UNSUPPORTED_TYPE',
      'Unsupported file type. Please upload a JPG, PNG, or PDF receipt.'
    );
  }

  if (file.size === 0) {
    throw new ApiError(
      'EMPTY_OR_CORRUPTED',
      'This file appears to be empty or unreadable. Please choose another receipt.'
    );
  }

  const maxBytes = MAX_FILE_MB * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new ApiError(
      'FILE_TOO_LARGE',
      `File is too large. Maximum supported size is ${MAX_FILE_MB} MB.`
    );
  }

  const validSignature = await checkFileSignatureBytes(file);
  if (!validSignature) {
    throw new ApiError(
      'EMPTY_OR_CORRUPTED',
      'This file could not be verified as a valid JPG, PNG, or PDF.'
    );
  }
}

async function getAuthHeaders() {
  if (!auth?.currentUser) {
    throw new ApiError('UNAUTHORIZED', 'Please sign in to continue.');
  }
  const token = await auth.currentUser.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

function extractServerDetail(payload) {
  const raw = payload?.detail;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const joined = raw
      .map((item) => (typeof item === 'string' ? item : item?.msg || ''))
      .filter(Boolean)
      .join('; ');
    if (joined) return joined;
  }
  return null;
}

function handleHttpError(status, payload, requestInfo = {}) {
  const detailText = extractServerDetail(payload);
  const sanitizedDetail = detailText ? sanitizeErrorMessage(detailText, '') : '';
  const requestId =
    typeof payload?.request_id === 'string' && payload.request_id.trim()
      ? payload.request_id.trim()
      : requestInfo.requestId || null;

  if (status >= 500) {
    console.error(
      `API 5xx response (${status}, ref=${requestId || '-'}) for ${requestInfo.method || 'GET'} ${requestInfo.url || ''}:`,
      requestInfo.rawBody ?? payload
    );
    if (status === 503) {
      return new ApiError(
        'SERVICE_UNAVAILABLE',
        sanitizedDetail || 'The verification service is temporarily unavailable. Please try again.',
        status,
        requestId
      );
    }
    return new ApiError(
      'SERVER_ERROR',
      'The server hit an error. Try again, or contact support.',
      status,
      requestId
    );
  }

  if (status === 401) {
    if (unauthorizedHandler) {
      unauthorizedHandler();
    }
    return new ApiError(
      'UNAUTHORIZED',
      sanitizedDetail || 'Your session has expired. Please log in again.',
      status
    );
  }
  if (status === 415) {
    return new ApiError(
      'UNSUPPORTED_TYPE',
      sanitizedDetail || 'Unsupported file type. Please upload a JPG, PNG, or PDF receipt.',
      status
    );
  }
  if (status === 413) {
    return new ApiError(
      'FILE_TOO_LARGE',
      sanitizedDetail || `File is too large. Maximum supported size is ${MAX_FILE_MB} MB.`,
      status
    );
  }
  if (status === 400 || status === 422) {
    return new ApiError(
      'VALIDATION_ERROR',
      sanitizedDetail || 'We could not read this file. It may be empty or corrupted.',
      status
    );
  }
  if (status === 404) {
    return new ApiError('NOT_FOUND', sanitizedDetail || 'We could not find that resource.', status);
  }
  if (status === 403) {
    return new ApiError(
      'FORBIDDEN',
      sanitizedDetail || 'You do not have permission to perform this action.',
      status
    );
  }
  if (status === 409) {
    return new ApiError(
      'CONFLICT',
      sanitizedDetail || 'Resolve the duplicate before approving this receipt.',
      status
    );
  }
  if (status === 429) {
    return new ApiError(
      'RATE_LIMITED',
      sanitizedDetail || 'Too many requests. Please wait a moment and try again.',
      status
    );
  }
  return new ApiError(
    'REQUEST_FAILED',
    sanitizedDetail || 'We could not complete your request right now. Please try again.',
    status
  );
}

async function authorizedFetch(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const requestUrl = `${API_BASE_URL}${path}`;
  const authHeaders = await getAuthHeaders();
  const headers = {
    ...authHeaders,
    ...(options.headers || {}),
  };

  let response;
  try {
    response = await fetch(requestUrl, {
      ...options,
      method,
      headers,
    });
  } catch (networkErr) {
    if (networkErr?.name === 'AbortError') {
      if (options._timedOutRef?.current) {
        throw new ApiError(
          'TIMEOUT',
          'Receipt verification timed out. Please check your connection and try again.'
        );
      }
      throw new ApiError('ABORTED', 'Receipt upload was cancelled.');
    }
    console.error(`API request failed (network/no response): ${method} ${requestUrl} -> NETWORK_ERROR`, networkErr);
    throw new ApiError(
      'SERVICE_UNAVAILABLE',
      "Can't reach the server. Check that the backend is running and try again."
    );
  }

  if (!response.ok) {
    console.error(`API request failed: ${method} ${requestUrl} -> ${response.status}`);
  }

  return response;
}

async function parseErrorResponse(response, method, requestUrl) {
  let rawBody = '';
  let payload = null;
  try {
    rawBody = await response.clone().text();
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    payload = null;
  }
  const headerReqId =
    typeof response.headers?.get === 'function' ? response.headers.get('X-Request-ID') : null;
  const err = handleHttpError(response.status, payload, {
    method,
    url: response.url || requestUrl,
    rawBody,
    requestId: headerReqId,
  });
  err.url = response.url || requestUrl;
  return err;
}

async function requestJson(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { ...options, method });
  if (!response.ok) {
    throw await parseErrorResponse(response, method, requestUrl);
  }
  const payload = await response.json().catch(() => null);
  if (payload?.receipt_id) {
    receiptCache.set(payload.receipt_id, payload);
  }
  return payload;
}

function parseSseEventBlock(blockText) {
  const lines = blockText.split(/\r?\n/);
  let eventName = 'message';
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  try {
    return { event: eventName, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

export async function analyzeReceipt(file, options = {}) {
  await validateReceiptFile(file);

  const timeoutMs = Number(options.timeoutMs ?? 120000);
  const controller = new AbortController();
  const timedOutRef = { current: false };
  const externalSignal = options.signal;

  const handleExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new ApiError('ABORTED', 'Receipt upload was cancelled.');
    }
    externalSignal.addEventListener('abort', handleExternalAbort, { once: true });
  }

  const timeoutId =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOutRef.current = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const emitStage = (stage, status, meta = {}) => {
    options.onStage?.({ stage, status, meta });
  };

  try {
    const formData = new FormData();
    formData.append('file', file);

    emitStage('uploading', 'active');
    options.onStatusChange?.('UPLOADED');

    const streamPath = '/api/receipts/analyze/stream';
    const streamUrl = `${API_BASE_URL}${streamPath}`;
    let response = await authorizedFetch(streamPath, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
      _timedOutRef: timedOutRef,
    });

    // Backwards-compatible fallback if streaming endpoint is not available
    if (response.status === 404 || response.status === 405) {
      const legacyPath = '/api/receipts/analyze';
      const legacyUrl = `${API_BASE_URL}${legacyPath}`;
      const legacyForm = new FormData();
      legacyForm.append('file', file);
      response = await authorizedFetch(legacyPath, {
        method: 'POST',
        body: legacyForm,
        signal: controller.signal,
        _timedOutRef: timedOutRef,
      });
      options.onStatusChange?.('PROCESSING');
      if (!response.ok) {
        options.onStatusChange?.('FAILED');
        throw await parseErrorResponse(response, 'POST', legacyUrl);
      }
      const payload = await response.json().catch(() => null);
      if (payload?.status === 'FAILED') {
        options.onStatusChange?.('FAILED');
        throw new ApiError(
          'ANALYSIS_FAILED',
          'We could not finish checking this receipt. Please try again with a clearer file.'
        );
      }
      if (payload?.receipt_id) receiptCache.set(payload.receipt_id, payload);
      options.onStatusChange?.(payload?.status || 'COMPLETED');
      return payload;
    }

    if (!response.ok) {
      options.onStatusChange?.('FAILED');
      throw await parseErrorResponse(response, 'POST', streamUrl);
    }

    options.onStatusChange?.('PROCESSING');

    // Read real-time Server-Sent Events from backend pipeline
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalResult = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sepMatch;
        while ((sepMatch = /\r?\n\r?\n/.exec(buffer)) !== null) {
          const rawBlock = buffer.slice(0, sepMatch.index);
          buffer = buffer.slice(sepMatch.index + sepMatch[0].length);
          const evt = parseSseEventBlock(rawBlock);
          if (!evt) continue;
          if (evt.event === 'stage' && evt.data?.stage) {
            emitStage(evt.data.stage, evt.data.status || 'done', evt.data.meta || {});
          } else if (evt.event === 'result') {
            finalResult = evt.data;
          } else if (evt.event === 'error') {
            options.onStatusChange?.('FAILED');
            throw new ApiError(
              'ANALYSIS_FAILED',
              sanitizeErrorMessage(
                evt.data?.detail,
                'We could not finish checking this receipt. Please try again with a clearer file.'
              ),
              null,
              evt.data?.request_id || null
            );
          }
        }
      }

      if (!finalResult) {
        options.onStatusChange?.('FAILED');
        throw new ApiError(
          'ANALYSIS_FAILED',
          'The verification stream ended before returning a result. Please try again.'
        );
      }
      if (finalResult?.receipt_id) {
        receiptCache.set(finalResult.receipt_id, finalResult);
      }
      options.onStatusChange?.(finalResult?.status || 'COMPLETED');
      return finalResult;
    }

    const fallbackJson = await response.json().catch(() => null);
    if (fallbackJson?.receipt_id) receiptCache.set(fallbackJson.receipt_id, fallbackJson);
    options.onStatusChange?.(fallbackJson?.status || 'COMPLETED');
    return fallbackJson;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (externalSignal) externalSignal.removeEventListener('abort', handleExternalAbort);
  }
}

function buildReceiptFilterParams({
  status,
  q,
  receiptDateFrom,
  receiptDateTo,
  checkedFrom,
  checkedTo,
  currency,
  amountMin,
  amountMax,
  decisionSource,
  reviewer,
  flagReason,
  sort,
  dateField,
  from,
  to,
  page,
  pageSize,
  ids,
} = {}) {
  const params = new URLSearchParams();
  if (status && status !== 'all' && status !== 'ALL') params.set('status', status);
  if (q && q.trim()) params.set('q', q.trim());
  if (receiptDateFrom) params.set('receipt_date_from', receiptDateFrom);
  if (receiptDateTo) params.set('receipt_date_to', receiptDateTo);
  if (checkedFrom) params.set('checked_from', checkedFrom);
  if (checkedTo) params.set('checked_to', checkedTo);
  if (currency) params.set('currency', currency);
  if (amountMin !== '' && amountMin !== undefined && amountMin !== null) {
    params.set('amount_min', String(amountMin));
  }
  if (amountMax !== '' && amountMax !== undefined && amountMax !== null) {
    params.set('amount_max', String(amountMax));
  }
  if (decisionSource) params.set('decision_source', decisionSource);
  if (reviewer && reviewer.trim()) params.set('reviewer', reviewer.trim());
  if (flagReason) params.set('flag_reason', flagReason);
  if (sort) params.set('sort', sort);
  if (dateField) params.set('date_field', dateField);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (page !== undefined && page !== null) params.set('page', String(page));
  if (pageSize !== undefined && pageSize !== null) params.set('page_size', String(pageSize));
  if (Array.isArray(ids) && ids.length > 0) params.set('ids', ids.join(','));
  return params;
}

export async function getReceipts(filters = {}) {
  const params = buildReceiptFilterParams(filters);
  const qs = params.toString();
  const path = qs ? `/api/receipts?${qs}` : '/api/receipts';
  const payload = await requestJson(path, { method: 'GET' });
  return Array.isArray(payload) ? payload : payload?.items || payload?.receipts || [];
}

export async function getReceiptsPage(filters = {}) {
  const params = buildReceiptFilterParams({
    page: filters.page || 1,
    pageSize: filters.pageSize || 15,
    ...filters,
  });
  const path = `/api/receipts?${params.toString()}`;
  const payload = await requestJson(path, { method: 'GET' });
  if (Array.isArray(payload)) {
    return {
      items: payload,
      total: payload.length,
      page: filters.page || 1,
      page_size: filters.pageSize || 15,
      counts: null,
      facets: null,
    };
  }
  return {
    items: Array.isArray(payload?.items) ? payload.items : [],
    total: Number(payload?.total ?? 0),
    page: Number(payload?.page ?? filters.page ?? 1),
    page_size: Number(payload?.page_size ?? filters.pageSize ?? 15),
    counts: payload?.counts || null,
    facets: payload?.facets || null,
  };
}

export async function getReceipt(id) {
  return requestJson(`/api/receipts/${encodeURIComponent(id)}`, { method: 'GET' });
}

export async function getDashboardStats() {
  return requestJson('/api/dashboard/stats', { method: 'GET' });
}

export async function getPeriodStats({ from, to, compare = true } = {}) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  params.set('compare', compare ? 'true' : 'false');
  return requestJson(`/api/stats?${params.toString()}`, { method: 'GET' });
}

export async function getStatsTimeseries({ from, to, bucket = 'day', groupBy = 'decision' } = {}) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (bucket) params.set('bucket', bucket);
  if (groupBy) params.set('group_by', groupBy);
  return requestJson(`/api/stats/timeseries?${params.toString()}`, { method: 'GET' });
}

export async function getStatsFlagReasons({ from, to } = {}) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return requestJson(qs ? `/api/stats/flag-reasons?${qs}` : '/api/stats/flag-reasons', {
    method: 'GET',
  });
}

function triggerCsvDownload(csvText, filename = 'receiptshield-receipts-export.csv') {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function escapeCsvCell(val) {
  const raw = val === null || val === undefined ? '' : String(val);
  const safe = /^[=+@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportReceiptsCsv(filters = {}, loadedRowsFallback = []) {
  const params = buildReceiptFilterParams({
    ...filters,
    page: undefined,
    pageSize: undefined,
  });
  const qs = params.toString();
  const path = qs ? `/api/receipts/export?${qs}` : '/api/receipts/export';
  const requestUrl = `${API_BASE_URL}${path}`;

  try {
    const response = await authorizedFetch(path, { method: 'GET' });
    if (response.status === 404 || response.status === 405) {
      throw new ApiError('ENDPOINT_NOT_AVAILABLE', 'Export endpoint unavailable.', response.status);
    }
    if (!response.ok) {
      throw await parseErrorResponse(response, 'GET', requestUrl);
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = 'receiptshield-receipts-export.csv';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
    return { fallbackUsed: false, count: null };
  } catch (err) {
    if (err?.code === 'ENDPOINT_NOT_AVAILABLE' && Array.isArray(loadedRowsFallback)) {
      const headers = [
        'receipt_id',
        'merchant',
        'invoice_number',
        'receipt_date',
        'checked_at',
        'currency',
        'amount',
        'final_decision',
        'decision_source',
        'risk_score',
      ];
      const lines = [
        headers.join(','),
        ...loadedRowsFallback.map((row) =>
          [
            row.receipt_id,
            row.merchant,
            row.invoice_number,
            row.receiptDateIso || row.raw?.raw_receipt_date || '',
            row.checkedTs || '',
            row.currency || 'UNCONFIRMED',
            row.total ?? '',
            row.decisionInfo?.finalDecision || row.raw?.final_decision || '',
            row.decisionInfo?.decisionSource || row.raw?.decision_source || '',
            row.risk?.score ?? 0,
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ];
      triggerCsvDownload(lines.join('\n'), 'receiptshield-loaded-rows.csv');
      return { fallbackUsed: true, count: loadedRowsFallback.length };
    }
    throw err;
  }
}

export async function bulkDecideReceipts({ ids, decision, note = '' }) {
  const bodyPayload = { ids, decision };
  if (typeof note === 'string' && note.trim()) {
    bodyPayload.note = note.trim();
  }
  return requestJson('/api/receipts/bulk-decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyPayload),
  });
}

export function getReportUrl(id) {
  return `${API_BASE_URL}/api/receipts/${encodeURIComponent(id)}/report`;
}

export function getReceiptFileUrl(id, pageNumber = 1) {
  const query = pageNumber > 1 ? `?page=${encodeURIComponent(pageNumber)}` : '';
  return `${API_BASE_URL}/api/receipts/${encodeURIComponent(id)}/file${query}`;
}

export async function fetchReceiptFileBlobUrl(id, pageNumber = 1) {
  const params = new URLSearchParams();
  params.set('format', 'json');
  if (pageNumber > 1) params.set('page', String(pageNumber));
  const path = `/api/receipts/${encodeURIComponent(id)}/file?${params.toString()}`;
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { method: 'GET' });

  if (!response.ok) {
    throw await parseErrorResponse(response, 'GET', requestUrl);
  }

  const respType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (respType.includes('application/json')) {
    const meta = await response.json();
    if (!meta?.signed_url) {
      throw new ApiError('FILE_UNAVAILABLE', 'Signed preview URL was not provided.');
    }
    const signedRes = await fetch(meta.signed_url, { method: 'GET' });
    if (!signedRes.ok) {
      throw new ApiError('FILE_UNAVAILABLE', 'Could not load signed receipt preview.', signedRes.status);
    }
    const blob = await signedRes.blob();
    return {
      objectUrl: URL.createObjectURL(blob),
      contentType: meta.content_type || blob.type || signedRes.headers.get('Content-Type') || '',
    };
  }

  const blob = await response.blob();
  return {
    objectUrl: URL.createObjectURL(blob),
    contentType: blob.type || response.headers.get('Content-Type') || '',
  };
}

export async function downloadAuditReport(id) {
  const path = `/api/receipts/${encodeURIComponent(id)}/report?format=json`;
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { method: 'GET' });

  if (!response.ok) {
    throw await parseErrorResponse(response, 'GET', requestUrl);
  }

  let blob;
  let filename = `ReceiptShield-Report-${id}.pdf`;
  const respType = (response.headers.get('Content-Type') || '').toLowerCase();
  if (respType.includes('application/json')) {
    const meta = await response.json();
    if (!meta?.signed_url) {
      throw new ApiError('REPORT_UNAVAILABLE', 'Signed report URL was not provided.');
    }
    if (meta.filename) filename = meta.filename;
    const signedRes = await fetch(meta.signed_url, { method: 'GET' });
    if (!signedRes.ok) {
      throw new ApiError('REPORT_UNAVAILABLE', 'Could not download signed audit report.', signedRes.status);
    }
    blob = await signedRes.blob();
  } else {
    blob = await response.blob();
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function getUserProfile() {
  return requestJson('/api/profile', { method: 'GET' });
}

export async function updateUserProfile(profileData) {
  return requestJson('/api/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profileData),
  });
}

export async function reviewReceipt(receiptId, decision, note = '') {
  return requestJson(`/api/receipts/${encodeURIComponent(receiptId)}/review`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      decision,
      note: typeof note === 'string' && note.trim() ? note.trim() : null,
    }),
  });
}

export async function confirmReceiptCurrency(receiptId, currency) {
  return requestJson(`/api/receipts/${encodeURIComponent(receiptId)}/currency`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currency }),
  });
}

async function postDuplicateAction(path, bodyObj = null) {
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
  });
}

export async function submitDuplicateDecision(
  receiptId,
  { decision, original_id = null, note = '' }
) {
  const bodyPayload = { decision };
  if (original_id) bodyPayload.original_id = original_id;
  if (typeof note === 'string' && note.trim()) bodyPayload.note = note.trim();
  return postDuplicateAction(
    `/api/receipts/${encodeURIComponent(receiptId)}/duplicate-decision`,
    bodyPayload
  );
}

export async function undoDuplicateDecision(receiptId) {
  return postDuplicateAction(
    `/api/receipts/${encodeURIComponent(receiptId)}/duplicate-decision/undo`
  );
}

export async function submitReceiptDecision(receiptId, { decision, note = '' }) {
  const bodyPayload = { decision };
  if (typeof note === 'string' && note.trim()) {
    bodyPayload.note = note.trim();
  }
  return postDuplicateAction(
    `/api/receipts/${encodeURIComponent(receiptId)}/decision`,
    bodyPayload
  );
}

export async function undoReceiptDecision(receiptId) {
  return postDuplicateAction(
    `/api/receipts/${encodeURIComponent(receiptId)}/decision/undo`
  );
}

export async function payoutReceipt(receiptId) {
  return postDuplicateAction(
    `/api/receipts/${encodeURIComponent(receiptId)}/payout`
  );
}


export async function deleteReceipt(receiptId) {
  const path = `/api/receipts/${encodeURIComponent(receiptId)}`;
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { method: 'DELETE' });

  if (!response.ok) {
    throw await parseErrorResponse(response, 'DELETE', requestUrl);
  }

  clearReceiptCache();
  if (response.status === 204) {
    return null;
  }
  return response.json().catch(() => null);
}

export async function restoreReceipt(receiptId) {
  const payload = await requestJson(`/api/receipts/${encodeURIComponent(receiptId)}/restore`, {
    method: 'POST',
  });
  clearReceiptCache();
  return payload;
}

export async function permanentDeleteReceipt(receiptId) {
  const path = `/api/receipts/${encodeURIComponent(receiptId)}/permanent`;
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { method: 'DELETE' });

  if (!response.ok) {
    throw await parseErrorResponse(response, 'DELETE', requestUrl);
  }

  clearReceiptCache();
  if (response.status === 204) {
    return null;
  }
  return response.json().catch(() => null);
}

export async function bulkRestoreReceipts(ids) {
  const payload = await requestJson('/api/receipts/bulk-restore', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
  clearReceiptCache();
  return payload;
}

export async function bulkPermanentDeleteReceipts(ids) {
  const payload = await requestJson('/api/receipts/bulk-permanent-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
  clearReceiptCache();
  return payload;
}

export async function getAuditLogs({
  page = 1,
  pageSize = 25,
  action = '',
  dateFrom = '',
  dateTo = '',
  q = '',
  receiptId = '',
} = {}) {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
  });
  if (action && String(action).trim()) params.set('action', String(action).trim());
  if (dateFrom && String(dateFrom).trim()) params.set('date_from', String(dateFrom).trim());
  if (dateTo && String(dateTo).trim()) params.set('date_to', String(dateTo).trim());
  if (q && String(q).trim()) params.set('q', String(q).trim());
  if (receiptId && String(receiptId).trim()) params.set('receipt_id', String(receiptId).trim());
  return requestJson(`/api/audit?${params.toString()}`, { method: 'GET' });
}

export async function exportAuditCsv({
  action = '',
  dateFrom = '',
  dateTo = '',
  q = '',
  receiptId = '',
} = {}) {
  const params = new URLSearchParams();
  if (action && String(action).trim()) params.set('action', String(action).trim());
  if (dateFrom && String(dateFrom).trim()) params.set('date_from', String(dateFrom).trim());
  if (dateTo && String(dateTo).trim()) params.set('date_to', String(dateTo).trim());
  if (q && String(q).trim()) params.set('q', String(q).trim());
  if (receiptId && String(receiptId).trim()) params.set('receipt_id', String(receiptId).trim());
  const qs = params.toString();
  const path = qs ? `/api/audit/export?${qs}` : '/api/audit/export';
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, { method: 'GET' });
  if (!response.ok) {
    throw await parseErrorResponse(response, 'GET', requestUrl);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = 'receiptshield-activity-log.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

