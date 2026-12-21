/**
 * Minimal cookie-header parser.
 *
 * Express 5 no longer fills req.cookies, and the locked stack avoids new
 * dependencies (no cookie-parser), so the few cookies we set are parsed
 * here. They are always simple base64url tokens we issued ourselves — never
 * quoted, never encoded — so name/value splitting is all that is needed.
 */
export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  if (!header) {
    return {};
  }
  const cookies: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      continue; // no '=' (or an empty name): junk, and cookies are not critical input
    }
    const name = part.slice(0, eq).trim();
    if (name !== '') {
      cookies[name] = part.slice(eq + 1).trim();
    }
  }
  return cookies;
}
