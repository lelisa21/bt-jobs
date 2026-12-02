export type Session = { user: { id: string; email: string; role: 'admin' | 'viewer' }; csrfToken: string };
let csrfToken = '';
const API_BASE = (import.meta.env.VITE_API_BASE || '/api').replace(/\/$/, '');
export class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) headers.set('x-csrf-token', csrfToken);
  let response: Response;
  try { response = await fetch(`${API_BASE}${path}`, { ...options, method, headers, credentials: 'include' }); }
  catch { throw new ApiError(0, 'The server is waking up or unavailable. Retrying may help.'); }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.error || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export async function getSession(): Promise<Session> {
  const result = await api<Session>('/auth/me'); csrfToken = result.csrfToken; return result;
}
export async function login(email: string, password: string): Promise<Session> {
  const result = await api<Session>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  csrfToken = result.csrfToken; return result;
}
export async function logout() { await api('/auth/logout', { method: 'POST', body: '{}' }); csrfToken = ''; }
