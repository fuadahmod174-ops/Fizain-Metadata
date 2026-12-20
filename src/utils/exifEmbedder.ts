import type { TargetFormat } from '../lib/firebase';
import { isAiSignatureTag, stripAiSignaturesFromText } from './aiSignatureSanitizer';
import { isUniversalProhibitedTag } from './prohibitedKeywords';

export interface EmbedMetadataInput {
  title: string;
  description: string;
  tags: string[];
  category?: string;
  rating?: number; // defaults to 5 stars
  outputFilename?: string;
}

const textEncoder = new TextEncoder();

function cleanText(value: string | undefined, fallback = ''): string {
  const normalized = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const scrubbed = stripAiSignaturesFromText(normalized);
  return scrubbed || fallback;
}

function cleanTagList(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = cleanText(raw).replace(/[,;"#<>|]+/g, '').trim();
    if (!t || isAiSignatureTag(t) || isUniversalProhibitedTag(t, 'image')) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 50) break;
  }
  return out;
}

function encodeUtf8Bytes(str: string, withNull = false): Uint8Array {
  const raw = textEncoder.encode(str);
  if (!withNull) return raw;
  const out = new Uint8Array(raw.length + 1);
  out.set(raw, 0);
  out[raw.length] = 0;
  return out;
}

function encodeUtf16LeBytes(str: string, withNull = true): Uint8Array {
  const unitCount = str.length + (withNull ? 1 : 0);
  const out = new Uint8Array(unitCount * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function u16LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >> 8) & 0xff]);
}

function u32LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]);
}

function u16BE(v: number): Uint8Array {
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}

function u32BE(v: number): Uint8Array {
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}

function readU16BE(buf: Uint8Array, offset: number): number {
  return (buf[offset] << 8) | buf[offset + 1];
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0
  );
}

function readU32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0
  );
}

function bytesMatchAscii(buf: Uint8Array, offset: number, ascii: string): boolean {
  if (offset + ascii.length > buf.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (buf[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

// ============================================================================
// Standard XMP Packet (Adobe Bridge / Lightroom / Stock Portals / Windows / macOS)
// ============================================================================
function buildXmpPacketBytes(meta: EmbedMetadataInput): Uint8Array {
  const title = cleanText(meta.title, 'Commercial stock asset').slice(0, 500);
  const desc = cleanText(meta.description || title, title).slice(0, 1500);
  const tags = cleanTagList(meta.tags);
  const category = cleanText(meta.category || '', '');
  const rating = Math.min(5, Math.max(1, Math.round(meta.rating ?? 5)));

  const tagItemsXml = tags
    .map((t) => `          <rdf:li>${escapeXml(t)}</rdf:li>`)
    .join('\n');

  const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:xmp="http://ns.adobe.com/xap/1.0/"
      xmlns:dc="http://purl.org/dc/elements/1.1/"
      xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
      xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/"
      xmp:Rating="${rating}"
      photoshop:Headline="${escapeXml(title)}"${
        category ? `\n      photoshop:Category="${escapeXml(category)}"` : ''
      }>
      <dc:title>
        <rdf:Alt>
          <rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li>
        </rdf:Alt>
      </dc:title>
      <dc:description>
        <rdf:Alt>
          <rdf:li xml:lang="x-default">${escapeXml(desc)}</rdf:li>
        </rdf:Alt>
      </dc:description>${
        tagItemsXml
          ? `
      <dc:subject>
        <rdf:Bag>
${tagItemsXml}
        </rdf:Bag>
      </dc:subject>`
          : ''
      }
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

  return textEncoder.encode(xml);
}

// ============================================================================
// Standard Little-Endian TIFF/EXIF IFD0 + ExifIFD (Windows Explorer 5★ + Tags + Title + Comments)
// ============================================================================
interface TiffEntrySpec {
  tag: number;
  type: number; // 1=BYTE, 2=ASCII, 3=SHORT, 4=LONG, 7=UNDEFINED
  count: number;
  data: Uint8Array;
}

function buildExifTiffPayload(meta: EmbedMetadataInput): Uint8Array {
  const title = cleanText(meta.title, 'Commercial stock asset').slice(0, 500);
  const desc = cleanText(meta.description || title, title).slice(0, 1200);
  const tags = cleanTagList(meta.tags);
  const keywordsStr = tags.join(';').slice(0, 2000);
  const rating = Math.min(5, Math.max(1, Math.round(meta.rating ?? 5)));
  const ratingPercent = rating >= 5 ? 99 : rating * 20;

  const descAscii = encodeUtf8Bytes(desc, true);
  const xpTitle = encodeUtf16LeBytes(title, true);
  const xpComment = encodeUtf16LeBytes(desc, true);
  const xpKeywords = encodeUtf16LeBytes(keywordsStr, true);
  const xpSubject = encodeUtf16LeBytes(title, true);

  const userCommentPrefix = textEncoder.encode('UNICODE\0');
  const userCommentBody = encodeUtf16LeBytes(desc, false);
  const userComment = concatBytes([userCommentPrefix, userCommentBody]);

  // ExifIFD (1 entry: 0x9286 UserComment)
  const exifIfdEntries: TiffEntrySpec[] = [
    { tag: 0x9286, type: 7, count: userComment.length, data: userComment },
  ];

  // IFD0 entries MUST be sorted strictly by ascending tag ID per TIFF 6.0 / EXIF spec
  // (intentionally omits 0x0131 Software tag so zero tool/AI fingerprint is written)
  const ifd0Entries: TiffEntrySpec[] = [
    { tag: 0x010e, type: 2, count: descAscii.length, data: descAscii }, // ImageDescription
    { tag: 0x4746, type: 3, count: 1, data: u16LE(rating) }, // Windows/EXIF Rating (5 stars)
    { tag: 0x4749, type: 3, count: 1, data: u16LE(ratingPercent) }, // Windows RatingPercent (99)
    { tag: 0x8769, type: 4, count: 1, data: u32LE(0) }, // ExifIFD offset placeholder
    { tag: 0x9c9b, type: 1, count: xpTitle.length, data: xpTitle }, // XPTitle
    { tag: 0x9c9c, type: 1, count: xpComment.length, data: xpComment }, // XPComment
    { tag: 0x9c9e, type: 1, count: xpKeywords.length, data: xpKeywords }, // XPKeywords
    { tag: 0x9c9f, type: 1, count: xpSubject.length, data: xpSubject }, // XPSubject
  ];

  // Layout:
  // [0..8): TIFF header ("II", 42, 8)
  // [8..ifd0End): IFD0 table (2 + N*12 + 4 bytes)
  // [ifd0End..ifd0DataEnd): IFD0 out-of-line data (even-aligned)
  // [exifIfdStart..exifIfdEnd): ExifIFD table (2 + M*12 + 4 bytes)
  // [exifIfdEnd..total): ExifIFD out-of-line data
  const ifd0Start = 8;
  const ifd0Size = 2 + ifd0Entries.length * 12 + 4;
  let dataCursor = ifd0Start + ifd0Size;

  const ifd0DataChunks: Uint8Array[] = [];
  const ifd0Offsets = new Map<number, number>();
  for (const entry of ifd0Entries) {
    if (entry.data.length > 4) {
      ifd0Offsets.set(entry.tag, dataCursor);
      const paddedLen = entry.data.length + (entry.data.length % 2);
      const block = new Uint8Array(paddedLen);
      block.set(entry.data, 0);
      ifd0DataChunks.push(block);
      dataCursor += paddedLen;
    }
  }

  const exifIfdStart = dataCursor;
  const exifIfdEntry = ifd0Entries.find((e) => e.tag === 0x8769);
  if (exifIfdEntry) {
    exifIfdEntry.data = u32LE(exifIfdStart);
  }

  const exifIfdSize = 2 + exifIfdEntries.length * 12 + 4;
  let exifDataCursor = exifIfdStart + exifIfdSize;
  const exifDataChunks: Uint8Array[] = [];
  const exifOffsets = new Map<number, number>();
  for (const entry of exifIfdEntries) {
    if (entry.data.length > 4) {
      exifOffsets.set(entry.tag, exifDataCursor);
      const paddedLen = entry.data.length + (entry.data.length % 2);
      const block = new Uint8Array(paddedLen);
      block.set(entry.data, 0);
      exifDataChunks.push(block);
      exifDataCursor += paddedLen;
    }
  }

  const totalSize = exifDataCursor;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // TIFF Header: "II" + 42 + offset 8
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifd0Start, true);

  const writeIfd = (
    startOffset: number,
    entries: TiffEntrySpec[],
    offsetsMap: Map<number, number>
  ) => {
    view.setUint16(startOffset, entries.length, true);
    let pos = startOffset + 2;
    for (const entry of entries) {
      view.setUint16(pos, entry.tag, true);
      view.setUint16(pos + 2, entry.type, true);
      view.setUint32(pos + 4, entry.count, true);
      if (entry.data.length <= 4) {
        out.set(entry.data, pos + 8);
      } else {
        view.setUint32(pos + 8, offsetsMap.get(entry.tag) ?? 0, true);
      }
      pos += 12;
    }
    view.setUint32(pos, 0, true); // next IFD offset = 0
  };

  writeIfd(ifd0Start, ifd0Entries, ifd0Offsets);
  let writePos = ifd0Start + ifd0Size;
  for (const chunk of ifd0DataChunks) {
    out.set(chunk, writePos);
    writePos += chunk.length;
  }

  writeIfd(exifIfdStart, exifIfdEntries, exifOffsets);
  writePos = exifIfdStart + exifIfdSize;
  for (const chunk of exifDataChunks) {
    out.set(chunk, writePos);
    writePos += chunk.length;
  }

  return out;
}

// ============================================================================
// IPTC-IIM APP13 Builder (Adobe Stock / Shutterstock / iStock / Bridge)
// ============================================================================
function makeIptcDataset(record: number, dataset: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + data.length);
  out[0] = 0x1c;
  out[1] = record & 0xff;
  out[2] = dataset & 0xff;
  out[3] = (data.length >> 8) & 0xff;
  out[4] = data.length & 0xff;
  out.set(data, 5);
  return out;
}

function sliceUtf8ToMaxBytes(str: string, maxBytes: number): Uint8Array {
  const full = textEncoder.encode(str);
  if (full.length <= maxBytes) return full;
  // Trim cleanly on UTF-8 character boundaries
  let end = maxBytes;
  while (end > 0 && (full[end] & 0xc0) === 0x80) {
    end--;
  }
  return full.slice(0, end);
}

function buildJpegIptcApp13Segment(meta: EmbedMetadataInput): Uint8Array {
  const title = cleanText(meta.title, 'Commercial stock asset');
  const desc = cleanText(meta.description || title, title);
  const tags = cleanTagList(meta.tags);

  const datasets: Uint8Array[] = [
    // 1:90 Coded Character Set = UTF-8 (ESC % G)
    makeIptcDataset(1, 90, new Uint8Array([0x1b, 0x25, 0x47])),
    // 2:00 Application Record Version = 4
    makeIptcDataset(2, 0, new Uint8Array([0x00, 0x04])),
    // 2:05 Object Name (Title, max 64 bytes)
    makeIptcDataset(2, 5, sliceUtf8ToMaxBytes(title, 64)),
    // 2:105 Headline (Title, max 256 bytes)
    makeIptcDataset(2, 105, sliceUtf8ToMaxBytes(title, 256)),
    // 2:120 Caption/Abstract (Description/Comments, max 2000 bytes)
    makeIptcDataset(2, 120, sliceUtf8ToMaxBytes(desc, 2000)),
  ];

  for (const tag of tags) {
    datasets.push(makeIptcDataset(2, 25, sliceUtf8ToMaxBytes(tag, 64)));
  }

  const iptcRaw = concatBytes(datasets);
  const iptcPadded =
    iptcRaw.length % 2 === 1 ? concatBytes([iptcRaw, new Uint8Array([0])]) : iptcRaw;

  const photoshopHeader = textEncoder.encode('Photoshop 3.0\0');
  const bimSig = textEncoder.encode('8BIM');
  const resourceHeader = concatBytes([
    bimSig,
    u16BE(0x0404), // IPTC-NAA record resource ID
    new Uint8Array([0x00, 0x00]), // empty Pascal string padded to even length
    u32BE(iptcRaw.length),
  ]);

  const payload = concatBytes([photoshopHeader, resourceHeader, iptcPadded]);
  if (payload.length + 2 > 65535) {
    return new Uint8Array(0);
  }
  return concatBytes([new Uint8Array([0xff, 0xed]), u16BE(payload.length + 2), payload]);
}

function buildJpegApp1Segment(headerBytes: Uint8Array, bodyBytes: Uint8Array): Uint8Array {
  const totalLen = 2 + headerBytes.length + bodyBytes.length;
  if (totalLen > 65535) return new Uint8Array(0);
  return concatBytes([new Uint8Array([0xff, 0xe1]), u16BE(totalLen), headerBytes, bodyBytes]);
}

function embedMetadataInJpeg(bytes: Uint8Array, meta: EmbedMetadataInput): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return bytes;
  }

  const exifApp1 = buildJpegApp1Segment(
    textEncoder.encode('Exif\0\0'),
    buildExifTiffPayload(meta)
  );
  const xmpApp1 = buildJpegApp1Segment(
    textEncoder.encode('http://ns.adobe.com/xap/1.0/\0'),
    buildXmpPacketBytes(meta)
  );
  const iptcApp13 = buildJpegIptcApp13Segment(meta);

  const keptChunks: Uint8Array[] = [
    bytes.subarray(0, 2), // SOI (FF D8)
    exifApp1,
    xmpApp1,
    iptcApp13,
  ];

  let pos = 2;
  while (pos < bytes.length - 1) {
    if (bytes[pos] !== 0xff) {
      keptChunks.push(bytes.subarray(pos));
      break;
    }

    // Skip fill FF bytes
    while (pos < bytes.length - 1 && bytes[pos + 1] === 0xff) {
      pos++;
    }
    if (pos >= bytes.length - 1) break;

    const marker = bytes[pos + 1];
    // Standalone markers without length: TEM (01), RST0..7 (D0..D7), SOI (D8), EOI (D9)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      keptChunks.push(bytes.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }

    // Start of Scan (FF DA) -> remainder of file is scan data + EOI
    if (marker === 0xda) {
      keptChunks.push(bytes.subarray(pos));
      break;
    }

    if (pos + 4 > bytes.length) {
      keptChunks.push(bytes.subarray(pos));
      break;
    }

    const segLen = readU16BE(bytes, pos + 2);
    const segEnd = Math.min(bytes.length, pos + 2 + segLen);
    if (segLen < 2 || segEnd > bytes.length) {
      keptChunks.push(bytes.subarray(pos));
      break;
    }

    // Strip ALL COM (0xFE) prompt comments and metadata APP segments:
    // - APP1 (0xE1: old Exif / XMP / ExtendedXMP)
    // - APP3..APP13 (0xE3..0xED: including APP11 C2PA/JUMBF Content Credentials & APP13 IPTC)
    // - APP15 (0xEF)
    // Preserve only APP0 (JFIF), APP2 ICC_PROFILE (color profile), and APP14 Adobe (color transform).
    const shouldKeepAppSegment =
      marker === 0xe0 ||
      (marker === 0xe2 && bytesMatchAscii(bytes, pos + 4, 'ICC_PROFILE\0')) ||
      (marker === 0xee && bytesMatchAscii(bytes, pos + 4, 'Adobe'));
    const isMetadataOrCommentMarker =
      marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && !shouldKeepAppSegment);

    if (!isMetadataOrCommentMarker) {
      keptChunks.push(bytes.subarray(pos, segEnd));
    }

    pos = segEnd;
  }

  return concatBytes(keptChunks);
}

// ============================================================================
// PNG Chunk Splicer (`eXIf`, `iTXt` XMP, `tEXt` Title/Description/Keywords/Rating)
// ============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(typeBytes: Uint8Array, dataBytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = CRC32_TABLE[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < dataBytes.length; i++) {
    c = CRC32_TABLE[(c ^ dataBytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = textEncoder.encode(type);
  const out = new Uint8Array(12 + data.length);
  out.set(u32BE(data.length), 0);
  out.set(typeBytes, 4);
  out.set(data, 8);
  out.set(u32BE(crc32(typeBytes, data)), 8 + data.length);
  return out;
}

function makePngTextChunk(keyword: string, value: string): Uint8Array {
  const keyBytes = textEncoder.encode(keyword);
  const valBytes = textEncoder.encode(value);
  const data = new Uint8Array(keyBytes.length + 1 + valBytes.length);
  data.set(keyBytes, 0);
  data[keyBytes.length] = 0;
  data.set(valBytes, keyBytes.length + 1);
  return makePngChunk('tEXt', data);
}

function embedMetadataInPng(bytes: Uint8Array, meta: EmbedMetadataInput): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || sig.some((b, i) => bytes[i] !== b)) {
    return bytes;
  }

  const title = cleanText(meta.title, 'Commercial stock asset').slice(0, 500);
  const desc = cleanText(meta.description || title, title).slice(0, 1500);
  const tags = cleanTagList(meta.tags);

  const exifChunk = makePngChunk('eXIf', buildExifTiffPayload(meta));
  const xmpKeyword = textEncoder.encode('XML:com.adobe.xmp\0\0\0\0\0');
  const xmpItxtChunk = makePngChunk('iTXt', concatBytes([xmpKeyword, buildXmpPacketBytes(meta)]));

  const extraChunks: Uint8Array[] = [
    exifChunk,
    xmpItxtChunk,
    makePngTextChunk('Title', title),
    makePngTextChunk('Description', desc),
    makePngTextChunk('Comment', desc),
    makePngTextChunk('Keywords', tags.join(', ')),
    makePngTextChunk('Rating', String(Math.min(5, Math.max(1, Math.round(meta.rating ?? 5))))),
  ];

  // Strict allowlist of visual, color, and animation PNG chunks:
  // wipes ALL existing tEXt, zTXt, iTXt (ComfyUI workflows / Automatic1111 parameters / prompts),
  // eXIf, tIME, and C2PA (`caBX`, `jumb`) chunks so zero AI signature remains.
  const allowedPngChunks = new Set([
    'IHDR',
    'PLTE',
    'IDAT',
    'IEND',
    'tRNS',
    'cHRM',
    'gAMA',
    'iCCP',
    'sBIT',
    'sRGB',
    'bKGD',
    'hIST',
    'pHYs',
    'sPLT',
    'cICP',
    'mDCV',
    'cLLI',
    'acTL',
    'fcTL',
    'fdAT',
  ]);

  const outChunks: Uint8Array[] = [bytes.subarray(0, 8)];
  let pos = 8;
  let insertedMeta = false;

  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos);
    const totalChunkLen = 12 + len;
    if (pos + totalChunkLen > bytes.length) {
      outChunks.push(bytes.subarray(pos));
      break;
    }

    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7]
    );

    if (allowedPngChunks.has(type)) {
      outChunks.push(bytes.subarray(pos, pos + totalChunkLen));
    }

    if (type === 'IHDR' && !insertedMeta) {
      outChunks.push(...extraChunks);
      insertedMeta = true;
    }

    pos += totalChunkLen;
    if (type === 'IEND') break;
  }

  return concatBytes(outChunks);
}

// ============================================================================
// WebP RIFF Splicer (`VP8X` flags + `EXIF` + `XMP `)
// ============================================================================
function makeRiffChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const pad = data.length % 2;
  const out = new Uint8Array(8 + data.length + pad);
  out.set(textEncoder.encode(fourcc.slice(0, 4)), 0);
  out.set(u32LE(data.length), 4);
  out.set(data, 8);
  return out;
}

function parseWebpDimensions(fourcc: string, data: Uint8Array): { width: number; height: number } | null {
  if (fourcc === 'VP8 ' && data.length >= 10) {
    // Keyframe start code 9D 01 2A at byte 3..5
    if (data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
      const w = (data[6] | (data[7] << 8)) & 0x3fff;
      const h = (data[8] | (data[9] << 8)) & 0x3fff;
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  } else if (fourcc === 'VP8L' && data.length >= 5 && data[0] === 0x2f) {
    const bits = readU32LE(data, 1);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >> 14) & 0x3fff) + 1;
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

function embedMetadataInWebp(bytes: Uint8Array, meta: EmbedMetadataInput): Uint8Array {
  if (
    bytes.length < 16 ||
    !bytesMatchAscii(bytes, 0, 'RIFF') ||
    !bytesMatchAscii(bytes, 8, 'WEBP')
  ) {
    return bytes;
  }

  const kept: Array<{ fourcc: string; data: Uint8Array }> = [];
  let hasVp8x = false;
  let dims: { width: number; height: number } | null = null;
  let pos = 12;

  while (pos + 8 <= bytes.length) {
    const fourcc = String.fromCharCode(
      bytes[pos],
      bytes[pos + 1],
      bytes[pos + 2],
      bytes[pos + 3]
    );
    const size = readU32LE(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) break;

    const data = bytes.subarray(dataStart, dataEnd);
    // Allowlist only visual, color, and animation RIFF chunks (wipes EXIF, XMP, C2PA, JUMB, and unknown chunks)
    const allowedWebpChunks = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
    if (allowedWebpChunks.has(fourcc)) {
      if (fourcc === 'VP8X' && data.length >= 10) {
        hasVp8x = true;
        const cloned = new Uint8Array(data);
        cloned[0] |= 0x08 | 0x04; // EXIF (bit 3) + XMP (bit 2)
        kept.push({ fourcc, data: cloned });
      } else {
        if (!dims && (fourcc === 'VP8 ' || fourcc === 'VP8L')) {
          dims = parseWebpDimensions(fourcc, data);
        }
        kept.push({ fourcc, data });
      }
    }

    pos = dataEnd + (size % 2);
  }

  const chunks: Uint8Array[] = [];
  if (!hasVp8x && dims) {
    const vp8x = new Uint8Array(10);
    vp8x[0] = 0x08 | 0x04; // EXIF + XMP
    const wMinus1 = Math.max(0, dims.width - 1);
    const hMinus1 = Math.max(0, dims.height - 1);
    vp8x[4] = wMinus1 & 0xff;
    vp8x[5] = (wMinus1 >> 8) & 0xff;
    vp8x[6] = (wMinus1 >> 16) & 0xff;
    vp8x[7] = hMinus1 & 0xff;
    vp8x[8] = (hMinus1 >> 8) & 0xff;
    vp8x[9] = (hMinus1 >> 16) & 0xff;
    chunks.push(makeRiffChunk('VP8X', vp8x));
  }

  for (const item of kept) {
    chunks.push(makeRiffChunk(item.fourcc, item.data));
  }

  chunks.push(makeRiffChunk('EXIF', buildExifTiffPayload(meta)));
  chunks.push(makeRiffChunk('XMP ', buildXmpPacketBytes(meta)));

  const body = concatBytes(chunks);
  const out = new Uint8Array(12 + body.length);
  out.set(textEncoder.encode('RIFF'), 0);
  out.set(u32LE(4 + body.length), 4);
  out.set(textEncoder.encode('WEBP'), 8);
  out.set(body, 12);
  return out;
}

// ============================================================================
// SVG XML XMP Metadata Splicer
// ============================================================================
function embedMetadataInSvg(bytes: Uint8Array, meta: EmbedMetadataInput): Uint8Array {
  const text = new TextDecoder().decode(bytes);
  const closeIdx = text.lastIndexOf('</svg>');
  if (closeIdx === -1) return bytes;

  const title = cleanText(meta.title, 'Commercial stock vector');
  const desc = cleanText(meta.description || title, title);
  const xmpInner = new TextDecoder()
    .decode(buildXmpPacketBytes(meta))
    .replace(/<\?xpacket[\s\S]*?\?>/g, '')
    .trim();

  const metadataBlock = `\n<metadata>\n  <title>${escapeXml(title)}</title>\n  <desc>${escapeXml(
    desc
  )}</desc>\n  ${xmpInner}\n</metadata>\n`;

  const stripped = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<metadata\b[\s\S]*?<\/metadata>/gi, '')
    .replace(/<c2pa\b[\s\S]*?<\/c2pa>/gi, '');
  const insertAt = stripped.lastIndexOf('</svg>');
  const updated = `${stripped.slice(0, insertAt)}${metadataBlock}${stripped.slice(insertAt)}`;
  return textEncoder.encode(updated);
}

// ============================================================================
// MP4 / MOV / M4V Pure Binary ISOBMFF Atom Injector (Zero mdat copy!)
// Includes:
// 1. moov/udta/meta/ilst (iTunes/QuickTime Title, Comment, Description, Genre/Tags, Rating)
// 2. moov/udta/Xtra (Windows Explorer 5-Star WM/SharedUserRating=99, WM/Category, Title, Comments)
// 3. moov/udta/©nam, ©cmt, ©des (QuickTime MOV text atoms)
// 4. Top-level Adobe XMP `uuid` box (BE7ACFCB-97A9-42E8-9C71-999491E3AFAC)
// ============================================================================
const ADOBE_XMP_UUID = new Uint8Array([
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac,
]);

function makeIsoAtom(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  out.set(u32BE(8 + payload.length), 0);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i) & 0xff;
  }
  out.set(payload, 8);
  return out;
}

function makeIsoAtomRawType(typeBytes: [number, number, number, number], payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  out.set(u32BE(8 + payload.length), 0);
  out[4] = typeBytes[0];
  out[5] = typeBytes[1];
  out[6] = typeBytes[2];
  out[7] = typeBytes[3];
  out.set(payload, 8);
  return out;
}

function makeIlstTextItem(
  atomType: [number, number, number, number],
  text: string
): Uint8Array {
  const utf8 = textEncoder.encode(text);
  // `data` box: version+flags (4B = 0x00000001 UTF-8) + locale (4B = 0) + utf8
  const dataPayload = new Uint8Array(8 + utf8.length);
  dataPayload[3] = 1; // type indicator 1 = UTF-8
  dataPayload.set(utf8, 8);
  const dataBox = makeIsoAtom('data', dataPayload);
  return makeIsoAtomRawType(atomType, dataBox);
}

function makeIlstUint8Item(
  atomType: [number, number, number, number],
  value: number
): Uint8Array {
  // `data` box: version+flags (4B = 0x00000015 signed int) + locale (4B = 0) + 1 byte
  const dataPayload = new Uint8Array(9);
  dataPayload[3] = 0x15;
  dataPayload[8] = value & 0xff;
  const dataBox = makeIsoAtom('data', dataPayload);
  return makeIsoAtomRawType(atomType, dataBox);
}

function makeXtraUnicodeEntry(propName: string, text: string): Uint8Array {
  const nameBytes = textEncoder.encode(propName);
  const utf16 = encodeUtf16LeBytes(text, true);
  const valLen = 4 + 2 + utf16.length;
  const tagSize = 4 + 4 + nameBytes.length + 4 + valLen;
  const out = new Uint8Array(tagSize);
  let pos = 0;
  out.set(u32BE(tagSize), pos);
  pos += 4;
  out.set(u32BE(nameBytes.length), pos);
  pos += 4;
  out.set(nameBytes, pos);
  pos += nameBytes.length;
  out.set(u32BE(1), pos); // value count = 1
  pos += 4;
  out.set(u32BE(valLen), pos);
  pos += 4;
  out.set(u16BE(0x0008), pos); // MP4_XTRA_BT_UNICODE
  pos += 2;
  out.set(utf16, pos);
  return out;
}

function makeXtraInt64Entry(propName: string, intValue: number): Uint8Array {
  const nameBytes = textEncoder.encode(propName);
  const valLen = 4 + 2 + 8;
  const tagSize = 4 + 4 + nameBytes.length + 4 + valLen;
  const out = new Uint8Array(tagSize);
  let pos = 0;
  out.set(u32BE(tagSize), pos);
  pos += 4;
  out.set(u32BE(nameBytes.length), pos);
  pos += 4;
  out.set(nameBytes, pos);
  pos += nameBytes.length;
  out.set(u32BE(1), pos); // value count = 1
  pos += 4;
  out.set(u32BE(valLen), pos);
  pos += 4;
  out.set(u16BE(0x0013), pos); // MP4_XTRA_BT_INT64
  pos += 2;
  // Little-endian 64-bit integer
  out.set(u32LE(intValue >>> 0), pos);
  out.set(u32LE(0), pos + 4);
  return out;
}

function makeQuickTimeClassicTextAtom(
  atomType: [number, number, number, number],
  text: string
): Uint8Array {
  const utf8 = textEncoder.encode(text.slice(0, 1000));
  const payload = new Uint8Array(4 + utf8.length);
  payload.set(u16BE(utf8.length), 0);
  payload.set(u16BE(0x55c4), 2); // 'und' Mac language code
  payload.set(utf8, 4);
  return makeIsoAtomRawType(atomType, payload);
}

function buildMp4MetadataBoxes(meta: EmbedMetadataInput): {
  metaBox: Uint8Array;
  xtraBox: Uint8Array;
  qtAtoms: Uint8Array[];
} {
  const title = cleanText(meta.title, 'Commercial stock footage').slice(0, 500);
  const desc = cleanText(meta.description || title, title).slice(0, 1500);
  const tags = cleanTagList(meta.tags);
  const tagsSemi = tags.join(';').slice(0, 2000);
  const tagsComma = tags.join(', ').slice(0, 2000);
  const rating = Math.min(5, Math.max(1, Math.round(meta.rating ?? 5)));
  const ratingPercent = rating >= 5 ? 99 : rating * 20;

  // hdlr box inside meta ('mdir' / 'appl')
  const hdlrPayload = new Uint8Array(25);
  // version+flags = 0 (4B), pre_defined = 0 (4B)
  hdlrPayload.set(textEncoder.encode('mdir'), 8);
  hdlrPayload.set(textEncoder.encode('appl'), 12);
  const hdlrBox = makeIsoAtom('hdlr', hdlrPayload);

  const ilstItems: Uint8Array[] = [
    makeIlstTextItem([0xa9, 0x6e, 0x61, 0x6d], title), // ©nam (Title)
    makeIlstTextItem([0xa9, 0x63, 0x6d, 0x74], desc), // ©cmt (Comments)
    makeIlstTextItem([0x64, 0x65, 0x73, 0x63], desc), // desc (Description)
    makeIlstTextItem([0xa9, 0x67, 0x65, 0x6e], tagsComma), // ©gen (Genre/Tags)
    makeIlstTextItem([0x6b, 0x65, 0x79, 0x77], tagsComma), // keyw (Keywords)
    makeIlstUint8Item([0x72, 0x74, 0x6e, 0x67], ratingPercent), // rtng
  ];
  const ilstBox = makeIsoAtom('ilst', concatBytes(ilstItems));
  const metaBox = makeIsoAtom('meta', concatBytes([new Uint8Array(4), hdlrBox, ilstBox]));

  const xtraEntries: Uint8Array[] = [
    makeXtraInt64Entry('WM/SharedUserRating', ratingPercent),
    makeXtraUnicodeEntry('WM/Title', title),
    makeXtraUnicodeEntry('WM/SubTitle', title),
    makeXtraUnicodeEntry('WM/Comments', desc),
    makeXtraUnicodeEntry('WM/Category', tagsSemi),
    makeXtraUnicodeEntry('WM/Genre', tagsComma),
  ];
  const xtraBox = makeIsoAtom('Xtra', concatBytes(xtraEntries));

  const qtAtoms = [
    makeQuickTimeClassicTextAtom([0xa9, 0x6e, 0x61, 0x6d], title), // ©nam
    makeQuickTimeClassicTextAtom([0xa9, 0x63, 0x6d, 0x74], desc), // ©cmt
    makeQuickTimeClassicTextAtom([0xa9, 0x64, 0x65, 0x73], desc), // ©des
    makeQuickTimeClassicTextAtom([0xa9, 0x6b, 0x65, 0x79], tagsComma), // ©key
  ];

  return { metaBox, xtraBox, qtAtoms };
}

interface ParsedIsoBox {
  typeBytes: Uint8Array;
  type: string;
  start: number;
  headerSize: number;
  end: number;
}

function parseIsoBoxesInMemory(buf: Uint8Array, start: number, end: number): ParsedIsoBox[] {
  const boxes: ParsedIsoBox[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    const rawSize = readU32BE(buf, pos);
    const typeBytes = buf.subarray(pos + 4, pos + 8);
    const type = String.fromCharCode(typeBytes[0], typeBytes[1], typeBytes[2], typeBytes[3]);
    let headerSize = 8;
    let boxSize = rawSize;

    if (rawSize === 1) {
      if (pos + 16 > end) break;
      const hi = readU32BE(buf, pos + 8);
      const lo = readU32BE(buf, pos + 12);
      boxSize = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (rawSize === 0) {
      boxSize = end - pos;
    }

    if (boxSize < headerSize || pos + boxSize > end) break;
    boxes.push({
      typeBytes,
      type,
      start: pos,
      headerSize,
      end: pos + boxSize,
    });
    pos += boxSize;
  }
  return boxes;
}

interface MdatByteShift {
  oldStart: number;
  oldEnd: number;
  delta: number;
}

function findDeltaForOffset(offset: number, mdatShifts: MdatByteShift[]): number {
  for (const shift of mdatShifts) {
    if (offset >= shift.oldStart && offset < shift.oldEnd) {
      return shift.delta;
    }
  }
  for (let i = mdatShifts.length - 1; i >= 0; i--) {
    if (offset >= mdatShifts[i].oldStart) {
      return mdatShifts[i].delta;
    }
  }
  return 0;
}

function shiftChunkOffsetsInMoov(
  moovBuf: Uint8Array,
  start: number,
  end: number,
  mdatShifts: MdatByteShift[]
): void {
  if (mdatShifts.every((s) => s.delta === 0)) return;
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  const boxes = parseIsoBoxesInMemory(moovBuf, start, end);

  for (const box of boxes) {
    const bodyStart = box.start + box.headerSize;
    if (containers.has(box.type)) {
      shiftChunkOffsetsInMoov(moovBuf, bodyStart, box.end, mdatShifts);
    } else if (box.type === 'stco') {
      // FullBox: 4B version+flags, 4B entry_count, entry_count * 4B uint32BE
      if (bodyStart + 8 <= box.end) {
        const count = readU32BE(moovBuf, bodyStart + 4);
        const view = new DataView(moovBuf.buffer, moovBuf.byteOffset, moovBuf.byteLength);
        for (let i = 0; i < count; i++) {
          const entryPos = bodyStart + 8 + i * 4;
          if (entryPos + 4 > box.end) break;
          const oldVal = view.getUint32(entryPos, false);
          const delta = findDeltaForOffset(oldVal, mdatShifts);
          if (delta !== 0) {
            const shifted = oldVal + delta;
            if (shifted >= 0 && shifted <= 0xffffffff) {
              view.setUint32(entryPos, shifted, false);
            }
          }
        }
      }
    } else if (box.type === 'co64') {
      // FullBox: 4B version+flags, 4B entry_count, entry_count * 8B uint64BE
      if (bodyStart + 8 <= box.end) {
        const count = readU32BE(moovBuf, bodyStart + 4);
        const view = new DataView(moovBuf.buffer, moovBuf.byteOffset, moovBuf.byteLength);
        for (let i = 0; i < count; i++) {
          const entryPos = bodyStart + 8 + i * 8;
          if (entryPos + 8 > box.end) break;
          const bigVal = view.getBigUint64(entryPos, false);
          const numVal = Number(bigVal);
          if (Number.isSafeInteger(numVal)) {
            const delta = findDeltaForOffset(numVal, mdatShifts);
            if (delta !== 0) {
              view.setBigUint64(entryPos, bigVal + BigInt(delta), false);
            }
          }
        }
      }
    }
  }
}

function moovContainsStco(moovBuf: Uint8Array, start: number, end: number): boolean {
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  const boxes = parseIsoBoxesInMemory(moovBuf, start, end);
  for (const box of boxes) {
    if (box.type === 'stco') return true;
    if (containers.has(box.type)) {
      if (moovContainsStco(moovBuf, box.start + box.headerSize, box.end)) {
        return true;
      }
    }
  }
  return false;
}

const STRIPPED_AI_MP4_BOXES = new Set(['uuid', 'meta', 'udta', 'c2pa', 'jumb']);

function stripMetadataChildrenFromTrak(trakBuf: Uint8Array, headerSize: number): Uint8Array {
  const children = parseIsoBoxesInMemory(trakBuf, headerSize, trakBuf.length);
  if (children.length === 0) return trakBuf;

  let strippedAny = false;
  const keptChildren: Uint8Array[] = [];
  for (const child of children) {
    if (STRIPPED_AI_MP4_BOXES.has(child.type)) {
      strippedAny = true;
      continue;
    }
    keptChildren.push(trakBuf.subarray(child.start, child.end));
  }
  if (!strippedAny) return trakBuf;
  return makeIsoAtom('trak', concatBytes(keptChildren));
}

interface TopLevelMp4Box {
  type: string;
  start: number;
  headerSize: number;
  end: number;
  isAdobeXmpUuid: boolean;
}

async function scanTopLevelMp4Boxes(file: File): Promise<TopLevelMp4Box[]> {
  const boxes: TopLevelMp4Box[] = [];
  let pos = 0;
  const fileSize = file.size;

  while (pos + 8 <= fileSize) {
    const headerBuf = new Uint8Array(await file.slice(pos, Math.min(fileSize, pos + 32)).arrayBuffer());
    if (headerBuf.length < 8) break;

    const rawSize = readU32BE(headerBuf, 0);
    const type = String.fromCharCode(headerBuf[4], headerBuf[5], headerBuf[6], headerBuf[7]);
    let headerSize = 8;
    let boxSize = rawSize;

    if (rawSize === 1) {
      if (headerBuf.length < 16) break;
      const hi = readU32BE(headerBuf, 8);
      const lo = readU32BE(headerBuf, 12);
      boxSize = hi * 0x100000000 + lo;
      headerSize = 16;
    } else if (rawSize === 0) {
      boxSize = fileSize - pos;
    }

    if (boxSize < headerSize || pos + boxSize > fileSize) {
      return [];
    }

    let isAdobeXmpUuid = false;
    if (type === 'uuid' && headerBuf.length >= headerSize + 16) {
      isAdobeXmpUuid = ADOBE_XMP_UUID.every((b, idx) => headerBuf[headerSize + idx] === b);
    }

    boxes.push({
      type,
      start: pos,
      headerSize,
      end: pos + boxSize,
      isAdobeXmpUuid,
    });
    pos += boxSize;
  }

  return boxes;
}

function toBlobPart(bytes: Uint8Array): BlobPart {
  return bytes as unknown as BlobPart;
}

async function embedMetadataInMp4Mov(file: File, meta: EmbedMetadataInput): Promise<Blob> {
  const topBoxes = await scanTopLevelMp4Boxes(file);
  if (topBoxes.length === 0) return file;

  const hasFtyp = topBoxes[0].type === 'ftyp';
  const moovBox = topBoxes.find((b) => b.type === 'moov');
  if (!hasFtyp || !moovBox) return file;

  // Guard against overly huge moov (> 64 MB) or fragmented moof files
  const moovSize = moovBox.end - moovBox.start;
  let lastMediaAtomEnd = 0;
  for (const b of topBoxes) {
    if (b.type === 'mdat' || b.type === 'moof' || b.type === 'moov') {
      lastMediaAtomEnd = Math.max(lastMediaAtomEnd, b.end);
    }
  }

  if (moovSize > 64 * 1024 * 1024 || topBoxes.some((b) => b.type === 'moof')) {
    // Strip trailing AI/C2PA/XMP metadata atoms (safe with zero offset shift) + append clean Adobe XMP uuid box
    const xmpUuidPayload = concatBytes([ADOBE_XMP_UUID, buildXmpPacketBytes(meta)]);
    const xmpUuidBox = makeIsoAtom('uuid', xmpUuidPayload);
    const keepSlices: BlobPart[] = topBoxes
      .filter((b) => {
        if (b.isAdobeXmpUuid) return false;
        if (STRIPPED_AI_MP4_BOXES.has(b.type) && b.start >= lastMediaAtomEnd) return false;
        return true;
      })
      .map((b) => file.slice(b.start, b.end));
    return new Blob([...keepSlices, toBlobPart(xmpUuidBox)], { type: file.type || 'video/mp4' });
  }

  const moovBytes = new Uint8Array(await file.slice(moovBox.start, moovBox.end).arrayBuffer());
  const moovChildren = parseIsoBoxesInMemory(moovBytes, moovBox.headerSize, moovBytes.length);

  // Strip ALL existing `udta`, `meta`, `uuid`, `c2pa`, `jumb` at moov level AND inside `trak` boxes
  // so zero AI generator, prompt, Content Credentials, or software fingerprint remains.
  const keptMoovParts: Uint8Array[] = [];
  for (const child of moovChildren) {
    if (STRIPPED_AI_MP4_BOXES.has(child.type)) {
      continue;
    }
    if (child.type === 'trak') {
      keptMoovParts.push(
        stripMetadataChildrenFromTrak(moovBytes.subarray(child.start, child.end), child.headerSize)
      );
    } else {
      keptMoovParts.push(moovBytes.subarray(child.start, child.end));
    }
  }

  const { metaBox, xtraBox, qtAtoms } = buildMp4MetadataBoxes(meta);
  const newUdtaBox = makeIsoAtom('udta', concatBytes([metaBox, xtraBox, ...qtAtoms]));

  // Build new moov box (always standard 8-byte header when < 4GB)
  const newMoovBody = concatBytes([...keptMoovParts, newUdtaBox]);
  const newMoovBytes = makeIsoAtom('moov', newMoovBody);

  // Compute exact byte offsets of every kept top-level box and `mdat` shifts
  // (strips ALL top-level `uuid`, `meta`, `udta`, `c2pa`, `jumb` AI/C2PA containers)
  const mdatShifts: MdatByteShift[] = [];
  const plannedTopLevelBoxes: TopLevelMp4Box[] = [];
  let newCursor = 0;

  for (const b of topBoxes) {
    if (STRIPPED_AI_MP4_BOXES.has(b.type)) {
      continue;
    }
    if (b === moovBox) {
      plannedTopLevelBoxes.push(b);
      newCursor += newMoovBytes.length;
    } else {
      plannedTopLevelBoxes.push(b);
      if (b.type === 'mdat') {
        mdatShifts.push({
          oldStart: b.start,
          oldEnd: b.end,
          delta: newCursor - b.start,
        });
      }
      newCursor += b.end - b.start;
    }
  }

  const maxShiftedMdatEnd = mdatShifts.reduce(
    (max, shift) => Math.max(max, shift.oldEnd + shift.delta),
    0
  );
  const hasAnyShift = mdatShifts.some((s) => s.delta !== 0);
  const has32BitStco = moovContainsStco(newMoovBytes, 8, newMoovBytes.length);

  if (hasAnyShift) {
    if (!has32BitStco || maxShiftedMdatEnd < 0xffffff00) {
      shiftChunkOffsetsInMoov(newMoovBytes, 8, newMoovBytes.length, mdatShifts);
    } else {
      // Safety fallback on >4GB files using 32-bit stco: strip only trailing metadata boxes and append clean XMP
      const xmpUuidPayload = concatBytes([ADOBE_XMP_UUID, buildXmpPacketBytes(meta)]);
      const xmpUuidBox = makeIsoAtom('uuid', xmpUuidPayload);
      const keepSlices: BlobPart[] = topBoxes
        .filter((b) => {
          if (b.isAdobeXmpUuid) return false;
          if (STRIPPED_AI_MP4_BOXES.has(b.type) && b.start >= lastMediaAtomEnd) return false;
          return true;
        })
        .map((b) => file.slice(b.start, b.end));
      return new Blob([...keepSlices, toBlobPart(xmpUuidBox)], { type: file.type || 'video/mp4' });
    }
  }

  const xmpUuidBox = makeIsoAtom(
    'uuid',
    concatBytes([ADOBE_XMP_UUID, buildXmpPacketBytes(meta)])
  );

  const outputParts: BlobPart[] = [];
  for (const b of plannedTopLevelBoxes) {
    if (b === moovBox) {
      outputParts.push(toBlobPart(newMoovBytes));
    } else {
      outputParts.push(file.slice(b.start, b.end));
    }
  }
  outputParts.push(toBlobPart(xmpUuidBox));

  return new Blob(outputParts, { type: file.type || 'video/mp4' });
}

// ============================================================================
// Raster Format Converter (when user exports e.g. PNG -> JPG or JPG -> PNG/WebP)
// ============================================================================
async function transcodeRasterImageIfNeeded(
  file: File,
  desiredExt: string
): Promise<{ bytes: Uint8Array; ext: string }> {
  const sourceExt = (file.name.split('.').pop() || '').toLowerCase();
  const normalizedTarget = desiredExt === 'jpeg' ? 'jpg' : desiredExt;
  const normalizedSource = sourceExt === 'jpeg' ? 'jpg' : sourceExt;

  const canDirectEmbedSameExt =
    normalizedTarget === normalizedSource ||
    !['jpg', 'png', 'webp'].includes(normalizedTarget);

  if (canDirectEmbedSameExt) {
    return {
      bytes: new Uint8Array(await file.arrayBuffer()),
      ext: normalizedSource || 'jpg',
    };
  }

  const targetMime =
    normalizedTarget === 'png'
      ? 'image/png'
      : normalizedTarget === 'webp'
        ? 'image/webp'
        : 'image/jpeg';

  let bitmap: ImageBitmap | null = null;
  try {
    try {
      bitmap = await createImageBitmap(file, {
        colorSpaceConversion: 'none',
        resizeQuality: 'high',
      });
    } catch {
      bitmap = await createImageBitmap(file);
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, bitmap.width);
    canvas.height = Math.max(1, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    if (normalizedTarget === 'jpg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0);

    const convertedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, targetMime, 0.98)
    );
    canvas.width = 0;
    canvas.height = 0;

    if (convertedBlob) {
      return {
        bytes: new Uint8Array(await convertedBlob.arrayBuffer()),
        ext: normalizedTarget,
      };
    }
  } catch {
    // Fallback cleanly to original bytes if browser cannot decode (e.g. CMYK/PSD/TIFF)
  } finally {
    bitmap?.close();
  }

  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    ext: normalizedSource || 'jpg',
  };
}

/**
 * Resolves the exact media filename inside the exported folder so it matches the CSV row
 * while guaranteeing a valid raster/video extension if the browser cannot encode vector/archive targets (e.g. eps/ai/psd/zip).
 */
export function resolveEmbeddedMediaFilename(
  csvFilename: string,
  originalFilename: string,
  targetFormat: TargetFormat
): string {
  const origExt = (originalFilename.split('.').pop() || '').toLowerCase();
  if (targetFormat === 'original') {
    return csvFilename;
  }

  const csvDot = csvFilename.lastIndexOf('.');
  const csvBase = csvDot > 0 ? csvFilename.slice(0, csvDot) : csvFilename;
  const requestedExt = targetFormat.toLowerCase();

  // Raster formats browsers can encode directly or pass through natively
  const browserImageOutputs = new Set(['jpg', 'jpeg', 'png', 'webp']);
  if (browserImageOutputs.has(requestedExt)) {
    return `${csvBase}.${requestedExt}`;
  }

  // Keep native extension for video containers or non-raster formats (e.g. eps/ai/psd/tiff/zip) so file never corrupts
  if (requestedExt === origExt) {
    return `${csvBase}.${requestedExt}`;
  }

  return origExt ? `${csvBase}.${origExt}` : csvFilename;
}

/**
 * Embeds 5-star rating, Title, Tags/Keywords, and Comments/Description directly into an image or video File.
 * Uses pure binary splicing (zero pixel re-encoding on native formats, zero mdat copying on 4K MP4/MOV).
 */
export async function embedMetadataIntoMediaFile(
  file: File,
  meta: EmbedMetadataInput,
  mediaMode: 'image' | 'video',
  targetFormat: TargetFormat = 'original'
): Promise<Blob> {
  const safeMeta: EmbedMetadataInput = {
    ...meta,
    rating: meta.rating ?? 5,
  };

  if (mediaMode === 'video') {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (['mp4', 'mov', 'm4v'].includes(ext) || file.type.includes('mp4') || file.type.includes('quicktime')) {
      try {
        return await embedMetadataInMp4Mov(file, safeMeta);
      } catch {
        return file;
      }
    }
    return file;
  }

  const desiredExt =
    targetFormat === 'original'
      ? (file.name.split('.').pop() || 'jpg').toLowerCase()
      : targetFormat.toLowerCase();

  const { bytes, ext } = await transcodeRasterImageIfNeeded(file, desiredExt);

  if (ext === 'jpg' || ext === 'jpeg') {
    const out = embedMetadataInJpeg(bytes, safeMeta);
    return new Blob([toBlobPart(out)], { type: 'image/jpeg' });
  }
  if (ext === 'png') {
    const out = embedMetadataInPng(bytes, safeMeta);
    return new Blob([toBlobPart(out)], { type: 'image/png' });
  }
  if (ext === 'webp') {
    const out = embedMetadataInWebp(bytes, safeMeta);
    return new Blob([toBlobPart(out)], { type: 'image/webp' });
  }
  if (ext === 'svg') {
    const out = embedMetadataInSvg(bytes, safeMeta);
    return new Blob([toBlobPart(out)], { type: 'image/svg+xml' });
  }

  return file;
}
