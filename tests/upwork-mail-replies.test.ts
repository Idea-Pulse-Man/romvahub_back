/**
 * PLAN.md §9: the auto follow-up, and replies, unsubscribes and "address not found" read from the inbox. No real
 * mail server: `mailSenders` is faked; the inbox emails are handed in as betaM would.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { addBrowserMailbox, mailSenders, sendFrom, type OutgoingMail } from '../src/upwork/upwork-mailboxes.js';
import { startMailTask } from '../src/upwork/upwork-mail-tasks.js';
import { bannedAmong } from '../src/upwork/mail-ban.js';
import { reportBrowser } from '../src/upwork/betam.js';
import { isAutoReply, isBounce, isUnsubscribe, noteInbox } from '../src/upwork/mail-replies.js';
import { followTime, tickAutoFollow } from '../src/upwork/auto-follow.js';
import { createUser, type TestUser } from './helpers.js';

describe('PLAN.md §9', () => {
  it('tells a bounce, an unsubscribe and an out-of-office apart; the follow-up goes in the client’s working hours', () => {
    const gmailBounce = {
      fromEmail: 'mailer-daemon@googlemail.com',
      fromName: 'Mail Delivery Subsystem',
      subject: 'Delivery Status Notification (Failure)',
      snippet: "Address not found Your message wasn't delivered to chad@acme.com because the address couldn't be found",
    };
    expect(isBounce(gmailBounce)).toBe(true);
    expect(isBounce({ ...gmailBounce, subject: 'Delivery Status Notification (Delay)', snippet: 'will retry for 46 more hours' })).toBe(false);
    // Gmail's feed cut before the server's reason counts; a refusal of the sender (spam, policy) is no bounce.
    const blocked = 'Message blocked Your message to chad@acme.com has been blocked. See technical details below for more information.';
    expect(isBounce({ ...gmailBounce, snippet: blocked })).toBe(true);
    expect(isBounce({ ...gmailBounce, snippet: `${blocked} The response from the remote server was: 550 5.7.1 Recipient address rejected: spam` })).toBe(false);
    expect(isUnsubscribe({ subject: 'Re: Your sales dashboard', snippet: 'Please remove me from your contact list.' })).toBe(true);
    // romva's own footer, quoted under a real reply, is not the client unsubscribing.
    expect(isUnsubscribe({ subject: 'Re: Your sales dashboard', snippet: 'Sounds good, call Tuesday?\n\nOn Mon, Alex wrote:\n> click here to unsubscribe' })).toBe(false);
    expect(isAutoReply({ subject: 'Re: Your sales dashboard', snippet: 'This is an automated response. We got your request.' })).toBe(true);
    expect(isAutoReply({ subject: 'Automatic reply: Your sales dashboard', snippet: 'I am out of the office' })).toBe(true);
    // Sent Friday 2026-12-18 15:00 Chicago + 1 day = Saturday → Monday 8:00–8:20 Chicago.
    const at = followTime(new Date('2026-12-18T21:00:00Z'), 1, 'United States');
    expect(at.getTime()).toBeGreaterThanOrEqual(new Date('2026-12-21T14:00:00Z').getTime());
    expect(at.getTime()).toBeLessThan(new Date('2026-12-21T14:21:00Z').getTime());
  });

  describe('on a job', () => {
    let user: TestUser;
    let sent: OutgoingMail[];
    const original = { ...mailSenders };

    beforeEach(async () => {
      user = await createUser();
      await prisma.user.update({ where: { id: user.id }, data: { remoteAccess: false, upworkRole: 'USER' } });
      await user.agent.post('/api/auth/login').send({ email: user.email, password: user.password }).expect(200);
      sent = [];
      mailSenders.smtpCheck = async () => undefined;
      mailSenders.smtp = async (_login, mail) => {
        sent.push(mail);
        return { messageId: `<m${sent.length}@test>` };
      };
    });
    afterEach(() => Object.assign(mailSenders, original));

    it('one line per address (the password one first); a browser mailbox removed on romva is not added back by betaM', async () => {
      await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'jackal@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200);
      // Added by betaM before the password one: hidden now.
      await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'jackal@gmail.com', secret: '' } });
      const report = (boxes: Array<{ provider: 'gmail' | 'yahoo'; address: string }>) => reportBrowser(user.id, { betamId: 'browser-0001', name: 'Chrome', mailboxes: boxes });
      await report([{ provider: 'gmail', address: 'jackal@gmail.com' }, { provider: 'yahoo', address: 'jhun@yahoo.com' }]);
      let list = (await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes as Array<{ id: string; kind: string; address: string }>;
      expect(list.map((box) => `${box.kind}:${box.address}`).sort()).toEqual(['browser:jhun@yahoo.com', 'smtp:jackal@gmail.com']);
      // Removed on romva: the next report leaves it out; "Add to romva" brings it back.
      await user.agent.delete(`/api/upwork/me/mailboxes/${list.find((box) => box.kind === 'browser')!.id}`).expect(200);
      await report([{ provider: 'yahoo', address: 'jhun@yahoo.com' }]);
      list = (await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes;
      expect(list.map((box) => box.address)).toEqual(['jackal@gmail.com']);
      await addBrowserMailbox(user.id, { provider: 'yahoo', address: 'jhun@yahoo.com' });
      await report([{ provider: 'yahoo', address: 'jhun@yahoo.com' }]);
      expect((await user.agent.get('/api/upwork/me/mailboxes').expect(200)).body.mailboxes).toHaveLength(2);
    });

    it('the auto follow-up is off per mailbox and per job; the job’s own choice wins', async () => {
      const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
      expect(box.autoFollow).toBe(true);
      await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/gap`).send({ minutes: 0 }).expect(200);
      const ready = async (n: number) => {
        const job = { upworkId: `~04${n}${Date.now()}`, url: `https://www.upwork.com/jobs/~04${n}${Date.now()}`, title: `Dashboard ${n}`, description: 'A React dashboard.', clientName: 'Chad', clientCountry: 'United States' };
        const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
        await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Chad Brown', email: `chad${n}@acme.com` }).expect(200);
        await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Chad,\n\nI can build it.\n\nBest Regards', subject: 'Your dashboard' }).expect(200);
        await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland' }).expect(200);
        await user.agent.put(`/api/upwork/jobs/${id}/proposal/email/to`).send({ to: [`chad${n}@acme.com`] }).expect(200);
        return id;
      };
      const choose = async (id: string, on: boolean) => (await user.agent.put(`/api/upwork/jobs/${id}/proposal/auto-follow`).send({ on }).expect(200)).body.autoFollow.state;
      const apply = async (id: string) => (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200)).body.autoFollow.state;
      const [off, planned, byBox, forced] = [await ready(1), await ready(2), await ready(3), await ready(4)];
      expect(await choose(off, false)).toBe('off');
      expect(await apply(off)).toBe('off');
      expect(await apply(planned)).toBe('waiting');
      // The mailbox off: the planned one stops, and the next proposal gets none unless its job says on.
      expect((await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/auto-follow`).send({ on: false }).expect(200)).body.mailboxes[0].autoFollow).toBe(false);
      expect((await user.agent.get(`/api/upwork/jobs/${planned}/proposal/email`).expect(200)).body.autoFollow.state).toBe('stopped');
      expect(await apply(byBox)).toBe('stopped');
      expect(await choose(forced, true)).toBe('on');
      expect(await apply(forced)).toBe('waiting');
      expect(await choose(forced, false)).toBe('off');
    });

    it('who found each address that came back or is blocked, and each service’s rates (2026-12-23)', async () => {
      const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
      await prisma.upworkMailSent.createMany({
        data: ['gone@acme.com', 'fine@acme.com', 'typed@acme.com', 'who@acme.com'].map((toAddress) => ({ mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress, subject: 'Hi' })),
      });
      await prisma.upworkActivity.createMany({
        data: [
          { userId: user.id, kind: 'contact', service: 'prospeo', services: ['prospeo', 'icypeas'], status: 'found', emails: ['Gone@acme.com'] },
          { userId: user.id, kind: 'contact', service: 'icypeas', services: ['icypeas'], status: 'found', emails: ['fine@acme.com'] },
          { userId: user.id, kind: 'contact', service: 'icypeas', services: ['icypeas'], status: 'failed' },
          { userId: user.id, kind: 'typed', service: 'manual', emails: ['typed@acme.com'] },
        ],
      });
      const bounce = { mailbox: 'alex@gmail.com', key: 'b1', fromEmail: 'mailer-daemon@googlemail.com', fromName: 'Mail Delivery Subsystem', subject: 'Delivery Status Notification (Failure)', snippet: "Address not found Your message wasn't delivered to gone@acme.com because the address couldn't be found", at: null };
      await noteInbox(user.id, [bounce], 'imap');
      await user.agent.post('/api/upwork/me/no-more-emails').send({ email: 'typed@acme.com', on: true }).expect(200);
      const { blocked, finders } = (await user.agent.get('/api/upwork/mail-finders').expect(200)).body;
      expect(blocked.map((one: { email: string; why: string; finder: string }) => [one.email, one.why, one.finder])).toEqual([
        ['gone@acme.com', 'not_found', 'Icypeas'],
        ['typed@acme.com', 'marked', 'By hand'],
      ]);
      const of = (name: string | null) => finders.find((one: { finder: string | null }) => one.finder === name);
      expect(of('Icypeas')).toMatchObject({ searches: 2, found: 2, emailed: 2, notFound: 1 });
      expect(of('Prospeo')).toMatchObject({ searches: 1, found: 0, emailed: 0 });
      expect(of(null)).toMatchObject({ emailed: 1, notFound: 0 });
    });

    it('Microsoft 365’s “Message blocked” (550 5.4.1) bans only the refused address, from every mailbox, until its mark is removed', async () => {
      const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
      const mail = (to: string) => ({ fromName: null, to, subject: 'Website design', html: '<p>Hi</p>', text: 'Hi' });
      await prisma.upworkMailSent.create({ data: { mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress: 'gone@acme.com, privacy@shop.com', subject: 'Website design' } });
      const snippet =
        '** Message blocked **\n\nYour message to gone@acme.com has been blocked. See technical details below for more information.\n\nThe response from the remote server was:\n550 5.4.1 Recipient address rejected: Access denied.';
      const read = await noteInbox(user.id, [{ mailbox: 'alex@gmail.com', key: 'ms1', fromEmail: 'mailer-daemon@googlemail.com', fromName: 'Mail Delivery Subsystem', subject: 'Delivery Status Notification (Failure)', snippet, at: null }], 'imap');
      expect(read.bounced).toEqual(['gone@acme.com']);
      await expect(sendFrom(user.id, box.id, mail('privacy@shop.com, Gone@acme.com'))).rejects.toThrow(/gone@acme\.com came back before/);
      const { fromName: _name, ...task } = mail('gone@acme.com');
      await expect(startMailTask({ userId: user.id, jobUserId: null, mailbox: box, ...task })).rejects.toThrow(/came back before/);
      expect(sent).toHaveLength(0);
      await sendFrom(user.id, box.id, mail('privacy@shop.com'));
      const mark = (await user.agent.get('/api/upwork/mail-marks').expect(200)).body.marks[0];
      await user.agent.delete(`/api/upwork/mail-marks/${mark.id}`).expect(200);
      await sendFrom(user.id, box.id, mail('gone@acme.com'));
      expect(sent.map((one) => one.to)).toEqual(['privacy@shop.com', 'gone@acme.com']);
    });

    it('an automatic answer only rings the bell, once', async () => {
      const box = await prisma.upworkMailbox.create({ data: { userId: user.id, kind: 'browser', provider: 'gmail', address: 'alex@gmail.com', secret: '' } });
      await prisma.upworkMailSent.create({ data: { mailboxId: box.id, fromAddress: 'alex@gmail.com', toAddress: 'chad@acme.com', subject: 'Dashboard' } });
      const away = (key: string) => ({ mailbox: 'alex@gmail.com', key, fromEmail: 'chad@acme.com', fromName: 'Chad Brown', subject: 'Automatic reply: Dashboard', snippet: 'I am out of the office until Monday.', at: null });
      expect((await noteInbox(user.id, [away('o1'), away('o2')], 'imap')).replied).toEqual([]);
      expect((await prisma.notification.findMany()).map((one) => [one.title, one.message])).toEqual([['Auto-reply from Chad Brown', '“Automatic reply: Dashboard”: I am out of the office until Monday.']]);
      expect(await prisma.upworkMailMark.count()).toBe(0);
    });

    it('an unsubscribe or a bounce of one user bans the address for every romva user; a bounce without its reason only for its own', async () => {
      const other = await createUser();
      const add = (userId: string, address: string) => prisma.upworkMailbox.create({ data: { userId, kind: 'browser', provider: 'gmail', address, secret: '' } });
      await add(user.id, 'alex@gmail.com');
      const box = await add(other.id, 'olga@gmail.com');
      await prisma.upworkMailSent.create({ data: { mailboxId: (await prisma.upworkMailbox.findFirstOrThrow({ where: { userId: user.id } })).id, fromAddress: 'alex@gmail.com', toAddress: 'chad@acme.com, gone@acme.com, maybe@acme.com', subject: 'Dashboard' } });
      const bounce = (key: string, snippet: string) => ({ mailbox: 'alex@gmail.com', key, fromEmail: 'mailer-daemon@googlemail.com', fromName: null, subject: 'Delivery Status Notification (Failure)', snippet, at: null });
      await noteInbox(user.id, [
        { mailbox: 'alex@gmail.com', key: 'u', fromEmail: 'chad@acme.com', fromName: null, subject: 'Re: Dashboard', snippet: 'unsubscribe', at: null },
        bounce('b', 'Address not found: gone@acme.com'),
        bounce('m', 'Message blocked Your message to maybe@acme.com has been blocked.'),
      ], 'betam');
      const send = (to: string) => startMailTask({ userId: other.id, jobUserId: null, mailbox: box, to, subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' });
      await expect(send('Chad@acme.com')).rejects.toThrow(/unsubscribed .*another romva user/);
      await expect(send('gone@acme.com')).rejects.toThrow(/Another romva user got that answer/);
      await send('maybe@acme.com');
      expect((await bannedAmong(user.id, 'maybe@acme.com')).bounced).toEqual(['maybe@acme.com']);
      // The one who got it takes the unsubscribe off (a mistake): free for all again.
      await user.agent.delete('/api/upwork/me/no-more-emails').query({ email: 'chad@acme.com' }).expect(200);
      await send('chad@acme.com');
    });

    it('a bounce moves the auto follow-up to the person’s other email; an unsubscribe stops the whole person; a reply turns the job Reply', async () => {
      const job = { upworkId: `~03${Date.now()}`, url: `https://www.upwork.com/jobs/~03${Date.now()}`, title: 'Dashboard', description: 'A React dashboard.', clientName: 'Chad', clientCountry: 'United States' };
      const id = (await user.agent.post('/api/upwork/jobs').send({ jobs: [job] }).expect(200)).body.jobs[0].id as string;
      await user.agent.put(`/api/upwork/jobs/${id}/contact`).send({ name: 'Chad Brown', email: 'chad@acme.com' }).expect(200);
      // Chad has a second email (found by a contact service).
      const row = await prisma.upworkJobUser.findUniqueOrThrow({ where: { id }, select: { jobId: true, job: { select: { contact: true } } } });
      await prisma.upworkJob.update({ where: { id: row.jobId }, data: { contact: { ...(row.job.contact as object), emails: ['chad@acme.com', 'chad.b@acme.com'] } } });
      await user.agent.put(`/api/upwork/jobs/${id}/proposal/2`).send({ text: 'Hi Chad,\n\nI can build it.\n\nBest Regards', subject: 'Your sales dashboard' }).expect(200);
      await user.agent.put(`/api/upwork/jobs/${id}/proposal/bidder`).send({ name: 'Alex Smith', country: 'Poland' }).expect(200);
      const box = (await user.agent.post('/api/upwork/me/mailboxes').send({ provider: 'gmail', address: 'alex@gmail.com', password: 'abcd efgh ijkl mnop' }).expect(200)).body.mailboxes[0];
      await user.agent.put(`/api/upwork/me/mailboxes/${box.id}/gap`).send({ minutes: 0 }).expect(200);
      await user.agent.put(`/api/upwork/jobs/${id}/proposal/email/to`).send({ to: ['chad@acme.com'] }).expect(200);
      let email = (await user.agent.post(`/api/upwork/jobs/${id}/proposal/apply`).send({ mailboxId: box.id }).expect(200)).body;
      expect(email.autoFollow).toMatchObject({ state: 'waiting', zone: 'America/Chicago', on: true, days: 1 });

      // "Address not found" for chad@acme.com: the follow-up goes to chad.b@acme.com instead.
      const bounce = await noteInbox(
        user.id,
        [{ mailbox: 'alex@gmail.com', key: 'b1', fromEmail: 'mailer-daemon@googlemail.com', fromName: 'Mail Delivery Subsystem', subject: 'Delivery Status Notification (Failure)', snippet: "Address not found Your message wasn't delivered to chad@acme.com because the address couldn't be found", at: null }],
        'betam',
      );
      expect(bounce.bounced).toEqual(['chad@acme.com']);
      email = (await user.agent.get(`/api/upwork/jobs/${id}/proposal/email`).expect(200)).body;
      expect(email.bounced).toEqual(['chad@acme.com']);
      expect(email.followUp.to).toEqual(['chad.b@acme.com']);

      // Its time comes (the AI's text stands in as typed): it goes to chad.b@acme.com.
      await prisma.upworkJobUser.update({ where: { id }, data: { autoFollowAt: new Date(Date.now() - 1000), autoFollowAiId: null, proposalFollowUp: 'Hi Chad,\n\nOne idea for the dashboard.' } });
      expect(await tickAutoFollow()).toBe(1);
      expect(sent.at(-1)).toMatchObject({ to: 'chad.b@acme.com', subject: 'Re: Your sales dashboard' });

      // A real reply: the job turns Reply.
      await noteInbox(user.id, [{ mailbox: 'alex@gmail.com', key: 'r1', fromEmail: 'chad.b@acme.com', fromName: 'Chad Brown', subject: 'Re: Your sales dashboard', snippet: 'Sounds good, can we talk Tuesday?', at: null }], 'betam');
      expect((await user.agent.get(`/api/upwork/jobs/${id}`).expect(200)).body.status).toBe('reply');

      // "Please remove me from your contact list.": every email of Chad's goes to "No more emails".
      const unsub = await noteInbox(user.id, [{ mailbox: 'alex@gmail.com', key: 'u1', fromEmail: 'chad.b@acme.com', fromName: 'Chad Brown', subject: 'Re: Your sales dashboard', snippet: 'Please remove me from your contact list.', at: null }], 'betam');
      expect(unsub.unsubscribed.sort()).toEqual(['chad.b@acme.com', 'chad@acme.com']);
      expect((await user.agent.get('/api/upwork/me/mail').expect(200)).body.noMoreEmails.sort()).toEqual(['chad.b@acme.com', 'chad@acme.com']);
      const marks = (await user.agent.get('/api/upwork/mail-marks').expect(200)).body.marks as Array<{ email: string; kind: string }>;
      expect(marks.map((m) => `${m.kind}:${m.email}`).sort()).toEqual(['bounced:chad@acme.com', 'replied:chad.b@acme.com', 'unsubscribed:chad.b@acme.com', 'unsubscribed:chad@acme.com']);
    });
  });
});
