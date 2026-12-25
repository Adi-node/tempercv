import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { listMigrationFiles, migrationId, pendingMigrations } from './migrate';

describe('migrationId', () => {
  it('strips the .sql extension', () => {
    expect(migrationId('0001_init.sql')).toBe('0001_init');
  });

  it('leaves ids without the extension untouched', () => {
    expect(migrationId('0002_next')).toBe('0002_next');
  });
});

describe('pendingMigrations', () => {
  it('keeps order and drops already-applied ids', () => {
    const files = ['0002_two.sql', '0001_one.sql', '0003_three.sql'];
    const applied = new Set(['0001_one']);

    expect(pendingMigrations(applied, files)).toEqual([
      '0002_two.sql',
      '0003_three.sql',
    ]);
  });

  it('returns nothing when everything is applied', () => {
    const files = ['0001_one.sql'];
    const applied = new Set(['0001_one']);

    expect(pendingMigrations(applied, files)).toEqual([]);
  });

  it('returns everything on a fresh database', () => {
    const files = ['0001_one.sql', '0002_two.sql'];

    expect(pendingMigrations(new Set(), files)).toEqual([
      '0001_one.sql',
      '0002_two.sql',
    ]);
  });
});

describe('listMigrationFiles', () => {
  it('lists only .sql files, sorted', () => {
    // The real migrations directory: P1.2's init, P1.3's sessions table,
    // P1.4's resumes.parse_result column, P1.5's profile-extraction
    // plumbing, P1.6's per-source evidence fetch status.
    const dir = fileURLToPath(new URL('../../migrations', import.meta.url));

    expect(listMigrationFiles(dir)).toEqual([
      '0001_init.sql',
      '0002_sessions.sql',
      '0003_resume_parse.sql',
      '0004_profile_extract.sql',
      '0005_evidence_status.sql',
      '0006_roast_run_tones.sql',
      '0007_suggestion_reason.sql',
      '0008_section_suggestions.sql',
      '0009_suggestion_fix_direction.sql',
    ]);
  });
});
