import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Box, Boxes, Check, ChevronDown, ChevronRight,
  CircleHelp, Clock3, FileBox, HardDrive, Layers3, LayoutGrid, ListOrdered, Monitor, Plus, Printer,
  Search, UploadCloud, Weight, X } from 'lucide-react';
import { materials, maxFileSize, priorities } from '../shared/contracts.ts';
import type { Asset, PrintJob, Priority, Section, Spool, Workshop } from '../shared/contracts.ts';
import { fileUrl, gatewayUrl, openInStudio, update, upload, workshop } from './api.ts';
import { MeshPreview, ModelCanvas } from './mesh-preview.tsx';
import { defaultView, rotate } from './model-view.ts';
import { PrintReview } from './print-review.tsx';

const navigations = [
  { key: 'overview', label: 'Overview', icon: LayoutGrid },
  { key: 'library', label: 'Model library', icon: Boxes },
  { key: 'queue', label: 'Print queue', icon: ListOrdered },
  { key: 'filament', label: 'Filament', icon: Layers3 },
] as const;
const labels: Record<Priority, string> = { high: 'High', normal: 'Normal', low: 'Low' };
const headings = {
  overview: ['Your workshop', 'Prepare models, prioritize prints, and keep track of every spool.'],
  library: ['Model library', 'Browse your models and add sliced plates to the print queue.'],
  queue: ['Print queue', 'Prioritize jobs and review sliced plates before opening them in Bambu Studio.'],
  filament: ['Filament', 'Track what’s left on each spool and see where it went.'],
} as const;
const weight = (grams: number) => `${grams.toLocaleString(undefined, { maximumFractionDigits: 2 })} g`;
const duration = (minutes: number) => minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
const percent = (spool: Spool) => Math.round(spool.remaining * 100 / spool.capacity);
const fileSize = (size: number) => size >= 1_000_000 ? `${(size / 1_000_000).toFixed(1)} MB` : `${Math.ceil(size / 1_000)} KB`;
const dotStyle = (color: string) => ({ '--swatch': color }) as CSSProperties;
const assetTone = (asset: Asset) => {
  if (asset.previewUrl?.includes('bottle-rack')) return 'clay';
  if (asset.previewUrl?.includes('flip-lock')) return 'slate';
  if (asset.previewUrl?.includes('sofa-tray')) return 'sand';
  return 'sage';
};
const modelColors = { sage: '#648775', sand: '#9d8c66', clay: '#ae7960', slate: '#6b85a2' };
const route = () => navigations.find(nav => `#${nav.key}` === window.location.hash)?.key ?? 'overview';

type ModalState =
  | { kind: 'import' | 'spool' }
  | { kind: 'asset'; asset: Asset }
  | { kind: 'review'; job: PrintJob; asset: Asset }
  | { kind: 'start' | 'complete' | 'remove'; job: PrintJob };

function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={event => {
    event.preventDefault();
    close();
  }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="dialog-inner">
      <div className="dialog-heading"><h2 id="dialog-title">{title}</h2>
        <button className="icon-button" onClick={close} aria-label="Close"><X size={19} /></button>
      </div>
      {children}
    </div>
  </dialog>;
}

function SpoolLine({ spool }: { spool: Spool }) {
  return <div className="spool-line">
    <span className="spool-icon" style={dotStyle(spool.color)} aria-hidden="true" />
    <div className="spool-info"><strong>{spool.name}</strong><span>{spool.material}</span></div>
    <div className="spool-level"><strong>{weight(spool.remaining)}</strong>
      <div className="meter" aria-label={`${percent(spool)}% remaining`} role="meter" aria-valuenow={percent(spool)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${percent(spool)}%`, backgroundColor: spool.color }} />
      </div>
    </div>
  </div>;
}

function Artwork({ asset }: { asset: Asset }) {
  return <div className={`artwork ${assetTone(asset)}`}>
    {asset.previewUrl ? <img src={gatewayUrl(asset.previewUrl)} alt="" draggable={false} /> : <FileBox size={40} strokeWidth={1.15} />}
  </div>;
}

function AssetCard({ asset, open, interactive, activate }: {
  asset: Asset; open: () => void; interactive: boolean; activate: () => void;
}) {
  const [view, setView] = useState(defaultView);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const [dragging, setDragging] = useState(false);
  const tone = assetTone(asset);

  return <article className="asset-card">
    <button className={`asset-image artwork ${tone}${dragging ? ' dragging' : ''}`} aria-label={`Open 3D preview of ${asset.name}`}
      onClick={event => { if (!moved.current || event.detail === 0) open(); }}
      onPointerDown={event => {
        moved.current = false;
        if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={event => {
        const start = pointer.current;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (!moved.current && Math.hypot(dx, dy) < 5) return;
        if (!moved.current) {
          moved.current = true;
          setDragging(true);
          activate();
        }
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        setView(previous => rotate(previous, dx, dy));
      }}
      onLostPointerCapture={() => { pointer.current = null; setDragging(false); }}>
      {interactive ? <ModelCanvas asset={asset} view={view} color={modelColors[tone]} fallback={<Artwork asset={asset} />} /> : <Artwork asset={asset} />}
      <span className="format-label">{asset.format}</span>
      <span className="model-badge"><Box size={12} /> 3D</span>
    </button>
    <button className="asset-summary" onClick={open} aria-label={`Open ${asset.name}`}>
      <span><strong>{asset.name}</strong><small>{asset.slice ? `${asset.slice.material} · Sliced plate` : asset.kind === 'sliced' ? 'Sliced archive' : 'Source model'}</small></span>
      <ArrowUpRight size={16} />
    </button>
  </article>;
}

function PrinterCard({ state, complete, openQueue }: { state: Workshop; complete: () => void; openQueue: () => void }) {
  const { printer } = state;
  const active = printer.active;
  const timeElapsed = printer.progress === 100;
  return <section className="printer-card" aria-label="Printer status">
    <div className="printer-grid" aria-hidden="true" />
    <img className="printer-art" src="/images/printer.webp" alt="" />
    <div className="printer-content">
      <div className="printer-label"><Printer size={16} /> PRINTER</div>
      <div className="printer-name"><h2>{printer.name}</h2><span className="printer-status"><span />{active ? (timeElapsed ? 'Ready to finish' : 'Printing') : 'Idle'}</span></div>
      <p className="printer-model">{printer.model}</p>
      {active ? <div className="current-print">
        <div className="current-label"><strong>{active.name}</strong><span>{printer.progress}%</span></div>
        <div className="progress-line" role="progressbar" aria-label="Print progress" aria-valuenow={printer.progress}><span style={{ width: printer.progress + '%' }} /></div>
        <div className="current-footer"><span><Clock3 size={13} />{timeElapsed ? 'Estimate elapsed' : duration(Math.ceil(active.estimatedMinutes * (100 - printer.progress) / 100)) + ' left'}</span>
          <button onClick={complete}>Finish demo print <ArrowRight size={13} /></button></div>
      </div> : <div className="current-print"><div className="current-label"><strong>Ready for the next job</strong></div>
        <div className="current-footer"><button onClick={openQueue}>Open print queue <ArrowRight size={13} /></button></div>
      </div>}
    </div>
  </section>;
}

function SectionLink({ to, children }: { to: Section; children: ReactNode }) {
  return <a className="section-link" href={`#${to}`}>{children} <ArrowRight size={15} /></a>;
}

export function App() {
  const [section, setSection] = useState<Section>(route);
  const [state, setState] = useState<Workshop | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [inlineId, setInlineId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestSequence = useRef(0);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [pendingQueueId, setPendingQueueId] = useState('');
  const isOverview = section === 'overview';

  async function refresh() {
    const sequence = ++requestSequence.current;
    const current = await workshop();
    if (sequence === requestSequence.current) setState(current);
  }

  useEffect(() => {
    function change() {
      setSection(route());
      setSearch('');
      setInlineId(null);
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', change);
    refresh().catch(err => setError(err.message));
    const timer = window.setInterval(() => {
      if (!busyRef.current && !document.hidden) refresh().catch(() => {});
    }, 20_000);
    return () => { window.removeEventListener('hashchange', change); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 4600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function open(value: ModalState) {
    setError('');
    setInlineId(null);
    setPendingQueueId(crypto.randomUUID());
    setModal(value);
  }

  function close() {
    if (busyRef.current) return;
    setModal(null);
    setError('');
  }

  async function action(work: () => Promise<void>, message: string, closeAfter = true) {
    if (busyRef.current) return;
    busyRef.current = true;
    requestSequence.current++;
    setBusy(true);
    setError('');
    try {
      await work();
      if (closeAfter) setModal(null);
      setToast(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const queued = state?.jobs.filter(job => job.status === 'queued') ?? [];
  const active = state?.printer.active;
  const assets = state?.assets.filter(asset => asset.name.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  const completed = state?.jobs.filter(job => job.status === 'completed')
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '')) ?? [];

  function submit(form: (data: FormData) => void) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      form(new FormData(event.currentTarget));
    };
  }
  function importFile(file?: File) {
    if (!file) { setError('Choose an STL or 3MF file.'); return; }
    if (file.size > maxFileSize) { setError('Choose a file under 24 MiB.'); return; }
    void action(async () => {
      await upload(file);
      await refresh();
      window.location.hash = 'library';
    }, 'Model added to your library.');
  }

  const queue = <section className="queue-section" aria-labelledby="queue-heading">
    <div className="section-heading">
      <div className="section-title"><h2 id="queue-heading">{isOverview ? 'Print queue' : 'Up next'}</h2><span className="count">{queued.length}</span></div>
      {isOverview ? <SectionLink to="queue">View queue</SectionLink> : <SectionLink to="library">Browse models</SectionLink>}
    </div>
    {queued.length ? <div className="queue-list">
      {queued.slice(0, isOverview ? 3 : undefined).map((job, index) => {
        const asset = state?.assets.find(item => item.id === job.assetId);
        return <div className="queue-row" key={job.id}>
          <span className="queue-index">{String(index + 1).padStart(2, '0')}</span>
          {asset ? <button className="queue-thumbnail" onClick={() => open({ kind: 'asset', asset })} aria-label={`Preview ${job.name}`}><Artwork asset={asset} /></button> : <span />}
          <div className="job-name"><strong>{job.name}</strong><span>{job.material} <i /> {weight(job.estimatedGrams)}</span></div>
          <div className="job-time"><Clock3 size={14} />{duration(job.estimatedMinutes)}</div>
          <label className={`priority ${job.priority}`}>
            <select aria-label={`Priority for ${job.name}`} value={job.priority} disabled={busy} onChange={event => {
              const priority = event.target.value as Priority;
              void action(async () => { setState(await update(`/queue/${job.id}`, 'PATCH', { priority })); }, 'Priority updated.', false);
            }}>{priorities.map(value => <option key={value} value={value}>{labels[value]}</option>)}</select>
            <ChevronDown size={13} aria-hidden="true" />
          </label>
          {isOverview ? <a className="icon-button row-action" href="#queue" aria-label={`Open queue for ${job.name}`}><ChevronRight size={18} /></a> :
            <div className="queue-actions"><button className="button small" onClick={() => asset && open({ kind: 'review', job, asset })} disabled={!asset || busy}>Review</button>
              <button className="icon-button" aria-label={`Remove ${job.name}`} onClick={() => open({ kind: 'remove', job })}><X size={16} /></button></div>}
        </div>;
      })}
    </div> : <div className="empty"><ListOrdered size={24} /><strong>The queue is empty</strong><p>Open a sliced plate in the library to queue it.</p><SectionLink to="library">Browse models</SectionLink></div>}
  </section>;

  return <div className="shell">
    <aside className="sidebar">
      <a href="#overview" className="brand"><span className="brand-mark"><Layers3 size={22} strokeWidth={2.35} /></span><span>printdesk<span className="brand-period">.</span></span></a>
      <div className="nav-block"><div className="nav-caption">WORKSPACE</div>
        <nav aria-label="Workspace">{navigations.map(({ key, label, icon: Icon }) =>
          <a key={key} href={`#${key}`} className={section === key ? 'selected' : ''} aria-current={section === key ? 'page' : undefined}>
            <Icon size={18} /><span>{label}</span>{key === 'queue' && queued.length > 0 && <b>{queued.length}</b>}
          </a>)}</nav>
      </div>
      <div className="gateway"><div className="gateway-icon"><Monitor size={17} /></div><div><strong>Local gateway</strong><span><i />{state ? 'Connected to this Mac' : 'Connecting…'}</span></div></div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="breadcrumb"><span>Workspace</span><ChevronRight size={14} /><strong>{navigations.find(nav => nav.key === section)?.label}</strong></div>
        <a className="mobile-brand" href="#overview"><span className="brand-mark"><Layers3 size={18} /></span> printdesk<span className="brand-period">.</span></a>
        <span className="demo-badge"><span /> Demo printer status</span>
      </header>
      <main id="main" className="main">
        <div className="page-heading"><div>
          <h1>{headings[section][0]}</h1><p>{headings[section][1]}</p></div>
          {section === 'filament' ? <button className="button primary" onClick={() => open({ kind: 'spool' })}><Plus size={18} /> Add spool</button> :
           <button className="button primary" onClick={() => open({ kind: 'import' })}><Plus size={18} /> Import model</button>}
        </div>
        {!modal && error && <div className="error" role="alert">{error}
          {!state && <button className="button small" onClick={() => { setError(''); refresh().catch(err => setError(err.message)); }}>Retry</button>}</div>}
        {!state && !error && <div className="empty" role="status">Loading your workshop…</div>}
        {state && <>
          {isOverview && <div className="summary-grid">
            <PrinterCard state={state} complete={() => active && open({ kind: 'complete', job: active })} openQueue={() => { window.location.hash = 'queue'; }} />
            <section className="filament-panel">
              <div className="section-heading"><div className="section-title"><h2>Filament</h2><span className="count">{state.spools.length}</span></div>
                <SectionLink to="filament">Inventory</SectionLink></div>
              {state.spools.length ? <div className="spool-list">{state.spools.slice(0, 3).map(spool => <SpoolLine key={spool.id} spool={spool} />)}</div> :
                <p className="table-empty">Add a spool to start tracking filament.</p>}
            </section>
          </div>}
          {section === 'queue' && active && <div className="active-banner"><div className="active-icon"><Printer size={19} /></div>
            <div><strong>{active.name}</strong><span>{state.printer.progress === 100 ? 'Ready to mark complete' : `Simulated print in progress · ${state.printer.progress}%`}</span></div>
            <button className="button" onClick={() => open({ kind: 'complete', job: active })}>Finish demo print</button></div>}
          {(isOverview || section === 'queue') && queue}
          {section === 'queue' && <section><div className="section-heading"><div className="section-title"><h2>Completed</h2><span className="count">{completed.length}</span></div></div>
            <div className="table-card">{completed.length ? completed.map(job => <div className="history-row" key={job.id}>
              <Check size={15} /><strong>{job.name}</strong><span>{job.source === 'external' ? 'External demo job' : 'Queue'}</span></div>) :
              <p className="table-empty">Completed prints will appear here.</p>}</div></section>}
          {(isOverview || section === 'library') && <section aria-labelledby="library-heading" className="library-section">
            <div className="section-heading"><div className="section-title"><h2 id="library-heading">{isOverview ? 'Model library' : 'All models'}</h2><span className="count">{state.assets.length}</span></div>
              {isOverview ? <SectionLink to="library">View library</SectionLink> :
                <label className="search"><Search size={16} /><input aria-label="Search models" placeholder="Search models" value={search} onChange={event => setSearch(event.target.value)} /></label>}</div>
            <div className="asset-grid">{assets.slice(0, isOverview ? 4 : undefined).map(asset =>
              <AssetCard key={asset.id} asset={asset} open={() => open({ kind: 'asset', asset })}
                interactive={inlineId === asset.id} activate={() => setInlineId(asset.id)} />)}</div>
            {!assets.length && <div className="empty"><Search size={23} />{state.assets.length ? <>
              <strong>No matching models</strong><button className="button small" onClick={() => setSearch('')}>Clear search</button>
            </> : <><strong>No models yet</strong><button className="button small" onClick={() => open({ kind: 'import' })}>Import model</button></>}</div>}
          </section>}
          {section === 'filament' && <>
            <section><div className="section-heading"><div className="section-title"><h2>Spools</h2><span className="count">{state.spools.length}</span></div></div>
              <div className="inventory-grid">{state.spools.map(spool => <div className="inventory-card" key={spool.id}>
                <SpoolLine spool={spool} /><div className="inventory-foot"><span>{percent(spool)}% remaining</span><span>{weight(spool.capacity)} capacity</span></div>
              </div>)}</div>{!state.spools.length && <div className="empty"><Layers3 size={23} /><strong>No spools yet</strong></div>}</section>
            <section><div className="section-heading"><div className="section-title"><h2>Usage history</h2><span className="count">{state.usage.length}</span></div></div>
              <div className="table-card">{state.usage.length ? state.usage.map(entry => <div className="history-row" key={entry.jobId}>
                <Weight size={16} /><strong>{entry.jobName}</strong><span>{state.spools.find(spool => spool.id === entry.spoolId)?.name}</span>
                <span>{entry.estimated ? 'Estimated' : 'Recorded'}</span><b>−{weight(entry.grams)}</b>
              </div>) : <p className="table-empty">Filament usage is logged when a print is marked complete.</p>}</div></section>
          </>}
        </>}
        <footer className="page-footer"><HardDrive size={14} /> Stored on this Mac</footer>
      </main>
    </div>
    {toast && <div className="toast" role="status"><Check size={17} />{toast}<button className="icon-button" onClick={() => setToast('')} aria-label="Dismiss message"><X size={16} /></button></div>}
    {modal && <Modal close={close} title={modal.kind === 'asset' || modal.kind === 'review' ? modal.asset.name :
      { import: 'Import model', spool: 'Add spool', start: 'Start demo print', complete: 'Finish demo print', remove: 'Remove queued job' }[modal.kind]}>
      {modal.kind === 'import' && <>
        <p className="dialog-copy">Add an STL or 3MF to your library. Sliced 3MF plates can be queued.</p>
        <label className="dropzone" onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault(); if (!busy) importFile(event.dataTransfer.files[0]);
        }}>
          <UploadCloud size={26} /><strong>{busy ? 'Importing…' : 'Choose a file or drop it here'}</strong><span>STL or 3MF, up to 24 MiB</span>
          <input type="file" accept=".stl,.3mf" aria-label="Choose a model file" disabled={busy} onChange={event => {
            importFile(event.target.files?.[0]); event.target.value = '';
          }} />
        </label>
      </>}
      {modal.kind === 'asset' && <>
        <MeshPreview key={modal.asset.id} asset={modal.asset} tone={assetTone(modal.asset)}
          color={modelColors[assetTone(modal.asset)]} fallback={<Artwork asset={modal.asset} />} />
        <div className="asset-detail"><span>{modal.asset.format} · {fileSize(modal.asset.size)}</span>
          {modal.asset.slice && <span>{modal.asset.slice.material} · {weight(modal.asset.slice.estimatedGrams)} · {duration(modal.asset.slice.estimatedMinutes)}</span>}</div>
        {!modal.asset.slice && <p className="callout"><CircleHelp size={17} />{modal.asset.kind === 'model' ?
          'Import a sliced 3MF to queue this model.' : 'Queueing currently supports single-plate, single-material Bambu slices with usage estimates.'}</p>}
        <form onSubmit={submit(data => {
          const asset = modal.asset;
          void action(async () => {
            setState(await update('/queue', 'POST', { requestId: pendingQueueId, assetId: asset.id, priority: data.get('priority') }));
            window.location.hash = 'queue';
          }, 'Added to the print queue.');
        })}>
          {modal.asset.slice && <label className="field">Queue priority<select name="priority" defaultValue="normal">{priorities.map(value => <option key={value} value={value}>{labels[value]}</option>)}</select></label>}
          <div className="dialog-actions"><a className="button" href={fileUrl(modal.asset.id)} download><ArrowDownToLine size={16} /> Download</a>
            {modal.asset.slice && <button className="button primary" disabled={busy}><Plus size={17} /> Add to queue</button>}</div>
        </form>
      </>}
      {modal.kind === 'review' && <PrintReview key={modal.job.id} jobId={modal.job.id} assetId={modal.asset.id}
        preview={<MeshPreview asset={modal.asset} tone={assetTone(modal.asset)}
          color={modelColors[assetTone(modal.asset)]} fallback={<Artwork asset={modal.asset} />} />}
        busy={busy} canSimulate={!active} simulate={() => open({ kind: 'start', job: modal.job })}
        openStudio={(sha256, printer) => void action(async () => {
          await openInStudio(modal.job.id, sha256, printer);
        }, 'Open requested on the Mac. Review and start in Studio.')}
      />}
      {modal.kind === 'start' && (() => {
        const job = modal.job;
        const eligible = state?.spools.filter(spool => spool.material === job.material && spool.remaining >= job.estimatedGrams) ?? [];
        return <form onSubmit={submit(data => {
          void action(async () => { setState(await update(`/queue/${job.id}/start`, 'POST', { spoolId: data.get('spoolId'), plateClear: data.has('plateClear') })); }, 'Demo print started.');
        })}>
          <p className="dialog-copy"><strong>{job.name}</strong> needs {weight(job.estimatedGrams)} of {job.material}. This is a simulated dispatch.</p>
          {eligible.length ? <label className="field">Assigned spool<select name="spoolId" required>{eligible.map(spool =>
            <option key={spool.id} value={spool.id}>{spool.name} · {weight(spool.remaining)} remaining</option>)}</select></label> :
            <p className="callout"><CircleHelp size={17} />Add a matching spool with enough filament before starting.</p>}
          <label className="checkbox"><input type="checkbox" name="plateClear" required /> I’ve cleared the build plate.</label>
          <div className="dialog-actions"><button type="button" className="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy || !eligible.length || !!active}>Start simulation</button></div>
        </form>;
      })()}
      {modal.kind === 'complete' && <form onSubmit={submit(data => {
        const amount = data.get('actualGrams');
        const payload = amount ? { actualGrams: Number(amount) } : {};
        const jobId = modal.job.id;
        void action(async () => { setState(await update(`/queue/${jobId}/complete`, 'POST', payload)); }, 'Print finished. Filament usage recorded.');
      })}>
        <p className="dialog-copy">Record filament used by <strong>{modal.job.name}</strong>. Leave this blank to deduct the estimate of {weight(modal.job.estimatedGrams)}.</p>
        <label className="field">Actual filament used (g)<input type="number" name="actualGrams" min="0" max="10000" step="0.01" placeholder={String(modal.job.estimatedGrams)} /></label>
        <div className="dialog-actions"><button type="button" className="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy}><Check size={17} /> Mark complete</button></div>
      </form>}
      {modal.kind === 'remove' && <>
        <p className="dialog-copy">Remove <strong>{modal.job.name}</strong> from the queue? Its model will stay in the library.</p>
        <div className="dialog-actions"><button className="button" onClick={close}>Cancel</button>
          <button className="button danger" disabled={busy} onClick={() => {
            const id = modal.job.id;
            void action(async () => { setState(await update(`/queue/${id}`, 'DELETE')); }, 'Job removed from the queue.');
          }}>Remove job</button></div>
      </>}
      {modal.kind === 'spool' && <form onSubmit={submit(data => {
        const input = { name: data.get('name'), material: data.get('material'), color: data.get('color'),
          capacity: Number(data.get('capacity')), remaining: Number(data.get('remaining')) };
        if (input.remaining > input.capacity) { setError('Remaining weight must be at most the spool capacity.'); return; }
        void action(async () => { setState(await update('/spools', 'POST', input)); }, 'Spool added to inventory.');
      })}>
        <label className="field">Spool name<input name="name" required maxLength={64} placeholder="e.g. Forest Green" /></label>
        <div className="form-columns"><label className="field">Material<select name="material">{materials.map(material => <option key={material}>{material}</option>)}</select></label>
          <label className="field">Color<input type="color" name="color" defaultValue="#819989" /></label></div>
        <div className="form-columns"><label className="field">Capacity (g)<input type="number" name="capacity" defaultValue={1000} min={1} max={10000} step="0.01" required /></label>
          <label className="field">Remaining (g)<input type="number" name="remaining" defaultValue={1000} min={0} max={10000} step="0.01" required /></label></div>
        <div className="dialog-actions"><button type="button" className="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy}><Plus size={17} /> Add spool</button></div>
      </form>}
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>}
  </div>;
}
