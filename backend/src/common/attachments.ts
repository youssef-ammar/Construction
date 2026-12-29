import { Injectable, StreamableFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Attachment } from '@prisma/client';
import type { Tx } from './database/database';
import { Database } from './database/database';
import { notFound } from './errors';
import type { Actor } from './request';
import { MAX_FILE_BYTES, Storage, Upload } from './storage';

export const fileUpload = () => FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

export const presentFile = (a: Attachment) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, createdAt: a.createdAt });

type Owner = { taskId: string; projectId: string } | { reportId: string; projectId: string } | { employeeId: string } | { expenseId: string; projectId: string | null } | { invoiceId: string; projectId: string | null } | { paymentId: string; projectId: string | null };

/** Callers check permission on the owning record; this class only stores and serves. */
@Injectable()
export class Attachments {
  constructor(private readonly db: Database, private readonly storage: Storage) {}

  async add(actor: Actor, owner: Owner, file: Upload | undefined, check: (tx: Tx) => Promise<unknown>) {
    await this.db.tenant(actor.companyId, check);
    const saved = await this.storage.saveFile(actor.companyId, file);
    try {
      return await this.db.tenant(actor.companyId, async (tx) => {
        await check(tx);
        return presentFile(await tx.attachment.create({
          data: { ...owner, companyId: actor.companyId, uploadedById: actor.id, name: saved.name, mime: saved.mime, size: saved.size, storageKey: saved.key },
        }));
      });
    } catch (error) {
      await this.storage.remove(saved.key);
      throw error;
    }
  }

  /** Always sent as a download, so an uploaded file is never rendered in the application's origin. */
  async download(actor: Actor, owner: Owner, id: string, check: (tx: Tx) => Promise<unknown>): Promise<StreamableFile> {
    const row = await this.db.tenant(actor.companyId, async (tx) => {
      await check(tx);
      return tx.attachment.findFirst({ where: { id, ...owner } });
    });
    if (!row) throw notFound();
    const { data } = await this.storage.read(row.storageKey);
    return new StreamableFile(data, { type: row.mime, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}` });
  }
}
