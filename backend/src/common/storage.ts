import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { CONFIG, Config } from './config';
import { badRequest, notFound } from './errors';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const IMAGE_TYPES = [
  { ext: 'png', mime: 'image/png', test: (b: Buffer) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
  { ext: 'jpg', mime: 'image/jpeg', test: (b: Buffer) => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
  { ext: 'webp', mime: 'image/webp', test: (b: Buffer) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
];

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const at = (b: Buffer, start: number, text: string) => b.toString('latin1', start, start + text.length) === text;
const zipOffice = (ext: string, mime: string) => ({ ext, mime, test: (b: Buffer, name: string) => at(b, 0, 'PK\u0003\u0004') && name.toLowerCase().endsWith(`.${ext}`) });

/** Attachment allow-list. Content is checked; the name only tells apart formats that share a container. */
const FILE_TYPES: { ext: string; mime: string; test: (b: Buffer, name: string) => boolean }[] = [
  ...IMAGE_TYPES,
  { ext: 'pdf', mime: 'application/pdf', test: (b) => at(b, 0, '%PDF-') },
  { ext: 'mp4', mime: 'video/mp4', test: (b) => at(b, 4, 'ftyp') },
  zipOffice('docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  zipOffice('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
];

export interface Upload {
  buffer: Buffer;
  originalname: string;
}

/** Local-disk driver. Object storage replaces this class when document management is built. */
@Injectable()
export class Storage {
  private readonly root: string;

  constructor(@Inject(CONFIG) config: Config) {
    this.root = resolve(config.storageDir);
  }

  /** The type is taken from the file's bytes, never from the client-supplied name or MIME type. */
  async saveImage(companyId: string, file: { buffer: Buffer } | undefined): Promise<string> {
    const type = file && IMAGE_TYPES.find((t) => t.test(file.buffer));
    if (!file || !type) throw badRequest('INVALID_IMAGE', 'Upload a PNG, JPEG or WEBP image');
    if (file.buffer.length > MAX_IMAGE_BYTES) throw badRequest('FILE_TOO_LARGE', 'The image exceeds 2 MB');
    const key = `${companyId}/${randomUUID()}.${type.ext}`;
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.buffer);
    return key;
  }

  async saveFile(companyId: string, file: Upload | undefined): Promise<{ key: string; mime: string; size: number; name: string }> {
    const type = file && FILE_TYPES.find((t) => t.test(file.buffer, file.originalname));
    if (!file || !type) throw badRequest('INVALID_FILE', 'Upload an image, PDF, DOCX, XLSX or MP4 file');
    if (file.buffer.length > MAX_FILE_BYTES) throw badRequest('FILE_TOO_LARGE', 'The file exceeds 25 MB');
    const key = `${companyId}/${randomUUID()}.${type.ext}`;
    await mkdir(dirname(this.path(key)), { recursive: true });
    await writeFile(this.path(key), file.buffer);
    // Multer reads names as latin1; restore UTF-8 and drop anything path-like.
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\\/\x00-\x1f]/g, '_').slice(-150);
    return { key, mime: type.mime, size: file.buffer.length, name };
  }

  async read(key: string | null): Promise<{ data: Buffer; mime: string }> {
    if (!key) throw notFound();
    const mime = FILE_TYPES.find((t) => key.endsWith(`.${t.ext}`))?.mime ?? 'application/octet-stream';
    try {
      return { data: await readFile(this.path(key)), mime };
    } catch {
      throw notFound();
    }
  }

  async remove(key: string | null): Promise<void> {
    if (key) await unlink(this.path(key)).catch(() => undefined);
  }

  private path(key: string): string {
    const path = join(this.root, key);
    if (!path.startsWith(this.root + sep)) throw notFound();
    return path;
  }
}
