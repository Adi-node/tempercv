import type { MeResponse } from '@tempercv/shared';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { getMe, signOut } from './api';
import ResumeView from './components/ResumeView';
import SignInScreen from './components/SignInScreen';
import TopBar from './components/TopBar';
import UploadScreen from './components/UploadScreen';

type MeState =
  | { kind: 'checking' }
  | { kind: 'signedOut' }
  | { kind: 'signedIn'; me: MeResponse }
  | { kind: 'error'; message: string };

type View =
  { screen: 'upload' } | { screen: 'resume'; resumeId: string; title: string };

/**
 * P1.7 — the minimal UI's root: auth state on top (P1.3's flow, kept
 * verbatim), then the upload screen and the resume view behind it.
 * No router, no state library — the locked stack gets none, and P1
 * needs exactly two screens.
 */
export default function App() {
  const [me, setMe] = useState<MeState>({ kind: 'checking' });
  const [view, setView] = useState<View>({ screen: 'upload' });
  // Read once at mount; a sign-out cleans the URL.
  const [authError] = useState(() =>
    new URLSearchParams(window.location.search).get('authError'),
  );

  const refreshMe = useCallback(async () => {
    try {
      const identity = await getMe();
      if (identity === null) {
        setMe({ kind: 'signedOut' });
        return;
      }
      setMe({ kind: 'signedIn', me: identity });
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

  const onSignOut = useCallback((): void => {
    void (async () => {
      await signOut();
      if (authError !== null) {
        // Drop the failure flag so a retry isn't pre-judged by stale UI.
        window.history.replaceState(null, '', window.location.pathname);
      }
      setView({ screen: 'upload' });
      await refreshMe();
    })();
  }, [authError, refreshMe]);

  let body: ReactElement;
  if (me.kind === 'signedIn') {
    body =
      view.screen === 'upload' ? (
        <UploadScreen
          onUploaded={(resumeId, title) =>
            setView({ screen: 'resume', resumeId, title })
          }
        />
      ) : (
        <ResumeView
          resumeId={view.resumeId}
          initialTitle={view.title}
          onUploadAnother={() => setView({ screen: 'upload' })}
        />
      );
  } else if (me.kind === 'error') {
    body = (
      <main className="flex flex-1 items-center justify-center px-6 py-16">
        <p className="text-body-md text-error">
          Auth check failed: {me.message}
        </p>
      </main>
    );
  } else if (me.kind === 'checking') {
    // No sign-in button flash for a user who may already hold a session.
    body = <main className="flex flex-1" />;
  } else {
    body = <SignInScreen authError={authError} />;
  }

  return (
    <div className="flex min-h-screen flex-col bg-background font-sans text-on-surface antialiased">
      <TopBar
        email={me.kind === 'signedIn' ? me.me.user.email : null}
        onSignOut={onSignOut}
      />
      {body}
    </div>
  );
}
