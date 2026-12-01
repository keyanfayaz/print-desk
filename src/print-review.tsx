import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDownToLine, ArrowUpRight, CircleHelp } from 'lucide-react';
import { studioPrinterModels } from '../shared/contracts.ts';
import type { StudioPrinterModel, StudioReview } from '../shared/contracts.ts';
import { fileUrl, studioReview } from './api.ts';

interface Props {
  jobId: string;
  assetId: string;
  preview: ReactNode;
  busy: boolean;
  openStudio: (sha256: string, printer: StudioPrinterModel) => void;
  simulate: () => void;
  canSimulate: boolean;
}

export function PrintReview({ jobId, assetId, preview, busy, openStudio, simulate, canSimulate }: Props) {
  const [review, setReview] = useState<(StudioReview & { studioAvailable: boolean }) | null>(null);
  const [error, setError] = useState('');
  const [printer, setPrinter] = useState<StudioPrinterModel | ''>('');
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    studioReview(jobId, controller.signal).then(setReview).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [jobId]);

  const mismatch = !!printer && !!review && printer !== review.setup.printer;
  const canOpen = !!review?.studioAvailable && !review.issue && !!printer && !mismatch && confirmed;
  const blocked = review?.issue || (review && !review.studioAvailable ? 'Bambu Studio is unavailable on this Mac. You can download the file.' : null);

  return <form onSubmit={event => {
    event.preventDefault();
    if (review && canOpen && printer) openStudio(review.sha256, printer);
  }}>
    {preview}
    {!review && !error && <p className="review-message" role="status">Reading the sliced plate…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {review && <>
      <p className="review-message">Plate {review.slice.plate} · {review.slice.material} · {review.slice.estimatedGrams} g estimated</p>
      <dl className="review-details">
        <div><dt>Sliced for</dt><dd>{review.setup.printer ?? 'Unspecified'}</dd></div>
        <div><dt>Nozzle</dt><dd>{review.setup.nozzleMm ? `${review.setup.nozzleMm} mm` : 'Unverified'}</dd></div>
        <div><dt>Build plate</dt><dd>{review.setup.plateType ?? 'Unspecified'}</dd></div>
        <div><dt>Filament profile</dt><dd>{review.setup.filamentProfile ?? review.slice.material}</dd></div>
        {review.setup.process && <div><dt>Print profile</dt><dd>{review.setup.process}</dd></div>}
        <div><dt>Estimated time</dt><dd>{Math.floor(review.slice.estimatedMinutes / 60)}h {review.slice.estimatedMinutes % 60}m</dd></div>
      </dl>
      {blocked ? <p className="callout"><CircleHelp size={17} />{blocked}</p> : <>
        <label className="field">Printer model<select value={printer} onChange={event => {
          const chosen = studioPrinterModels.find(model => model === event.target.value) ?? '';
          setPrinter(chosen);
          setConfirmed(false);
        }} disabled={busy} required>
          <option value="">Select the model you intend to use</option>
          {studioPrinterModels.map(model => <option key={model}>{model}</option>)}
        </select></label>
        {mismatch && <p className="error" role="alert">Choose the model this plate was sliced for or re-slice for your intended printer.</p>}
        <label className="checkbox"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}
          disabled={!printer || mismatch || busy} /> I’ve reviewed these slice settings.</label>
        <p className="review-message">Studio opens on the Mac. Confirm the physical printer, loaded filament, and clear plate there before starting.</p>
      </>}
    </>}
    <div className="dialog-actions print-review-actions">
      <a className="button" href={fileUrl(assetId)} download><ArrowDownToLine size={16} /> Download</a>
      {canSimulate && <button type="button" className="button" disabled={busy} onClick={simulate}>Simulate</button>}
      <button className="button primary" disabled={!canOpen || busy}>Open in Bambu Studio <ArrowUpRight size={16} /></button>
    </div>
  </form>;
}
