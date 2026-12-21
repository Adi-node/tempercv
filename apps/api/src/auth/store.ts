/**
 * Identity columns of the users row. The blueprint's login identity is
 * id, google_id, email — google_id never leaves the store's upsert.
 */
export interface User {
  id: string;
  email: string;
}

/**
 * Auth persistence seam. The pg implementation is the real one; the
 * in-memory implementation keeps route tests off Postgres (the P1.2 test
 * convention — DB behavior is proven by the live smoke run instead).
 */
export interface AuthStore {
  /** Create the user, or refresh the email if the Google account's changed. */
  upsertUserByGoogleId(googleId: string, email: string): Promise<User>;
  createSession(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void>;
  /** Expired sessions never sign anyone in. */
  findSessionUser(tokenHash: string): Promise<User | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteExpiredSessions(): Promise<void>;
}
