import { execFile } from 'node:child_process';
import { rename, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { StudioPrinterModel, StudioReview } from '../shared/contracts.ts';
import { inspectFile, Problem } from './files.ts';

const studioApp = '/Applications/BambuStudio.app';
const exec = promisify(execFile);

export async function studioAvailable() {
  if (process.platform !== 'darwin') return false;
  return (await stat(studioApp).catch(() => null))?.isDirectory() ?? false;
}

interface QueuedPlate {
  filename: string;
  bytes: Buffer;
  sha256: string;
}

export function reviewQueuedPlate(plate: QueuedPlate): StudioReview {
  const parsed = inspectFile(plate.filename, plate.bytes, true);
  if (parsed.sha256 !== plate.sha256) throw new Problem(409, 'The queued file failed its integrity check. Import it again.');
  if (!parsed.slice || !parsed.studio) throw new Problem(422, 'This job needs a sliced, single-plate, single-material Bambu 3MF.');
  return { filename: parsed.filename, sha256: parsed.sha256, slice: parsed.slice, ...parsed.studio };
}

export async function openQueuedPlate(
  staging: string, jobId: string, plate: QueuedPlate,
  confirmation: { sha256: string; printer: StudioPrinterModel; confirmed: boolean },
) {
  const review = reviewQueuedPlate(plate);
  if (!confirmation.confirmed || confirmation.sha256 !== review.sha256) {
    throw new Problem(409, 'Review and confirm the current plate before opening it.');
  }
  if (review.issue) throw new Problem(422, review.issue);
  if (confirmation.printer !== review.setup.printer) {
    throw new Problem(422, 'The selected printer model does not match the slice. Re-slice for that model in Bambu Studio.');
  }
  if (!await studioAvailable()) throw new Problem(503, 'Bambu Studio is unavailable on this Mac.');

  const directory = join(staging, jobId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const pending = await mkdtemp(join(directory, '.staging-'));
  const path = join(directory, plate.filename);
  try {
    const staged = join(pending, plate.filename);
    await writeFile(staged, plate.bytes, { mode: 0o600, flag: 'wx' });
    await rename(staged, path);
  } finally {
    await rm(pending, { recursive: true, force: true });
  }

  try {
    // A file-open request only. Studio handles printer selection and the physical start.
    await exec('/usr/bin/open', ['-a', studioApp, path], { timeout: 12_000 });
  } catch (error) {
    console.error('Studio file open failed:', error instanceof Error ? error.name : 'unknown error');
    throw new Problem(502, 'The Mac could not open Bambu Studio in its desktop session. Download the 3MF to open it manually.');
  }
}
