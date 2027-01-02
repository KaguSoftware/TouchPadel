import { BrowserWindow } from 'electron';
import { receiptJob } from './escpos';
import { bgraToMonochrome } from './raster';
import { networkTransport } from './transport';

/**
 * The rendered-image receipt pipeline (SOW L425-433, design-arch §6.1):
 * renderer-built HTML → hidden offscreen BrowserWindow at the printer's pixel
 * width → capturePage → luminance threshold → GS v 0 bands → transport.
 * Chromium composes the Arabic; the printer only ever sees pixels.
 */

/** 80mm printhead at 203dpi = 576 dots. */
export const RECEIPT_WIDTH_PX = 576;

export interface PrinterConfig {
  host: string;
  port?: number;
}

async function renderToBitmap(html: string): Promise<{ bgra: Buffer; width: number; height: number }> {
  const win = new BrowserWindow({
    show: false,
    width: RECEIPT_WIDTH_PX,
    height: 800,
    webPreferences: {
      // One CSS pixel is one printer dot, whatever scale Windows is set to.
      // Stated rather than left to the default, which was the display's own
      // scale until Electron 42 (a till at 150% then rendered at 864px and
      // was shrunk back to 576, softening the text).
      offscreen: { deviceScaleFactor: 1 },
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // The receipt window is offscreen-rendered, so it must never open a child
  // window and it has
  // no reason to navigate away from its own data: document or attach a webview.
  // The main window's guards (index.ts) do not cover this second window.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const blockNavigation = (event: Electron.Event) => event.preventDefault();
  win.webContents.on('will-navigate', blockNavigation);
  win.webContents.on('will-redirect', blockNavigation);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    // Let fonts settle; the receipt is local text, nothing streams in.
    await new Promise((r) => setTimeout(r, 150));
    // The body's own height: documentElement.scrollHeight is never less than the
    // window's 800, so a short receipt came out mostly blank paper.
    const contentHeight = (await win.webContents.executeJavaScript(
      'Math.ceil(document.body.getBoundingClientRect().bottom)',
    )) as number;
    win.setContentSize(RECEIPT_WIDTH_PX, Math.max(64, Math.min(contentHeight, 20_000)));
    await new Promise((r) => setTimeout(r, 100));
    const image = await win.webContents.capturePage();
    const sized = image.getSize().width === RECEIPT_WIDTH_PX
      ? image
      : image.resize({ width: RECEIPT_WIDTH_PX });
    const { width, height } = sized.getSize();
    return { bgra: sized.toBitmap(), width, height };
  } finally {
    win.destroy();
  }
}

export async function printReceiptHtml(html: string, printer: PrinterConfig): Promise<void> {
  const { bgra, width, height } = await renderToBitmap(html);
  const mono = bgraToMonochrome(bgra, width, height);
  const job = receiptJob(mono.bits, mono.widthBytes, mono.height);
  await networkTransport(printer.host, printer.port ?? 9100).write(job);
}
