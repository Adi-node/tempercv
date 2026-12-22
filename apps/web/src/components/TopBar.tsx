interface TopBarProps {
  /** The signed-in identity's email; absent on the sign-in screen. */
  email: string | null;
  onSignOut: () => void;
}

/**
 * P1.7 — the shared top bar from both Stitch screens: wordmark left,
 * identity + sign-out right. One accent span, nothing else.
 */
export default function TopBar({ email, onSignOut }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 w-full border-b border-outline-variant bg-surface-container-lowest">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between px-6 py-3 md:px-8">
        <span className="flex items-center text-headline-sm font-semibold tracking-tight text-on-surface">
          <span>Temper</span>
          <span className="text-primary">CV</span>
        </span>
        {email !== null && (
          <div className="flex items-center gap-3">
            <span className="hidden text-body-sm text-on-surface-variant sm:inline">
              {email}
            </span>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-lg px-3 py-1.5 text-label-lg font-medium text-on-surface-variant transition-colors duration-150 hover:bg-surface-container hover:text-on-surface"
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
