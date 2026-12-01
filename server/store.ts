import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Asset, PrintJob, Priority, Spool, Usage, Workshop } from '../shared/contracts.ts';
import { inspectFile, Problem } from './files.ts';
import { simulatedPrinter } from './printer.ts';

const schema = `
  CREATE TABLE assets (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, filename TEXT NOT NULL,
    format TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL,
    sha256 TEXT NOT NULL UNIQUE, previewPath TEXT, preview BLOB, sliceJson TEXT,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, bytes BLOB NOT NULL
  );
  CREATE TABLE spools (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, material TEXT NOT NULL, color TEXT NOT NULL,
    capacity REAL NOT NULL CHECK (capacity > 0),
    remaining REAL NOT NULL CHECK (remaining >= 0 AND remaining <= capacity)
  );
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY, assetId TEXT NOT NULL REFERENCES assets(id), name TEXT NOT NULL,
    priority TEXT NOT NULL CHECK (priority IN ('high','normal','low')),
    status TEXT NOT NULL CHECK (status IN ('queued','running','completed','removed')),
    material TEXT NOT NULL, estimatedGrams REAL NOT NULL, estimatedMinutes INTEGER NOT NULL,
    spoolId TEXT REFERENCES spools(id), source TEXT NOT NULL CHECK (source IN ('queue','external')),
    dispatchId TEXT UNIQUE, startedAt TEXT, finishedAt TEXT
  );
  CREATE UNIQUE INDEX only_one_running ON jobs(status) WHERE status = 'running';
  CREATE TABLE usage (
    jobId TEXT PRIMARY KEY REFERENCES jobs(id), jobName TEXT NOT NULL,
    spoolId TEXT NOT NULL REFERENCES spools(id), grams REAL NOT NULL CHECK (grams >= 0),
    estimated INTEGER NOT NULL, at TEXT NOT NULL
  );
  PRAGMA user_version = 1;
`;

const assetFields = `id, name, filename, format, kind, size, sha256, createdAt, sliceJson,
  COALESCE(previewPath, CASE WHEN preview IS NOT NULL THEN '/api/v1/assets/' || id || '/preview' END) AS previewUrl`;
type AssetRow = Omit<Asset, 'slice'> & { sliceJson: string | null };

function assetFromRow(row: AssetRow): Asset {
  const { sliceJson, ...asset } = row;
  return { ...asset, slice: sliceJson ? JSON.parse(sliceJson) : null };
}

export class WorkshopStore {
  private db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 0) {
      this.transaction(() => this.db.exec(schema));
    } else if (version !== 1) {
      throw new Error('Unsupported workshop database version.');
    }
  }

  close() {
    this.db.close();
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  snapshot(): Workshop {
    const assets = (this.db.prepare(`SELECT ${assetFields} FROM assets ORDER BY rowid DESC`).all() as unknown as AssetRow[])
      .map(assetFromRow);
    const jobs = this.db.prepare(`SELECT * FROM jobs WHERE status != 'removed'
      ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, rowid`).all() as unknown as PrintJob[];
    const active = jobs.find(job => job.status === 'running') ?? null;
    const spools = this.db.prepare('SELECT * FROM spools ORDER BY rowid').all() as unknown as Spool[];
    const usage = (this.db.prepare('SELECT * FROM usage ORDER BY at DESC').all() as unknown as
      (Omit<Usage, 'estimated'> & { estimated: number })[]).map(row => ({ ...row, estimated: !!row.estimated }));
    return { printer: { name: simulatedPrinter.name, model: simulatedPrinter.model,
      mode: simulatedPrinter.mode, active, progress: simulatedPrinter.progress(active) }, assets, jobs, spools, usage };
  }

  importAsset(filename: string, bytes: Buffer) {
    const parsed = inspectFile(filename, bytes);
    const id = randomUUID();
    const name = filename.replace(/(?:\.gcode)?\.(stl|3mf)$/i, '');
    this.db.prepare(`INSERT INTO assets
      (id, name, filename, format, kind, size, sha256, preview, sliceJson, bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sha256) DO NOTHING`)
      .run(id, name, filename, parsed.format, parsed.kind, parsed.size, parsed.sha256, parsed.preview,
        parsed.slice ? JSON.stringify(parsed.slice) : null, bytes);
    return assetFromRow(this.db.prepare(`SELECT ${assetFields} FROM assets WHERE sha256=?`)
      .get(parsed.sha256) as unknown as AssetRow);
  }

  file(id: string, preview: boolean) {
    const row = this.db.prepare(`SELECT filename, ${preview ? 'preview' : 'bytes'} AS bytes FROM assets WHERE id=?`).get(id);
    if (!row || !(row.bytes instanceof Uint8Array)) throw new Problem(404, 'File not found.');
    return { filename: String(row.filename), bytes: row.bytes };
  }

  queuedPlate(id: string) {
    const row = this.db.prepare(`SELECT assets.filename, assets.sha256, assets.bytes FROM jobs
      JOIN assets ON assets.id = jobs.assetId WHERE jobs.id = ? AND jobs.status = 'queued'`).get(id);
    if (!row || !(row.bytes instanceof Uint8Array)) throw new Problem(409, 'This plate is no longer queued.');
    return { filename: String(row.filename), sha256: String(row.sha256), bytes: Buffer.from(row.bytes) };
  }

  enqueue(id: string, assetId: string, priority: Priority) {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT assetId FROM jobs WHERE id=?').get(id);
      if (existing) {
        if (existing.assetId !== assetId) throw new Problem(409, 'This request already belongs to another model.');
        return;
      }
      const row = this.db.prepare(`SELECT ${assetFields} FROM assets WHERE id=?`).get(assetId) as unknown as AssetRow | undefined;
      if (!row) throw new Problem(404, 'Model not found.');
      const asset = assetFromRow(row);
      if (!asset.slice) throw new Problem(422, 'Add a sliced single-plate, single-material 3MF to queue this model.');
      const { estimatedGrams, material, estimatedMinutes } = asset.slice;
      this.db.prepare(`INSERT INTO jobs (id, assetId, name, priority, status, material, estimatedGrams, estimatedMinutes, source)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, 'queue')`)
        .run(id, assetId, asset.name, priority, material, estimatedGrams, estimatedMinutes);
    });
  }

  changePriority(id: string, priority: Priority) {
    const result = this.db.prepare("UPDATE jobs SET priority=? WHERE id=? AND status='queued'").run(priority, id);
    if (!result.changes) throw new Problem(409, 'Only queued jobs can change priority.');
  }

  remove(id: string) {
    const result = this.db.prepare("UPDATE jobs SET status='removed' WHERE id=? AND status='queued'").run(id);
    if (!result.changes) throw new Problem(409, 'Only queued jobs can be removed.');
  }

  start(id: string, spoolId: string, plateClear: boolean) {
    if (!plateClear) throw new Problem(422, 'Confirm the build plate is clear first.');
    this.transaction(() => {
      const job = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as unknown as PrintJob | undefined;
      if (job?.status === 'running' && job.spoolId === spoolId) return;
      if (job?.status !== 'queued') throw new Problem(409, 'This job is no longer queued.');
      const running = this.db.prepare("SELECT 1 FROM jobs WHERE status='running'").get();
      if (running) throw new Problem(409, 'Finish the active print before starting another.');
      const spool = this.db.prepare('SELECT * FROM spools WHERE id=?').get(spoolId) as unknown as Spool | undefined;
      if (!spool || spool.material !== job.material || spool.remaining < job.estimatedGrams) {
        throw new Problem(422, 'Select a matching spool with enough filament for this job.');
      }
      const dispatchId = simulatedPrinter.start(job);
      this.db.prepare("UPDATE jobs SET status='running', spoolId=?, startedAt=?, dispatchId=? WHERE id=?")
        .run(spoolId, new Date().toISOString(), dispatchId, id);
    });
  }

  complete(id: string, actualGrams?: number) {
    this.transaction(() => {
      const job = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as unknown as PrintJob | undefined;
      if (job?.status === 'completed') return;
      if (job?.status !== 'running' || !job.spoolId) throw new Problem(409, 'This job is no longer running.');
      const grams = actualGrams ?? job.estimatedGrams;
      const at = new Date().toISOString();
      const result = this.db.prepare('UPDATE spools SET remaining=ROUND(remaining-?, 2) WHERE id=? AND remaining>=?')
        .run(grams, job.spoolId, grams);
      if (!result.changes) throw new Problem(422, 'Usage exceeds the remaining weight of this spool.');
      this.db.prepare('INSERT INTO usage (jobId, jobName, spoolId, grams, estimated, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, job.name, job.spoolId, grams, actualGrams === undefined ? 1 : 0, at);
      this.db.prepare("UPDATE jobs SET status='completed', finishedAt=? WHERE id=?").run(at, id);
    });
  }

  addSpool(spool: Omit<Spool, 'id'>) {
    const { name, material, color, capacity, remaining } = spool;
    this.db.prepare('INSERT INTO spools VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), name, material, color, capacity, remaining);
  }

}
