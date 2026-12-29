/**
 * An address safe to report to dev monitoring: no query, no hash, and the table and match
 * tokens masked. `/t/{token}` and `/m/{token}` carry credentials, and `?ref=` a payment
 * reference. Used by the server's error hook (instrumentation.ts) and the browser's reports
 * (src/lib/monitoring.ts).
 */
export function maskPath(path: string): string {
  const bare = path.split(/[?#]/)[0] ?? '';
  return bare.replace(/\/(t|m)\/[^/]+/g, '/$1/[token]');
}
