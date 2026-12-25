import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

// Compile src/lib/exif.ts and src/lib/files.ts into an ephemeral temp dir so tests run directly against TS sources
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), "raycast-offline-exif-test-"));

function compileLibModule(relPath) {
  const absSrc = path.join(REPO_ROOT, relPath);
  const source = fs.readFileSync(absSrc, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: true,
    },
    fileName: absSrc,
  });
  const outName = path.basename(relPath).replace(/\.ts$/, ".js");
  const outPath = path.join(tmpBuildDir, outName);
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return outPath;
}

compileLibModule("src/lib/exif.ts");
compileLibModule("src/lib/files.ts");

const exif = require(path.join(tmpBuildDir, "exif.js"));
const files = require(path.join(tmpBuildDir, "files.js"));

after(() => {
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
});

// --- Programmatic Binary Fixture Builders (II and MM TIFF, JPEG, PNG, WebP) ---

function pushU16(arr, v, le) {
  if (le) arr.push(v & 0xff, (v >> 8) & 0xff);
  else arr.push((v >> 8) & 0xff, v & 0xff);
}

function pushU32(arr, v, le) {
  if (le) arr.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  else arr.push((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
}

function encodeAsciiZ(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7f);
  out.push(0);
  return out;
}

function buildIfdSection(entries, startOffset, le) {
  const sorted = entries.slice().sort((a, b) => a.tag - b.tag);
  const headerSize = 2 + sorted.length * 12 + 4;
  let dataCursor = startOffset + headerSize;
  const buf = [];
  const extra = [];
  pushU16(buf, sorted.length, le);

  for (const e of sorted) {
    pushU16(buf, e.tag, le);
    pushU16(buf, e.type, le);
    pushU32(buf, e.count, le);
    if (e.valueBytes.length <= 4) {
      for (let k = 0; k < 4; k++) buf.push(k < e.valueBytes.length ? e.valueBytes[k] : 0);
    } else {
      pushU32(buf, dataCursor, le);
      for (const b of e.valueBytes) extra.push(b);
      dataCursor += e.valueBytes.length;
      if (dataCursor % 2 === 1) {
        extra.push(0);
        dataCursor++;
      }
    }
  }
  pushU32(buf, 0, le); // next IFD = 0
  return buf.concat(extra);
}

function asciiEntry(tag, str) {
  const b = encodeAsciiZ(str);
  return { tag, type: 2, count: b.length, valueBytes: b };
}

function byteEntry(tag, val) {
  return { tag, type: 1, count: 1, valueBytes: [val & 0xff] };
}

function shortEntry(tag, val, le) {
  const b = [];
  pushU16(b, val, le);
  return { tag, type: 3, count: 1, valueBytes: b };
}

function longEntry(tag, val, le) {
  const b = [];
  pushU32(b, val, le);
  return { tag, type: 4, count: 1, valueBytes: b };
}

function ratEntry(tag, num, den, le) {
  const b = [];
  pushU32(b, num, le);
  pushU32(b, den, le);
  return { tag, type: 5, count: 1, valueBytes: b };
}

function rat3Entry(tag, aNum, aDen, bNum, bDen, cNum, cDen, le) {
  const b = [];
  pushU32(b, aNum, le);
  pushU32(b, aDen, le);
  pushU32(b, bNum, le);
  pushU32(b, bDen, le);
  pushU32(b, cNum, le);
  pushU32(b, cDen, le);
  return { tag, type: 5, count: 3, valueBytes: b };
}

function buildSyntheticTiff({
  le,
  make,
  model,
  lensModel,
  dateTime,
  offsetTime,
  latRef,
  latDms,
  lonRef,
  lonDms,
  altMeters,
  altRef = 0,
  orientation = 1,
}) {
  const ifd0DraftEntries = [
    asciiEntry(0x010f, make),
    asciiEntry(0x0110, model),
    shortEntry(0x0112, orientation, le),
    asciiEntry(0x0131, "OfflineTest 1.0"),
    asciiEntry(0x0132, dateTime),
    longEntry(0x8769, 0, le),
    longEntry(0x8825, 0, le),
  ];

  const tiffHeaderSize = 8;
  const ifd0Draft = buildIfdSection(ifd0DraftEntries, tiffHeaderSize, le);
  const exifOffset = tiffHeaderSize + ifd0Draft.length;

  const exifEntries = [
    ratEntry(0x829a, 1, 640, le), // 1/640 s
    ratEntry(0x829d, 18, 10, le), // f/1.8
    shortEntry(0x8822, 2, le),
    shortEntry(0x8827, 80, le), // ISO 80
    asciiEntry(0x9003, dateTime),
    asciiEntry(0x9004, dateTime),
    asciiEntry(0x9010, offsetTime),
    asciiEntry(0x9011, offsetTime),
    ratEntry(0x920a, 6765, 1000, le), // 6.765 mm
    shortEntry(0xa405, 24, le), // 24mm eq
    asciiEntry(0xa434, lensModel),
  ];
  const exifBytes = buildIfdSection(exifEntries, exifOffset, le);
  const gpsOffset = exifOffset + exifBytes.length;

  const gpsEntries = [
    asciiEntry(0x0001, latRef),
    rat3Entry(0x0002, latDms[0][0], latDms[0][1], latDms[1][0], latDms[1][1], latDms[2][0], latDms[2][1], le),
    asciiEntry(0x0003, lonRef),
    rat3Entry(0x0004, lonDms[0][0], lonDms[0][1], lonDms[1][0], lonDms[1][1], lonDms[2][0], lonDms[2][1], le),
    byteEntry(0x0005, altRef),
    ratEntry(0x0006, Math.round(altMeters * 10), 10, le),
    asciiEntry(0x001d, "2025:09:18"),
  ];
  const gpsBytes = buildIfdSection(gpsEntries, gpsOffset, le);

  const ifd0FinalEntries = [
    asciiEntry(0x010f, make),
    asciiEntry(0x0110, model),
    shortEntry(0x0112, orientation, le),
    asciiEntry(0x0131, "OfflineTest 1.0"),
    asciiEntry(0x0132, dateTime),
    longEntry(0x8769, exifOffset, le),
    longEntry(0x8825, gpsOffset, le),
  ];
  const ifd0Bytes = buildIfdSection(ifd0FinalEntries, tiffHeaderSize, le);

  const header = le ? [0x49, 0x49] : [0x4d, 0x4d];
  pushU16(header, 42, le);
  pushU32(header, 8, le);

  return new Uint8Array([...header, ...ifd0Bytes, ...exifBytes, ...gpsBytes]);
}

function makeJpegSegment(marker, payloadBytes) {
  const segLen = payloadBytes.length + 2;
  const out = new Uint8Array(2 + segLen);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (segLen >> 8) & 0xff;
  out[3] = segLen & 0xff;
  out.set(payloadBytes, 4);
  return out;
}

function buildSyntheticJpeg({ tiffBytes, width = 4032, height = 3024, includeExtras = true }) {
  const parts = [];
  // SOI
  parts.push(new Uint8Array([0xff, 0xd8]));

  // APP0 JFIF
  const jfif = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  parts.push(makeJpegSegment(0xe0, jfif));

  // APP1 EXIF
  const exifPayload = new Uint8Array(6 + tiffBytes.length);
  exifPayload.set(Buffer.from("Exif\0\0", "ascii"), 0);
  exifPayload.set(tiffBytes, 6);
  parts.push(makeJpegSegment(0xe1, exifPayload));

  // APP2 Display P3 ICC Profile (MUST be preserved!)
  const iccPayload = Buffer.concat([
    Buffer.from("ICC_PROFILE\0", "ascii"),
    Buffer.from([0x01, 0x01]),
    Buffer.from("Display P3 synthetic ICC profile payload 0123456789", "ascii"),
  ]);
  parts.push(makeJpegSegment(0xe2, iccPayload));

  if (includeExtras) {
    // APP1 XMP
    const xmpPrefix = Buffer.from(
      [
        0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f, 0x2f, 0x6e, 0x73, 0x2e, 0x61, 0x64, 0x6f, 0x62, 0x65, 0x2e, 0x63, 0x6f,
        0x6d, 0x2f, 0x78, 0x61, 0x70, 0x2f, 0x31, 0x2e, 0x30, 0x2f, 0x00,
      ],
    );
    const xmpBody = Buffer.from("<x:xmpmeta>Synthetic XMP</x:xmpmeta>", "utf8");
    parts.push(makeJpegSegment(0xe1, Buffer.concat([xmpPrefix, xmpBody])));

    // Non-ICC APP2 (MPF metadata - should be stripped)
    parts.push(makeJpegSegment(0xe2, Buffer.from("MPF\0synthetic-non-icc-app2", "ascii")));

    // APP12 Picture Info (should be stripped)
    parts.push(makeJpegSegment(0xec, Buffer.from("Ducky\0synthetic-app12", "ascii")));

    // APP13 IPTC (should be stripped)
    parts.push(makeJpegSegment(0xed, Buffer.from("Photoshop 3.0\x008BIMsynthetic-iptc", "ascii")));

    // APP14 Adobe Color Transform (12 bytes starting with "Adobe" - should be preserved!)
    const adobeColor = Buffer.concat([Buffer.from("Adobe", "ascii"), Buffer.from([0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01])]);
    parts.push(makeJpegSegment(0xee, adobeColor));

    // APP14 Non-Color (should be stripped!)
    parts.push(makeJpegSegment(0xee, Buffer.from("CustomVendorTag12345", "ascii")));

    // COM Comment (should be stripped!)
    parts.push(makeJpegSegment(0xfe, Buffer.from("Private camera comment with location note", "utf8")));
  }

  // DQT (minimal quantization table)
  const dqt = new Uint8Array(65);
  dqt[0] = 0;
  dqt.fill(16, 1);
  parts.push(makeJpegSegment(0xdb, dqt));

  // SOF0 (Baseline DCT) with dimensions
  const sof0 = new Uint8Array([
    0x08, // 8-bit precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01, // 1 component
    0x01,
    0x11,
    0x00,
  ]);
  parts.push(makeJpegSegment(0xc0, sof0));

  // DHT (minimal Huffman table)
  parts.push(makeJpegSegment(0xc4, new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])));

  // SOS + synthetic entropy-coded image stream + EOI (must survive byte-for-byte!)
  const sosAndPayload = Buffer.from([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    // Synthetic entropy-coded scan bytes including stuffed 0xFF 0x00 sequence
    0xab, 0xcd, 0xef, 0x12, 0x34, 0xff, 0x00, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x42, 0x19, 0x87,
    // EOI
    0xff, 0xd9,
  ]);
  parts.push(sosAndPayload);

  return {
    jpegBytes: Buffer.concat(parts),
    iccPayload,
    sosAndPayload,
  };
}

function findSosSlice(jpegBytes) {
  let offset = 2;
  while (offset < jpegBytes.length) {
    if (jpegBytes[offset] !== 0xff) break;
    const markerStart = offset;
    while (offset < jpegBytes.length && jpegBytes[offset] === 0xff) offset++;
    const marker = jpegBytes[offset++];
    if (marker === 0xda) {
      return jpegBytes.subarray(markerStart);
    }
    if (marker === 0xd9) break;
    const segLen = (jpegBytes[offset] << 8) | jpegBytes[offset + 1];
    offset += segLen;
  }
  return null;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4); // parser reads chunk layout; CRC placeholder is 4 bytes
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildSyntheticPng(tiffBytes) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1920, 0);
  ihdr.writeUInt32BE(1080, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const text = Buffer.from("Software\0OfflineMacTools Test", "utf8");
  const itxt = Buffer.from("XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta>PNG XMP</x:xmpmeta>", "utf8");
  const iccp = Buffer.from("Display P3\0\0synthetic", "utf8");
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("iCCP", iccp),
    pngChunk("eXIf", Buffer.from(tiffBytes)),
    pngChunk("tEXt", text),
    pngChunk("iTXt", itxt),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function riffChunk(fourcc, data) {
  const hdr = Buffer.alloc(8);
  hdr.write(fourcc, 0, 4, "ascii");
  hdr.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([hdr, data, pad]);
}

function buildSyntheticWebp(tiffBytes) {
  // VP8X chunk: flags(4) + width-1 (3 bytes LE) + height-1 (3 bytes LE)
  const vp8x = Buffer.alloc(10);
  const wMinus1 = 2560 - 1;
  const hMinus1 = 1440 - 1;
  vp8x[4] = wMinus1 & 0xff;
  vp8x[5] = (wMinus1 >> 8) & 0xff;
  vp8x[6] = (wMinus1 >> 16) & 0xff;
  vp8x[7] = hMinus1 & 0xff;
  vp8x[8] = (hMinus1 >> 8) & 0xff;
  vp8x[9] = (hMinus1 >> 16) & 0xff;

  const exifData = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), Buffer.from(tiffBytes)]);
  const xmpData = Buffer.from("<x:xmpmeta>WebP XMP</x:xmpmeta>", "utf8");
  const iccpData = Buffer.from("Synthetic WebP ICC", "ascii");

  const body = Buffer.concat([
    Buffer.from("WEBP", "ascii"),
    riffChunk("VP8X", vp8x),
    riffChunk("ICCP", iccpData),
    riffChunk("EXIF", exifData),
    riffChunk("XMP ", xmpData),
  ]);
  const riffHeader = Buffer.alloc(8);
  riffHeader.write("RIFF", 0, 4, "ascii");
  riffHeader.writeUInt32LE(body.length, 4);
  return Buffer.concat([riffHeader, body]);
}

// --- Test Suites ---

describe("EXIF/GPS binary parser & lossless JPEG scrubber", () => {
  it("parses Little-Endian (II) JPEG EXIF/GPS and losslessly scrubs while preserving SOS & ICC Profile", () => {
    // Yosemite Valley: 37 deg 44' 44.1" N, 119 deg 35' 37.0" W, Alt 1218.0 m
    const tiffII = buildSyntheticTiff({
      le: true,
      make: "Apple",
      model: "iPhone 16 Pro",
      lensModel: "iPhone 16 Pro back triple camera 6.765mm f/1.78",
      dateTime: "2025:09:18 17:42:15",
      offsetTime: "-07:00",
      latRef: "N",
      latDms: [
        [37, 1],
        [44, 1],
        [441, 10],
      ],
      lonRef: "W",
      lonDms: [
        [119, 1],
        [35, 1],
        [370, 10],
      ],
      altMeters: 1218,
      altRef: 0,
    });

    const { jpegBytes, iccPayload, sosAndPayload } = buildSyntheticJpeg({
      tiffBytes: tiffII,
      width: 4032,
      height: 3024,
      includeExtras: true,
    });

    const meta = exif.parseImageMetadata(jpegBytes, "yosemite-ii.jpg");
    assert.equal(meta.format, "JPEG");
    assert.equal(meta.tiffEndian, "Little-endian (II)");
    assert.equal(meta.privacyRisk, "high");
    assert.equal(meta.hasGps, true);
    assert.equal(meta.hasExif, true);
    assert.equal(meta.hasXmp, true);
    assert.equal(meta.hasIptc, true);
    assert.equal(meta.hasApp12, true);
    assert.equal(meta.hasNonColorApp14, true);
    assert.equal(meta.hasNonIccApp2, true);
    assert.equal(meta.hasCom, true);
    assert.equal(meta.hasIccProfile, true);
    assert.equal(meta.canLosslessScrub, true);

    assert.equal(meta.summary.make, "Apple");
    assert.equal(meta.summary.model, "iPhone 16 Pro");
    assert.equal(meta.summary.camera, "Apple iPhone 16 Pro");
    assert.equal(meta.summary.lens, "iPhone 16 Pro back triple camera 6.765mm f/1.78");
    assert.equal(meta.summary.dateTaken, "Sep 18, 2025 at 17:42:15 (-07:00)");
    assert.equal(meta.summary.dimensions, "4032 x 3024 px");
    assert.equal(meta.summary.aperture, "f/1.8");
    assert.equal(meta.summary.shutterSpeed, "1/640 s");
    assert.equal(meta.summary.iso, "ISO 80");

    assert.ok(meta.gps);
    assert.ok(Math.abs(meta.gps.latitude - 37.745583) < 0.0001);
    assert.ok(Math.abs(meta.gps.longitude - -119.593611) < 0.0001);
    assert.equal(meta.gps.altitudeMeters, 1218);

    // Lossless scrub
    const scrub = exif.scrubJpegLossless(jpegBytes);
    assert.equal(scrub.verifiedClean, true);
    assert.equal(scrub.preservedIccProfile, true);
    assert.ok(scrub.bytesRemoved > 0);
    assert.equal(scrub.verification.hasGps, false);
    assert.equal(scrub.verification.hasExif, false);
    assert.equal(scrub.verification.hasXmp, false);
    assert.equal(scrub.verification.hasIptc, false);
    assert.equal(scrub.verification.hasApp12, false);
    assert.equal(scrub.verification.hasNonColorApp14, false);
    assert.equal(scrub.verification.hasNonIccApp2, false);
    assert.equal(scrub.verification.hasCom, false);
    assert.equal(scrub.verification.exifTagCount, 0);

    // ICC profile and Adobe APP14 color marker MUST survive intact
    assert.equal(scrub.verification.hasIccProfile, true);
    assert.ok(Buffer.from(scrub.cleanBytes).includes(iccPayload), "Display P3 ICC profile bytes must be preserved");
    assert.ok(
      scrub.preservedSegments.some((s) => s.label === "APP14 (Adobe Color)"),
      "Adobe APP14 color header must be preserved",
    );

    // Removed segment accounting
    const removedLabels = scrub.removedSegments.map((s) => s.label);
    assert.ok(removedLabels.includes("APP1 (EXIF)"));
    assert.ok(removedLabels.includes("APP1 (XMP)"));
    assert.ok(removedLabels.includes("APP2 (Non-ICC Metadata)"));
    assert.ok(removedLabels.includes("APP12 (Picture Info)"));
    assert.ok(removedLabels.includes("APP13 (IPTC)"));
    assert.ok(removedLabels.includes("APP14 (Non-Color Metadata)"));
    assert.ok(removedLabels.includes("COM (Comment)"));

    // Byte-for-byte SOS entropy-coded image stream verification
    const cleanSos = findSosSlice(scrub.cleanBytes);
    assert.ok(cleanSos);
    assert.equal(Buffer.compare(Buffer.from(cleanSos), sosAndPayload), 0, "SOS payload must match byte-for-byte");
  });

  it("parses Big-Endian (MM) JPEG EXIF/GPS (Southern/Eastern hemisphere + negative altitude) and scrubs cleanly", () => {
    // Sydney Opera House: 33 deg 51' 24.4" S, 151 deg 12' 55.1" E, Alt -4.5 m (below sea level ref = 1)
    const tiffMM = buildSyntheticTiff({
      le: false,
      make: "Sony",
      model: "ILCE-7RM5",
      lensModel: "FE 35mm F1.4 GM",
      dateTime: "2026:01:12 09:15:00",
      offsetTime: "+11:00",
      latRef: "S",
      latDms: [
        [33, 1],
        [51, 1],
        [244, 10],
      ],
      lonRef: "E",
      lonDms: [
        [151, 1],
        [12, 1],
        [551, 10],
      ],
      altMeters: 4.5,
      altRef: 1,
    });

    const { jpegBytes, sosAndPayload } = buildSyntheticJpeg({
      tiffBytes: tiffMM,
      width: 9504,
      height: 6336,
      includeExtras: true,
    });

    const meta = exif.parseImageMetadata(jpegBytes, "sydney-mm.jpg");
    assert.equal(meta.format, "JPEG");
    assert.equal(meta.tiffEndian, "Big-endian (MM)");
    assert.equal(meta.summary.camera, "Sony ILCE-7RM5");
    assert.equal(meta.summary.lens, "FE 35mm F1.4 GM");
    assert.equal(meta.summary.dateTaken, "Jan 12, 2026 at 09:15:00 (+11:00)");
    assert.equal(meta.summary.dimensions, "9504 x 6336 px");
    assert.ok(meta.gps);
    assert.ok(Math.abs(meta.gps.latitude - -33.856778) < 0.0001);
    assert.ok(Math.abs(meta.gps.longitude - 151.215306) < 0.0001);
    assert.equal(meta.gps.altitudeMeters, -4.5);

    const scrub = exif.scrubJpegLossless(jpegBytes);
    assert.equal(scrub.verifiedClean, true);
    assert.equal(scrub.preservedIccProfile, true);
    const cleanSos = findSosSlice(scrub.cleanBytes);
    assert.ok(cleanSos);
    assert.equal(Buffer.compare(Buffer.from(cleanSos), sosAndPayload), 0);
  });

  it("parses PNG eXIf/tEXt/iTXt/iCCP and WebP EXIF/XMP/ICCP accurately", () => {
    const tiffII = buildSyntheticTiff({
      le: true,
      make: "Fujifilm",
      model: "X100VI",
      lensModel: "Fujinon 23mm f/2",
      dateTime: "2025:11:03 14:20:00",
      offsetTime: "+00:00",
      latRef: "N",
      latDms: [
        [51, 1],
        [30, 1],
        [260, 10],
      ],
      lonRef: "W",
      lonDms: [
        [0, 1],
        [7, 1],
        [390, 10],
      ],
      altMeters: 15,
    });

    const pngBytes = buildSyntheticPng(tiffII);
    const pngMeta = exif.parseImageMetadata(pngBytes, "london.png");
    assert.equal(pngMeta.format, "PNG");
    assert.equal(pngMeta.summary.dimensions, "1920 x 1080 px");
    assert.equal(pngMeta.summary.camera, "Fujifilm X100VI");
    assert.equal(pngMeta.summary.lens, "Fujinon 23mm f/2");
    assert.equal(pngMeta.hasGps, true);
    assert.equal(pngMeta.hasXmp, true);
    assert.equal(pngMeta.hasIccProfile, true);
    assert.equal(pngMeta.canLosslessScrub, false);
    assert.ok(Math.abs(pngMeta.gps.latitude - 51.507222) < 0.0001);

    const tiffMM = buildSyntheticTiff({
      le: false,
      make: "Leica",
      model: "Q3",
      lensModel: "Summilux 28mm f/1.7",
      dateTime: "2025:12:01 11:00:00",
      offsetTime: "+09:00",
      latRef: "N",
      latDms: [
        [35, 1],
        [40, 1],
        [350, 10],
      ],
      lonRef: "E",
      lonDms: [
        [139, 1],
        [46, 1],
        [20, 10],
      ],
      altMeters: 40,
    });

    const webpBytes = buildSyntheticWebp(tiffMM);
    const webpMeta = exif.parseImageMetadata(webpBytes, "tokyo.webp");
    assert.equal(webpMeta.format, "WebP");
    assert.equal(webpMeta.tiffEndian, "Big-endian (MM)");
    assert.equal(webpMeta.summary.dimensions, "2560 x 1440 px");
    assert.equal(webpMeta.summary.camera, "Leica Q3");
    assert.equal(webpMeta.summary.lens, "Summilux 28mm f/1.7");
    assert.equal(webpMeta.hasGps, true);
    assert.equal(webpMeta.hasXmp, true);
    assert.equal(webpMeta.hasIccProfile, true);
    assert.equal(webpMeta.canLosslessScrub, false);
    assert.ok(Math.abs(webpMeta.gps.latitude - 35.676389) < 0.0001);
  });

  it("never mutates original files and auto-increments -clean-2/-clean-3 safely", () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "raycast-exif-files-"));
    try {
      const tiffII = buildSyntheticTiff({
        le: true,
        make: "Nikon",
        model: "Z8",
        lensModel: "NIKKOR Z 50mm f/1.8 S",
        dateTime: "2025:08:05 18:00:00",
        offsetTime: "-04:00",
        latRef: "N",
        latDms: [
          [40, 1],
          [42, 1],
          [460, 10],
        ],
        lonRef: "W",
        lonDms: [
          [74, 1],
          [0, 1],
          [210, 10],
        ],
        altMeters: 10,
      });

      const { jpegBytes } = buildSyntheticJpeg({ tiffBytes: tiffII });
      const origPath = path.join(workDir, "vacation.JPG");
      fs.writeFileSync(origPath, jpegBytes);
      const origHashBefore = crypto.createHash("sha256").update(fs.readFileSync(origPath)).digest("hex");

      // First scrub -> vacation-clean.JPG
      const first = files.scrubPhotoFile(origPath);
      assert.equal(first.status, "cleaned");
      assert.equal(path.basename(first.outputPath), "vacation-clean.JPG");
      assert.equal(first.result.verifiedClean, true);

      // Second scrub -> vacation-clean-2.JPG
      const second = files.scrubPhotoFile(origPath);
      assert.equal(second.status, "cleaned");
      assert.equal(path.basename(second.outputPath), "vacation-clean-2.JPG");

      // Third scrub -> vacation-clean-3.JPG
      const third = files.scrubPhotoFile(origPath);
      assert.equal(third.status, "cleaned");
      assert.equal(path.basename(third.outputPath), "vacation-clean-3.JPG");

      // Original file MUST remain byte-for-byte identical
      const origHashAfter = crypto.createHash("sha256").update(fs.readFileSync(origPath)).digest("hex");
      assert.equal(origHashAfter, origHashBefore, "Original file must never be mutated");

      // Non-JPEG file should be skipped safely
      const pngPath = path.join(workDir, "graphic.png");
      fs.writeFileSync(pngPath, buildSyntheticPng(tiffII));
      const skippedPng = files.scrubPhotoFile(pngPath);
      assert.equal(skippedPng.status, "skipped");
      assert.equal(fs.existsSync(path.join(workDir, "graphic-clean.png")), false);

      // Directory should be skipped safely
      const skippedDir = files.scrubPhotoFile(workDir);
      assert.equal(skippedDir.status, "skipped");
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("walks progressive multi-scan JPEGs, strips inter-scan COM/APPn, and drops trailing Motion Photo data after EOI (Issue 1)", () => {
    const parts = [];
    parts.push(new Uint8Array([0xff, 0xd8])); // SOI
    const jfif = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
    parts.push(makeJpegSegment(0xe0, jfif));

    const dqt = new Uint8Array(65);
    dqt[0] = 0;
    dqt.fill(16, 1);
    parts.push(makeJpegSegment(0xdb, dqt));

    // SOF2 (Progressive DCT)
    const sof2 = new Uint8Array([0x08, 0x04, 0x00, 0x06, 0x00, 0x01, 0x01, 0x11, 0x00]);
    parts.push(makeJpegSegment(0xc2, sof2));

    // DRI (Restart interval)
    parts.push(makeJpegSegment(0xdd, new Uint8Array([0x00, 0x04])));

    // DHT 1
    parts.push(makeJpegSegment(0xc4, new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])));

    // Scan 1 with byte-stuffed 0xFF 0x00 and RST0/RST1 restart markers
    const scan1 = Buffer.from([
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x11, 0x22, 0xff, 0x00, 0x33, 0xff, 0xd0, 0x44, 0x55, 0xff, 0xd1, 0x66,
    ]);
    parts.push(scan1);

    // Inter-scan COM comment AND inter-scan APP1 metadata placed BETWEEN scans!
    parts.push(makeJpegSegment(0xfe, Buffer.from("SECRET INTER-SCAN COMMENT", "utf8")));
    parts.push(makeJpegSegment(0xe1, Buffer.from("InterScanSecretMetadata", "ascii")));

    // DHT 2 between scans (MUST be preserved!)
    const dht2 = makeJpegSegment(0xc4, new Uint8Array([0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01]));
    parts.push(dht2);

    // Scan 2
    const scan2 = Buffer.from([
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x01, 0x3f, 0x00,
      0xaa, 0xbb, 0xff, 0x00, 0xcc, 0xdd, 0xff, 0xd2, 0xee,
    ]);
    parts.push(scan2);

    // EOI
    parts.push(new Uint8Array([0xff, 0xd9]));

    // Appended Motion Photo MP4 trailing payload AFTER EOI
    const motionPhotoTrailer = Buffer.from("ftypmp42MOTION_PHOTO_SECRET_VIDEO_PAYLOAD_1234567890", "ascii");
    parts.push(motionPhotoTrailer);

    const progressiveJpeg = Buffer.concat(parts);

    const meta = exif.parseImageMetadata(progressiveJpeg, "motion-progressive.jpg");
    assert.equal(meta.hasValidStructure, true);
    assert.equal(meta.isTruncated, false);
    assert.equal(meta.hasCom, true);
    assert.equal(meta.hasExif, true);
    assert.equal(meta.hasTrailingData, true);
    assert.equal(meta.trailingByteCount, motionPhotoTrailer.length);
    assert.ok(meta.metadataKinds.includes("Trailing Data"));
    assert.ok(meta.metadataKinds.includes("JPEG Comment"));

    const scrub = exif.scrubJpegLossless(progressiveJpeg);
    assert.equal(scrub.verifiedClean, true);
    assert.equal(scrub.verification.hasTrailingData, false);
    assert.equal(scrub.verification.hasCom, false);
    assert.equal(scrub.verification.hasExif, false);
    assert.equal(scrub.verification.hasAnyMetadata, false);

    const cleanBuf = Buffer.from(scrub.cleanBytes);
    assert.equal(cleanBuf.includes(Buffer.from("SECRET INTER-SCAN COMMENT")), false);
    assert.equal(cleanBuf.includes(Buffer.from("InterScanSecretMetadata")), false);
    assert.equal(cleanBuf.includes(Buffer.from("MOTION_PHOTO_SECRET_VIDEO_PAYLOAD")), false);
    // Ends strictly at EOI (0xFF 0xD9)
    assert.equal(cleanBuf[cleanBuf.length - 2], 0xff);
    assert.equal(cleanBuf[cleanBuf.length - 1], 0xd9);
    // Both SOS scans + inter-scan DHT MUST survive byte-for-byte intact
    assert.ok(cleanBuf.includes(scan1), "Scan 1 bytes must survive intact");
    assert.ok(cleanBuf.includes(dht2), "Inter-scan DHT must survive intact");
    assert.ok(cleanBuf.includes(scan2), "Scan 2 bytes must survive intact");
  });

  it("rejects truncated and corrupt JPEGs without SOS/EOI and never reports verifiedClean (Issue 2)", () => {
    const tiffII = buildSyntheticTiff({
      le: true,
      make: "Apple",
      model: "iPhone 16 Pro",
      lensModel: "Main",
      dateTime: "2026:02:01 12:00:00",
      offsetTime: "+00:00",
      latRef: "N",
      latDms: [[37, 1], [44, 1], [0, 1]],
      lonRef: "W",
      lonDms: [[122, 1], [25, 1], [0, 1]],
      altMeters: 20,
    });

    // Case A: Truncated APP1 segment whose length exceeds file bounds (still contains readable EXIF!)
    const exifPayload = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), Buffer.from(tiffII)]);
    const truncatedApp1 = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x20, 0x00]), // declares 8192-byte APP1
      exifPayload.subarray(0, 60), // truncated!
    ]);
    const truncMetaA = exif.parseImageMetadata(truncatedApp1, "truncated-app1.jpg");
    assert.equal(truncMetaA.isTruncated, true);
    assert.equal(truncMetaA.hasValidStructure, false);
    assert.throws(() => exif.scrubJpegLossless(truncatedApp1), /Invalid or truncated JPEG image/);

    // Case B: JPEG with SOI + DQT + SOF0 + EOI but NO SOS scan
    const noSosJpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      makeJpegSegment(0xc0, new Uint8Array([0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00])),
      Buffer.from([0xff, 0xd9]),
    ]);
    assert.throws(() => exif.scrubJpegLossless(noSosJpeg), /Invalid or truncated JPEG image/);

    // Case C: JPEG truncated inside SOS entropy scan (missing EOI)
    const noEoiJpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      makeJpegSegment(0xc0, new Uint8Array([0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00])),
      Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0x56]),
    ]);
    const truncMetaC = exif.parseImageMetadata(noEoiJpeg, "truncated-scan.jpg");
    assert.equal(truncMetaC.isTruncated, true);
    assert.equal(truncMetaC.hasValidStructure, false);
    assert.throws(() => exif.scrubJpegLossless(noEoiJpeg), /Invalid or truncated JPEG image/);

    // Case D: scrubPhotoFile throws on truncated JPEG and does NOT write an output file
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "raycast-exif-trunc-"));
    try {
      const badPath = path.join(workDir, "broken.jpg");
      fs.writeFileSync(badPath, truncatedApp1);
      assert.throws(() => files.scrubPhotoFile(badPath), /Invalid or truncated JPEG image/);
      assert.equal(fs.existsSync(path.join(workDir, "broken-clean.jpg")), false);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("preserves EXIF Orientation (tags 2..8) via minimal 1-tag APP1 while stripping all private metadata (Issue 3)", () => {
    const portraitTiff = buildSyntheticTiff({
      le: true,
      make: "Apple",
      model: "iPhone 16 Pro Max",
      lensModel: "Secret Lens 24mm",
      dateTime: "2026:03:14 15:09:26",
      offsetTime: "-07:00",
      latRef: "N",
      latDms: [[37, 1], [46, 1], [290, 10]],
      lonRef: "W",
      lonDms: [[122, 1], [25, 1], [90, 10]],
      altMeters: 52,
      orientation: 6, // Rotated 90 deg CW (portrait iPhone photo)
    });

    const { jpegBytes, sosAndPayload } = buildSyntheticJpeg({
      tiffBytes: portraitTiff,
      width: 4032,
      height: 3024,
      includeExtras: true,
    });

    const origMeta = exif.parseImageMetadata(jpegBytes, "portrait.jpg");
    assert.equal(origMeta.summary.orientation, "6 (Rotated 90 deg CW)");
    assert.equal(origMeta.hasGps, true);
    assert.equal(origMeta.hasExif, true);

    const scrub = exif.scrubJpegLossless(jpegBytes);
    assert.equal(scrub.verifiedClean, true);
    assert.equal(scrub.preservedOrientation, 6);
    assert.equal(scrub.verification.summary.orientation, "6 (Rotated 90 deg CW)");
    assert.equal(scrub.verification.hasOrientationOnlyExif, true);
    assert.equal(scrub.verification.hasExif, false);
    assert.equal(scrub.verification.hasGps, false);
    assert.equal(scrub.verification.hasAnyMetadata, false);
    assert.equal(scrub.verification.privacyRisk, "none");
    assert.equal(scrub.verification.exifTagCount, 0);
    assert.ok(
      scrub.preservedSegments.some((s) => s.label === "APP1 (Orientation Only)" && s.bytes === 36),
      "Minimal 36-byte Orientation-only APP1 must be recorded as preserved",
    );

    // Zero private strings remain anywhere in output bytes
    const cleanBuf = Buffer.from(scrub.cleanBytes);
    assert.equal(cleanBuf.includes(Buffer.from("Apple")), false);
    assert.equal(cleanBuf.includes(Buffer.from("iPhone")), false);
    assert.equal(cleanBuf.includes(Buffer.from("Secret Lens")), false);
    assert.equal(cleanBuf.includes(Buffer.from("OfflineTest")), false);
    assert.equal(cleanBuf.includes(Buffer.from("2026:03:14")), false);

    // Pixel stream still identical byte-for-byte
    const cleanSos = findSosSlice(scrub.cleanBytes);
    assert.ok(cleanSos);
    assert.equal(Buffer.compare(Buffer.from(cleanSos), sosAndPayload), 0);

    // Re-scrubbing an already-cleaned portrait JPEG is idempotent
    const rescrub = exif.scrubJpegLossless(scrub.cleanBytes);
    assert.equal(rescrub.verifiedClean, true);
    assert.equal(rescrub.preservedOrientation, 6);
    assert.equal(Buffer.compare(Buffer.from(rescrub.cleanBytes), cleanBuf), 0);
  });

  it("parses ISO 23008-12 HEIC & AVIF Exif items using 4-byte TIFF offset WITHOUT Exif\\0\\0 prefix (Issue 4)", () => {
    function makeIsoBox(type, payload) {
      const hdr = Buffer.alloc(8);
      hdr.writeUInt32BE(8 + payload.length, 0);
      hdr.write(type, 4, 4, "ascii");
      return Buffer.concat([hdr, payload]);
    }

    function buildIsobmff({ brand, width, height, exifItemPayload, infeVersion = 2, ilocVersion = 0 }) {
      const ftypPayload = Buffer.concat([
        Buffer.from(brand, "ascii"),
        Buffer.alloc(4),
        Buffer.from(brand, "ascii"),
      ]);
      const ftyp = makeIsoBox("ftyp", ftypPayload);

      // ispe FullBox (4B v/f + 4B w + 4B h)
      const ispePayload = Buffer.alloc(12);
      ispePayload.writeUInt32BE(width, 4);
      ispePayload.writeUInt32BE(height, 8);
      const iprp = makeIsoBox("iprp", makeIsoBox("ipco", makeIsoBox("ispe", ispePayload)));

      // infe box for item_ID = 2, item_type = "Exif"
      let infePayload;
      if (infeVersion === 2) {
        infePayload = Buffer.alloc(13);
        infePayload[0] = 2; // version 2
        infePayload.writeUInt16BE(2, 4); // item_ID = 2
        infePayload.writeUInt16BE(0, 6); // protection
        infePayload.write("Exif", 8, 4, "ascii");
      } else {
        infePayload = Buffer.alloc(15);
        infePayload[0] = 3; // version 3
        infePayload.writeUInt32BE(2, 4); // item_ID = 2
        infePayload.writeUInt16BE(0, 8); // protection
        infePayload.write("Exif", 10, 4, "ascii");
      }
      const infe = makeIsoBox("infe", infePayload);

      const iinfHeader = Buffer.alloc(infeVersion === 2 ? 6 : 8);
      if (infeVersion === 2) {
        iinfHeader[0] = 0; // version 0
        iinfHeader.writeUInt16BE(1, 4);
      } else {
        iinfHeader[0] = 1; // version 1
        iinfHeader.writeUInt32BE(1, 4);
      }
      const iinf = makeIsoBox("iinf", Buffer.concat([iinfHeader, infe]));

      // Helper to build iloc given exact absolute file offset of exifItemPayload
      function buildIloc(absOffset) {
        const parts = [];
        const hdr = Buffer.alloc(6);
        hdr[0] = ilocVersion;
        hdr[4] = 0x44; // offset_size=4, length_size=4
        hdr[5] = 0x00; // base_offset_size=0, index_size=0
        parts.push(hdr);
        if (ilocVersion < 2) {
          const cnt = Buffer.alloc(2);
          cnt.writeUInt16BE(1, 0);
          parts.push(cnt);
          const id = Buffer.alloc(2);
          id.writeUInt16BE(2, 0);
          parts.push(id);
        } else {
          const cnt = Buffer.alloc(4);
          cnt.writeUInt32BE(1, 0);
          parts.push(cnt);
          const id = Buffer.alloc(4);
          id.writeUInt32BE(2, 0);
          parts.push(id);
        }
        if (ilocVersion === 1 || ilocVersion === 2) {
          parts.push(Buffer.alloc(2)); // construction_method = 0 (file offset)
        }
        const tail = Buffer.alloc(12);
        tail.writeUInt16BE(0, 0); // data_reference_index
        tail.writeUInt16BE(1, 2); // extent_count = 1
        tail.writeUInt32BE(absOffset, 4);
        tail.writeUInt32BE(exifItemPayload.length, 8);
        parts.push(tail);
        return makeIsoBox("iloc", Buffer.concat(parts));
      }

      // Compute exact offset with a placeholder iloc of same length
      const metaFullHdr = Buffer.alloc(4);
      const dummyMeta = makeIsoBox("meta", Buffer.concat([metaFullHdr, iprp, iinf, buildIloc(0)]));
      const mdatHeaderSize = 8;
      const exifAbsOffset = ftyp.length + dummyMeta.length + mdatHeaderSize;
      const realMeta = makeIsoBox("meta", Buffer.concat([metaFullHdr, iprp, iinf, buildIloc(exifAbsOffset)]));
      const mdat = makeIsoBox("mdat", exifItemPayload);

      return Buffer.concat([ftyp, realMeta, mdat]);
    }

    // Case A: HEIC with 4-byte offset = 0 pointing DIRECTLY to II*\0 (NO Exif\0\0!)
    const heicTiffII = buildSyntheticTiff({
      le: true,
      make: "Apple",
      model: "iPhone 16 Pro",
      lensModel: "Main 24mm",
      dateTime: "2026:04:01 10:30:00",
      offsetTime: "-07:00",
      latRef: "N",
      latDms: [[37, 1], [48, 1], [350, 10]],
      lonRef: "W",
      lonDms: [[122, 1], [28, 1], [420, 10]],
      altMeters: 67,
    });
    const directExifBlock = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x00]), Buffer.from(heicTiffII)]);
    const heicBytes = buildIsobmff({
      brand: "heic",
      width: 4032,
      height: 3024,
      exifItemPayload: directExifBlock,
      infeVersion: 2,
      ilocVersion: 0,
    });

    const heicMeta = exif.parseImageMetadata(heicBytes, "golden-gate.heic");
    assert.equal(heicMeta.format, "HEIC");
    assert.equal(heicMeta.hasExif, true);
    assert.equal(heicMeta.hasGps, true);
    assert.equal(heicMeta.privacyRisk, "high");
    assert.equal(heicMeta.summary.camera, "Apple iPhone 16 Pro");
    assert.equal(heicMeta.summary.dimensions, "4032 x 3024 px");
    assert.ok(heicMeta.gps);
    assert.ok(Math.abs(heicMeta.gps.latitude - 37.809722) < 0.0001);
    assert.ok(Math.abs(heicMeta.gps.longitude - -122.478333) < 0.0001);

    // Case B: AVIF with 4-byte offset = 4 (4 bytes padding, NO Exif\0\0!) pointing to MM\0* Big-Endian TIFF
    const avifTiffMM = buildSyntheticTiff({
      le: false,
      make: "Canon",
      model: "EOS R5 Mark II",
      lensModel: "RF 50mm F1.2L",
      dateTime: "2026:05:10 16:00:00",
      offsetTime: "+02:00",
      latRef: "N",
      latDms: [[48, 1], [51, 1], [296, 10]],
      lonRef: "E",
      lonDms: [[2, 1], [17, 1], [402, 10]],
      altMeters: 35,
    });
    const paddedExifBlock = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x04]), // offset = 4 bytes padding
      Buffer.from([0x00, 0x00, 0x00, 0x00]), // 4 padding bytes (NO Exif\0\0)
      Buffer.from(avifTiffMM),
    ]);
    const avifBytes = buildIsobmff({
      brand: "avif",
      width: 8192,
      height: 5464,
      exifItemPayload: paddedExifBlock,
      infeVersion: 3,
      ilocVersion: 2,
    });

    const avifMeta = exif.parseImageMetadata(avifBytes, "paris.avif");
    assert.equal(avifMeta.format, "AVIF");
    assert.equal(avifMeta.tiffEndian, "Big-endian (MM)");
    assert.equal(avifMeta.hasExif, true);
    assert.equal(avifMeta.hasGps, true);
    assert.equal(avifMeta.privacyRisk, "high");
    assert.equal(avifMeta.summary.camera, "Canon EOS R5 Mark II");
    assert.equal(avifMeta.summary.dimensions, "8192 x 5464 px");
    assert.ok(avifMeta.gps);
    assert.ok(Math.abs(avifMeta.gps.latitude - 48.858222) < 0.0001);
    assert.ok(Math.abs(avifMeta.gps.longitude - 2.2945) < 0.0001);
  });

  it("enforces explicit JPEG marker ALLOWLIST stripping GoPro APP6 GPS5 and C2PA APP11 JUMBF (Issue 6)", () => {
    const parts = [];
    parts.push(new Uint8Array([0xff, 0xd8])); // SOI
    // Allowlisted APP0 JFIF
    const jfif = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
    parts.push(makeJpegSegment(0xe0, jfif));
    // GoPro APP6 (0xFFE6) with GPS5 telemetry - NO APP1 EXIF at all!
    const goproApp6 = Buffer.from("GoPro\0GPS5_SECRET_COORDINATES_37.7749_-122.4194", "ascii");
    parts.push(makeJpegSegment(0xe6, goproApp6));
    // C2PA / JUMBF APP11 (0xFFEB)
    const c2paApp11 = Buffer.from("JP\x00\x01jumbc2pa_SECRET_PROVENANCE_SIGNER", "ascii");
    parts.push(makeJpegSegment(0xeb, c2paApp11));
    // Arbitrary APP9 (0xFFE9)
    parts.push(makeJpegSegment(0xe9, Buffer.from("VENDOR_APP9_TAG", "ascii")));
    // Non-JFIF APP0 (should be stripped)
    parts.push(makeJpegSegment(0xe0, Buffer.from("JFXX\0embedded-thumbnail-bytes", "ascii")));
    // Oversized APP14 starting with "Adobe" (>12 bytes, should be stripped)
    parts.push(makeJpegSegment(0xee, Buffer.from("Adobe\0\x64\0\0\0\0\x01EXTRA_HIDDEN_BYTES", "ascii")));

    const dqt = new Uint8Array(65);
    dqt[0] = 0;
    dqt.fill(16, 1);
    parts.push(makeJpegSegment(0xdb, dqt));
    parts.push(makeJpegSegment(0xc0, new Uint8Array([0x08, 0x02, 0x00, 0x03, 0x00, 0x01, 0x01, 0x11, 0x00])));
    parts.push(makeJpegSegment(0xc4, new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])));
    const sosAndEoi = Buffer.from([
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
      0xde, 0xad, 0xbe, 0xef, 0xff, 0x00, 0xca, 0xfe,
      0xff, 0xd9,
    ]);
    parts.push(sosAndEoi);

    const goproJpeg = Buffer.concat(parts);

    // Inspection MUST NOT mark GoPro APP6 / C2PA APP11 as Clean!
    const meta = exif.parseImageMetadata(goproJpeg, "HERO13_0042.JPG");
    assert.equal(meta.hasOtherAppMetadata, true);
    assert.equal(meta.hasAnyMetadata, true);
    assert.equal(meta.privacyRisk, "medium");
    assert.ok(meta.metadataKinds.includes("APP6"));
    assert.ok(meta.metadataKinds.includes("APP11"));
    const app6Seg = meta.segments.find((s) => s.marker === 0xe6);
    const app11Seg = meta.segments.find((s) => s.marker === 0xeb);
    assert.ok(app6Seg && app6Seg.isMetadata === true && app6Seg.preservedOnScrub === false);
    assert.ok(app11Seg && app11Seg.isMetadata === true && app11Seg.preservedOnScrub === false);

    // Scrubbing MUST strip APP6, APP11, APP9, JFXX APP0, and oversized APP14
    const scrub = exif.scrubJpegLossless(goproJpeg);
    assert.equal(scrub.verifiedClean, true);
    assert.equal(scrub.verification.hasOtherAppMetadata, false);
    assert.equal(scrub.verification.hasAnyMetadata, false);
    assert.equal(scrub.verification.privacyRisk, "none");

    const cleanBuf = Buffer.from(scrub.cleanBytes);
    assert.equal(cleanBuf.includes(Buffer.from("GPS5_SECRET_COORDINATES")), false);
    assert.equal(cleanBuf.includes(Buffer.from("c2pa_SECRET_PROVENANCE")), false);
    assert.equal(cleanBuf.includes(Buffer.from("VENDOR_APP9_TAG")), false);
    assert.equal(cleanBuf.includes(Buffer.from("JFXX")), false);
    assert.equal(cleanBuf.includes(Buffer.from("EXTRA_HIDDEN_BYTES")), false);
    assert.ok(cleanBuf.includes(jfif), "Allowlisted APP0 JFIF must be preserved");
    assert.ok(cleanBuf.includes(sosAndEoi), "SOS + EOI must survive intact");
  });

  it("contains zero network calls or forbidden network URLs in src/ and zero em-dashes in repo", () => {
    const srcFiles = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) srcFiles.push(full);
      }
    }
    walk(path.join(REPO_ROOT, "src"));
    assert.ok(srcFiles.length >= 4, "Expected at least 4 TypeScript files in src/");

    const forbiddenNetworkPatterns = [
      /\bfetch\s*\(/,
      /http:\/\//i,
      /https:\/\//i,
      /\bXMLHttpRequest\b/,
      /node:https?\b/,
      /node:net\b/,
      /node:tls\b/,
      /node:dns\b/,
    ];

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbiddenNetworkPatterns) {
        assert.equal(
          pattern.test(content),
          false,
          `Forbidden network pattern ${pattern} matched in ${path.relative(REPO_ROOT, file)}`,
        );
      }
      assert.equal(content.includes("\u2014"), false, `Em-dash found in ${path.relative(REPO_ROOT, file)}`);
      assert.equal(/\bcalm\b/i.test(content), false, `Forbidden word found in ${path.relative(REPO_ROOT, file)}`);
    }

    // Also check top-level metadata & docs for zero em-dashes and zero personal paths
    for (const docFile of ["package.json", "README.md", "LICENSE"]) {
      const content = fs.readFileSync(path.join(REPO_ROOT, docFile), "utf8");
      assert.equal(content.includes("\u2014"), false, `Em-dash found in ${docFile}`);
      assert.equal(/\/Users\//.test(content), false, `Personal path found in ${docFile}`);
      assert.equal(/\bcalm\b/i.test(content), false, `Forbidden word found in ${docFile}`);
    }
  });
});
