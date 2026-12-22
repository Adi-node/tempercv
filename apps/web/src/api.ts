import type {
  EvidenceResponse,
  EvidenceStatusResponse,
  MeResponse,
  ResumeProfileResponse,
  ResumeUploadResponse,
} from '@tempercv/shared';

/**
 * P1.7 — the web app's thin API layer. Every endpoint the minimal UI
 * touches already validates its own output against a shared Zod schema
 * before responding (the API house rule), so the client casts to the
 * same shared types instead of re-validating. Failures come back as
 * plain human sentences, never raw error objects.
 */

/** The 500-shape every route falls back to: `{ message }`. */
interface PlainMessage {
  message?: string;
}

/** Read the most human sentence a failed response can offer. */
async function readErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as PlainMessage & { code?: string };
    if (typeof body.message === 'string' && body.message.length > 0) {
      return body.message;
    }
  } catch {
    // Not JSON — fall through to the status line.
  }
  return `The server answered HTTP ${res.status}. Please try again.`;
}

/** GET /api/auth/me — null means "not signed in" (the API's 401). */
export async function getMe(): Promise<MeResponse | null> {
  const res = await fetch('/api/auth/me');
  if (res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as MeResponse;
}

/** POST /api/auth/logout — clears the session cookie server-side. */
export async function signOut(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST' });
}

export type UploadResult =
  { ok: true; data: ResumeUploadResponse } | { ok: false; message: string };

/** POST /api/resumes — multipart upload of the one PDF. */
export async function uploadResume(file: File): Promise<UploadResult> {
  const body = new FormData();
  body.append('file', file);
  const res = await fetch('/api/resumes', { method: 'POST', body });
  if (!res.ok) {
    return { ok: false, message: await readErrorMessage(res) };
  }
  return {
    ok: true,
    data: (await res.json()) as ResumeUploadResponse,
  };
}

/**
 * GET /api/resumes/:id — the profile read path: status while extraction
 * is pending, the full profile once ready. Null means the resume is
 * gone (deleted or never existed) — the view says so honestly.
 */
export async function getResumeProfile(
  resumeId: string,
): Promise<ResumeProfileResponse | null> {
  const res = await fetch(`/api/resumes/${resumeId}`);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as ResumeProfileResponse;
}

/** GET /api/resumes/:id/evidence — the finished, tagged evidence rows. */
export async function getEvidence(
  resumeId: string,
): Promise<EvidenceResponse | null> {
  const res = await fetch(`/api/resumes/${resumeId}/evidence`);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as EvidenceResponse;
}

/**
 * POST /api/resumes/:id/evidence/refresh — the blueprint's ONLY re-fetch
 * path ("Later refreshes happen only when the user clicks Refresh
 * evidence, never on a schedule"). Null means the refresh could not be
 * started; the caller reports it and keeps the old rows.
 */
export async function refreshEvidence(
  resumeId: string,
): Promise<EvidenceStatusResponse | null> {
  const res = await fetch(`/api/resumes/${resumeId}/evidence/refresh`, {
    method: 'POST',
  });
  if (!res.ok) {
    return null;
  }
  return (await res.json()) as EvidenceStatusResponse;
}
