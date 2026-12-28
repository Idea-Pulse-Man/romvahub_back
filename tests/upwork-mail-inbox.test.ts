/** Emails reach the Inbox (PLAN.md §6): warm-up, working hours, the domain check, one-click unsubscribe. */
import { afterEach, describe, expect, it } from 'vitest';
import { refuseBanned } from '../src/upwork/mail-ban.js';
import { mailSettings } from '../src/upwork/proposal-mail.js';
import { prisma } from '../src/prisma.js';
import { checkDomain, dnsCalls, nextWorkTime, replyOf, unsubscribeToken, warmupLimitOn } from '../src/upwork/mail-inbox.js';
import { createUser, request } from './helpers.js';

const original = { ...dnsCalls };
afterEach(() => Object.assign(dnsCalls, original));

describe('PLAN.md §6', () => {
  it('warm-up, working hours and the reply headers', () => {
    expect([1, 2, 3, 5, 21, 40].map((day) => warmupLimitOn(day, 50))).toEqual([10, 10, 15, 20, 50, 50]);
    // Saturday 2026-12-19 10:00 in New York → Monday 8:00 or later.
    const monday = nextWorkTime(new Date('2026-12-19T15:00:00Z'), 'America/New_York');
    expect(monday.getTime()).toBeGreaterThanOrEqual(new Date('2026-12-21T13:00:00Z').getTime());
    expect(monday.getTime()).toBeLessThan(new Date('2026-12-21T14:00:00Z').getTime());
    expect(nextWorkTime(new Date('2026-12-21T15:00:00Z'), 'America/New_York').toISOString()).toBe('2026-12-21T15:00:00.000Z');
    expect(replyOf([{ messageId: '<a@x.com>' }, { messageId: null }, { messageId: '<b@x.com>', threadId: 't9' }])).toEqual({
      inReplyTo: '<b@x.com>',
      references: ['<a@x.com>', '<b@x.com>'],
      threadId: 't9',
    });
  });

  it('the domain check: free mail is fine; a domain without SPF, DKIM and DMARC is told what to add', async () => {
    expect((await checkDomain('me@gmail.com')).free).toBe(true);
    dnsCalls.mx = async () => 1;
    dnsCalls.txt = async (name) => (name === 'shop-test.io' ? ['v=spf1 include:_spf.google.com ~all'] : []);
    const check = await checkDomain('me@shop-test.io', 'google');
    expect(check).toMatchObject({ free: false, mx: true, spf: 'v=spf1 include:_spf.google.com ~all', dkim: null, dmarc: null });
    expect(check.problems.join(' ')).toMatch(/DKIM[\s\S]*DMARC/);
  });

  it('one-click unsubscribe bans everyone the email went to (not the user’s own mailbox) and rings once; a forged link is refused', async () => {
    const user = await createUser();
    const box = await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'smtp', provider: 'gmail', address: 'alex@gmail.com', secret: '' } });
    const token = unsubscribeToken({ u: user.id, m: box.id, t: 'justin@acme.com, info@acme.com, alex@gmail.com' });
    for (let i = 0; i < 2; i += 1) await request().post(`/api/mail/u/${token}`).type('form').send('List-Unsubscribe=One-Click').expect(200);
    await request().post(`/api/mail/u/${token}x`).type('form').send('List-Unsubscribe=One-Click').expect(404);
    const notes = await prisma.notification.findMany({ where: { recipientId: user.id } });
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).toContain('justin@acme.com');
    expect((await mailSettings(user.id)).noMoreEmails.sort()).toEqual(['info@acme.com', 'justin@acme.com']);
    await expect(refuseBanned(user.id, 'justin@acme.com')).rejects.toThrow(/unsubscribed/);
  });
});
