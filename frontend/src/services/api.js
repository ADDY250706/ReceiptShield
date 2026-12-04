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
  constructor(code, message, status = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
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

function handleHttpError(status, payload) {
  if (status === 401) {
    if (unauthorizedHandler) {
      unauthorizedHandler();
    }
    return new ApiError('UNAUTHORIZED', 'Your session has expired. Please log in again.', status);
  }
  if (status === 415) {
    return new ApiError(
      'UNSUPPORTED_TYPE',
      'Unsupported file type. Please upload a JPG, PNG, or PDF receipt.',
      status
    );
  }
  if (status === 413) {
    return new ApiError(
      'FILE_TOO_LARGE',
      `File is too large. Maximum supported size is ${MAX_FILE_MB} MB.`,
      status
    );
  }
  if (status === 400 || status === 422) {
    return new ApiError(
      'EMPTY_OR_CORRUPTED',
      sanitizeErrorMessage(
        payload?.detail,
        'We could not read this file. It may be empty or corrupted.'
      ),
      status
    );
  }
  if (status === 404) {
    return new ApiError('NOT_FOUND', 'We could not find that resource.', status);
  }
  if (status === 403) {
    return new ApiError(
      'FORBIDDEN',
      'You do not have permission to perform this action.',
      status
    );
  }
  if (status === 429) {
    return new ApiError(
      'RATE_LIMITED',
      'Too many requests. Please wait a moment and try again.',
      status
    );
  }
  if (status === 502 || status === 503 || status === 504) {
    return new ApiError(
      'SERVICE_UNAVAILABLE',
      'Verification service is temporarily unavailable. Please try again shortly.',
      status
    );
  }
  return new ApiError(
    'ANALYSIS_FAILED',
    sanitizeErrorMessage(
      payload?.detail,
      'We could not complete your request right now. Please try again.'
    ),
    status
  );
}

async function authorizedFetch(path, options = {}) {
  const authHeaders = await getAuthHeaders();
  const headers = {
    ...authHeaders,
    ...(options.headers || {}),
  };

  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
    });
  } catch {
    throw new ApiError(
      'SERVICE_UNAVAILABLE',
      'Service unavailable. Unable to reach the verification server.'
    );
  }

  return response;
}

export async function analyzeReceipt(file, options = {}) {
  await validateReceiptFile(file);

  const formData = new FormData();
  formData.append('file', file);

  if (options.onStatusChange) options.onStatusChange('UPLOADED');

  const response = await authorizedFetch('/api/receipts/analyze', {
    method: 'POST',
    body: formData,
  });

  if (options.onStatusChange) options.onStatusChange('PROCESSING');

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    if (options.onStatusChange) options.onStatusChange('FAILED');
    throw handleHttpError(response.status, payload);
  }

  if (payload?.status === 'FAILED') {
    if (options.onStatusChange) options.onStatusChange('FAILED');
    throw new ApiError(
      'ANALYSIS_FAILED',
      'We could not finish checking this receipt. Please try again with a clearer file.'
    );
  }

  if (payload?.receipt_id) {
    receiptCache.set(payload.receipt_id, payload);
  }

  if (options.onStatusChange) options.onStatusChange(payload?.status || 'COMPLETED');
  return payload;
}

export async function getReceipts() {
  const response = await authorizedFetch('/api/receipts', { method: 'GET' });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  return Array.isArray(payload) ? payload : payload?.receipts || [];
}

export async function getReceipt(id) {
  const response = await authorizedFetch(`/api/receipts/${encodeURIComponent(id)}`, {
    method: 'GET',
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  if (payload?.receipt_id) {
    receiptCache.set(payload.receipt_id, payload);
  }
  return payload;
}

export async function getDashboardStats() {
  const response = await authorizedFetch('/api/dashboard/stats', { method: 'GET' });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  return payload;
}

export function getReportUrl(id) {
  return `${API_BASE_URL}/api/receipts/${encodeURIComponent(id)}/report`;
}

export function getReceiptFileUrl(id, pageNumber = 1) {
  const query = pageNumber > 1 ? `?page=${encodeURIComponent(pageNumber)}` : '';
  return `${API_BASE_URL}/api/receipts/${encodeURIComponent(id)}/file${query}`;
}

export async function fetchReceiptFileBlobUrl(id, pageNumber = 1) {
  const query = pageNumber > 1 ? `?page=${encodeURIComponent(pageNumber)}` : '';
  const response = await authorizedFetch(
    `/api/receipts/${encodeURIComponent(id)}/file${query}`,
    { method: 'GET' }
  );

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw handleHttpError(response.status, payload);
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  return {
    objectUrl,
    contentType: blob.type || response.headers.get('Content-Type') || '',
  };
}

export async function downloadAuditReport(id) {
  const response = await authorizedFetch(
    `/api/receipts/${encodeURIComponent(id)}/report`,
    { method: 'GET' }
  );

  if (!response.ok) {
    if (response.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
      throw new ApiError('UNAUTHORIZED', 'Your session has expired. Please log in again.');
    }
    throw new ApiError(
      'REPORT_FAILED',
      'Could not generate the audit report right now. Please try again.'
    );
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `ReceiptShield-Report-${id}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function getUserProfile() {
  const response = await authorizedFetch('/api/profile', { method: 'GET' });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  return payload;
}

export async function updateUserProfile(profileData) {
  const response = await authorizedFetch('/api/profile', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(profileData),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  return payload;
}

export async function reviewReceipt(receiptId, decision, note = '') {
  const response = await authorizedFetch(
    `/api/receipts/${encodeURIComponent(receiptId)}/review`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        decision,
        note: typeof note === 'string' && note.trim() ? note.trim() : null,
      }),
    }
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw handleHttpError(response.status, payload);
  }
  if (payload?.receipt_id) {
    receiptCache.set(payload.receipt_id, payload);
  }
  return payload;
}

export async function confirmReceiptCurrency(receiptId, currency) {
  const path = `/api/receipts/${encodeURIComponent(receiptId)}/currency`;
  const requestUrl = `${API_BASE_URL}${path}`;
  const response = await authorizedFetch(path, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ currency }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const err = handleHttpError(response.status, payload);
    err.url = response.url || requestUrl;
    throw err;
  }
  if (payload?.receipt_id) {
    receiptCache.set(payload.receipt_id, payload);
  }
  return payload;
}
