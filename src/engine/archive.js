/**
 * FreightParity — Zero-Dependency Safe ZIP & Excel (.xlsx) Archive Reader
 *
 * Pure ESM, Node.js built-ins only (`node:fs`, `node:path`, `node:zlib`).
 * Reads ZIP Central Directory directly from file descriptors without buffering
 * multi-tens-of-MB archives into RAM, enforces strict zip-bomb / path-traversal /
 * symlink / encryption / row / column caps, and converts selected `.xlsx` sheets
 * into RFC-4180 CSV for the existing FreightParity column-mapper & audit engine.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { AppError } from '../config.js';
import {
  MAX_ARCHIVE_ENTRIES_DEFAULT,
  MAX_ARCHIVE_ENTRY_BYTES_DEFAULT,
  MAX_ARCHIVE_RATIO_DEFAULT,
  MAX_ARCHIVE_TOTAL_BYTES_DEFAULT,
  MAX_XLSX_COLS_DEFAULT,
  MAX_XLSX_ROWS_DEFAULT,
} from '../contracts.js';

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;
const ZIP_MAX_EOCD_SEARCH = 65_557; // 22-byte header + 65535-byte max comment
const ZIP_MAX_CD_BYTES = 16 * 1024 * 1024; // 16 MiB cap on Central Directory metadata
const ZIP_MAX_RAW_ENTRIES = 2_000; // Raw entries including directories / __MACOSX junk
const ZIP_RATIO_CHECK_MIN_BYTES = 64 * 1024; // Avoid false positives on tiny repetitive headers
const XLSX_MAX_SHARED_STRINGS = 500_000;

const DATA_MEMBER_EXTENSIONS = new Set(['.csv', '.tsv', '.txt', '.json', '.edi', '.210', '.x12']);
const TEXT_UPLOAD_EXTENSIONS = new Set(['.csv', '.tsv', '.txt', '.json', '.edi', '.210', '.x12']);

const EXCEL_BUILTIN_DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47,
  50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

const XML_NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

/**
 * Sanitize an uploaded filename (URL-decoded basename only, no control chars or separators).
 * @param {string} raw
 * @param {string} [fallback='upload']
 * @returns {string}
 */
export function sanitizeUploadFilename(raw, fallback = 'upload') {
  let str = typeof raw === 'string' ? raw : '';
  try {
    str = decodeURIComponent(str);
  } catch {
    // Keep raw value if not valid percent-encoding
  }
  str = str.replace(/[\x00-\x1f\x7f]/g, '').replaceAll('\\', '/');
  const base = path.posix.basename(str).trim();
  if (!base || base === '.' || base === '..') return fallback;
  return base.slice(0, 180);
}

/**
 * Decode XML character entities in a single linear pass (never double-unescapes).
 * @param {string} input
 * @returns {string}
 */
function decodeXmlEntities(input) {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return code === 0 ? '' : String.fromCodePoint(code);
      }
      return match;
    }
    return XML_NAMED_ENTITIES[entity] ?? match;
  });
}

/**
 * Extract an XML attribute value from a tag attribute fragment.
 * @param {string} attrs
 * @param {string} name
 * @returns {string | null}
 */
function getXmlAttr(attrs, name) {
  if (!attrs) return null;
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(attrs);
  if (!m) return null;
  return decodeXmlEntities(m[1] !== undefined ? m[1] : (m[2] ?? ''));
}

/**
 * Validate a ZIP member path for traversal, absolute paths, drive letters, and NUL bytes.
 * @param {string} rawName
 * @returns {{ safe: boolean, normalized: string, reason?: string }}
 */
function validateZipEntryPath(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    return { safe: false, normalized: '', reason: 'empty entry name' };
  }
  if (rawName.includes('\x00')) {
    return { safe: false, normalized: '', reason: 'null byte in entry name' };
  }
  if (rawName.includes('\\')) {
    return { safe: false, normalized: '', reason: 'backslash path separator' };
  }
  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
    return { safe: false, normalized: '', reason: 'absolute path' };
  }
  const parts = rawName.split('/');
  for (const part of parts) {
    if (part === '..') {
      return { safe: false, normalized: '', reason: 'parent directory traversal' };
    }
  }
  const normalized = parts.filter((p) => p !== '' && p !== '.').join('/');
  return { safe: true, normalized };
}

/**
 * Return true if a ZIP entry name is macOS / OS metadata junk that should be quietly ignored.
 * @param {string} normalized
 * @returns {boolean}
 */
function isOsJunkEntry(normalized) {
  if (!normalized) return true;
  if (normalized === '__MACOSX' || normalized.startsWith('__MACOSX/')) return true;
  const base = path.posix.basename(normalized);
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return true;
  return false;
}

/**
 * Check if buffer starts with a known ZIP signature.
 * @param {Buffer} buf
 * @returns {boolean}
 */
function hasZipMagic(buf) {
  if (!buf || buf.length < 4) return false;
  const sig = buf.readUInt32LE(0);
  return sig === ZIP_LFH_SIG || sig === ZIP_EOCD_SIG || sig === 0x08074b50;
}

/**
 * Read a ZIP archive's Central Directory directly from disk without loading archive payloads into RAM.
 *
 * @param {string} filePath
 * @param {{
 *   maxEntries?: number,
 *   maxEntryBytes?: number,
 *   maxTotalBytes?: number,
 *   maxRatio?: number,
 *   allowAllExtensions?: boolean,
 * }} [opts]
 * @returns {{
 *   fileSize: number,
 *   entries: Array<{
 *     name: string,
 *     compressedSize: number,
 *     uncompressedSize: number,
 *     method: number,
 *     crc32: number,
 *     encrypted: boolean,
 *     localHeaderOffset: number,
 *     ext: string,
 *     isDataMember: boolean,
 *   }>,
 *   totalUncompressedBytes: number,
 *   hasWorkbookXml: boolean,
 *   skippedUnsafeCount: number,
 * }}
 */
export function readZipDirectory(filePath, opts = {}) {
  const maxEntries = Math.max(1, Number(opts.maxEntries) || MAX_ARCHIVE_ENTRIES_DEFAULT);
  const maxEntryBytes = Math.max(1024, Number(opts.maxEntryBytes) || MAX_ARCHIVE_ENTRY_BYTES_DEFAULT);
  const maxTotalBytes = Math.max(maxEntryBytes, Number(opts.maxTotalBytes) || MAX_ARCHIVE_TOTAL_BYTES_DEFAULT);
  const maxRatio = Math.max(10, Number(opts.maxRatio) || MAX_ARCHIVE_RATIO_DEFAULT);
  const allowAllExtensions = Boolean(opts.allowAllExtensions);

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    if (fileSize < 22) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'File is too small to be a valid ZIP or Excel (.xlsx) archive.');
    }

    const tailLen = Math.min(fileSize, ZIP_MAX_EOCD_SEARCH);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, fileSize - tailLen);

    let eocdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === ZIP_EOCD_SIG) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdOffset = i;
          break;
        }
      }
    }
    if (eocdOffset === -1) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'Invalid or truncated ZIP / Excel (.xlsx) file (missing end-of-central-directory).');
    }

    const diskNumber = tailBuf.readUInt16LE(eocdOffset + 4);
    const cdDisk = tailBuf.readUInt16LE(eocdOffset + 6);
    const totalEntriesOnDisk = tailBuf.readUInt16LE(eocdOffset + 8);
    const totalEntries = tailBuf.readUInt16LE(eocdOffset + 10);
    const cdSize = tailBuf.readUInt32LE(eocdOffset + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdOffset + 16);

    if (diskNumber !== 0 || cdDisk !== 0 || totalEntriesOnDisk !== totalEntries) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'Multi-part split ZIP archives are not supported.');
    }
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'ZIP64 archives are not supported yet. Please split archives under 4 GB.');
    }
    if (totalEntries > ZIP_MAX_RAW_ENTRIES) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `Archive contains too many entries (${totalEntries}; limit ${ZIP_MAX_RAW_ENTRIES}).`);
    }
    if (cdSize > ZIP_MAX_CD_BYTES || cdOffset + cdSize > fileSize) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, 'Corrupt or oversized ZIP central directory.');
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);
    if (cdSize > 0) {
      fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
    }

    const entries = [];
    let pos = 0;
    let totalUncompressedBytes = 0;
    let hasWorkbookXml = false;
    let skippedUnsafeCount = 0;

    for (let idx = 0; idx < totalEntries; idx++) {
      if (pos + 46 > cdBuf.length || cdBuf.readUInt32LE(pos) !== ZIP_CD_SIG) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, 'Corrupt ZIP central directory entry header.');
      }
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      const crc32 = cdBuf.readUInt32LE(pos + 16);
      const compressedSize = cdBuf.readUInt32LE(pos + 20);
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const externalAttrs = cdBuf.readUInt32LE(pos + 38);
      const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
      if (headerEnd > cdBuf.length) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, 'Truncated ZIP central directory entry.');
      }

      const nameBytes = cdBuf.subarray(pos + 46, pos + 46 + nameLen);
      const rawName = nameBytes.toString((flags & 0x0800) !== 0 ? 'utf8' : 'utf8');
      pos = headerEnd;

      if (rawName.endsWith('/') || rawName.endsWith('\\')) {
        continue; // Directory entry
      }

      const pathCheck = validateZipEntryPath(rawName);
      if (!pathCheck.safe) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Unsafe archive entry path rejected (${pathCheck.reason}).`);
      }
      const normalized = pathCheck.normalized;
      if (isOsJunkEntry(normalized)) {
        continue;
      }

      // Reject POSIX symlinks (S_IFLNK = 0o120000)
      const posixMode = (externalAttrs >>> 16) & 0o170000;
      if (posixMode === 0o120000) {
        skippedUnsafeCount += 1;
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Archive contains a symlink entry (${normalized}), which is not allowed.`);
      }

      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, 'ZIP64 archive entries are not supported yet.');
      }
      if (localHeaderOffset + 30 > fileSize) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, 'Corrupt ZIP entry offset.');
      }

      const lower = normalized.toLowerCase();
      if (lower === 'xl/workbook.xml') {
        hasWorkbookXml = true;
      }

      const ext = path.posix.extname(lower);
      const isDataMember = DATA_MEMBER_EXTENSIONS.has(ext);
      const encrypted = (flags & 0x0001) !== 0;

      if (allowAllExtensions || isDataMember) {
        if (encrypted) {
          throw new AppError('BAD_IMPORT_FORMAT', 400, `Password-protected entry "${normalized}" is not supported. Please remove encryption and re-upload.`);
        }
        if (uncompressedSize > maxEntryBytes) {
          throw new AppError(
            'PAYLOAD_TOO_LARGE',
            413,
            `Archive file "${normalized}" exceeds the maximum uncompressed file limit (${Math.round(maxEntryBytes / (1024 * 1024))} MiB).`,
            { entry: normalized, uncompressedSize, maxEntryBytes },
          );
        }
        totalUncompressedBytes += uncompressedSize;
        if (totalUncompressedBytes > maxTotalBytes) {
          throw new AppError(
            'PAYLOAD_TOO_LARGE',
            413,
            `Archive total uncompressed size exceeds the safety limit (${Math.round(maxTotalBytes / (1024 * 1024))} MiB).`,
            { totalUncompressedBytes, maxTotalBytes },
          );
        }
        if (uncompressedSize > ZIP_RATIO_CHECK_MIN_BYTES && compressedSize > 0 && (uncompressedSize / compressedSize) > maxRatio) {
          throw new AppError(
            'PAYLOAD_TOO_LARGE',
            413,
            `Archive entry "${normalized}" exceeded safe compression ratio limit (suspected zip bomb).`,
            { entry: normalized, uncompressedSize, compressedSize, maxRatio },
          );
        }
      }

      entries.push({
        name: normalized,
        compressedSize,
        uncompressedSize,
        method,
        crc32,
        encrypted,
        localHeaderOffset,
        ext,
        isDataMember,
      });
    }

    const selectableCount = entries.filter((e) => e.isDataMember).length;
    if (!allowAllExtensions && selectableCount > maxEntries) {
      throw new AppError(
        'BAD_IMPORT_FORMAT',
        400,
        `Archive contains ${selectableCount} data files (limit ${maxEntries}). Please split into smaller archives.`,
      );
    }

    return {
      fileSize,
      entries,
      totalUncompressedBytes,
      hasWorkbookXml,
      skippedUnsafeCount,
    };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Extract a single named entry from a ZIP file into a bounded Buffer.
 * Enforces `maxOutputLength` during deflate to defeat forged ZIP headers.
 *
 * @param {string} filePath
 * @param {string} entryName
 * @param {{
 *   maxEntryBytes?: number,
 *   maxTotalBytes?: number,
 *   maxRatio?: number,
 *   maxEntries?: number,
 *   allowAllExtensions?: boolean,
 *   verifyCrc?: boolean,
 * }} [opts]
 * @returns {Buffer}
 */
export function extractZipEntryBuffer(filePath, entryName, opts = {}) {
  const maxEntryBytes = Math.max(1024, Number(opts.maxEntryBytes) || MAX_ARCHIVE_ENTRY_BYTES_DEFAULT);
  const maxRatio = Math.max(10, Number(opts.maxRatio) || MAX_ARCHIVE_RATIO_DEFAULT);
  const dir = readZipDirectory(filePath, {
    maxEntries: opts.maxEntries,
    maxEntryBytes,
    maxTotalBytes: opts.maxTotalBytes,
    maxRatio,
    allowAllExtensions: opts.allowAllExtensions ?? false,
  });

  const normalizedTarget = validateZipEntryPath(String(entryName || '')).normalized;
  const entry = dir.entries.find((e) => e.name === normalizedTarget)
    || dir.entries.find((e) => e.name.toLowerCase() === normalizedTarget.toLowerCase());
  if (!entry) {
    throw new AppError('NOT_FOUND', 404, `File "${entryName}" was not found inside the archive.`);
  }
  if (entry.encrypted) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Password-protected entry "${entry.name}" is not supported.`);
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Unsupported ZIP compression method (${entry.method}) for "${entry.name}". Use standard Store or Deflate ZIP.`);
  }

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const lfh = Buffer.allocUnsafe(30);
    fs.readSync(fd, lfh, 0, 30, entry.localHeaderOffset);
    if (lfh.readUInt32LE(0) !== ZIP_LFH_SIG) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `Corrupt ZIP local header for "${entry.name}".`);
    }
    const lfNameLen = lfh.readUInt16LE(26);
    const lfExtraLen = lfh.readUInt16LE(28);
    const dataOffset = entry.localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    if (dataOffset + entry.compressedSize > dir.fileSize) {
      throw new AppError('BAD_IMPORT_FORMAT', 400, `Truncated ZIP data payload for "${entry.name}".`);
    }

    const compressedBuf = Buffer.allocUnsafe(entry.compressedSize);
    if (entry.compressedSize > 0) {
      fs.readSync(fd, compressedBuf, 0, entry.compressedSize, dataOffset);
    }

    let out;
    if (entry.method === 0) {
      if (compressedBuf.length > maxEntryBytes) {
        throw new AppError('PAYLOAD_TOO_LARGE', 413, `Entry "${entry.name}" exceeds maximum uncompressed size limit.`);
      }
      out = compressedBuf;
    } else {
      try {
        out = zlib.inflateRawSync(compressedBuf, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        if (err && err.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new AppError(
            'PAYLOAD_TOO_LARGE',
            413,
            `Archive entry "${entry.name}" exceeds the maximum uncompressed limit (${Math.round(maxEntryBytes / (1024 * 1024))} MiB).`,
          );
        }
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Failed to decompress "${entry.name}" from archive.`);
      }
    }

    if (out.length > ZIP_RATIO_CHECK_MIN_BYTES && compressedBuf.length > 0 && (out.length / compressedBuf.length) > maxRatio) {
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        413,
        `Archive entry "${entry.name}" exceeded safe compression ratio limit (suspected zip bomb).`,
      );
    }

    if (opts.verifyCrc !== false && entry.crc32 !== 0 && typeof zlib.crc32 === 'function') {
      const actualCrc = zlib.crc32(out) >>> 0;
      if (actualCrc !== (entry.crc32 >>> 0)) {
        throw new AppError('BAD_IMPORT_FORMAT', 400, `Archive entry "${entry.name}" failed CRC integrity check (corrupt file).`);
      }
    }

    return out;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Convert Excel column letters (e.g. "A", "Z", "AA") to zero-based column index.
 * @param {string} cellRef
 * @returns {number}
 */
function colIndexFromRef(cellRef) {
  let idx = 0;
  let found = false;
  for (let i = 0; i < cellRef.length; i++) {
    const code = cellRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
      found = true;
    } else if (code >= 97 && code <= 122) {
      idx = idx * 26 + (code - 96);
      found = true;
    } else {
      break;
    }
  }
  return found ? idx - 1 : -1;
}

/**
 * Determine whether an Excel style format code represents a date/time.
 * @param {number} numFmtId
 * @param {string | undefined} fmtCode
 * @returns {boolean}
 */
function isExcelDateFormat(numFmtId, fmtCode) {
  if (EXCEL_BUILTIN_DATE_FMT_IDS.has(numFmtId)) return true;
  if (!fmtCode) return false;
  // Strip quoted literal text, bracketed tokens ([Red], [$-409], [h]), and escaped chars
  const cleaned = fmtCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  return /[ymd]/.test(cleaned);
}

/**
 * Convert an Excel serial date number into ISO YYYY-MM-DD (or YYYY-MM-DD HH:MM:SS if fractional time).
 * @param {number} serial
 * @param {boolean} [date1904=false]
 * @returns {string | null}
 */
function excelSerialToIso(serial, date1904 = false) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  const wholeDays = Math.floor(serial);
  const frac = serial - wholeDays;
  // Excel 1900 epoch has the famous Lotus 1-2-3 leap-year bug (1900-02-29 does not exist)
  const epochMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30);
  const adjustedDays = (!date1904 && wholeDays > 0 && wholeDays < 60) ? wholeDays + 1 : wholeDays;
  const totalMs = epochMs + adjustedDays * 86_400_000 + Math.round(frac * 86_400_000);
  const d = new Date(totalMs);
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString();
  if (frac < 1e-6) return iso.slice(0, 10);
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

/**
 * Parse `xl/styles.xml` into an array indexed by cell style index `s` indicating date formatting.
 * @param {string} xml
 * @returns {boolean[]}
 */
function parseStylesDateFlags(xml) {
  if (!xml) return [];
  /** @type {Map<number, string>} */
  const customFmts = new Map();
  const numFmtRe = /<numFmt\b([^>]*?)\/?>/g;
  let m;
  while ((m = numFmtRe.exec(xml)) !== null) {
    const idStr = getXmlAttr(m[1], 'numFmtId');
    const code = getXmlAttr(m[1], 'formatCode');
    if (idStr !== null && code !== null) {
      const id = Number(idStr);
      if (Number.isInteger(id)) customFmts.set(id, code);
    }
  }

  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!cellXfsMatch) return [];
  const xfsBody = cellXfsMatch[1];
  const flags = [];
  const xfRe = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
  while ((m = xfRe.exec(xfsBody)) !== null) {
    const fmtId = Number(getXmlAttr(m[1], 'numFmtId') ?? '0');
    flags.push(Number.isInteger(fmtId) ? isExcelDateFormat(fmtId, customFmts.get(fmtId)) : false);
  }
  return flags;
}

/**
 * Parse `xl/sharedStrings.xml` into an array of decoded plain strings (ignoring phonetic `<rPh>` runs).
 * @param {string} xml
 * @param {number} [maxStrings=500000]
 * @returns {string[]}
 */
function parseSharedStrings(xml, maxStrings = XLSX_MAX_SHARED_STRINGS) {
  if (!xml) return [];
  const out = [];
  let cursor = 0;
  while (out.length < maxStrings) {
    const siStart = xml.indexOf('<si', cursor);
    if (siStart === -1) break;
    const afterSi = xml[siStart + 3];
    if (afterSi !== '>' && afterSi !== ' ' && afterSi !== '/' && afterSi !== '\t' && afterSi !== '\n' && afterSi !== '\r') {
      cursor = siStart + 3;
      continue;
    }
    const openEnd = xml.indexOf('>', siStart);
    if (openEnd === -1) break;
    if (xml[openEnd - 1] === '/') {
      out.push('');
      cursor = openEnd + 1;
      continue;
    }
    const siEnd = xml.indexOf('</si>', openEnd);
    if (siEnd === -1) break;
    let body = xml.slice(openEnd + 1, siEnd);
    // Strip phonetic guide runs (<rPh>...</rPh>) so East Asian ruby text isn't appended
    if (body.includes('<rPh')) {
      body = body.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    }
    out.push(extractXmlTextRuns(body));
    cursor = siEnd + 5;
  }
  return out;
}

/**
 * Concatenate all `<t>` text runs inside an XML fragment (`<si>` or `<is>`).
 * @param {string} fragment
 * @returns {string}
 */
function extractXmlTextRuns(fragment) {
  if (!fragment || !fragment.includes('<t')) return '';
  let result = '';
  let cursor = 0;
  while (true) {
    const tStart = fragment.indexOf('<t', cursor);
    if (tStart === -1) break;
    const ch = fragment[tStart + 2];
    if (ch !== '>' && ch !== ' ' && ch !== '/' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      cursor = tStart + 2;
      continue;
    }
    const openEnd = fragment.indexOf('>', tStart);
    if (openEnd === -1) break;
    if (fragment[openEnd - 1] === '/') {
      cursor = openEnd + 1;
      continue;
    }
    const tEnd = fragment.indexOf('</t>', openEnd);
    if (tEnd === -1) break;
    result += decodeXmlEntities(fragment.slice(openEnd + 1, tEnd));
    cursor = tEnd + 4;
  }
  return result;
}

/**
 * Escape a single cell value as RFC-4180 CSV.
 * @param {string} val
 * @returns {string}
 */
function csvCell(val) {
  if (val === '' || val === null || val === undefined) return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

/**
 * Resolve workbook sheet definitions and target XML paths inside an `.xlsx` archive.
 * @param {string} filePath
 * @param {object} [opts]
 * @returns {{
 *   sheets: Array<{ name: string, index: number, targetPath: string, state: string }>,
 *   date1904: boolean,
 *   warnings: string[],
 * }}
 */
export function listXlsxSheets(filePath, opts = {}) {
  const maxEntryBytes = Math.max(1024, Number(opts.maxEntryBytes) || MAX_ARCHIVE_ENTRY_BYTES_DEFAULT);
  const extractOpts = {
    maxEntryBytes,
    maxTotalBytes: opts.maxTotalBytes,
    maxRatio: opts.maxRatio,
    allowAllExtensions: true,
  };

  const wbXml = extractZipEntryBuffer(filePath, 'xl/workbook.xml', extractOpts).toString('utf8');
  const wbPrMatch = /<workbookPr\b([^>]*?)\/?>/.exec(wbXml);
  const date1904Raw = wbPrMatch ? getXmlAttr(wbPrMatch[1], 'date1904') : null;
  const date1904 = date1904Raw === '1' || String(date1904Raw || '').toLowerCase() === 'true';

  /** @type {Map<string, string>} */
  const relMap = new Map();
  try {
    const relsXml = extractZipEntryBuffer(filePath, 'xl/_rels/workbook.xml.rels', extractOpts).toString('utf8');
    const relRe = /<Relationship\b([^>]*?)\/?>/g;
    let rm;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = getXmlAttr(rm[1], 'Id');
      const target = getXmlAttr(rm[1], 'Target');
      const type = getXmlAttr(rm[1], 'Type') || '';
      if (!id || !target) continue;
      if (type && !type.toLowerCase().includes('worksheet')) continue;
      let resolved = target.replaceAll('\\', '/');
      if (resolved.startsWith('/')) {
        resolved = resolved.slice(1);
      } else if (!resolved.startsWith('xl/')) {
        resolved = `xl/${resolved}`;
      }
      const check = validateZipEntryPath(resolved);
      if (check.safe) {
        relMap.set(id, check.normalized);
      }
    }
  } catch {
    // Fallback to sheetN.xml convention if rels missing
  }

  const sheets = [];
  const warnings = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let sm;
  let index = 0;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const attrs = sm[1];
    const name = getXmlAttr(attrs, 'name') || `Sheet${index + 1}`;
    const state = getXmlAttr(attrs, 'state') || 'visible';
    const rId = getXmlAttr(attrs, 'r:id') || getXmlAttr(attrs, 'id');
    const targetPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${index + 1}.xml`;
    if (state === 'veryHidden') {
      warnings.push(`Skipped very-hidden worksheet "${name}".`);
      index += 1;
      continue;
    }
    sheets.push({ name, index, targetPath, state });
    index += 1;
  }

  if (sheets.length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, 'No readable worksheets found inside Excel (.xlsx) file.');
  }

  return { sheets, date1904, warnings };
}

/**
 * Convert a selected worksheet inside an `.xlsx` file into RFC-4180 CSV text.
 *
 * @param {string} filePath
 * @param {string | number | null | undefined} sheetSelector
 * @param {{
 *   maxEntryBytes?: number,
 *   maxTotalBytes?: number,
 *   maxRatio?: number,
 *   maxRows?: number,
 *   maxCols?: number,
 * }} [opts]
 * @returns {{
 *   csv: string,
 *   sheetName: string,
 *   sheets: Array<{ name: string, index: number, state: string }>,
 *   rowCount: number,
 *   colCount: number,
 *   warnings: string[],
 *   truncated: boolean,
 * }}
 */
export function readXlsxSheetAsCsv(filePath, sheetSelector, opts = {}) {
  const maxEntryBytes = Math.max(1024, Number(opts.maxEntryBytes) || MAX_ARCHIVE_ENTRY_BYTES_DEFAULT);
  const maxRows = Math.max(1, Number(opts.maxRows) || MAX_XLSX_ROWS_DEFAULT);
  const maxCols = Math.max(1, Number(opts.maxCols) || MAX_XLSX_COLS_DEFAULT);
  const extractOpts = {
    maxEntryBytes,
    maxTotalBytes: opts.maxTotalBytes,
    maxRatio: opts.maxRatio,
    allowAllExtensions: true,
  };

  const wb = listXlsxSheets(filePath, opts);
  let targetSheet = null;
  if (typeof sheetSelector === 'number' && Number.isInteger(sheetSelector)) {
    targetSheet = wb.sheets.find((s) => s.index === sheetSelector) || null;
  } else if (typeof sheetSelector === 'string' && sheetSelector.trim() !== '') {
    const trimmed = sheetSelector.trim();
    targetSheet = wb.sheets.find((s) => s.name === trimmed)
      || wb.sheets.find((s) => s.name.toLowerCase() === trimmed.toLowerCase())
      || null;
  } else {
    targetSheet = wb.sheets[0];
  }
  if (!targetSheet) {
    throw new AppError('NOT_FOUND', 404, `Worksheet "${sheetSelector}" was not found in this Excel workbook.`);
  }

  let sharedStrings = [];
  try {
    const sstXml = extractZipEntryBuffer(filePath, 'xl/sharedStrings.xml', extractOpts).toString('utf8');
    sharedStrings = parseSharedStrings(sstXml);
  } catch (err) {
    if (err instanceof AppError && err.code === 'PAYLOAD_TOO_LARGE') throw err;
    // Some workbooks store only inline strings / numbers and omit sharedStrings.xml
  }

  let dateStyleFlags = [];
  try {
    const stylesXml = extractZipEntryBuffer(filePath, 'xl/styles.xml', extractOpts).toString('utf8');
    dateStyleFlags = parseStylesDateFlags(stylesXml);
  } catch (err) {
    if (err instanceof AppError && err.code === 'PAYLOAD_TOO_LARGE') throw err;
  }

  const sheetXml = extractZipEntryBuffer(filePath, targetSheet.targetPath, extractOpts).toString('utf8');
  const warnings = [...wb.warnings];
  /** @type {string[][]} */
  const rows = [];
  let maxColSeen = 0;
  let truncated = false;

  let cursor = 0;
  while (true) {
    const rowStart = sheetXml.indexOf('<row', cursor);
    if (rowStart === -1) break;
    const ch = sheetXml[rowStart + 4];
    if (ch !== '>' && ch !== ' ' && ch !== '/' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      cursor = rowStart + 4;
      continue;
    }
    const rowOpenEnd = sheetXml.indexOf('>', rowStart);
    if (rowOpenEnd === -1) break;
    if (sheetXml[rowOpenEnd - 1] === '/') {
      cursor = rowOpenEnd + 1;
      continue;
    }
    const rowEnd = sheetXml.indexOf('</row>', rowOpenEnd);
    if (rowEnd === -1) break;

    if (rows.length >= maxRows) {
      truncated = true;
      warnings.push(`Worksheet "${targetSheet.name}" exceeded ${maxRows.toLocaleString()} row limit; extra rows were truncated.`);
      break;
    }

    const rowBody = sheetXml.slice(rowOpenEnd + 1, rowEnd);
    cursor = rowEnd + 6;

    /** @type {string[]} */
    const cells = [];
    let cCursor = 0;
    let implicitCol = 0;
    let rowHasValue = false;

    while (true) {
      const cStart = rowBody.indexOf('<c', cCursor);
      if (cStart === -1) break;
      const cch = rowBody[cStart + 2];
      if (cch !== '>' && cch !== ' ' && cch !== '/' && cch !== '\t' && cch !== '\n' && cch !== '\r') {
        cCursor = cStart + 2;
        continue;
      }
      const cOpenEnd = rowBody.indexOf('>', cStart);
      if (cOpenEnd === -1) break;
      const isSelfClosing = rowBody[cOpenEnd - 1] === '/';
      const cAttrs = rowBody.slice(cStart + 2, isSelfClosing ? cOpenEnd - 1 : cOpenEnd);

      let cBody = '';
      if (isSelfClosing) {
        cCursor = cOpenEnd + 1;
      } else {
        const cEnd = rowBody.indexOf('</c>', cOpenEnd);
        if (cEnd === -1) break;
        cBody = rowBody.slice(cOpenEnd + 1, cEnd);
        cCursor = cEnd + 4;
      }

      const ref = getXmlAttr(cAttrs, 'r');
      let colIdx = ref ? colIndexFromRef(ref) : implicitCol;
      if (colIdx < 0) colIdx = implicitCol;
      implicitCol = colIdx + 1;

      if (colIdx >= maxCols) {
        if (!warnings.some((w) => w.includes('column limit'))) {
          warnings.push(`Worksheet "${targetSheet.name}" exceeded ${maxCols} column limit; extra columns were ignored.`);
        }
        continue;
      }

      let value = '';
      if (cBody) {
        const cellType = getXmlAttr(cAttrs, 't') || '';
        const styleIdxStr = getXmlAttr(cAttrs, 's');
        const styleIdx = styleIdxStr !== null ? Number(styleIdxStr) : -1;

        if (cellType === 'inlineStr') {
          const isStart = cBody.indexOf('<is');
          if (isStart !== -1) {
            const isOpenEnd = cBody.indexOf('>', isStart);
            const isEnd = cBody.indexOf('</is>', isOpenEnd);
            if (isOpenEnd !== -1 && isEnd !== -1) {
              value = extractXmlTextRuns(cBody.slice(isOpenEnd + 1, isEnd));
            }
          }
        } else {
          const vStart = cBody.indexOf('<v');
          if (vStart !== -1) {
            const vOpenEnd = cBody.indexOf('>', vStart);
            const vEnd = cBody.indexOf('</v>', vOpenEnd);
            if (vOpenEnd !== -1 && vEnd !== -1) {
              const rawV = decodeXmlEntities(cBody.slice(vOpenEnd + 1, vEnd));
              if (cellType === 's') {
                const sIdx = Number(rawV);
                value = (Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length)
                  ? sharedStrings[sIdx]
                  : '';
              } else if (cellType === 'b') {
                value = rawV === '1' || rawV.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
              } else if (cellType === 'str' || cellType === 'e') {
                value = rawV;
              } else if (styleIdx >= 0 && dateStyleFlags[styleIdx]) {
                const num = Number(rawV);
                value = (rawV.trim() !== '' && Number.isFinite(num))
                  ? (excelSerialToIso(num, wb.date1904) ?? rawV)
                  : rawV;
              } else {
                value = rawV;
              }
            }
          }
        }
      }

      if (value !== '') {
        rowHasValue = true;
      }
      while (cells.length < colIdx) cells.push('');
      cells[colIdx] = value;
      if (colIdx + 1 > maxColSeen) maxColSeen = colIdx + 1;
    }

    if (rowHasValue) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) {
    throw new AppError('BAD_IMPORT_FORMAT', 400, `Worksheet "${targetSheet.name}" is empty.`);
  }

  const lines = rows.map((row) => {
    const padded = new Array(maxColSeen);
    for (let i = 0; i < maxColSeen; i++) {
      padded[i] = csvCell(row[i] ?? '');
    }
    return padded.join(',');
  });

  return {
    csv: lines.join('\n'),
    sheetName: targetSheet.name,
    sheets: wb.sheets.map(({ name, index, state }) => ({ name, index, state })),
    rowCount: rows.length,
    colCount: maxColSeen,
    warnings,
    truncated,
  };
}

/**
 * Detect whether an uploaded file on disk is a ZIP archive, Excel `.xlsx` workbook,
 * or supported plain-text import file, and return its selectable members or sheets.
 *
 * @param {string} filePath
 * @param {string} filename
 * @param {{
 *   maxEntries?: number,
 *   maxEntryBytes?: number,
 *   maxTotalBytes?: number,
 *   maxRatio?: number,
 * }} [opts]
 * @returns {{
 *   kind: 'zip' | 'xlsx' | 'text',
 *   filename: string,
 *   members: Array<{ name: string, ext: string, compressedSize: number, uncompressedSize: number }>,
 *   skippedEntries: string[],
 *   sheets: Array<{ name: string, index: number, state: string }>,
 *   totalUncompressedBytes: number,
 *   warnings: string[],
 * }}
 */
export function inspectUploadedFile(filePath, filename, opts = {}) {
  const safeName = sanitizeUploadFilename(filename, 'upload');
  const ext = path.extname(safeName).toLowerCase();

  const headerBuf = Buffer.alloc(4);
  const fd = fs.openSync(filePath, 'r');
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, headerBuf, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const magicIsZip = bytesRead >= 4 && hasZipMagic(headerBuf);

  if (ext === '.xls') {
    throw new AppError(
      'BAD_IMPORT_FORMAT',
      400,
      'Legacy Excel (.xls) binary files are not supported. Save as .xlsx or .csv and re-upload.',
    );
  }

  if (ext === '.zip' || ext === '.xlsx' || magicIsZip) {
    if (!magicIsZip) {
      throw new AppError(
        'BAD_IMPORT_FORMAT',
        400,
        `File "${safeName}" is not a valid ZIP or Excel (.xlsx) archive.`,
      );
    }

    const dir = readZipDirectory(filePath, {
      maxEntries: opts.maxEntries,
      maxEntryBytes: opts.maxEntryBytes,
      maxTotalBytes: opts.maxTotalBytes,
      maxRatio: opts.maxRatio,
      allowAllExtensions: false,
    });

    if (ext === '.xlsx' || dir.hasWorkbookXml) {
      if (!dir.hasWorkbookXml) {
        throw new AppError(
          'BAD_IMPORT_FORMAT',
          400,
          `File "${safeName}" does not contain a valid Excel workbook (missing xl/workbook.xml).`,
        );
      }
      const wb = listXlsxSheets(filePath, opts);
      return {
        kind: 'xlsx',
        filename: safeName,
        members: [],
        skippedEntries: [],
        sheets: wb.sheets.map(({ name, index, state }) => ({ name, index, state })),
        totalUncompressedBytes: dir.totalUncompressedBytes,
        warnings: wb.warnings,
      };
    }

    const members = dir.entries
      .filter((e) => e.isDataMember)
      .map((e) => ({
        name: e.name,
        ext: e.ext,
        compressedSize: e.compressedSize,
        uncompressedSize: e.uncompressedSize,
      }));
    const skippedEntries = dir.entries
      .filter((e) => !e.isDataMember)
      .map((e) => e.name)
      .slice(0, 25);

    if (members.length === 0) {
      throw new AppError(
        'BAD_IMPORT_FORMAT',
        400,
        'No supported CSV, TSV, JSON, or EDI-210 files were found inside this ZIP archive.',
      );
    }

    const warnings = [];
    if (skippedEntries.length > 0) {
      const extra = dir.entries.length - members.length - skippedEntries.length;
      warnings.push(
        `Ignored ${dir.entries.length - members.length} unsupported file(s) inside the ZIP${extra > 0 ? '' : ` (${skippedEntries.slice(0, 5).join(', ')}${skippedEntries.length > 5 ? ', …' : ''})`}.`,
      );
    }

    return {
      kind: 'zip',
      filename: safeName,
      members,
      skippedEntries,
      sheets: [],
      totalUncompressedBytes: dir.totalUncompressedBytes,
      warnings,
    };
  }

  if (ext && !TEXT_UPLOAD_EXTENSIONS.has(ext)) {
    throw new AppError(
      'BAD_IMPORT_FORMAT',
      400,
      `Unsupported file extension "${ext}". Upload CSV, TSV, JSON, EDI-210, Excel (.xlsx), or a .zip archive containing those files.`,
    );
  }

  return {
    kind: 'text',
    filename: safeName,
    members: [],
    skippedEntries: [],
    sheets: [],
    totalUncompressedBytes: fs.statSync(filePath).size,
    warnings: [],
  };
}
