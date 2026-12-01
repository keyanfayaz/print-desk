import { unzipSync } from 'fflate';
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh } from 'three';
import type { Material } from 'three';

const production = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const limits = { bytes: 32 * 1024 * 1024, parts: 128, faces: 450_000, vertices: 450_000, instances: 512 };

function children(element: Element | undefined, name: string): Element[] {
  return element ? Array.from(element.children).filter(child => child.localName === name) : [];
}

function partName(path: string) {
  return decodeURIComponent(path.replace(/^\//, ''));
}

function xml(bytes: Uint8Array) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE/i.test(text)) throw new Error('Unsupported model document.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid model document.');
  return doc.documentElement;
}

function numeric(node: Element, name: string) {
  const value = node.getAttribute(name);
  if (!value?.trim() || !Number.isFinite(Number(value))) throw new Error('Invalid mesh coordinates.');
  return Number(value);
}

function transform(reference: Element) {
  const matrix = new Matrix4();
  const attribute = reference.getAttribute('transform');
  if (attribute === null) return matrix;
  const values = attribute.trim().split(/\s+/).map(Number);
  if (values.length !== 12 || !values.every(Number.isFinite)) throw new Error('Invalid object transform.');
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22, tx, ty, tz] = values;
  // 3MF supplies row-vector transforms. Three.js multiplies column vectors.
  return matrix.set(m00, m10, m20, tx, m01, m11, m21, ty, m02, m12, m22, tz, 0, 0, 0, 1);
}

export function parse3mf(bytes: ArrayBuffer, material: Material) {
  let totalBytes = 0;
  let parts = 0;
  const archive = unzipSync(new Uint8Array(bytes), { filter: file => {
    if (!/^3d\/.+\.model$/i.test(file.name) && file.name !== '_rels/.rels') return false;
    totalBytes += file.originalSize;
    if (++parts > limits.parts || totalBytes > limits.bytes) throw new Error('This model is too large for preview.');
    return true;
  } });
  const files = new Map(Object.entries(archive).map(([name, data]) => [partName(name), data]));
  const relationships = files.get('_rels/.rels');
  const relationship = relationships && children(xml(relationships), 'Relationship').find(node =>
    node.getAttribute('Type')?.endsWith('/3dmodel') && node.getAttribute('TargetMode') !== 'External');
  const target = relationship?.getAttribute('Target');
  const modelNames = Array.from(files.keys()).filter(name => /\.model$/i.test(name));
  const main = target ? partName(target) : modelNames.find(name => name.toLowerCase() === '3d/3dmodel.model') ??
    (modelNames.length === 1 ? modelNames[0] : '');
  const documents = new Map<string, { root: Element; objects: Map<string | null, Element> }>();
  const geometries = new Map<string, BufferGeometry>();
  const assembly = new Group();
  let renderedFaces = 0;
  let parsedVertices = 0;

  function readDocument(name: string) {
    const existing = documents.get(name);
    if (existing) return existing;
    const bytes = files.get(name);
    if (!bytes) throw new Error('The archive is missing a referenced model.');
    const root = xml(bytes);
    if (root.localName !== 'model') throw new Error('Invalid 3MF model.');
    const objects = new Map(children(children(root, 'resources')[0], 'object').map(node => [node.getAttribute('id'), node]));
    const document = { root, objects };
    documents.set(name, document);
    return document;
  }

  function geometryFor(key: string, element: Element) {
    const existing = geometries.get(key);
    if (existing) return existing;
    const vertices = children(children(element, 'vertices')[0], 'vertex');
    const faces = children(children(element, 'triangles')[0], 'triangle');
    parsedVertices += vertices.length;
    if (!vertices.length || !faces.length || parsedVertices > limits.vertices || faces.length > limits.faces) {
      throw new Error('This mesh is empty or too large for preview.');
    }
    const positions = new Float32Array(vertices.length * 3);
    const indices = new Uint32Array(faces.length * 3);
    vertices.forEach((node, index) => {
      positions.set(['x', 'y', 'z'].map(name => numeric(node, name)), index * 3);
    });
    faces.forEach((node, index) => {
      const triangle = ['v1', 'v2', 'v3'].map(name => numeric(node, name));
      if (!triangle.every(value => Number.isInteger(value) && value >= 0 && value < vertices.length)) {
        throw new Error('Invalid mesh triangle.');
      }
      indices.set(triangle, index * 3);
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    geometries.set(key, geometry);
    return geometry;
  }

  const ancestors = new Set<string>();
  let visits = 0;
  function addObject(reference: Element, model: string, parent: Matrix4) {
    if (++visits > limits.instances || ancestors.size >= 32) throw new Error('This assembly is too large for preview.');
    const path = reference.getAttributeNS(production, 'path');
    const source = path ? partName(path) : model;
    const id = reference.getAttribute('objectid');
    const key = JSON.stringify([source, id]);
    if (ancestors.has(key)) throw new Error('A component references itself.');
    const object = id && readDocument(source).objects.get(id);
    if (!object) throw new Error('The archive is missing a referenced object.');
    const matrix = new Matrix4().multiplyMatrices(parent, transform(reference));
    const element = children(object, 'mesh')[0];
    if (element) {
      const geometry = geometryFor(key, element);
      renderedFaces += geometry.index!.count / 3;
      if (renderedFaces > limits.faces) throw new Error('This assembly is too large for preview.');
      const mesh = new Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(matrix);
      assembly.add(mesh);
    } else {
      const components = children(children(object, 'components')[0], 'component');
      if (!components.length) throw new Error('This 3MF object has no mesh geometry.');
      ancestors.add(key);
      for (const component of components) addObject(component, source, matrix);
      ancestors.delete(key);
    }
  }

  try {
    const build = children(children(readDocument(main).root, 'build')[0], 'item');
    for (const item of build) addObject(item, main, new Matrix4());
    if (!assembly.children.length) throw new Error('This 3MF has no objects to preview.');
    return assembly;
  } catch (error) {
    for (const geometry of geometries.values()) geometry.dispose();
    throw error;
  }
}
