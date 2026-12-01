import { Box3, DirectionalLight, DoubleSide, Group, HemisphereLight, Mesh, MeshStandardMaterial,
  OrthographicCamera, Scene, Sphere, Vector3, WebGLRenderer } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import type { Asset } from '../shared/contracts.ts';
import type { ModelView } from './model-view.ts';
import { parse3mf } from './three-mf.ts';

export function renderModel(canvas: HTMLCanvasElement, bytes: ArrayBuffer, format: Asset['format'], color: string) {
  const material = new MeshStandardMaterial({ color, roughness: .72, side: DoubleSide, flatShading: true });
  const scene = new Scene();
  const geometries = new Set<Mesh['geometry']>();
  let renderer: WebGLRenderer | undefined;

  const dispose = () => {
    for (const geometry of geometries) geometry.dispose();
    material.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  };

  try {
    const model = new Group();
    const contents = format === 'STL' ? new Mesh(new STLLoader().parse(bytes), material) : parse3mf(bytes, material);
    contents.traverse(object => {
      if (object instanceof Mesh) geometries.add(object.geometry);
    });
    contents.rotation.x = -Math.PI / 2;
    model.add(contents);
    model.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(model);
    const sphere = bounds.getBoundingSphere(new Sphere());
    if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) throw new Error('No previewable geometry.');
    contents.position.sub(sphere.center);
    model.scale.setScalar(1 / sphere.radius);
    scene.add(model, new HemisphereLight('#f4fffb', '#677568', 2.05));

    const key = new DirectionalLight('#fff7ec', 2.55);
    key.position.set(3, 4, 2);
    const fill = new DirectionalLight('#d7e7ff', .8);
    fill.position.set(-3, 1, -2);
    scene.add(key, fill);

    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
    const gpu = renderer;
    const camera = new OrthographicCamera(-1.15, 1.15, 1.15, -1.15, .01, 20);
    const focus = new Vector3();

    return {
      draw(view: ModelView, width: number, height: number) {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        if (gpu.getPixelRatio() !== ratio) gpu.setPixelRatio(ratio);
        if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(height * ratio)) {
          gpu.setSize(width, height, false);
        }
        const aspect = width / height;
        camera.right = 1.16 * Math.max(1, aspect);
        camera.left = -camera.right;
        camera.top = 1.16 * Math.max(1, 1 / aspect);
        camera.bottom = -camera.top;
        camera.zoom = view.zoom;
        const distance = 4 * Math.cos(view.pitch);
        camera.position.set(distance * Math.sin(view.yaw), 4 * Math.sin(view.pitch), distance * Math.cos(view.yaw));
        camera.lookAt(focus);
        camera.updateProjectionMatrix();
        gpu.render(scene, camera);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
