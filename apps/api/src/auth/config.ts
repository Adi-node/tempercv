export const DEFAULT_REDIRECT_URI =
  'http://localhost:3000/api/auth/google/callback';
export const DEFAULT_WEB_ORIGIN = 'http://localhost:5173';

export interface AuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Where the browser is sent after the OAuth callback (the web app). */
  webOrigin: string;
}

/**
 * Google OAuth settings from the environment; null when the client id or
 * secret is missing. The P1.2 lesson applies: a missing dependency never
 * takes the API down — it boots, /health stays green, and the sign-in
 * routes answer 503 with the fix.
 *
 * Defaults keep dev identical to .env.example / docker-compose.
 */
export function getAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  return {
    clientId,
    clientSecret,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI,
    webOrigin: (env.WEB_ORIGIN?.trim() || DEFAULT_WEB_ORIGIN).replace(
      /\/+$/,
      '',
    ),
  };
}
