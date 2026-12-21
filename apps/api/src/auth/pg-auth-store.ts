import type { Pool } from 'pg';
import type { AuthStore, User } from './store';

/** Plain SQL over the pg Pool (locked stack: no ORM anywhere). */
export function pgAuthStore(db: Pool): AuthStore {
  return {
    async upsertUserByGoogleId(googleId: string, email: string): Promise<User> {
      // google_id is the stable identity (UNIQUE); the email follows the
      // Google account. users.email is also UNIQUE: a Google account moving
      // onto an email already owned by another row would violate it — in
      // dev that surfaces as a 500 rather than a silent identity merge.
      const { rows } = await db.query<{ id: string; email: string }>(
        `insert into users (google_id, email) values ($1, $2)
         on conflict (google_id) do update set email = excluded.email
         returning id, email`,
        [googleId, email],
      );
      return rows[0];
    },

    async createSession(
      userId: string,
      tokenHash: string,
      expiresAt: Date,
    ): Promise<void> {
      await db.query(
        'insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)',
        [userId, tokenHash, expiresAt],
      );
    },

    async findSessionUser(tokenHash: string): Promise<User | null> {
      const { rows } = await db.query<{ id: string; email: string }>(
        `select u.id, u.email
         from sessions s
         join users u on u.id = s.user_id
         where s.token_hash = $1 and s.expires_at > now()
         limit 1`,
        [tokenHash],
      );
      return rows[0] ?? null;
    },

    async deleteSession(tokenHash: string): Promise<void> {
      await db.query('delete from sessions where token_hash = $1', [tokenHash]);
    },

    async deleteExpiredSessions(): Promise<void> {
      await db.query('delete from sessions where expires_at < now()');
    },
  };
}
