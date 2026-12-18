import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs before each e2e file imports the app. ConfigModule reads the
// environment when AppModule is imported, so settings changed later (e.g. in
// beforeAll) are ignored and the `.env` values would apply instead.

// The suites register their own throwaway host accounts against a database
// that may already have one, so sign-up must stay open here.
process.env.ALLOW_REGISTRATION = 'true';
// Never touch the real storage folder or reconcile the real jobs.
const storageRoot = mkdtempSync(join(tmpdir(), 'karaoke-e2e-'));
process.env.STORAGE_ROOT = storageRoot;
process.env.STORAGE_SWEEP_INTERVAL_MS = '0';
process.env.RECONCILE_INTERVAL_MS = '0';

afterAll(() => rmSync(storageRoot, { recursive: true, force: true }));
