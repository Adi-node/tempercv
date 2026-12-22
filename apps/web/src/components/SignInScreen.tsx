interface SignInScreenProps {
  /** The raw authError reason the API redirected back with, if any. */
  authError: string | null;
}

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

/**
 * P1.7 — the front door for signed-out visitors, restyled to the Stitch
 * design system (the P1.3 scaffold centered a dark card; the app now has
 * a real look). Sign-in is a plain link: the API owns the whole redirect
 * flow, the SPA just renders where it lands.
 */
export default function SignInScreen({ authError }: SignInScreenProps) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-16">
      <div className="flex flex-col items-center gap-3 text-center">
        <h1 className="text-headline-lg font-semibold tracking-tight text-on-surface">
          Temper<span className="text-primary">CV</span>
        </h1>
        <p className="text-body-lg text-on-surface-variant">
          Roast it. Fix it. Defend it.
        </p>
        <p className="max-w-md text-body-md text-on-surface-variant">
          An honest resume check for students and freshers: what is weak, what
          to fix, and practice defending every line.
        </p>
      </div>
      <a
        href="/api/auth/google"
        className="rounded-lg bg-primary px-5 py-2.5 text-label-lg font-medium text-on-primary transition-colors duration-150 hover:bg-on-primary-fixed-variant"
      >
        Sign in with Google
      </a>
      {authError !== null && (
        <p className="text-body-sm text-error">
          Sign-in failed: {authErrorMessage(authError)}
        </p>
      )}
    </main>
  );
}
