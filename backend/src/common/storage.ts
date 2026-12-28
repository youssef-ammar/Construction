import { Inject, Injectable } from '@nestjs/common';
import { AwsClient } from 'aws4fetch';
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

/** Files go to an S3-compatible bucket when one is configured, otherwise to local disk. */
@Injectable()
export class Storage {
  private readonly root: string;
  private readonly s3: { client: AwsClient; base: string } | null;

  constructor(@Inject(CONFIG) config: Config) {
    this.root = resolve(config.storageDir);
    this.s3 = config.s3 && {
      client: new AwsClient({ accessKeyId: config.s3.keyId, secretAccessKey: config.s3.secret, region: config.s3.region, service: 's3', retries: 2 }),
      base: `${config.s3.endpoint.replace(/\/+$/, '')}/${config.s3.bucket}`,
    };
  }

  /** The type is taken from the file's bytes, never from the client-supplied name or MIME type. */
  async saveImage(companyId: string, file: { buffer: Buffer } | undefined): Promise<string> {
    const type = file && IMAGE_TYPES.find((t) => t.test(file.buffer));
    if (!file || !type) throw badRequest('INVALID_IMAGE', 'Upload a PNG, JPEG or WEBP image');
    if (file.buffer.length > MAX_IMAGE_BYTES) throw badRequest('FILE_TOO_LARGE', 'The image exceeds 2 MB');
    const key = `${companyId}/${randomUUID()}.${type.ext}`;
    await this.write(key, file.buffer);
    return key;
  }

  async saveFile(companyId: string, file: Upload | undefined): Promise<{ key: string; mime: string; size: number; name: string }> {
    const type = file && FILE_TYPES.find((t) => t.test(file.buffer, file.originalname));
    if (!file || !type) throw badRequest('INVALID_FILE', 'Upload an image, PDF, DOCX, XLSX or MP4 file');
    if (file.buffer.length > MAX_FILE_BYTES) throw badRequest('FILE_TOO_LARGE', 'The file exceeds 25 MB');
    const key = `${companyId}/${randomUUID()}.${type.ext}`;
    await this.write(key, file.buffer);
    // Multer reads names as latin1; restore UTF-8 and drop anything path-like.
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\\/\x00-\x1f]/g, '_').slice(-150);
    return { key, mime: type.mime, size: file.buffer.length, name };
  }

  async read(key: string | null): Promise<{ data: Buffer; mime: string }> {
    if (!key) throw notFound();
    const mime = FILE_TYPES.find((t) => key.endsWith(`.${t.ext}`))?.mime ?? 'application/octet-stream';
    if (this.s3) {
      const res = await this.s3.client.fetch(this.url(key));
      if (res.status === 404) throw notFound();
      if (!res.ok) throw new Error(`Object storage read failed with status ${res.status}`);
      return { data: Buffer.from(await res.arrayBuffer()), mime };
    }
    try {
      return { data: await readFile(this.path(key)), mime };
    } catch {
      throw notFound();
    }
  }

  async remove(key: string | null): Promise<void> {
    if (!key) return;
    if (this.s3) await this.s3.client.fetch(this.url(key), { method: 'DELETE' }).catch(() => undefined);
    else await unlink(this.path(key)).catch(() => undefined);
  }

  private async write(key: string, data: Buffer): Promise<void> {
    if (this.s3) {
      const res = await this.s3.client.fetch(this.url(key), { method: 'PUT', body: new Uint8Array(data) });
      if (!res.ok) throw new Error(`Object storage write failed with status ${res.status}`);
      return;
    }
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  private url(key: string): string {
    return `${this.s3!.base}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  private path(key: string): string {
    const path = join(this.root, key);
    if (!path.startsWith(this.root + sep)) throw notFound();
    return path;
  }
}
