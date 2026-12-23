import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, Config } from '../../common/config';
import type { Tx } from '../../common/database/database';
import { Mail, Mailer } from '../../common/mail';
import { randomToken, sha256 } from './passwords';

const RESET_MINUTES = 30;
const INVITE_MINUTES = 72 * 60;

/** Issues single-use set-password links, for both invitations and forgotten passwords. */
@Injectable()
export class PasswordLinks {
  constructor(@Inject(CONFIG) private readonly config: Config, private readonly mailer: Mailer) {}

  /** Call inside the transaction; send the returned mail after it commits. */
  async issue(tx: Tx, user: { id: string; companyId: string; email: string }, kind: 'invite' | 'reset'): Promise<Mail> {
    const token = randomToken();
    const minutes = kind === 'invite' ? INVITE_MINUTES : RESET_MINUTES;
    await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.passwordResetToken.create({
      data: { companyId: user.companyId, userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + minutes * 60_000) },
    });
    // The token sits after '#', so it is never sent to a web server or written to access logs.
    const link = `${this.config.appUrl}/reset-password#token=${token}`;
    return {
      to: user.email,
      subject: kind === 'invite' ? 'Your Construction ERP account' : 'Reset your password',
      text: `${kind === 'invite' ? 'An account was created for you.' : 'A password reset was requested.'}\nSet your password here (valid ${minutes / 60} hours):\n${link}`,
    };
  }

  send(mail: Mail): Promise<boolean> {
    return this.mailer.send(mail);
  }
}
