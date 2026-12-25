/**
 * P3.7 — HTML to PDF. Blueprint: "The server builds the PDF with headless
 * Chromium, with real selectable text and clickable links." The HTML is the
 * resume itself, so nothing here logs it.
 */

import puppeteer from 'puppeteer-core';

export interface PdfLaunchOptions {
  executablePath: string;
  headless: boolean;
  args: string[];
  timeout: number;
}

/** The parts of Puppeteer used here, so tests can run without Chromium. */
export interface PdfPage {
  setJavaScriptEnabled(enabled: boolean): Promise<void>;
  setRequestInterception(value: boolean): Promise<void>;
  on(
    event: 'request',
    handler: (request: { abort(): Promise<void> }) => void,
  ): unknown;
  setContent(
    html: string,
    options: { waitUntil: 'load'; timeout: number },
  ): Promise<void>;
  pdf(options: {
    preferCSSPageSize: boolean;
    printBackground: boolean;
    waitForFonts: boolean;
    timeout: number;
  }): Promise<Uint8Array>;
}

export interface PdfBrowser {
  newPage(): Promise<PdfPage>;
  close(): Promise<void>;
  process(): { kill(signal: 'SIGKILL'): unknown } | null;
}

export type PdfLauncher = (options: PdfLaunchOptions) => Promise<PdfBrowser>;

export type PdfRenderer = (html: string) => Promise<Uint8Array>;

export interface PdfRendererOptions {
  launch?: PdfLauncher;
  /** Exports that may wait behind the running one. */
  maxWaiting?: number;
  /** Deadline for one export, launch included. */
  timeoutMs?: number;
  /** How long a browser gets to close before it is killed. */
  closeTimeoutMs?: number;
}

/** Too many exports are already waiting; the caller should retry later. */
export class PdfBusyError extends Error {
  constructor() {
    super('Too many PDF exports are waiting');
    this.name = 'PdfBusyError';
  }
}

export class PdfTimeoutError extends Error {
  constructor() {
    super('PDF export timed out');
    this.name = 'PdfTimeoutError';
  }
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PdfTimeoutError()), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Exports run one at a time to bound memory on a small host. The queue belongs
 * to the renderer, so the app must create only one.
 */
export function createPdfRenderer(
  options: PdfRendererOptions = {},
): PdfRenderer {
  const {
    launch = (o: PdfLaunchOptions): Promise<PdfBrowser> => puppeteer.launch(o),
    maxWaiting = 5,
    timeoutMs = 30_000,
    closeTimeoutMs = 5_000,
  } = options;
  const launchOptions: PdfLaunchOptions = {
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    headless: true,
    // Containers often cannot sandbox; it stays on unless asked otherwise.
    args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
    timeout: timeoutMs,
  };

  /** Never throws, so it cannot hide the export's own error. */
  async function shut(browser: PdfBrowser): Promise<void> {
    try {
      await within(browser.close(), closeTimeoutMs);
    } catch {
      browser.process()?.kill('SIGKILL');
    }
  }

  async function exportOne(html: string): Promise<Uint8Array> {
    let browser: PdfBrowser | undefined;
    let over = false;

    const print = async () => {
      const launched = await launch(launchOptions);
      // A launch that lands after the deadline has no one else to close it.
      if (over) {
        await shut(launched);
        throw new PdfTimeoutError();
      }
      browser = launched;
      const page = await launched.newPage();
      // The HTML is self-contained: no script runs and nothing is fetched.
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        request.abort().catch(() => {});
      });
      await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
      return page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        waitForFonts: true,
        timeout: timeoutMs,
      });
    };

    try {
      return await within(print(), timeoutMs);
    } finally {
      over = true;
      if (browser) await shut(browser);
    }
  }

  let jobs = 0;
  let tail: Promise<unknown> = Promise.resolve();

  return (html) => {
    // One job is running; the rest are waiting.
    if (jobs > maxWaiting) return Promise.reject(new PdfBusyError());
    jobs += 1;
    const job = tail
      .then(() => exportOne(html))
      .finally(() => {
        jobs -= 1;
      });
    tail = job.catch(() => {});
    return job;
  };
}
