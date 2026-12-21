import type { HealthResponse, MeResponse } from '@tempercv/shared';
import { useCallback, useEffect, useState } from 'react';

type ApiState =
  | { kind: 'loading' }
  | { kind: 'ok'; health: HealthResponse }
  | { kind: 'error'; message: string };

type MeState =
  | { kind: 'checking' }
  | { kind: 'signedOut' }
  | { kind: 'signedIn'; me: MeResponse }
  | { kind: 'error'; message: string };

/** One human line for the authError values the API redirects back with. */
function authErrorMessage(reason: string): string {
  switch (reason) {
    case 'state_mismatch':
      return 'that sign-in attempt expired or was tampered with — try again';
    case 'google_access_denied':
      return 'access was declined at the Google consent screen';
    case 'exchange_failed':
      return 'Google did not complete the sign-in — check the client secret and the registered redirect URI, then try again';
    case 'missing_code':
      return 'Google returned no authorization code — try again';
    default:
      return reason;
  }
}

export default function App() {
  const [api, setApi] = useState<ApiState>({ kind: 'loading' });
  const [me, setMe] = useState<MeState>({ kind: 'checking' });
  // Read once at mount; a later sign-out cleans the URL.
  const [authError] = useState(() =>
    new URLSearchParams(window.location.search).get('authError'),
  );

  const refreshMe = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      if (res.status === 401) {
        setMe({ kind: 'signedOut' });
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      setMe({ kind: 'signedIn', me: (await res.json()) as MeResponse });
    } catch (err: unknown) {
      setMe({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    let cancelled = false;

    fetch('/health')
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as Promise<HealthResponse>;
      })
      .then((health) => {
        if (!cancelled) {
          setApi({ kind: 'ok', health });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setApi({
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const signOut = async (): Promise<void> => {
    await fetch('/api/auth/logout', { method: 'POST' });
    if (authError) {
      // Drop the failure flag so a retry isn't pre-judged by stale UI.
      window.history.replaceState(null, '', window.location.pathname);
    }
    await refreshMe();
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-100">
      <div className="space-y-3 text-center">
        <h1 className="text-4xl font-bold tracking-tight">TemperCV</h1>
        <p className="text-sm text-slate-400">Roast it. Fix it. Defend it.</p>
        <p className="text-xs text-slate-500">
          {api.kind === 'loading' && 'API: connecting…'}
          {api.kind === 'ok' && (
            <span>
              <span className="mr-1 inline-block size-2 rounded-full bg-emerald-400 align-middle" />
              API: {api.health.status} — {api.health.service}
            </span>
          )}
          {api.kind === 'error' && (
            <span>
              <span className="mr-1 inline-block size-2 rounded-full bg-red-400 align-middle" />
              API unreachable: {api.message}
            </span>
          )}
        </p>
        <div className="pt-4">
          {me.kind === 'checking' && (
            <p className="text-sm text-slate-500">Checking sign-in…</p>
          )}
          {me.kind === 'signedOut' && (
            <a
              href="/api/auth/google"
              className="inline-block rounded-md bg-slate-100 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-white"
            >
              Sign in with Google
            </a>
          )}
          {me.kind === 'signedIn' && (
            <div className="space-y-2">
              <p className="text-sm text-slate-300">
                Signed in as{' '}
                <span className="font-medium">{me.me.user.email}</span>
              </p>
              <button
                type="button"
                onClick={() => void signOut()}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800"
              >
                Sign out
              </button>
            </div>
          )}
          {me.kind === 'error' && (
            <p className="text-sm text-red-400">
              Auth check failed: {me.message}
            </p>
          )}
          {authError && me.kind !== 'signedIn' && (
            <p className="text-sm text-red-400">
              Sign-in failed: {authErrorMessage(authError)}
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
