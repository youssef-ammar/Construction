import { Inject, Injectable, Logger } from '@nestjs/common';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';
import { CONFIG, Config } from './config';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Sends through SMTP. Without SMTP (development only) messages go to storage/outbox.log. */
@Injectable()
export class Mailer {
  private readonly logger = new Logger('Mailer');

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  async send(mail: Mail): Promise<boolean> {
    try {
      if (this.config.smtpUrl) {
        await createTransport(this.config.smtpUrl).sendMail({ from: this.config.mailFrom, ...mail });
      } else {
        await mkdir(this.config.storageDir, { recursive: true });
        await appendFile(join(this.config.storageDir, 'outbox.log'), JSON.stringify(mail) + '\n', { mode: 0o600 });
      }
      return true;
    } catch (error) {
      this.logger.error(`Mail delivery failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
