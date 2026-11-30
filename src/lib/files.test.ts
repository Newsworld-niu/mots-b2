import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_PHOTO_BYTES,
  PHOTO_SIDE,
  computePhotoTargetSize,
  isImageFile,
  neutralizeJpegExifOrientation,
  photoAttachment,
  readJpegDimensions,
  readJpegExifOrientation,
  splitImageAttachmentHalves,
  toBase64,
  type PhotoCanvas2D,
  type PhotoCanvasLike,
} from "./files";

/** Minimal valid JPEG with APP1 Exif IFD0 Orientation (`1..8`) and SOF0 raw dimensions (`width × height`). */
function buildJpegWithExif(width: number, height: number, orientation: number, littleEndian = true): Uint8Array {
  // APP1 Exif segment: "Exif\0\0" (6) + TIFF header (8) + IFD0 count (2) + 1 entry (12) + nextIFD (4) = 32 bytes payload (+2 len = 34)
  const app1 = new Uint8Array(2 + 34);
  const av = new DataView(app1.buffer);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  av.setUint16(2, 34, false);
  app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  const tiff = 10;
  av.setUint16(tiff, littleEndian ? 0x4949 : 0x4d4d, false);
  av.setUint16(tiff + 2, 0x002a, littleEndian);
  av.setUint32(tiff + 4, 8, littleEndian);
  const ifd = tiff + 8;
  av.setUint16(ifd, 1, littleEndian);
  av.setUint16(ifd + 2, 0x0112, littleEndian); // Orientation tag
  av.setUint16(ifd + 4, 3, littleEndian); // SHORT
  av.setUint32(ifd + 6, 1, littleEndian); // count = 1
  av.setUint16(ifd + 10, orientation, littleEndian);
  av.setUint32(ifd + 14, 0, littleEndian);

  // SOF0 segment: 0xFF 0xC0 + len(11) + precision(8) + height(2) + width(2) + components(1) + comp(3)
  const sof0 = new Uint8Array(2 + 11);
  const sv = new DataView(sof0.buffer);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sv.setUint16(2, 11, false);
  sof0[4] = 8;
  sv.setUint16(5, height, false);
  sv.setUint16(7, width, false);
  sof0[9] = 1;

  const out = new Uint8Array(2 + app1.length + sof0.length + 2);
  out[0] = 0xff;
  out[1] = 0xd8;
  out.set(app1, 2);
  out.set(sof0, 2 + app1.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function makeFakeCanvasFactory(bytesForQuality: (w: number, h: number, q: number) => number) {
  const ops: Array<{ w: number; h: number; sources: unknown[]; rotates: number[]; draws: number[][]; qualities: number[] }> = [];
  const makeCanvas = (w: number, h: number): PhotoCanvasLike => {
    const rec = { w, h, sources: [] as unknown[], rotates: [] as number[], draws: [] as number[][], qualities: [] as number[] };
    ops.push(rec);
    const ctx: PhotoCanvas2D = {
      fillStyle: "#fff",
      fillRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate(r) {
        rec.rotates.push(Number(r.toFixed(4)));
      },
      scale() {},
      drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
        rec.sources.push(img);
        rec.draws.push([sx, sy, sw, sh, dx ?? 0, dy ?? 0, dw ?? 0, dh ?? 0]);
      },
    };
    return {
      width: w,
      height: h,
      getContext: () => ctx,
      toDataURL(_type, q = 0.82) {
        rec.qualities.push(q);
        const size = bytesForQuality(w, h, q);
        return `data:image/jpeg;base64,${toBase64(new Uint8Array(size))}`;
      },
    };
  };
  return { makeCanvas, ops };
}

test("readJpegExifOrientation & readJpegDimensions parse LE/BE EXIF tags and SOF0 dimensions", () => {
  for (const le of [true, false]) {
    for (const ori of [1, 3, 6, 8]) {
      const jpg = buildJpegWithExif(4032, 3024, ori, le);
      assert.equal(readJpegExifOrientation(jpg), ori);
      assert.deepEqual(readJpegDimensions(jpg), { width: 4032, height: 3024 });
    }
  }
  assert.equal(readJpegExifOrientation(new Uint8Array([1, 2, 3])), 1);
  assert.equal(isImageFile({ name: "IMG_20261130_140851.jpg", type: "" }), true);
  assert.equal(isImageFile({ name: "notes.txt", type: "text/plain" }), false);
});

test("photoAttachment shrinks 12MP EXIF-rotated portrait phone photos upright and steps down JPEG size under MAX_PHOTO_BYTES", async () => {
  const rawJpg = buildJpegWithExif(4000, 3000, 6, true); // 12MP sensor landscape, EXIF 6 = 90° CW portrait (3000×4000 upright)
  const file = new File([rawJpg as BlobPart], "IMG_20261130_140851.jpg", { type: "" });

  // Simulate noisy photo: q=0.82 -> 1.4 MB, q=0.70 -> 620 KB (fits under 900 KB MAX_PHOTO_BYTES)
  const { makeCanvas, ops } = makeFakeCanvasFactory((_w, _h, q) => (q > 0.75 ? 1_400_000 : 620_000));
  const nativeBitmapSentinel = { kind: "ImageBitmap" };
  let closed = false;
  const att = await photoAttachment(file, {
    makeCanvas,
    decodeBitmap: async () => ({
      width: 4000,
      height: 3000,
      source: nativeBitmapSentinel,
      rawOrientation: true,
      close: () => {
        closed = true;
      },
    }),
  });

  assert.equal(closed, true);
  assert.equal(ops[0].sources[0], nativeBitmapSentinel, "passes underlying ImageBitmap source to CanvasRenderingContext2D.drawImage");
  assert.equal(att.mime, "image/jpeg");
  // Upright portrait: 3000×4000 scaled to PHOTO_SIDE (1600) -> 1200×1600
  assert.equal(att.width, 1200);
  assert.equal(att.height, 1600);
  assert.equal(Math.max(att.width!, att.height!), PHOTO_SIDE);
  assert.deepEqual(ops[0].qualities, [0.82, 0.7], "stepped down JPEG quality once to fit byte cap");
  assert.equal(ops[0].rotates[0], Number((0.5 * Math.PI).toFixed(4)), "applied 90° CW EXIF orientation transform");
  assert.ok(Math.floor((att.data.length * 3) / 4) <= MAX_PHOTO_BYTES);

  // Tall stitched screenshot preserves readable width up to 1200px instead of crushing text
  const tall = computePhotoTargetSize(1080, 3600, 1, 1600);
  assert.equal(tall.outW, 960);
  assert.equal(tall.outH, 3200);
});

test("splitImageAttachmentHalves slices a tall/dense page into overlapping top and bottom halves", async () => {
  const { makeCanvas, ops } = makeFakeCanvasFactory(() => 1024);
  const halves = await splitImageAttachmentHalves(
    { mime: "image/jpeg", data: toBase64(new Uint8Array(64)), name: "handout.jpg", width: 1200, height: 1600 },
    {
      overlapRatio: 0.06,
      makeCanvas,
      decodeBitmap: async () => ({ width: 1200, height: 1600, close() {} }),
    },
  );
  assert.ok(halves);
  const [top, bottom] = halves;
  assert.equal(top.width, 1200);
  assert.equal(top.height, Math.ceil(1600 * 0.56));
  assert.equal(bottom.width, 1200);
  assert.equal(bottom.height, 1600 - Math.floor(1600 * 0.44));
  assert.ok(top.height! + bottom.height! > 1600, "halves overlap across the seam so no text line is cut");
  // Source crop Y coordinates: top starts at sy=0, bottom starts at sy=floor(1600 * 0.44)=704
  assert.equal(ops[0].draws[0][1], 0);
  assert.equal(ops[1].draws[0][1], 704);
});

test("neutralizeJpegExifOrientation prevents double-rotation and photoAttachment keeps stepping resolution down until under MAX_PHOTO_BYTES", async () => {
  for (const ori of [3, 6, 8]) {
    const src = buildJpegWithExif(3000, 3000, ori, true);
    const { orientation, rawBytes } = neutralizeJpegExifOrientation(src);
    assert.equal(orientation, ori);
    assert.equal(readJpegExifOrientation(rawBytes), 1, "neutralized copy has EXIF=1 so browser decoder never pre-rotates");
    assert.equal(readJpegExifOrientation(src), ori, "input buffer is not mutated");
  }

  // Verify decodeBitmap receives neutralized EXIF=1 bytes while canvas applies EXIF=3 (180°) exactly once
  const upsideDownJpg = buildJpegWithExif(2000, 1500, 3, false);
  let decodedBlobExif = -1;
  const { makeCanvas: mc1, ops: ops1 } = makeFakeCanvasFactory(() => 200_000);
  await photoAttachment(new File([upsideDownJpg as BlobPart], "upside.jpg", { type: "image/jpeg" }), {
    makeCanvas: mc1,
    decodeBitmap: async (blob) => {
      decodedBlobExif = readJpegExifOrientation(new Uint8Array(await blob.arrayBuffer()));
      return { width: 2000, height: 1500, close() {} };
    },
  });
  assert.equal(decodedBlobExif, 1);
  assert.equal(ops1[0].rotates[0], Number(Math.PI.toFixed(4)), "180° EXIF=3 rotation applied once");

  // Extremely noisy image that stays >900 KB at 1600px and 1248px, fitting only once scaled to 960px (0.6×)
  const { makeCanvas: mc2 } = makeFakeCanvasFactory((w, _h, q) => Math.round(w * 1800 * q));
  const noisy = await photoAttachment(new File([upsideDownJpg as BlobPart], "noisy.jpg", { type: "image/jpeg" }), {
    makeCanvas: mc2,
    decodeBitmap: async () => ({ width: 4000, height: 3000, close() {} }),
  });
  assert.ok(Math.floor((noisy.data.length * 3) / 4) <= MAX_PHOTO_BYTES, "stepped down past 0.78× until under 900 KB");
  assert.ok(noisy.width! <= 960);

  // Small maxSide (< 960) never upscales on fallback
  const { makeCanvas: mcSmall } = makeFakeCanvasFactory((_w, _h, q) => (q > 0.5 ? 950_000 : 300_000));
  const small = await photoAttachment(new File([upsideDownJpg as BlobPart], "small.jpg", { type: "image/jpeg" }), {
    maxSide: 800,
    makeCanvas: mcSmall,
    decodeBitmap: async () => ({ width: 1600, height: 1200, close() {} }),
  });
  assert.ok(small.width! <= 800 && small.height! <= 800);
});
