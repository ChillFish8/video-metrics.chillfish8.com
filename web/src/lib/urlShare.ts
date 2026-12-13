export const MAX_SHARE_FRAGMENT_BYTES = 4096;
export const SHARE_FRAGMENT_PREFIX = '#d=';

function readParamFromRaw(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.startsWith('d=')) {
    const rest = trimmed.slice(2);
    const ampIndex = rest.indexOf('&');
    const token = ampIndex === -1 ? rest : rest.slice(0, ampIndex);
    const cleaned = token.trim();
    return cleaned.length > 0 ? cleaned : null;
  }

  const params = new URLSearchParams(trimmed);
  const value = params.get('d')?.trim() ?? '';
  return value.length > 0 ? value : null;
}

/** Reads the compact share payload from `#d=` first, falling back to `?d=`. */
export function extractSharePayloadFromUrl(hash?: string, search?: string): string | null {
  const effectiveHash = hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const hashBody = effectiveHash.startsWith('#') ? effectiveHash.slice(1) : effectiveHash;
  const fromHash = readParamFromRaw(hashBody);
  if (fromHash !== null) {
    return fromHash;
  }

  const effectiveSearch = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const searchBody = effectiveSearch.startsWith('?') ? effectiveSearch.slice(1) : effectiveSearch;
  return readParamFromRaw(searchBody);
}

export function buildShareFragment(encoded: string): string {
  return `${SHARE_FRAGMENT_PREFIX}${encoded}`;
}

export function buildShareUrl(encoded: string, baseHref?: string): string {
  const href =
    baseHref ?? (typeof window !== 'undefined' ? window.location.href : 'https://video-metrics.chillfish8.com/');
  const url = new URL(href);
  url.searchParams.delete('d');
  url.hash = buildShareFragment(encoded);
  return url.toString();
}

export function writeShareHashToHistory(encoded: string | null): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') {
    return;
  }

  const url = new URL(window.location.href);
  url.searchParams.delete('d');
  url.hash = encoded ? buildShareFragment(encoded) : '';
  window.history.replaceState(null, '', url.toString());
}

export function clearShareHashFromHistory(): void {
  writeShareHashToHistory(null);
}
