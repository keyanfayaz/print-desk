import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { materials, studioPrinterModels } from '../shared/contracts.ts';
import type { Asset, Material, Slice, StudioReview } from '../shared/contracts.ts';

export class Problem extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type ParsedAsset = Pick<Asset, 'filename' | 'format' | 'kind' | 'size' | 'sha256' | 'slice'> & {
  preview: Uint8Array | null;
  studio: Pick<StudioReview, 'setup' | 'issue'> | null;
};

function readSlice(xml: Uint8Array | undefined, gcode: string[]) {
  if (!xml || gcode.length !== 1) return null;
  const document = new TextDecoder().decode(xml);
  const plates = [...document.matchAll(/<plate>([\s\S]*?)<\/plate>/g)];
  if (plates.length !== 1) return null;
  const body = plates[0][1];
  const metadata = (key: string) => body.match(new RegExp('<metadata key="' + key + '" value="([^"]+)"'))?.[1];
  const filaments = [...body.matchAll(/<filament\b[^>]*\btype="([^"]+)"/g)];
  if (filaments.length !== 1) return null;
  const filament = filaments[0][1].toUpperCase();
  const material: Material = materials.find(value => value === filament) ?? 'Other';
  const plate = Number(metadata('index'));
  const estimatedGrams = Number(metadata('weight'));
  const seconds = Number(metadata('prediction'));
  if (!Number.isInteger(plate) || plate < 1 || !Number.isFinite(estimatedGrams) || estimatedGrams <= 0 ||
      !Number.isFinite(seconds) || seconds <= 0 || gcode[0].toLowerCase() !== `metadata/plate_${plate}.gcode`) return null;
  const slice: Slice = { plate, estimatedGrams, estimatedMinutes: Math.max(1, Math.round(seconds / 60)), material };
  return { slice, outside: metadata('outside'), nozzle: metadata('nozzle_diameters') };
}

function readStudioSetup(data: Uint8Array | undefined, plate: NonNullable<ReturnType<typeof readSlice>>): NonNullable<ParsedAsset['studio']> {
  let settings: Record<string, unknown> = {};
  try {
    const json: unknown = data && JSON.parse(new TextDecoder().decode(data));
    if (json && typeof json === 'object' && !Array.isArray(json)) settings = json as Record<string, unknown>;
  } catch { /* Missing or invalid settings are reported in the review. */ }
  const field = (key: string) => {
    const raw = settings[key];
    const value: unknown = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    return typeof value === 'string' ? value.trim().slice(0, 160) || null : null;
  };
  const projectNozzle = Number(field('nozzle_diameter'));
  const plateNozzle = Number(plate.nozzle);
  const validNozzle = Number.isFinite(projectNozzle) && projectNozzle > 0 && projectNozzle === plateNozzle;
  const setup = { printer: field('printer_model'), nozzleMm: validNozzle ? projectNozzle : null,
    plateType: field('curr_bed_type'), process: field('print_settings_id'), filamentProfile: field('filament_settings_id') };
  let issue: string | null = null;
  if (plate.outside === 'true') issue = 'The slicer reports objects outside the build area. Re-slice this plate before opening it from the queue.';
  else if (!studioPrinterModels.some(model => model === setup.printer)) issue = 'This slice does not identify a supported A1 or A1 mini printer profile.';
  else if (!validNozzle || !setup.plateType || plate.outside !== 'false') issue = 'The slice is missing consistent nozzle, build plate, or placement information. Re-slice in Bambu Studio and import the result.';
  return { setup, issue };
}

export function inspectFile(filename: string, bytes: Buffer, reviewSetup = false): ParsedAsset {
  if (!/^[^\/\\\u0000-\u001f\u007f]{1,180}\.(stl|3mf)$/i.test(filename)) {
    throw new Problem(400, 'Choose an STL or 3MF file with a valid filename.');
  }
  const base = { filename, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };

  if (/\.stl$/i.test(filename)) {
    const binary = bytes.length >= 134 && 84 + 50 * bytes.readUInt32LE(80) === bytes.length;
    const start = bytes.subarray(0, 4096).toString();
    const end = bytes.subarray(-256).toString();
    if (!binary && !(/^\s*solid\b/i.test(start) && /\bfacet\s+normal\b/i.test(start) && /\bendsolid\b/i.test(end))) {
      throw new Problem(422, 'The file does not contain a recognizable STL mesh.');
    }
    return { ...base, format: 'STL', kind: 'model', slice: null, preview: null, studio: null };
  }

  const thumbnails = ['Metadata/plate_1.png', 'Auxiliaries/.thumbnails/thumbnail_3mf.png', 'Metadata/thumbnail.png'];
  const gcode: string[] = [];
  let hasModel = false;
  let entries: ReturnType<typeof unzipSync>;
  try {
    entries = unzipSync(bytes, { filter: file => {
      if (/^3d\/.+\.model$/i.test(file.name) && file.originalSize > 0) hasModel = true;
      if (/\.gcode$/i.test(file.name) && file.originalSize > 0) gcode.push(file.name);
      return (file.name === 'Metadata/slice_info.config' && file.originalSize <= 256_000) ||
        (reviewSetup && file.name === 'Metadata/project_settings.config' && file.originalSize <= 512_000) ||
        (thumbnails.includes(file.name) && file.originalSize <= 2_000_000);
    } });
  } catch {
    throw new Problem(422, 'This 3MF archive could not be read.');
  }
  if (!hasModel) throw new Problem(422, 'This archive does not contain a 3MF model.');
  const preview = thumbnails.map(name => entries[name]).find(image => {
    if (!image || image.length < 24) return false;
    const header = Buffer.from(image.subarray(0, 24));
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    return header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      header.toString('ascii', 12, 16) === 'IHDR' && width > 0 && height > 0 && width * height <= 4_000_000;
  });
  const plate = readSlice(entries['Metadata/slice_info.config'], gcode);
  return { ...base, format: '3MF', kind: gcode.length ? 'sliced' : 'model', slice: plate?.slice ?? null,
    preview: preview ?? null, studio: reviewSetup && plate ? readStudioSetup(entries['Metadata/project_settings.config'], plate) : null };
}
