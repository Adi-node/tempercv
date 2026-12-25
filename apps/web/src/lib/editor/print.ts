/**
 * P3.7 — the browser-print fallback: the same template HTML, printed from a
 * hidden frame so the app's own page and styles stay out of it. No scripts
 * run in the frame.
 */
export function printHtml(html: string): void {
  document.getElementById('print-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'print-frame';
  frame.title = 'Resume to print';
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  };
  // Removed on the next print, not on a timer: the dialog may still need it.
  frame.srcdoc = html;
  document.body.append(frame);
}
