import type {
  AcceptSuggestionResponse,
  EditorVersionResponse,
  EvidenceResponse,
  EvidenceStatusResponse,
  HeadlineRequest,
  HeadlineResponse,
  MeResponse,
  ProfileSection,
  ResumeProfileResponse,
  ResumeUploadResponse,
  RoastRunResponse,
  SaveVersionResponse,
  SectionRunEvent,
  SkillsCleanupResponse,
  SuggestionStateResponse,
  TailorResponse,
  Tone,
  VersionListResponse,
  VersionSummary,
} from '@tempercv/shared';
import {
  PARSE_BACK_HEADER,
  type ParseBack,
  ParseBackSchema,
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

export type RoastStartResult =
  { ok: true; data: RoastRunResponse } | { ok: false; message: string };

/**
 * POST /api/resumes/:id/roast — start (or join/cache) a roast with the
 * chosen tone and the optional job description. The server's human
 * sentence comes back verbatim on failure (409 not-ready, 429 the
 * 3/day limit, 400 a bad body).
 */
export async function startRoast(
  resumeId: string,
  input: { tone: Tone; jdText: string | null },
): Promise<RoastStartResult> {
  const res = await fetch(`/api/resumes/${resumeId}/roast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tone: input.tone,
      ...(input.jdText !== null && input.jdText !== ''
        ? { jdText: input.jdText }
        : {}),
    }),
  });
  if (!res.ok) {
    return { ok: false, message: await readErrorMessage(res) };
  }
  return { ok: true, data: (await res.json()) as RoastRunResponse };
}

/**
 * GET /api/resumes/:id/roast/:runId — one run: live progress while
 * running, the report once complete. Null means the run is gone.
 */
export async function getRoastRun(
  resumeId: string,
  runId: string,
): Promise<RoastRunResponse | null> {
  const res = await fetch(`/api/resumes/${resumeId}/roast/${runId}`);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as RoastRunResponse;
}

export type ToneResult =
  { ok: true; data: RoastRunResponse } | { ok: false; message: string };

/**
 * POST /api/resumes/:id/roast/:runId/tone — add a tone's stored
 * rewrites (wording only, never a re-run); the response carries the
 * updated run.
 */
export async function setRoastTone(
  resumeId: string,
  runId: string,
  tone: Tone,
): Promise<ToneResult> {
  const res = await fetch(`/api/resumes/${resumeId}/roast/${runId}/tone`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tone }),
  });
  if (!res.ok) {
    return { ok: false, message: await readErrorMessage(res) };
  }
  return { ok: true, data: (await res.json()) as RoastRunResponse };
}

/** JSON or an Error carrying the server's own sentence. */
async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
  }
  return (await res.json()) as T;
}

/** GET /api/resumes/:id/versions — the base version first. */
export async function listVersions(
  resumeId: string,
): Promise<VersionSummary[]> {
  const res = await fetch(`/api/resumes/${resumeId}/versions`);
  return (await readJson<VersionListResponse>(res)).versions;
}

/** POST /api/resumes/:id/versions — a full copy of the base version. */
export async function copyVersion(resumeId: string): Promise<VersionSummary> {
  const res = await fetch(`/api/resumes/${resumeId}/versions`, {
    method: 'POST',
  });
  return readJson<VersionSummary>(res);
}

export async function getVersion(
  resumeId: string,
  versionId: string,
): Promise<EditorVersionResponse> {
  const res = await fetch(`/api/resumes/${resumeId}/versions/${versionId}`);
  return readJson<EditorVersionResponse>(res);
}

export type SaveVersionResult =
  { result: 'saved'; contentHash: string } | { result: 'conflict' | 'error' };

/** PUT /api/resumes/:id/versions/:versionId — the autosave. */
export async function saveVersion(
  resumeId: string,
  versionId: string,
  input: { sections: ProfileSection[]; baseHash: string },
): Promise<SaveVersionResult> {
  const res = await fetch(`/api/resumes/${resumeId}/versions/${versionId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    return { result: res.status === 409 ? 'conflict' : 'error' };
  }
  const data = (await res.json()) as SaveVersionResponse;
  return { result: 'saved', contentHash: data.contentHash };
}

const versionUrl = (resumeId: string, versionId: string): string =>
  `/api/resumes/${resumeId}/versions/${versionId}`;

const postJson = (url: string, body: unknown = {}): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** P3.7 — the saved version as a PDF, handed to the browser's downloads. */
export async function downloadPdf(
  resumeId: string,
  versionId: string,
): Promise<ParseBack> {
  const res = await fetch(`${versionUrl(resumeId, versionId)}/pdf`);
  if (!res.ok) {
    throw new Error(await readErrorMessage(res));
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'resume.pdf';
  link.click();
  // Revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return readParseBack(res.headers.get(PARSE_BACK_HEADER));
}

/** A missing or unreadable result is "not checked", never a failed download. */
function readParseBack(header: string | null): ParseBack {
  try {
    return ParseBackSchema.parse(
      JSON.parse(decodeURIComponent(header as string)),
    );
  } catch {
    return {
      status: 'unchecked',
      total: 0,
      found: 0,
      missing: [],
      message: null,
    };
  }
}

/** P3.3 — the open suggestion of a version and today's count. */
export async function getSuggestionState(
  resumeId: string,
  versionId: string,
): Promise<SuggestionStateResponse> {
  return readJson(await fetch(`${versionUrl(resumeId, versionId)}/suggestion`));
}

export async function createSuggestion(
  resumeId: string,
  versionId: string,
  input: { itemId: string; bullet: string; findingId?: string },
): Promise<SuggestionStateResponse> {
  return readJson(
    await postJson(`${versionUrl(resumeId, versionId)}/suggestions`, input),
  );
}

/** P3.5 — skills cleanup: code only, nothing is written. */
export async function getSkillsCleanup(
  resumeId: string,
  versionId: string,
): Promise<SkillsCleanupResponse> {
  return readJson(
    await fetch(`${versionUrl(resumeId, versionId)}/skills-cleanup`),
  );
}

/** P3.5 — a headline or summary from the resume's own lines. */
export async function writeHeadline(
  resumeId: string,
  versionId: string,
  input: HeadlineRequest,
): Promise<HeadlineResponse> {
  return readJson(
    await postJson(`${versionUrl(resumeId, versionId)}/headline`, input),
  );
}

/** P3.5 — a reordered copy of this version for one job description. */
export async function tailorResume(
  resumeId: string,
  versionId: string,
  jdText: string,
): Promise<TailorResponse> {
  return readJson(
    await postJson(`${versionUrl(resumeId, versionId)}/tailor`, { jdText }),
  );
}

/** P3.4 — improve a whole section; progress arrives as server-sent events. */
export async function improveSection(
  resumeId: string,
  versionId: string,
  input: { section: number; title: string },
  onProgress: (done: number, total: number) => void,
): Promise<Extract<SectionRunEvent, { type: 'done' }>> {
  const res = await postJson(
    `${versionUrl(resumeId, versionId)}/section-suggestions`,
    input,
  );
  if (!res.ok || !res.body) throw new Error(await readErrorMessage(res));
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      if (!frame.startsWith('data: ')) continue;
      const event = JSON.parse(frame.slice(6)) as SectionRunEvent;
      if (event.type === 'progress') onProgress(event.done, event.total);
      else if (event.type === 'error') throw new Error(event.message);
      else return event;
    }
  }
  throw new Error('The connection dropped. Reload to see what was written.');
}

/** "Try another", Reject, or closing one whose bullet was edited. */
export async function actOnSuggestion(
  resumeId: string,
  versionId: string,
  suggestionId: string,
  action: 'another' | 'reject' | 'stale',
): Promise<SuggestionStateResponse> {
  return readJson(
    await postJson(
      `${versionUrl(resumeId, versionId)}/suggestions/${suggestionId}/${action}`,
    ),
  );
}

export async function acceptSuggestion(
  resumeId: string,
  versionId: string,
  suggestionId: string,
  answers: Record<string, string>,
): Promise<AcceptSuggestionResponse> {
  return readJson(
    await postJson(
      `${versionUrl(resumeId, versionId)}/suggestions/${suggestionId}/accept`,
      { answers },
    ),
  );
}
