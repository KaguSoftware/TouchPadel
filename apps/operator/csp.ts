import { createHash } from 'node:crypto';

/**
 * The content rule (CSP) of the built operator app: which scripts may run and
 * which servers it may talk to. The packaged app is opened from disk, where
 * there are no response headers, so it travels as a <meta> tag that
 * vite.config.ts writes into the built index.html. `vite dev` has none: its
 * hot reload needs inline scripts.
 *
 *   script-src   our own files and the theme script in index.html, by hash. No
 *                eval, no other inline script, nothing from the network.
 *   connect-src  our Supabase project, over https and its realtime socket.
 *   style-src    'unsafe-inline': React style attributes and ThemeProvider's
 *                own <style>. Styles cannot run code.
 *   img/media    the project's storage, plus previews of a picked file (blob:)
 *                and inline images (data:).
 */
export function buildOperatorCsp(opts: { supabaseUrl: string; inlineScripts: readonly string[] }): string {
  const { origin, protocol, host } = new URL(opts.supabaseUrl);
  const socket = `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`;
  const hashes = opts.inlineScripts.map((s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`);
  return [
    `default-src 'self'`,
    ['script-src', `'self'`, ...hashes].join(' '),
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: ${origin}`,
    `media-src 'self' data: blob: ${origin}`,
    `font-src 'self' data:`,
    `connect-src 'self' data: blob: ${origin} ${socket}`,
    `worker-src 'self' blob:`,
    `frame-src 'self'`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ');
}

/** The built index.html with the rule as the first thing in <head>, before any script. */
export function withOperatorCsp(html: string, supabaseUrl: string): string {
  // Browsers hash an inline script after newlines are normalised to \n.
  const text = html.replace(/\r\n?/g, '\n');
  const inlineScripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${buildOperatorCsp({ supabaseUrl, inlineScripts })}" />`;
  return text.replace('<head>', `<head>\n    ${meta}`);
}
