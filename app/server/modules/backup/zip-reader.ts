import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

import { AppError } from '@/shared/utils.js';

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

const EOCD_MIN_BYTES = 22;
const MAX_COMMENT_BYTES = 65535;
const MAX_CENTRAL_DIR_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 500_000;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 128 * 1024 * 1024 * 1024;
const ZIP64_EXTRA_ID = 0x0001;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

export type ZipEntry = {
  /** Normalized POSIX-style entry path (backslashes converted to `/`). */
  path: string;
  size: number;
  compressedSize: number;
  mtime: Date;
  mode: number;
  isDirectory: boolean;
  isSymlink: boolean;
  isEncrypted: boolean;
  compressionMethod: number;
  openStream(): Readable;
};

type ListZipOptions = {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
};

function corruptedZip(detail: string): AppError {
  return new AppError(`The zip archive is damaged or unsupported (${detail})`, {
    code: 'BACKUP_CORRUPTED',
    statusCode: 400,
  });
}

function dosDateTimeToDate(dosTime: number, dosDate: number): Date {
  const seconds = (dosTime & 0x1f) * 2;
  const minutes = (dosTime >> 5) & 0x3f;
  const hours = (dosTime >> 11) & 0x1f;
  const day = Math.max(1, dosDate & 0x1f);
  const month = Math.max(0, ((dosDate >> 5) & 0x0f) - 1);
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  return new Date(Date.UTC(year, month, day, hours, minutes, seconds));
}

function toSafeNumber(value: bigint, detail: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw corruptedZip(detail);
  }
  return Number(value);
}

/**
 * Prevents zip bombs by refusing any stream that inflates past its declared
 * uncompressed size (or a hard caller cap).
 */
class ByteLimitTransform extends Transform {
  private seen = 0;

  constructor(private readonly maxBytes: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.seen += chunk.length;
    if (this.seen > this.maxBytes) {
      callback(corruptedZip('entry exceeded declared uncompressed size'));
      return;
    }
    callback(null, chunk);
  }
}

/**
 * Opens one ZIP entry as a Node readable stream directly from `filePath`
 * without buffering the archive in memory. Reads the 30-byte local header to
 * compute the exact compressed data offset, then streams raw or inflated bytes.
 */
function createZipEntryStream(
  filePath: string,
  fileSize: number,
  localHeaderOffset: number,
  compressedSize: number,
  uncompressedSize: number,
  compressionMethod: number,
  isEncrypted: boolean,
): Readable {
  if (isEncrypted) {
    const failed = new Readable({ read() {} });
    process.nextTick(() => failed.destroy(new AppError('Encrypted zip files are not supported. Use an unencrypted zip or a ClaudeWeb encrypted backup.', {
      code: 'BACKUP_ZIP_ENCRYPTED',
      statusCode: 400,
    })));
    return failed;
  }
  if (compressionMethod !== METHOD_STORE && compressionMethod !== METHOD_DEFLATE) {
    const failed = new Readable({ read() {} });
    process.nextTick(() => failed.destroy(corruptedZip(`unsupported compression method ${compressionMethod}`)));
    return failed;
  }

  const output = new ByteLimitTransform(uncompressedSize);
  void (async () => {
    let handle;
    let dataOffset: number;
    try {
      handle = await open(filePath, 'r');
      const header = Buffer.alloc(30);
      const { bytesRead } = await handle.read(header, 0, 30, localHeaderOffset);
      if (bytesRead < 30 || header.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) {
        throw corruptedZip('invalid local file header');
      }
      const nameLen = header.readUInt16LE(26);
      const extraLen = header.readUInt16LE(28);
      dataOffset = localHeaderOffset + 30 + nameLen + extraLen;
      if (dataOffset < 0 || dataOffset + compressedSize > fileSize) {
        throw corruptedZip('entry data out of bounds');
      }
    } catch (error) {
      output.destroy(error instanceof Error ? error : new Error(String(error)));
      return;
    } finally {
      await handle?.close().catch(() => undefined);
    }

    if (compressedSize === 0) {
      if (compressionMethod === METHOD_STORE) {
        output.end();
        return;
      }
      output.destroy(corruptedZip('empty deflate stream'));
      return;
    }

    const raw = createReadStream(filePath, {
      start: dataOffset,
      end: dataOffset + compressedSize - 1,
    });
    raw.on('error', (error) => output.destroy(error));
    if (compressionMethod === METHOD_STORE) {
      raw.pipe(output);
      return;
    }
    const inflate = createInflateRaw();
    inflate.on('error', (error) => {
      raw.destroy();
      output.destroy(error);
    });
    output.on('close', () => {
      raw.destroy();
      inflate.destroy();
    });
    raw.pipe(inflate).pipe(output);
  })();

  return output;
}

/**
 * Reads the Central Directory of a standard ZIP or ZIP64 archive on disk and
 * returns lazy streamable entries so multi-gigabyte archives scan and extract
 * in bounded memory.
 */
export async function listZipEntries(filePath: string, options: ListZipOptions = {}): Promise<ZipEntry[]> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalUncompressedBytes = options.maxTotalUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  const handle = await open(filePath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    if (fileSize < EOCD_MIN_BYTES) {
      throw new AppError('This is not a ClaudeWeb backup or local Claude archive', {
        code: 'BACKUP_FORMAT_UNKNOWN',
        statusCode: 400,
      });
    }

    const tailSize = Math.min(fileSize, EOCD_MIN_BYTES + MAX_COMMENT_BYTES);
    const tailOffset = fileSize - tailSize;
    const tail = Buffer.alloc(tailSize);
    const tailRead = await handle.read(tail, 0, tailSize, tailOffset);
    if (tailRead.bytesRead < EOCD_MIN_BYTES) {
      throw corruptedZip('truncated end of central directory');
    }

    let eocdPos = -1;
    for (let pos = tailRead.bytesRead - EOCD_MIN_BYTES; pos >= 0; pos -= 1) {
      if (tail.readUInt32LE(pos) !== EOCD_SIGNATURE) continue;
      const commentLen = tail.readUInt16LE(pos + 20);
      if (pos + EOCD_MIN_BYTES + commentLen === tailRead.bytesRead) {
        eocdPos = pos;
        break;
      }
    }
    if (eocdPos < 0) {
      throw corruptedZip('end of central directory not found');
    }

    const diskNumber = tail.readUInt16LE(eocdPos + 4);
    const cdDisk = tail.readUInt16LE(eocdPos + 6);
    if ((diskNumber !== 0 && diskNumber !== 0xffff) || (cdDisk !== 0 && cdDisk !== 0xffff)) {
      throw corruptedZip('multi-disk archives are not supported');
    }

    let totalEntries = tail.readUInt16LE(eocdPos + 10);
    let cdSize = tail.readUInt32LE(eocdPos + 12);
    let cdOffset = tail.readUInt32LE(eocdPos + 16);

    const needsZip64 = totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff;
    if (needsZip64) {
      const locatorPos = eocdPos - 20;
      if (locatorPos < 0 || tail.readUInt32LE(locatorPos) !== ZIP64_EOCD_LOCATOR_SIGNATURE) {
        throw corruptedZip('missing ZIP64 locator');
      }
      const zip64Offset = toSafeNumber(tail.readBigUInt64LE(locatorPos + 8), 'ZIP64 offset overflow');
      const zip64Buf = Buffer.alloc(56);
      const zip64Read = await handle.read(zip64Buf, 0, 56, zip64Offset);
      if (zip64Read.bytesRead < 56 || zip64Buf.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        throw corruptedZip('invalid ZIP64 end of central directory');
      }
      totalEntries = toSafeNumber(zip64Buf.readBigUInt64LE(32), 'ZIP64 entry count overflow');
      cdSize = toSafeNumber(zip64Buf.readBigUInt64LE(40), 'ZIP64 central directory size overflow');
      cdOffset = toSafeNumber(zip64Buf.readBigUInt64LE(48), 'ZIP64 central directory offset overflow');
    }

    if (totalEntries > maxEntries) {
      throw new AppError('The backup contains too many files', { code: 'BACKUP_UNSAFE_ENTRY', statusCode: 400 });
    }
    if (cdSize > MAX_CENTRAL_DIR_BYTES || cdOffset + cdSize > fileSize) {
      throw corruptedZip('central directory out of bounds');
    }

    const cdBuf = Buffer.alloc(cdSize);
    let cdRead = 0;
    while (cdRead < cdSize) {
      const { bytesRead } = await handle.read(cdBuf, cdRead, cdSize - cdRead, cdOffset + cdRead);
      if (bytesRead <= 0) throw corruptedZip('truncated central directory');
      cdRead += bytesRead;
    }

    const entries: ZipEntry[] = [];
    let cursor = 0;
    let totalUncompressed = 0;
    for (let index = 0; index < totalEntries; index += 1) {
      if (cursor + 46 > cdBuf.length || cdBuf.readUInt32LE(cursor) !== CENTRAL_DIR_SIGNATURE) {
        throw corruptedZip('invalid central directory entry');
      }
      const versionMadeBy = cdBuf.readUInt16LE(cursor + 4);
      const flags = cdBuf.readUInt16LE(cursor + 8);
      const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
      const modTime = cdBuf.readUInt16LE(cursor + 12);
      const modDate = cdBuf.readUInt16LE(cursor + 14);
      let compressedSize = cdBuf.readUInt32LE(cursor + 20);
      let uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
      const nameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const externalAttributes = cdBuf.readUInt32LE(cursor + 38);
      let localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

      const nameStart = cursor + 46;
      const extraStart = nameStart + nameLen;
      const nextCursor = extraStart + extraLen + commentLen;
      if (nextCursor > cdBuf.length) {
        throw corruptedZip('truncated central directory entry metadata');
      }

      if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        let extraCursor = extraStart;
        const extraEnd = extraStart + extraLen;
        while (extraCursor + 4 <= extraEnd) {
          const headerId = cdBuf.readUInt16LE(extraCursor);
          const dataSize = cdBuf.readUInt16LE(extraCursor + 2);
          extraCursor += 4;
          if (extraCursor + dataSize > extraEnd) break;
          if (headerId === ZIP64_EXTRA_ID) {
            let fieldPos = extraCursor;
            if (uncompressedSize === 0xffffffff && fieldPos + 8 <= extraCursor + dataSize) {
              uncompressedSize = toSafeNumber(cdBuf.readBigUInt64LE(fieldPos), 'ZIP64 uncompressed size');
              fieldPos += 8;
            }
            if (compressedSize === 0xffffffff && fieldPos + 8 <= extraCursor + dataSize) {
              compressedSize = toSafeNumber(cdBuf.readBigUInt64LE(fieldPos), 'ZIP64 compressed size');
              fieldPos += 8;
            }
            if (localHeaderOffset === 0xffffffff && fieldPos + 8 <= extraCursor + dataSize) {
              localHeaderOffset = toSafeNumber(cdBuf.readBigUInt64LE(fieldPos), 'ZIP64 local header offset');
            }
            break;
          }
          extraCursor += dataSize;
        }
      }

      // Windows Explorer / PowerShell ZIP tools often write "\" separators; normalize to POSIX "/".
      const rawPath = cdBuf.subarray(nameStart, extraStart).toString('utf8').replace(/\\/g, '/');
      const hostOs = versionMadeBy >> 8;
      const unixMode = hostOs === 3 ? (externalAttributes >>> 16) & 0xffff : 0;
      const isSymlink = hostOs === 3 && (unixMode & 0o170000) === 0o120000;
      const isDirectory = rawPath.endsWith('/') || (hostOs === 3 && (unixMode & 0o170000) === 0o040000);
      const mode = hostOs === 3 && (unixMode & 0o777) ? (unixMode & 0o755) | 0o600 : 0o600;
      const isEncrypted = (flags & 0x1) !== 0;

      if (!isDirectory && !isSymlink) {
        totalUncompressed += uncompressedSize;
        if (totalUncompressed > maxTotalUncompressedBytes) {
          throw new AppError('The archive expands to an unsafe size', { code: 'BACKUP_UNSAFE_ENTRY', statusCode: 400 });
        }
      }

      const entryOffset = localHeaderOffset;
      const entryCompressed = compressedSize;
      const entryUncompressed = uncompressedSize;
      entries.push({
        path: rawPath,
        size: entryUncompressed,
        compressedSize: entryCompressed,
        mtime: dosDateTimeToDate(modTime, modDate),
        mode,
        isDirectory,
        isSymlink,
        isEncrypted,
        compressionMethod,
        openStream: () => createZipEntryStream(
          filePath,
          fileSize,
          entryOffset,
          entryCompressed,
          entryUncompressed,
          compressionMethod,
          isEncrypted,
        ),
      });

      cursor = nextCursor;
    }

    return entries;
  } finally {
    await handle.close();
  }
}
