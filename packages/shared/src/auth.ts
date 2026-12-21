import { z } from 'zod';

/**
 * Identity as reported by GET /api/auth/me — the P1.3 protected route.
 *
 * From the blueprint (login): "Google sign-in only. No email and password
 * in v1", and the users row is the login identity (id, google_id, email) —
 * so the API hands back exactly id + email, nothing more.
 */
export const MeUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
});

export type MeUser = z.infer<typeof MeUserSchema>;

export const MeResponseSchema = z.object({
  user: MeUserSchema,
});

export type MeResponse = z.infer<typeof MeResponseSchema>;

/** POST /api/auth/logout. */
export const LogoutResponseSchema = z.object({
  ok: z.literal(true),
});

export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;
