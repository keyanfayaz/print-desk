import type { PrintJob } from '../shared/contracts.ts';

// The demo has a synchronous acknowledgement. A real Cloud adapter will need persisted
// dispatch intent and acknowledgement reconciliation before it can be enabled.
export const simulatedPrinter = {
  name: 'Demo printer',
  model: 'Bambu Lab A1',
  mode: 'simulation' as const,
  start(job: Pick<PrintJob, 'id'>) {
    return `sim-${job.id}`;
  },
  progress(job: PrintJob | null) {
    if (!job?.startedAt) return 0;
    const elapsed = Date.now() - new Date(job.startedAt).getTime();
    return Math.round(Math.max(0, Math.min(100, elapsed / (job.estimatedMinutes * 60_000) * 100)));
  },
};
