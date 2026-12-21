import type { Request } from 'express';
import { parseCookies } from './cookies';
import { hashToken, SESSION_COOKIE } from './session';
import type { AuthStore, User } from './store';

/**
 * The signed-in user for a request, or null. Shared by protected routers
 * (auth keeps its own closure; the resumes router and later feature
 * routers read sessions through this helper).
 *
 * Cookie tokens are hashed before lookup — only the hash is stored.
 */
export async function sessionUser(
  store: AuthStore,
  req: Request,
): Promise<User | null> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) {
    return null;
  }
  return store.findSessionUser(hashToken(token));
}
