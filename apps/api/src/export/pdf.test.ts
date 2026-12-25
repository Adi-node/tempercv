import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPdfRenderer,
  PdfBusyError,
  type PdfLauncher,
  PdfTimeoutError,
} from './pdf';

const bytes = new Uint8Array([1, 2, 3]);

/** A launcher whose browsers record their calls; `print` can be overridden. */
function fakeChromium(print: (html: string) => Promise<Uint8Array> | null) {
  const browsers: {
    page: ReturnType<typeof fakePage>;
    close: ReturnType<typeof vi.fn<() => Promise<void>>>;
    kill: ReturnType<typeof vi.fn>;
  }[] = [];

  function fakePage() {
    let html = '';
    return {
      setJavaScriptEnabled: vi.fn(async (_: boolean) => {}),
      setRequestInterception: vi.fn(async (_: boolean) => {}),
      on: vi.fn(),
      setContent: vi.fn(async (content: string) => {
        html = content;
      }),
      pdf: vi.fn(async (_: object) => (await print(html)) ?? bytes),
    };
  }

  const launch = vi.fn<PdfLauncher>(async () => {
    const page = fakePage();
    const close = vi.fn(async () => {});
    const kill = vi.fn();
    browsers.push({ page, close, kill });
    return { newPage: async () => page, close, process: () => ({ kill }) };
  });

  return { launch, browsers };
}

function gate() {
  let open = () => {};
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, closed };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createPdfRenderer', () => {
  it('prints with scripts and network off, then closes the browser', async () => {
    vi.stubEnv('CHROMIUM_PATH', '');
    vi.stubEnv('CHROMIUM_NO_SANDBOX', '');
    const { launch, browsers } = fakeChromium(() => null);

    await expect(createPdfRenderer({ launch })('<p>hi</p>')).resolves.toBe(
      bytes,
    );

    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        executablePath: '/usr/bin/chromium',
        args: [],
      }),
    );
    const [{ page, close }] = browsers;
    expect(page.setJavaScriptEnabled).toHaveBeenCalledWith(false);
    expect(page.setRequestInterception).toHaveBeenCalledWith(true);
    const abort = vi.fn(async () => {});
    page.on.mock.calls[0]?.[1]({ abort });
    expect(abort).toHaveBeenCalled();
    expect(page.setContent).toHaveBeenCalledWith(
      '<p>hi</p>',
      expect.anything(),
    );
    expect(page.pdf).toHaveBeenCalledWith(
      expect.objectContaining({
        preferCSSPageSize: true,
        printBackground: true,
        waitForFonts: true,
      }),
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('reads the path and the sandbox switch from the environment', async () => {
    vi.stubEnv('CHROMIUM_PATH', '/opt/chrome');
    vi.stubEnv('CHROMIUM_NO_SANDBOX', '1');
    const { launch } = fakeChromium(() => null);

    await createPdfRenderer({ launch })('x');

    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        executablePath: '/opt/chrome',
        args: ['--no-sandbox'],
      }),
    );
  });

  it('runs one export at a time', async () => {
    const first = gate();
    const { launch } = fakeChromium((html) =>
      html === 'a' ? first.closed.then(() => bytes) : null,
    );
    const render = createPdfRenderer({ launch });

    const a = render('a');
    const b = render('b');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(launch).toHaveBeenCalledTimes(1);

    first.open();
    await Promise.all([a, b]);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('closes the browser on failure and moves on to the next', async () => {
    const { launch, browsers } = fakeChromium((html) =>
      html === 'bad' ? Promise.reject(new Error('crash')) : null,
    );
    const render = createPdfRenderer({ launch });

    const bad = render('bad');
    const good = render('good');

    await expect(bad).rejects.toThrow('crash');
    await expect(good).resolves.toBe(bytes);
    expect(browsers[0]?.close).toHaveBeenCalledOnce();
  });

  it('rejects once five are waiting, and accepts again later', async () => {
    const first = gate();
    const { launch } = fakeChromium(() => first.closed.then(() => bytes));
    const render = createPdfRenderer({ launch });

    const accepted = Array.from({ length: 6 }, () => render('x'));
    await expect(render('x')).rejects.toBeInstanceOf(PdfBusyError);

    first.open();
    await Promise.all(accepted);
    await expect(render('x')).resolves.toBe(bytes);
  });

  it('gives up on a hung export and kills a browser that will not close', async () => {
    const { launch, browsers } = fakeChromium((html) =>
      html === 'hang' ? new Promise<Uint8Array>(() => {}) : null,
    );
    const render = createPdfRenderer({
      launch: async (options) => {
        const browser = await launch(options);
        if (browsers.length === 1) {
          browser.close = () => new Promise<void>(() => {});
        }
        return browser;
      },
      timeoutMs: 20,
      closeTimeoutMs: 20,
    });

    const hung = render('hang');
    const next = render('next');

    await expect(hung).rejects.toBeInstanceOf(PdfTimeoutError);
    await expect(next).resolves.toBe(bytes);
    expect(browsers[0]?.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('closes a browser that launches after the deadline', async () => {
    const slow = gate();
    const { launch, browsers } = fakeChromium(() => null);
    const render = createPdfRenderer({
      launch: async (options) => {
        await slow.closed;
        return launch(options);
      },
      timeoutMs: 20,
    });

    await expect(render('x')).rejects.toBeInstanceOf(PdfTimeoutError);
    slow.open();

    await vi.waitFor(() => expect(browsers[0]?.close).toHaveBeenCalled());
    expect(browsers[0]?.page.setContent).not.toHaveBeenCalled();
  });
});

const chromium = process.env.CHROMIUM_PATH || '/usr/bin/chromium';

describe.skipIf(!existsSync(chromium))('with real Chromium', () => {
  it('returns a PDF', { timeout: 60_000 }, async () => {
    const pdf = await createPdfRenderer()(
      '<!doctype html><p><a href="https://example.com/">A link</a></p>',
    );
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe('%PDF-');
  });
});
