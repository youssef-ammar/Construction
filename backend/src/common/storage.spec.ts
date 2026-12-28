import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Config } from './config';
import { Storage } from './storage';

describe('Storage with an S3 bucket', () => {
  const objects = new Map<string, Buffer>();
  const server = createServer((req, res) => {
    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256')) return void res.writeHead(403).end();
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'PUT') objects.set(req.url!, Buffer.concat(chunks));
      if (req.method === 'DELETE') objects.delete(req.url!);
      const found = objects.get(req.url!);
      res.writeHead(req.method === 'GET' && !found ? 404 : 200).end(req.method === 'GET' ? found : undefined);
    });
  });
  let storage: Storage;

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    storage = new Storage({ storageDir: '.', s3: { endpoint, region: 'test', bucket: 'b', keyId: 'k', secret: 's' } } as Config);
  });
  afterAll(() => new Promise((done) => server.close(done)));

  it('stores, returns and removes a file', async () => {
    const data = Buffer.from('%PDF-1.7 test');
    const saved = await storage.saveFile('company', { buffer: data, originalname: 'a.pdf' });
    expect([...objects.keys()]).toEqual([`/b/${saved.key}`]);
    expect((await storage.read(saved.key)).data.equals(data)).toBe(true);
    await storage.remove(saved.key);
    await expect(storage.read(saved.key)).rejects.toMatchObject({ status: 404 });
  });
});
