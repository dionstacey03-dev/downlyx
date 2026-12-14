const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim() || '';

function normalizeApiBase(value: string): string {
  if (!value) return '';
  try {
    const url = new URL(value);
    const secureProtocol = url.protocol === 'https:' || (!import.meta.env.PROD && url.protocol === 'http:');
    if (!secureProtocol) return '';
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

const API_BASE = normalizeApiBase(configuredBase);

/**
 * Resolve same-origin API paths or an explicitly configured external API host.
 * Configure VITE_API_BASE_URL (e.g. https://api.example.com) at build time
 * when the frontend and Express API are deployed separately.
 */
export function apiUrl(path: string): string {
  if (!path.startsWith('/api/')) {
    throw new Error('apiUrl only accepts /api/ paths.');
  }
  return API_BASE ? `${API_BASE}${path}` : path;
}

export const isApiBaseConfigured = Boolean(API_BASE);
