import type { HealthResponse } from '@tempercv/shared';
import { useEffect, useState } from 'react';

type ApiState =
  | { kind: 'loading' }
  | { kind: 'ok'; health: HealthResponse }
  | { kind: 'error'; message: string };

export default function App() {
  const [api, setApi] = useState<ApiState>({ kind: 'loading' });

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
      </div>
    </main>
  );
}
