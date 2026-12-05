import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_DIMENSION = 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(slice: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < slice.length; i++) {
    crc ^= slice[i]!;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function assertValidPngStructure(data: Buffer): { width: number; height: number } {
  if (data.length === 0 || data.length > MAX_IMAGE_BYTES) {
    throw new Error(`Image size ${data.length} bytes violates 1..${MAX_IMAGE_BYTES} byte limit`);
  }
  if (data.length < 33 || !data.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Input file does not start with a valid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let sawHeader = false;
  let sawIdat = false;
  let totalIdatBytes = 0;
  let sawEnd = false;

  while (offset + 12 <= data.length) {
    const chunkLen = data.readUInt32BE(offset);
    const chunkType = data.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > data.length) {
      throw new Error(`Truncated PNG chunk ${chunkType} at offset ${offset}`);
    }
    const expectedCrc = data.readUInt32BE(dataEnd);
    const actualCrc = crc32(data.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) {
      throw new Error(`CRC mismatch in PNG chunk ${chunkType} at offset ${offset}`);
    }

    if (!sawHeader) {
      if (chunkType !== 'IHDR' || chunkLen !== 13) {
        throw new Error('First PNG chunk must be a 13-byte IHDR');
      }
      width = data.readUInt32BE(dataStart);
      height = data.readUInt32BE(dataStart + 4);
      const bitDepth = data.readUInt8(dataStart + 8);
      const colorType = data.readUInt8(dataStart + 9);
      const compressionMethod = data.readUInt8(dataStart + 10);
      const filterMethod = data.readUInt8(dataStart + 11);
      const interlaceMethod = data.readUInt8(dataStart + 12);
      if (bitDepth === 0 || (colorType !== 0 && colorType !== 2 && colorType !== 3 && colorType !== 4 && colorType !== 6)) {
        throw new Error(`Unsupported PNG format bitDepth=${bitDepth} colorType=${colorType}`);
      }
      if (compressionMethod !== 0 || filterMethod !== 0 || (interlaceMethod !== 0 && interlaceMethod !== 1)) {
        throw new Error(
          `Unsupported PNG encoding compression=${compressionMethod} filter=${filterMethod} interlace=${interlaceMethod}`
        );
      }
      sawHeader = true;
    } else if (chunkType === 'IHDR') {
      throw new Error(`Duplicate IHDR chunk at offset ${offset}`);
    }

    if (chunkType === 'IDAT' && chunkLen > 0) {
      sawIdat = true;
      totalIdatBytes += chunkLen;
    }

    offset = dataEnd + 4;
    if (chunkType === 'IEND') {
      if (chunkLen !== 0) {
        throw new Error(`Invalid non-empty IEND chunk (${chunkLen} bytes)`);
      }
      sawEnd = true;
      break;
    }
  }

  if (!sawHeader || !sawIdat || totalIdatBytes === 0 || !sawEnd || offset !== data.length) {
    throw new Error('PNG stream is incomplete, lacks IDAT pixels, or has trailing bytes after IEND');
  }
  if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new Error(`PNG dimensions ${width}x${height} exceed ${MAX_DIMENSION}x${MAX_DIMENSION}`);
  }
  return { width, height };
}

function main(): void {
  const sourcePath = fileURLToPath(new URL('./entry.png', import.meta.url));
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const targetPath = join(outputDir, 'entry.png');

  const imageBytes = readFileSync(sourcePath);
  const { width, height } = assertValidPngStructure(imageBytes);

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(targetPath, imageBytes);

  const writtenDigest = createHash('sha256').update(readFileSync(targetPath)).digest('hex');
  const sourceDigest = createHash('sha256').update(imageBytes).digest('hex');
  if (writtenDigest !== sourceDigest) {
    throw new Error('Written output digest mismatch');
  }
  console.log(`Wrote ${targetPath} (${width}x${height}, ${imageBytes.length} bytes, sha256=${writtenDigest.slice(0, 12)})`);
}

main();
