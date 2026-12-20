import { z } from 'zod';

/**
 * Shape of GET /health on the API.
 *
 * From the blueprint (shared foundation): every LLM response and API payload
 * crosses a boundary as Zod-validated JSON. The scaffold starts that habit
 * with the one endpoint P1.1 ships, so web and api agree on its shape.
 */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string().min(1),
  time: z.iso.datetime(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
