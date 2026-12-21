import { z } from 'zod';

/**
 * Postgres state as reported by GET /health (P1.2). `migrations` counts rows
 * in schema_migrations; `error` carries the Postgres message when down.
 */
export const DbHealthSchema = z.object({
  status: z.enum(['up', 'down']),
  migrations: z.number().int().optional(),
  error: z.string().optional(),
});

export type DbHealth = z.infer<typeof DbHealthSchema>;

/**
 * Shape of GET /health on the API.
 *
 * From the blueprint (shared foundation): every LLM response and API payload
 * crosses a boundary as Zod-validated JSON. The scaffold starts that habit
 * with the one endpoint P1.1 ships, so web and api agree on its shape.
 *
 * P1.2 adds the optional `db` section: present only when the API is wired to
 * Postgres (absent in tests that build the app without a pool).
 */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  time: z.iso.datetime(),
  db: DbHealthSchema.optional(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
