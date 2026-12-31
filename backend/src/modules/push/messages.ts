/** The words of a notification, in the language of the person who receives it. */
export type Lang = 'fr' | 'en' | 'ar';
export const lang = (code: string): Lang => (code === 'en' || code === 'ar' ? code : 'fr');

export type When = 'week' | 'tomorrow' | 'today' | 'late' | 'receive';

const WORDS = {
  fr: {
    traites: 'Traites', in: 'Entrée d’argent', out: 'Sortie d’argent', more: (n: number) => `et ${n} de plus`,
    when: { week: 'À payer dans 7 jours', tomorrow: 'À payer demain', today: 'À payer aujourd’hui', late: 'En retard', receive: 'À encaisser aujourd’hui' },
  },
  en: {
    traites: 'Traites', in: 'Money in', out: 'Money out', more: (n: number) => `and ${n} more`,
    when: { week: 'To pay in 7 days', tomorrow: 'To pay tomorrow', today: 'To pay today', late: 'Late', receive: 'To receive today' },
  },
  ar: {
    traites: 'الكمبيالات', in: 'دخول أموال', out: 'خروج أموال', more: (n: number) => `و ${n} أخرى`,
    when: { week: 'للدفع بعد 7 أيام', tomorrow: 'للدفع غدا', today: 'للدفع اليوم', late: 'متأخرة', receive: 'للقبض اليوم' },
  },
} as const;

export interface Message { title: string; body: string; url: string }
export interface Reminder { when: When; party: string; amount: string }

const LINES = 4;

export function reminderMessage(code: string, items: Reminder[], currency: string, showAmounts: boolean): Message {
  const t = WORDS[lang(code)];
  const lines = items.slice(0, LINES).map((i) => `${t.when[i.when]} : ${i.party}${showAmounts ? ` · ${i.amount} ${currency}` : ''}`);
  if (items.length > LINES) lines.push(t.more(items.length - LINES));
  return { title: t.traites, body: lines.join('\n'), url: '/treasury' };
}

export function moneyMessage(code: string, m: { direction: 'IN' | 'OUT'; amount: string; by: string; about: string | null }, currency: string): Message {
  const t = WORDS[lang(code)];
  return { title: `${m.direction === 'IN' ? t.in : t.out} : ${m.amount} ${currency}`, body: [m.by, m.about].filter(Boolean).join(' · '), url: '/quick' };
}
