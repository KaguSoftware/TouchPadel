import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';
import { buildOperatorCsp, withOperatorCsp } from '../../csp';

const directive = (csp: string, name: string) =>
  csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

describe('the operator content rule', () => {
  const csp = buildOperatorCsp({ supabaseUrl: 'https://abc.supabase.co', inlineScripts: [] });

  it('runs only our own scripts', () => {
    expect(directive(csp, 'script-src')).toBe("script-src 'self'");
  });

  it('talks to our project only, sockets included', () => {
    expect(directive(csp, 'connect-src')).toBe("connect-src 'self' data: blob: https://abc.supabase.co wss://abc.supabase.co");
  });

  it('uses a plain socket for a local stack', () => {
    expect(buildOperatorCsp({ supabaseUrl: 'http://127.0.0.1:54321/', inlineScripts: [] })).toContain('ws://127.0.0.1:54321;');
  });

  it("allows index.html's theme script by its hash, whatever the line endings", () => {
    const html = indexHtml.replace(/\r\n/g, '\n');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const hash = `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
    expect(withOperatorCsp(html, 'https://abc.supabase.co')).toContain(hash);
    expect(withOperatorCsp(html.replace(/\n/g, '\r\n'), 'https://abc.supabase.co')).toContain(hash);
  });

  it('comes before any script', () => {
    const out = withOperatorCsp(indexHtml, 'https://abc.supabase.co');
    expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf('<script'));
  });
});
