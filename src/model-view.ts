export interface ModelView {
  yaw: number;
  pitch: number;
  zoom: number;
}

export const defaultView: ModelView = { yaw: .65, pitch: .56, zoom: 1 };

export function rotate(view: ModelView, dx: number, dy: number): ModelView {
  return {
    ...view,
    yaw: view.yaw - dx * .012,
    pitch: Math.max(-1.54, Math.min(1.54, view.pitch + dy * .012)),
  };
}

export function zoom(view: ModelView, factor: number): ModelView {
  return { ...view, zoom: Math.max(.45, Math.min(3, view.zoom * factor)) };
}
