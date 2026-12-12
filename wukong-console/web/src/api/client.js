let csrfToken = '';

export function setCsrf(token) {
  csrfToken = token || '';
}

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function api(path, options = {}) {
  const method = options.method || 'GET';
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !options.rawBody && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (!['GET', 'HEAD'].includes(method) && !options.noCsrf && csrfToken) {
    headers['x-csrf-token'] = csrfToken;
  }
  const res = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? (options.rawBody ? options.body : JSON.stringify(options.body)) : undefined,
  });
  if (options.blob) {
    if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status, null);
    return res.blob();
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('auth-expired'));
  }
  if (!res.ok) {
    throw new ApiError((data && (data.error || data.detail || data.message)) || `HTTP ${res.status}`, res.status, data);
  }
  return data;
}

export function download(path) {
  window.open(path, '_blank');
}
