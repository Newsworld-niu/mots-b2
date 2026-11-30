/**
 * Reading what the learner imports: plain text, CSV/TSV word lists, Word (.docx), and pictures or PDFs that go
 * to the 识图 service. Everything is read in the browser.
 */
import type { Attachment } from "../ai/clients";
import { parseListText, type ListInput } from "./wordlist";

export interface ReadFile {
  name: string;
  /** Running text (txt, md, docx, a CSV that is not a list). */
  text?: string;
  /** Word-list rows (CSV / TSV / two-column text or Word table). */
  rows?: ListInput[];
  /** For the 识图 service (images, PDF). */
  attachment?: Attachment;
  /** Number of pages when `attachment` is a PDF (>= 1). */
  pageCount?: number;
}

export const ACCEPT = ".txt,.md,.csv,.tsv,.docx,.pdf,image/*";
const MAX_FILE = 25 * 1024 * 1024;
/** Longest side of a standard photo sent for recognition: crisp for 10pt French accents & handwriting, ~40% lighter than 2000px. */
export const PHOTO_SIDE = 1600;
/** Target decoded JPEG byte ceiling (~900 KB binary ≈ 1.2 MB base64) so high-megapixel phone photos upload quickly. */
export const MAX_PHOTO_BYTES = 900 * 1024;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|heic|heif)$/i;

export function isImageFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
}

export async function readImport(file: File): Promise<ReadFile> {
  if (file.size > MAX_FILE) throw new Error(`「${file.name}」太大（超过 25 MB）`);
  const name = file.name;
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (isImageFile(file)) return { name, attachment: await photoAttachment(file) };
  if (ext === "pdf" || file.type === "application/pdf") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pageCount = await countPdfPages(bytes);
    return { name, pageCount, attachment: { mime: "application/pdf", data: toBase64(bytes), name } };
  }
  if (ext === "docx") return textOrList(name, docxText(await unzipEntry(new Uint8Array(await file.arrayBuffer()), "word/document.xml")));
  if (["txt", "md", "csv", "tsv", ""].includes(ext) || file.type.startsWith("text/")) return textOrList(name, await file.text());
  throw new Error(`不支持「${name}」这种文件（可以用 txt、md、csv、tsv、docx、pdf 或图片）`);
}

function scanPdfPagesInText(raw: string): number {
  let maxCount = 0;
  for (const m of raw.matchAll(/\/Type\s*\/Pages\b[^]*?\/Count\s+(\d+)/g)) {
    if (m[0].length <= 600) maxCount = Math.max(maxCount, Number(m[1]));
  }
  for (const m of raw.matchAll(/\/Count\s+(\d+)[^]*?\/Type\s*\/Pages\b/g)) {
    if (m[0].length <= 600) maxCount = Math.max(maxCount, Number(m[1]));
  }
  const leaves = [...raw.matchAll(/\/Type\s*\/Page\b(?![A-Za-z])/g)].length;
  return Math.max(maxCount, leaves);
}

/** Estimate page count of a PDF (supports standard page trees and FlateDecode object streams; defaults to 1). */
export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  const raw = new TextDecoder("latin1").decode(bytes);
  let found = scanPdfPagesInText(raw);
  if (found > 0) return Math.min(200, found);
  if (typeof DecompressionStream !== "undefined") {
    let checked = 0;
    for (const m of raw.matchAll(/<<[\s\S]{0,400}?\/Type\s*\/ObjStm[\s\S]{0,400}?>>\s*stream(?:\r\n|\n)/g)) {
      if (++checked > 24) break;
      const start = (m.index ?? 0) + m[0].length;
      const end = raw.indexOf("endstream", start);
      if (end <= start || end - start > 512 * 1024) continue;
      let slice = bytes.subarray(start, end);
      if (slice.length && slice[slice.length - 1] === 0x0a) slice = slice.subarray(0, slice.length - 1);
      if (slice.length && slice[slice.length - 1] === 0x0d) slice = slice.subarray(0, slice.length - 1);
      for (const fmt of ["deflate", "deflate-raw"] as const) {
        try {
          const text = await new Response(new Blob([slice as BlobPart]).stream().pipeThrough(new DecompressionStream(fmt))).text();
          found = Math.max(found, scanPdfPagesInText(text));
          break;
        } catch {
          /* ignore unsupported filter or predictors */
        }
      }
    }
  }
  return Math.min(200, Math.max(1, found));
}

function textOrList(name: string, text: string): ReadFile {
  const rows = parseListText(text);
  return rows ? { name, rows } : { name, text };
}

export function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Locate the EXIF Orientation tag (`0x0112`) value offset inside raw JPEG bytes, if present. */
function findJpegExifOrientationEntry(bytes: Uint8Array): { orientation: number; valueOffset: number; littleEndian: boolean } | null {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 2;
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xff) break;
    const marker = bytes[p + 1];
    p += 2;
    if (marker === 0xff) {
      p--;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > bytes.length) break;
    const segLen = view.getUint16(p, false);
    if (segLen < 2 || p + segLen > bytes.length) break;
    if (
      marker === 0xe1 &&
      segLen >= 14 &&
      bytes[p + 2] === 0x45 && // E
      bytes[p + 3] === 0x78 && // x
      bytes[p + 4] === 0x69 && // i
      bytes[p + 5] === 0x66 && // f
      bytes[p + 6] === 0x00 &&
      bytes[p + 7] === 0x00
    ) {
      const tiff = p + 8;
      const end = p + segLen;
      if (tiff + 8 > end) return null;
      const endian = view.getUint16(tiff, false);
      const le = endian === 0x4949 ? true : endian === 0x4d4d ? false : null;
      if (le === null || view.getUint16(tiff + 2, le) !== 0x002a) return null;
      const ifdOffset = view.getUint32(tiff + 4, le);
      const ifd = tiff + ifdOffset;
      if (ifd + 2 > end) return null;
      const entries = view.getUint16(ifd, le);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) break;
        if (view.getUint16(entry, le) === 0x0112) {
          const val = view.getUint16(entry + 8, le);
          return { orientation: val >= 1 && val <= 8 ? val : 1, valueOffset: entry + 8, littleEndian: le };
        }
      }
      return null;
    }
    p += segLen;
  }
  return null;
}

/** Parse EXIF Orientation (1..8) from raw JPEG bytes; returns 1 when absent or non-JPEG. */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  return findJpegExifOrientationEntry(bytes)?.orientation ?? 1;
}

/**
 * Return the JPEG's EXIF Orientation (1..8) alongside a byte copy whose EXIF Orientation tag is neutralized to `1`.
 * Feeding the neutralized copy to `createImageBitmap` guarantees unrotated raw sensor pixels across every browser and
 * WebView (avoiding WHATWG `imageOrientation: "none"` legacy alias double-rotation), so `applyExifTransform` applies
 * EXIF 1..8 (including 180° EXIF 3, mirrors, and square photos) once and only once.
 */
export function neutralizeJpegExifOrientation(bytes: Uint8Array): { orientation: number; rawBytes: Uint8Array } {
  const found = findJpegExifOrientationEntry(bytes);
  if (!found || found.orientation === 1) return { orientation: 1, rawBytes: bytes };
  const copy = bytes.slice();
  new DataView(copy.buffer, copy.byteOffset, copy.byteLength).setUint16(found.valueOffset, 1, found.littleEndian);
  return { orientation: found.orientation, rawBytes: copy };
}

/** Read raw sensor pixel dimensions from a JPEG SOF0/SOF1/SOF2 marker, or null. */
export function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 10 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 2;
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xff) break;
    const marker = bytes[p + 1];
    p += 2;
    if (marker === 0xff) {
      p--;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > bytes.length) break;
    const segLen = view.getUint16(p, false);
    if (segLen < 2 || p + segLen > bytes.length) break;
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 7) {
      const height = view.getUint16(p + 3, false);
      const width = view.getUint16(p + 5, false);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    p += segLen;
  }
  return null;
}

/**
 * Target upright dimensions for an input photo:
 *  - Orientations 5..8 swap raw width & height.
 *  - Normal pages fit within `maxSide` (1600px).
 *  - Tall stitched screenshots (`long / short > 2.2`) preserve readable short-side width (up to 1200px) and cap long side at `2 * maxSide`.
 */
export function computePhotoTargetSize(
  rawW: number,
  rawH: number,
  orientation = 1,
  maxSide = PHOTO_SIDE,
): { drawW: number; drawH: number; outW: number; outH: number } {
  const swapped = orientation >= 5 && orientation <= 8;
  const upW = Math.max(1, swapped ? rawH : rawW);
  const upH = Math.max(1, swapped ? rawW : rawH);
  const longSide = Math.max(upW, upH);
  const shortSide = Math.min(upW, upH);
  let scale: number;
  if (longSide / shortSide > 2.2) {
    const shortCap = Math.min(1200, maxSide);
    const longCap = maxSide * 2;
    scale = Math.min(1, shortCap / shortSide, longCap / longSide);
  } else {
    scale = Math.min(1, maxSide / longSide);
  }
  const outW = Math.max(1, Math.round(upW * scale));
  const outH = Math.max(1, Math.round(upH * scale));
  return {
    drawW: swapped ? outH : outW,
    drawH: swapped ? outW : outH,
    outW,
    outH,
  };
}

export interface PhotoCanvas2D {
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(rad: number): void;
  scale(sx: number, sy: number): void;
  drawImage(img: unknown, sx: number, sy: number, sw: number, sh: number, dx?: number, dy?: number, dw?: number, dh?: number): void;
}

export interface PhotoCanvasLike {
  width: number;
  height: number;
  getContext(type: "2d"): PhotoCanvas2D | null;
  toDataURL(type: string, quality?: number): string;
}

export interface DecodedPhoto {
  width: number;
  height: number;
  close(): void;
  /** Underlying `CanvasImageSource` (`ImageBitmap` in browser; omitted in headless test stubs). */
  source?: unknown;
  /** True when the decoder left raw sensor pixels unrotated (`imageOrientation: "none"`). */
  rawOrientation?: boolean;
}

export interface PhotoEncodeOptions {
  maxSide?: number;
  maxBytes?: number;
  decodeBitmap?: (blob: Blob) => Promise<DecodedPhoto>;
  makeCanvas?: (w: number, h: number) => PhotoCanvasLike;
}

/** Apply EXIF 1..8 orientation matrix to a 2D canvas of upright size `outW × outH` before drawing `drawW × drawH`. */
export function applyExifTransform(ctx: PhotoCanvas2D, orientation: number, outW: number, outH: number): void {
  switch (orientation) {
    case 2:
      ctx.translate(outW, 0);
      ctx.scale(-1, 1);
      break;
    case 3:
      ctx.translate(outW, outH);
      ctx.rotate(Math.PI);
      break;
    case 4:
      ctx.translate(0, outH);
      ctx.scale(1, -1);
      break;
    case 5:
      ctx.rotate(0.5 * Math.PI);
      ctx.scale(1, -1);
      break;
    case 6:
      ctx.translate(outW, 0);
      ctx.rotate(0.5 * Math.PI);
      break;
    case 7:
      ctx.translate(outW, outH);
      ctx.rotate(0.5 * Math.PI);
      ctx.scale(-1, 1);
      break;
    case 8:
      ctx.translate(0, outH);
      ctx.rotate(-0.5 * Math.PI);
      break;
    default:
      break;
  }
}

async function defaultDecodeBitmap(blob: Blob): Promise<DecodedPhoto> {
  const bmp = await createImageBitmap(blob);
  return { width: bmp.width, height: bmp.height, close: () => bmp.close(), source: bmp };
}

function defaultMakeCanvas(w: number, h: number): PhotoCanvasLike {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c as unknown as PhotoCanvasLike;
}

const b64ByteEstimate = (b64: string) => Math.floor((b64.length * 3) / 4);
function encodeCanvasJpeg(canvas: PhotoCanvasLike, quality: number): string {
  const url = canvas.toDataURL("image/jpeg", quality);
  const comma = url.indexOf(",");
  if (!url.startsWith("data:image/") || comma < 0) throw new Error("图片编码失败，请换一张或裁剪后再试");
  const data = url.slice(comma + 1);
  if (!data) throw new Error("图片编码失败，请换一张或裁剪后再试");
  return data;
}

/**
 * Shrink, orient (EXIF 1..8) and JPEG-compress a photo under `MAX_PHOTO_BYTES` so multi-megapixel phone photos upload
 * in a few hundred KB without sideways rotation or blurry French accents.
 */
export async function photoAttachment(file: File, opts?: PhotoEncodeOptions): Promise<Attachment> {
  const maxSide = opts?.maxSide ?? PHOTO_SIDE;
  const maxBytes = opts?.maxBytes ?? MAX_PHOTO_BYTES;
  const makeCanvas = opts?.makeCanvas ?? defaultMakeCanvas;
  const decode = opts?.decodeBitmap ?? defaultDecodeBitmap;

  let orientation = 1;
  let decodeInput: Blob = file;
  if (typeof file.arrayBuffer === "function") {
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      const { orientation: exif, rawBytes } = neutralizeJpegExifOrientation(raw);
      orientation = exif;
      if (exif > 1) decodeInput = new Blob([rawBytes as BlobPart], { type: file.type || "image/jpeg" });
    } catch {
      /* synthetic File stub without arrayBuffer */
    }
  }

  const bitmap = await decode(decodeInput);

  const renderAt = (sideCap: number) => {
    const { drawW, drawH, outW, outH } = computePhotoTargetSize(bitmap.width, bitmap.height, orientation, sideCap);
    const canvas = makeCanvas(outW, outH);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, outW, outH);
    ctx.save();
    applyExifTransform(ctx, orientation, outW, outH);
    ctx.drawImage(bitmap.source ?? bitmap, 0, 0, drawW, drawH);
    ctx.restore();
    return { canvas, outW, outH };
  };

  try {
    let last: Attachment | null = null;
    const minSideFloor = Math.min(640, maxSide);
    const scales = [1, 0.78, 0.6, 0.45];
    const qualities = [0.82, 0.7, 0.58, 0.46];
    let prevCap = -1;
    for (let sIdx = 0; sIdx < scales.length; sIdx++) {
      const cap = Math.min(maxSide, Math.max(minSideFloor, Math.round(maxSide * scales[sIdx])));
      if (cap === prevCap && sIdx > 0) continue;
      prevCap = cap;
      const { canvas, outW, outH } = renderAt(cap);
      const qList = sIdx === 0 ? [0.82, 0.7, 0.58] : qualities.slice(1);
      for (const q of qList) {
        const data = encodeCanvasJpeg(canvas, q);
        last = { mime: "image/jpeg", data, name: file.name, width: outW, height: outH };
        if (b64ByteEstimate(data) <= maxBytes) return last;
      }
    }
    return last!;
  } finally {
    bitmap.close();
  }
}

/**
 * Slice an image Attachment into overlapping top and bottom halves (`±6%` around the vertical midpoint) so a dense or
 * timed-out page can be read in two fast passes without losing a line on the cut. Returns `null` when unavailable.
 */
export async function splitImageAttachmentHalves(
  att: Attachment,
  opts?: {
    overlapRatio?: number;
    decodeBitmap?: (blob: Blob) => Promise<DecodedPhoto>;
    makeCanvas?: (w: number, h: number) => PhotoCanvasLike;
  },
): Promise<[Attachment, Attachment] | null> {
  if (!att.mime.startsWith("image/") || !att.data) return null;
  const decode = opts?.decodeBitmap ?? (typeof createImageBitmap === "function" ? (b: Blob) => defaultDecodeBitmap(b) : null);
  const makeCanvas = opts?.makeCanvas ?? (typeof document !== "undefined" ? defaultMakeCanvas : null);
  if (!decode || !makeCanvas) return null;

  let bitmap: DecodedPhoto;
  try {
    const bytes = fromBase64Bytes(att.data);
    bitmap = await decode(new Blob([bytes as BlobPart], { type: att.mime }));
  } catch {
    return null;
  }
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    if (w < 64 || h < 320) return null;
    const overlap = Math.min(0.2, Math.max(0.04, opts?.overlapRatio ?? 0.06));
    const topEnd = Math.min(h, Math.ceil(h * (0.5 + overlap)));
    const botStart = Math.max(0, Math.floor(h * (0.5 - overlap)));
    const sliceHalf = (sy: number, sh: number, suffix: string): Attachment => {
      const canvas = makeCanvas(w, sh);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, sh);
      ctx.drawImage(bitmap.source ?? bitmap, 0, sy, w, sh, 0, 0, w, sh);
      const data = encodeCanvasJpeg(canvas, 0.8);
      return {
        mime: "image/jpeg",
        data,
        name: att.name ? `${att.name}（${suffix}）` : suffix,
        width: w,
        height: sh,
      };
    };
    return [sliceHalf(0, topEnd, "上半页"), sliceHalf(botStart, h - botStart, "下半页")];
  } finally {
    bitmap.close();
  }
}

/* ---------- .docx ---------- */

/** Text of a Word document.xml: paragraphs on their own lines, table cells separated by tabs. */
export function docxText(xml: string): string {
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:tc>/g, "\t")
    .replace(/<\/w:tr>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    // a table row: the cells' paragraph breaks fold into the tabs
    .replace(/\n\t/g, "\t")
    .replace(/\t+\n/g, "\n")
    .replace(/[ \u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One file out of a zip (a .docx is a zip), using the browser's deflate. */
export async function unzipEntry(zip: Uint8Array, wanted: string): Promise<string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error("这个 Word 文件打不开（不是 .docx？）");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = dec.decode(zip.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = zip.subarray(start, start + size);
    if (method === 0) return dec.decode(data);
    if (method !== 8) throw new Error("这个 Word 文件的压缩方式不支持");
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  }
  throw new Error("这个 Word 文件里没有正文");
}
