export type Section = 'overview' | 'library' | 'queue' | 'filament';
export type Material = 'PLA' | 'PETG' | 'ABS' | 'ASA' | 'TPU' | 'Other';
export type Priority = 'high' | 'normal' | 'low';
export type JobStatus = 'queued' | 'running' | 'completed' | 'removed';

export interface Slice {
  plate: number;
  estimatedGrams: number;
  estimatedMinutes: number;
  material: Material;
}

export const studioPrinterModels = ['Bambu Lab A1', 'Bambu Lab A1 mini'] as const;
export type StudioPrinterModel = (typeof studioPrinterModels)[number];

export interface StudioReview {
  sha256: string;
  filename: string;
  slice: Slice;
  setup: {
    printer: string | null;
    nozzleMm: number | null;
    plateType: string | null;
    process: string | null;
    filamentProfile: string | null;
  };
  issue: string | null;
}

export interface Asset {
  id: string;
  name: string;
  filename: string;
  format: 'STL' | '3MF';
  kind: 'model' | 'sliced';
  size: number;
  sha256: string;
  previewUrl: string | null;
  slice: Slice | null;
  createdAt: string;
}

export interface Spool {
  id: string;
  name: string;
  material: Material;
  color: string;
  capacity: number;
  remaining: number;
}

export interface PrintJob {
  id: string;
  assetId: string;
  name: string;
  priority: Priority;
  status: JobStatus;
  material: Material;
  estimatedGrams: number;
  estimatedMinutes: number;
  spoolId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  source: 'queue' | 'external';
  dispatchId: string | null;
}

export interface Usage {
  jobId: string;
  jobName: string;
  spoolId: string;
  grams: number;
  estimated: boolean;
  at: string;
}

export interface Workshop {
  printer: { name: string; model: string; mode: 'simulation'; active: PrintJob | null; progress: number };
  assets: Asset[];
  jobs: PrintJob[];
  spools: Spool[];
  usage: Usage[];
}

export const materials = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'Other'] as const;
export const priorities = ['high', 'normal', 'low'] as const;
export const maxFileSize = 24 * 1024 * 1024;
