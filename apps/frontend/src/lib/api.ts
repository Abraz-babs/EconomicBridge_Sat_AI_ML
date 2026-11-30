/**
 * EconomicBridge API client (open-access edition).
 *
 * No auth tokens — Step 5's JWT layer was removed. Tenant scoping is delivered
 * via the `X-Tenant-Id` header (set per-request by hooks/components that know
 * which tenant the user is viewing).
 *
 * Base URL: `NEXT_PUBLIC_API_BASE_URL` (defaults to http://localhost:8000/api/v1).
 *
 * The wrapper:
 *   - prepends the base URL
 *   - attaches `X-Tenant-Id` when supplied
 *   - parses the standard response envelope (CLAUDE.md §7) and returns the
 *     unwrapped `data` block on success
 *   - throws ApiException on HTTP error, with the parsed error envelope
 */

export const API_BASE_URL: string =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8000/api/v1';

/**
 * Base URL for the satellite-ingestion microservice (separate process,
 * separate port). Used for live N2YO pass queries, manual FIRMS triggers,
 * and scheduler introspection. Unlike the API service it returns plain
 * JSON (no success/data envelope) — call via `ingestionFetch`, not
 * `apiFetch`.
 */
export const INGESTION_BASE_URL: string =
  process.env.NEXT_PUBLIC_INGESTION_BASE_URL ?? 'http://localhost:8001/api/v1';

/**
 * Base URL for the ML model-serving microservice (port 8002).
 * Hosts the conflict predictor + the ResNet-50 crop disease classifier.
 * Returns the SuccessResponse[T] envelope (same shape as the API
 * service), so `mlFetch` reuses the envelope-unwrapping logic.
 */
export const ML_BASE_URL: string =
  process.env.NEXT_PUBLIC_ML_BASE_URL ?? 'http://localhost:8002/api/v1';

/** Notifications service (SMS) — same success-envelope shape as the API. */
export const NOTIFY_BASE_URL: string =
  process.env.NEXT_PUBLIC_NOTIFY_BASE_URL ?? 'http://localhost:8003/api/v1';

/** Raw JSON fetcher for the ingestion service (no envelope unwrap). */
export async function ingestionFetch<T>(
  path: string,
  opts: { signal?: AbortSignal; method?: string; body?: unknown; _retried?: boolean } = {},
): Promise<T> {
  const url = path.startsWith('http') ? path : `${INGESTION_BASE_URL}${path}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  // Ingestion checks the same sign-in as the API (apps/ingestion/auth.py):
  // Farm Check, claim checks and the scheduler need it; passes and the scene
  // catalogue stay open.
  if (_accessToken) headers['Authorization'] = `Bearer ${_accessToken}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiException(
      err instanceof Error ? err.message : 'Network error',
      0,
      null,
    );
  }

  // 401 with a token in play → refresh once and replay (as apiFetch does).
  if (response.status === 401 && !opts._retried && _accessToken && _refreshHandler) {
    const fresh = await _refreshHandler();
    if (fresh) return ingestionFetch<T>(path, { ...opts, _retried: true });
  }

  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      // The service answers in the standard envelope ({error: {code, message}});
      // older routes return FastAPI's {detail}. Read either as text — the
      // envelope object used to render as "[object Object]".
      const msg = body?.error?.message ?? (typeof body?.detail === 'string' ? body.detail : null);
      if (msg) detail = msg;
    } catch {
      // non-JSON body — keep the status text we already have
    }
    // Sign-in answers ("Sign in to use this feature.") are written for the
    // reader; don't prefix them with the service name.
    const signIn = response.status === 401 || response.status === 403;
    throw new ApiException(signIn ? detail : `Ingestion: ${detail}`, response.status, null);
  }
  return (await response.json()) as T;
}

// ─── Envelope types (mirror schemas/envelope.py) ───────────────────────────

export interface ResponseMeta {
  tenant_id: string | null;
  trace_id: string;
  timestamp: string | null;
  pagination: { page: number; per_page: number; total: number } | null;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  trace_id: string;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta: ResponseMeta;
  error: null;
}

export interface ErrorEnvelope {
  success: false;
  data: null;
  meta: ResponseMeta;
  error: ApiErrorDetail;
}

export class ApiException extends Error {
  status: number;
  body: ErrorEnvelope | null;
  /** Convenience: the structured error code, if the body had one. */
  code: string | null;

  constructor(message: string, status: number, body: ErrorEnvelope | null) {
    super(message);
    this.name = 'ApiException';
    this.status = status;
    this.body = body;
    this.code = body?.error?.code ?? null;
  }
}

// ─── Auth token plumbing ────────────────────────────────────────────────────
//
// AuthContext registers the current access token (and a refresh callback) here
// so apiFetch can attach `Authorization: Bearer …` to every call and transparently
// retry once on a 401 after refreshing. Module-level state, set once on login and
// cleared on logout — the public dashboard works with no token set.

let _accessToken: string | null = null;
let _refreshHandler: (() => Promise<string | null>) | null = null;

/** Set/clear the bearer token attached to subsequent requests. */
export function setAccessToken(token: string | null): void {
  _accessToken = token;
}

/** Register the handler that mints a fresh access token on 401 (returns the new
 *  token, or null if refresh failed → the original 401 stands). */
export function setRefreshHandler(fn: (() => Promise<string | null>) | null): void {
  _refreshHandler = fn;
}

// ─── Core fetch ────────────────────────────────────────────────────────────

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Tenant slug for X-Tenant-Id. Omit for tenant-agnostic endpoints. */
  tenantId?: string | null;
  /** Aborter so React Query can cancel in-flight calls. */
  signal?: AbortSignal;
  /** Extra headers (rarely needed). */
  headers?: Record<string, string>;
  /** Skip the bearer-token attach (used by /auth/login etc.). */
  noAuth?: boolean;
  /** Internal: set after a refresh-retry so we don't loop. */
  _retried?: boolean;
}

/** Issue a request and return the parsed envelope. Throws ApiException on 4xx/5xx. */
export async function apiFetch<T>(
  path: string,
  opts: RequestOptions = {},
): Promise<SuccessEnvelope<T>> {
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;
  if (!opts.noAuth && _accessToken) headers['Authorization'] = `Bearer ${_accessToken}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    // Network-layer failure (CORS preflight, offline, DNS, …)
    throw new ApiException(
      err instanceof Error ? err.message : 'Network error',
      0,
      null,
    );
  }

  // 401 with a token in play → try a one-shot refresh, then replay the request.
  if (
    response.status === 401 && !opts.noAuth && !opts._retried &&
    _accessToken && _refreshHandler
  ) {
    const fresh = await _refreshHandler();
    if (fresh) {
      return apiFetch<T>(path, { ...opts, _retried: true });
    }
  }

  if (response.status === 204) {
    // No-content responses don't carry an envelope; synthesise an empty one.
    return {
      success: true,
      data: undefined as unknown as T,
      meta: {
        tenant_id: null,
        trace_id: response.headers.get('X-Trace-Id') ?? '',
        timestamp: null,
        pagination: null,
      },
      error: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const body = (parsed as ErrorEnvelope | null) ?? null;
    const message =
      body?.error?.message ??
      `Request failed: ${response.status} ${response.statusText}`;
    throw new ApiException(message, response.status, body);
  }

  return parsed as SuccessEnvelope<T>;
}

/**
 * Fetch a file (e.g. a CSV report) with the auth + tenant headers attached, and
 * trigger a browser download. Plain <a href> can't carry the Bearer token or
 * X-Tenant-Id, so we fetch → blob → object URL → click.
 */
export async function downloadFile(
  path: string,
  filename: string,
  opts: { tenantId?: string | null; method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<void> {
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const send = (): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'text/csv, application/pdf' };
    if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;
    if (_accessToken) headers['Authorization'] = `Bearer ${_accessToken}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  };

  let response = await send();
  // Same one-shot refresh as apiFetch. The dashboard's read endpoints are
  // public, so browsing never renews the 15-minute access token; without this
  // the first download after a quiet spell went out with an expired token and
  // 401'd (all three downloads at the NASRDA demo, 2 Oct 2026).
  if (response.status === 401 && _accessToken && _refreshHandler) {
    const fresh = await _refreshHandler();
    if (fresh) response = await send();
  }
  if (!response.ok) {
    let message = `Download failed: ${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      message = body?.error?.message ?? message;
    } catch {
      // non-JSON (e.g. the CSV itself on success path) — keep status text
    }
    throw new ApiException(message, response.status, null);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

/** Convenience: unwrap to `data` only. */
export async function apiGet<T>(
  path: string,
  opts: Omit<RequestOptions, 'method' | 'body'> = {},
): Promise<T> {
  const envelope = await apiFetch<T>(path, { ...opts, method: 'GET' });
  return envelope.data;
}

/**
 * Multipart POST for bulk-upload endpoints. Same envelope handling +
 * tenant header attach as `apiFetch`, but the body is FormData. Do NOT
 * set Content-Type manually — fetch derives it with the multipart
 * boundary automatically.
 */
export interface UploadOptions {
  tenantId?: string | null;
  signal?: AbortSignal;
}

export async function apiUpload<T>(
  path: string,
  formData: FormData,
  opts: UploadOptions = {},
): Promise<SuccessEnvelope<T>> {
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiException(
      err instanceof Error ? err.message : 'Network error',
      0,
      null,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const body = (parsed as ErrorEnvelope | null) ?? null;
    // FastAPI emits 4xx as `{ detail: "..." }` for our HTTPException paths;
    // the success envelope only fires on 2xx. Cover both shapes.
    let message =
      body?.error?.message ??
      `Upload failed: ${response.status} ${response.statusText}`;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { detail?: unknown };
      if (typeof obj.detail === 'string') message = obj.detail;
    }
    throw new ApiException(message, response.status, body);
  }

  return parsed as SuccessEnvelope<T>;
}

/** Multipart upload to the notifications service (:8003). Mirrors apiUpload. */
export async function notifyUpload<T>(
  path: string,
  formData: FormData,
  opts: UploadOptions = {},
): Promise<SuccessEnvelope<T>> {
  const url = path.startsWith('http') ? path : `${NOTIFY_BASE_URL}${path}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;

  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body: formData, signal: opts.signal });
  } catch (err) {
    throw new ApiException(err instanceof Error ? err.message : 'Network error', 0, null);
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    let message = `Upload failed: ${response.status} ${response.statusText}`;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { detail?: unknown; error?: { message?: string } };
      if (typeof obj.detail === 'string') message = obj.detail;
      else if (obj.error?.message) message = obj.error.message;
    }
    throw new ApiException(message, response.status, null);
  }
  return parsed as SuccessEnvelope<T>;
}

// ─── ML service helper ─────────────────────────────────────────────────────


/**
 * Issue a request against the ML microservice (port 8002) and return the
 * unwrapped `data` block. The ML service returns the same envelope shape
 * as the API service (CLAUDE.md §7) but lives on a separate origin, so
 * we just swap the base URL and reuse the envelope logic.
 *
 * Thrown ApiException carries the parsed FastAPI `detail` when present.
 */
export async function mlFetch<T>(
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const url = path.startsWith('http') ? path : `${ML_BASE_URL}${path}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(opts.headers ?? {}),
  };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;

  let response: Response;
  try {
    response = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiException(
      err instanceof Error ? err.message : 'Network error',
      0,
      null,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    // ML service uses FastAPI's default {detail: "..."} for 4xx/5xx;
    // some routes wrap as our error envelope. Handle both.
    let detail = `${response.status} ${response.statusText}`;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { detail?: unknown; error?: { message?: string } };
      if (typeof obj.detail === 'string') detail = obj.detail;
      else if (obj.error?.message) detail = obj.error.message;
    }
    throw new ApiException(`ML: ${detail}`, response.status, null);
  }

  // Success envelope shape: { success, data, meta, error }
  const envelope = parsed as SuccessEnvelope<T> | null;
  if (!envelope || envelope.success !== true) {
    throw new ApiException(
      'ML service returned an unexpected response shape',
      response.status,
      null,
    );
  }
  return envelope.data;
}


/**
 * Fetch the notifications service (:8003). Same success-envelope contract as
 * the API; unwraps `.data`. Used by the SMS subscriber/preview admin card.
 */
export async function notifyFetch<T>(
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const url = path.startsWith('http') ? path : `${NOTIFY_BASE_URL}${path}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(opts.headers ?? {}),
  };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;

  let response: Response;
  try {
    response = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiException(
      err instanceof Error ? err.message : 'Network error',
      0,
      null,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { detail?: unknown; error?: { message?: string } };
      if (typeof obj.detail === 'string') detail = obj.detail;
      else if (obj.error?.message) detail = obj.error.message;
    }
    throw new ApiException(`Notifications: ${detail}`, response.status, null);
  }

  const envelope = parsed as SuccessEnvelope<T> | null;
  if (!envelope || envelope.success !== true) {
    throw new ApiException(
      'Notifications service returned an unexpected response shape',
      response.status,
      null,
    );
  }
  return envelope.data;
}
