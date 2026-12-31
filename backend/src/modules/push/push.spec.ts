import { moneyMessage, reminderMessage } from './messages';
import { PUSH_ENDPOINT, hourIn } from './push';

describe('notifications', () => {
  it('writes the reminder in the reader’s language, with amounts only if they may see them', () => {
    const items = [{ when: 'tomorrow' as const, party: 'Steel Co', amount: '1200.000' }];
    expect(reminderMessage('en', items, 'TND', true).body).toBe('To pay tomorrow : Steel Co · 1200.000 TND');
    expect(reminderMessage('fr', items, 'TND', false).body).toBe('À payer demain : Steel Co');
  });

  it('keeps a long reminder short', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ when: 'today' as const, party: `P${i}`, amount: '1.000' }));
    expect(reminderMessage('en', items, 'TND', false).body.split('\n')).toHaveLength(5);
  });

  it('says who recorded money', () => {
    expect(moneyMessage('en', { direction: 'OUT', amount: '500.000', by: 'Ali', about: 'Villa' }, 'TND')).toEqual({ title: 'Money out : 500.000 TND', body: 'Ali · Villa', url: '/quick' });
  });

  it('only calls the push services of browsers', () => {
    expect(PUSH_ENDPOINT.test('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(PUSH_ENDPOINT.test('https://web.push.apple.com/abc')).toBe(true);
    expect(PUSH_ENDPOINT.test('https://localhost/abc')).toBe(false);
    expect(PUSH_ENDPOINT.test('https://evil.com/googleapis.com/x')).toBe(false);
  });

  it('reads the hour on the company’s clock', () => {
    expect(hourIn('Africa/Tunis', new Date('2026-12-31T07:30:00Z'))).toBe(8);
  });
});
