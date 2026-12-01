import { useEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import type { Asset } from '../shared/contracts.ts';
import { fileUrl } from './api.ts';
import { defaultView, rotate, zoom } from './model-view.ts';
import type { ModelView } from './model-view.ts';

type Frame = ReturnType<typeof import('./render-model.ts')['renderModel']>;

interface CanvasProps {
  asset: Asset;
  color: string;
  view: ModelView;
  fallback: ReactNode;
  onView?: (change: (view: ModelView) => ModelView) => void;
}

export function ModelCanvas({ asset, color, view, fallback, onView }: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const currentView = useRef(view);
  const scheduleDraw = useRef<() => void>(() => {});
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const { id, format, name } = asset;

  useEffect(() => {
    const element = canvas.current!;
    const controller = new AbortController();
    let frame: Frame | undefined;
    let animation = 0;

    function queueDraw() {
      if (!frame || animation) return;
      animation = requestAnimationFrame(() => {
        animation = 0;
        const { clientWidth, clientHeight } = element;
        if (clientWidth && clientHeight) frame?.draw(currentView.current, clientWidth, clientHeight);
      });
    }

    function markUnavailable() {
      if (!controller.signal.aborted) setStatus('error');
    }

    scheduleDraw.current = queueDraw;
    const observer = new ResizeObserver(queueDraw);
    observer.observe(element);
    element.addEventListener('webglcontextlost', markUnavailable);

    const modelBytes = fetch(fileUrl(id), { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error('Could not load the model.');
      return response.arrayBuffer();
    });
    Promise.all([modelBytes, import('./render-model.ts')]).then(([bytes, module]) => {
      if (controller.signal.aborted) return;
      frame = module.renderModel(element, bytes, format, color);
      frame.draw(currentView.current, Math.max(1, element.clientWidth), Math.max(1, element.clientHeight));
      setStatus('ready');
    }).catch(markUnavailable);

    return () => {
      controller.abort();
      cancelAnimationFrame(animation);
      observer.disconnect();
      element.removeEventListener('webglcontextlost', markUnavailable);
      frame?.dispose();
    };
  }, [id, format, color]);

  useEffect(() => {
    currentView.current = view;
    scheduleDraw.current();
  }, [view]);

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    if (!onView || !event.isPrimary || event.button !== 0 || status !== 'ready') return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  return <>
    {status !== 'ready' && <div className="model-fallback">{fallback}</div>}
    <canvas ref={canvas} className={`model-canvas${dragging ? ' dragging' : ''}`}
      data-preview-state={status}
      aria-hidden={!onView || status !== 'ready' ? true : undefined}
      tabIndex={onView && status === 'ready' ? 0 : undefined}
      aria-label={onView ? `3D preview of ${name}. Use arrow keys to rotate and plus or minus to zoom.` : undefined}
      onPointerDown={begin}
      onPointerMove={event => {
        const paused = drag.current;
        if (!onView || paused?.pointerId !== event.pointerId) return;
        const dx = event.clientX - paused.x;
        const dy = event.clientY - paused.y;
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        onView(previous => rotate(previous, dx, dy));
      }}
      onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
      onKeyDown={event => {
        if (!onView) return;
        const step = 13;
        switch (event.key) {
          case 'ArrowLeft': onView(previous => rotate(previous, -step, 0)); break;
          case 'ArrowRight': onView(previous => rotate(previous, step, 0)); break;
          case 'ArrowUp': onView(previous => rotate(previous, 0, -step)); break;
          case 'ArrowDown': onView(previous => rotate(previous, 0, step)); break;
          case '+': case '=': onView(previous => zoom(previous, 1.2)); break;
          case '-': onView(previous => zoom(previous, 1 / 1.2)); break;
          case 'Home': onView(() => defaultView); break;
          default: return;
        }
        event.preventDefault();
      }} />
    {status !== 'ready' && <span className="model-loading" role="status">{status === 'error' ? '3D preview unavailable' : 'Loading 3D…'}</span>}
  </>;
}

export function MeshPreview({ asset, tone, color, fallback }: {
  asset: Asset; tone: string; color: string; fallback: ReactNode;
}) {
  const [view, setView] = useState(defaultView);
  return <div className="mesh-preview">
    <div className={`mesh-stage artwork ${tone}`}>
      <ModelCanvas key={asset.id} asset={asset} color={color} view={view} fallback={fallback} onView={setView} />
    </div>
    <div className="mesh-toolbar">
      <span className="mesh-note">Drag to rotate</span>
      <div className="mesh-controls">
        <button type="button" className="icon-button" aria-label="Zoom out"
          onClick={() => setView(previous => zoom(previous, 1 / 1.2))}><Minus size={16} /></button>
        <button type="button" className="icon-button" aria-label="Zoom in"
          onClick={() => setView(previous => zoom(previous, 1.2))}><Plus size={16} /></button>
        <button type="button" className="icon-button mesh-reset" aria-label="Reset model view"
          onClick={() => setView(defaultView)}><RotateCcw size={15} /></button>
      </div>
    </div>
  </div>;
}
