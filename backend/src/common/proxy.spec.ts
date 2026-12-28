import express from 'express';
import request from 'supertest';
import { proxyClientIp } from './proxy';

const secret = 's'.repeat(32);
const app = express();
app.use(proxyClientIp(secret));
app.get('/', (req, res) => void res.send(req.ip));
const ask = (headers: Record<string, string>) => request(app).get('/').set(headers).then((r) => r.text);

describe('proxyClientIp', () => {
  it('uses the forwarded address when the secret matches', async () => {
    expect(await ask({ 'x-erp-proxy-secret': secret, 'x-erp-client-ip': '203.0.113.7' })).toBe('203.0.113.7');
  });
  it('ignores it without the right secret', async () => {
    expect(await ask({ 'x-erp-client-ip': '203.0.113.7' })).not.toBe('203.0.113.7');
    expect(await ask({ 'x-erp-proxy-secret': 'x'.repeat(32), 'x-erp-client-ip': '203.0.113.7' })).not.toBe('203.0.113.7');
  });
});
