import type { AuthStore, User } from './store';

interface StoredUser extends User {
  googleId: string;
}

export interface MemoryAuthStore extends AuthStore {
  /** Test assertions only: googleId → user. */
  readonly users: ReadonlyMap<string, User>;
  /** Test assertions only: tokenHash → session. */
  readonly sessions: ReadonlyMap<string, { userId: string; expiresAt: Date }>;
}

/** In-memory AuthStore for route tests — no Postgres, real Date semantics. */
export function memoryAuthStore(): MemoryAuthStore {
  const users = new Map<string, StoredUser>();
  const sessions = new Map<string, { userId: string; expiresAt: Date }>();

  return {
    users,
    sessions,

    async upsertUserByGoogleId(googleId: string, email: string): Promise<User> {
      const existing = users.get(googleId);
      const user: StoredUser = existing
        ? { ...existing, email }
        : { id: crypto.randomUUID(), googleId, email };
      users.set(googleId, user);
      return { id: user.id, email: user.email };
    },

    async createSession(
      userId: string,
      tokenHash: string,
      expiresAt: Date,
    ): Promise<void> {
      sessions.set(tokenHash, { userId, expiresAt });
    },

    async findSessionUser(tokenHash: string): Promise<User | null> {
      const session = sessions.get(tokenHash);
      if (!session || session.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      for (const user of users.values()) {
        if (user.id === session.userId) {
          return { id: user.id, email: user.email };
        }
      }
      return null;
    },

    async deleteSession(tokenHash: string): Promise<void> {
      sessions.delete(tokenHash);
    },

    async deleteExpiredSessions(): Promise<void> {
      for (const [tokenHash, session] of sessions) {
        if (session.expiresAt.getTime() <= Date.now()) {
          sessions.delete(tokenHash);
        }
      }
    },
  };
}
