import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

/**
 * Behind several proxies the socket and X-Forwarded-For do not identify the visitor. Our own forwarder
 * sends the address in a header, which is believed only together with the shared secret.
 */
export function proxyClientIp(secret: string) {
  const expected = Buffer.from(secret);
  return (req: Request, _res: Response, next: NextFunction): void => {
    const given = Buffer.from(req.get('x-erp-proxy-secret') ?? '');
    const ip = req.get('x-erp-client-ip') ?? '';
    if (given.length === expected.length && timingSafeEqual(given, expected) && isIP(ip)) {
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    }
    next();
  };
}
