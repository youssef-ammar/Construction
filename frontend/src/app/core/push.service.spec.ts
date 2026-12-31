import { keyBytes } from './push.service';

describe('push', () => {
  it('reads the server key, which is written without padding', () => {
    expect([...keyBytes('SGk')]).toEqual([72, 105]);
    expect([...keyBytes('-_8')]).toEqual([251, 255]);
  });
});
