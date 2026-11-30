import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/prisma.js';
import * as mail from '../src/mail/mail.service.js';
import { createAdmin, createUser } from './helpers.js';

/**
 * The whole Outlook flow against a fake Microsoft: connect, read, act
 * (status + folder + notification), and betaR's code request.
 */

interface FakeMessage {
  id: string;
  subject: string;
  from: string;
  fromName: string;
  body: string;
  receivedDateTime: string;
}

const inbox: FakeMessage[] = [];
const moved: Array<{ id: string; to: string }> = [];
const folders = [{ id: 'f-inbox-failed', displayName: 'failed' }];
let created: string[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeMicrosoft(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const method = init?.method ?? 'GET';
  if (url.host === 'login.microsoftonline.com' && url.pathname.endsWith('/token')) {
    const form = new URLSearchParams(String(init?.body));
    if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code') return Promise.resolve(json({ error: 'invalid_grant' }, 400));
    return Promise.resolve(json({ access_token: 'access-1', refresh_token: 'refresh-2', expires_in: 3600 }));
  }
  if (url.host === 'graph.microsoft.com') {
    const path = decodeURIComponent(url.pathname.replace('/v1.0', ''));
    if (path === '/me') return Promise.resolve(json({ mail: 'avery.lane@outlook.com', displayName: 'Avery Lane' }));
    if (path === '/me/mailFolders/inbox/messages') {
      const since = /receivedDateTime ge (\S+)/.exec(url.searchParams.get('$filter') ?? '')![1]!;
      return Promise.resolve(
        json({
          value: inbox
            .filter((m) => m.receivedDateTime >= since && !moved.some((x) => x.id === m.id))
            .map((m) => ({ id: m.id, subject: m.subject, receivedDateTime: m.receivedDateTime, from: { emailAddress: { name: m.fromName, address: m.from } }, body: { content: m.body } })),
        }),
      );
    }
    if (path === '/me/mailFolders/junkemail/messages') return Promise.resolve(json({ value: [] }));
    if (path === '/me/mailFolders' && method === 'GET') return Promise.resolve(json({ value: [{ id: 'f-inbox', displayName: 'Inbox' }] }));
    if (path === '/me/mailFolders/inbox/childFolders') return Promise.resolve(json({ value: folders }));
    if (path === '/me/mailFolders' && method === 'POST') {
      const name = JSON.parse(String(init?.body)).displayName as string;
      created.push(name);
      return Promise.resolve(json({ id: `f-new-${name}`, displayName: name }, 201));
    }
    const move = /^\/me\/messages\/(.+)\/move$/.exec(path);
    if (move) {
      moved.push({ id: move[1]!, to: JSON.parse(String(init?.body)).destinationId });
      return Promise.resolve(json({ id: move[1] }, 201));
    }
  }
  return Promise.resolve(json({ error: { code: 'NotFound', message: `${method} ${url}` } }, 404));
}

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

async function connectedProfile() {
  const admin = await createAdmin();
  const user = await createUser();
  const profile = await prisma.profile.create({ data: { firstName: 'Avery', lastName: 'Lane', email: 'avery.lane@outlook.com' } });
  await prisma.profileShare.create({ data: { profileId: profile.id, userId: user.id } });
  await mail.saveSettings({ clientId: '1a2b3c4d-1234-5678-9abc-1234567890ab', clientSecret: 'shh' });

  const { url } = await mail.connectUrl({ id: admin.id, role: 'admin' }, profile.id, 'https://www.romva.space', undefined);
  const state = new URL(url).searchParams.get('state')!;
  expect(new URL(url).searchParams.get('login_hint')).toBe('avery.lane@outlook.com');
  const back = await mail.finishConnect({ code: 'good-code', state });
  expect(back).toBe(`https://www.romva.space/profiles/${profile.id}?tab=email&mail=connected`);
  const account = await prisma.mailAccount.findUniqueOrThrow({ where: { profileId: profile.id } });
  // The first read the connect starts runs in the background: wait for it.
  await mail.syncAccount(account.id);
  return { admin, user, profile, account };
}

async function bid(profileId: string, userId: string, company: string, role: string, status: 'APPLIED' | 'DRAFT' | 'SCREENING_ROUND_1') {
  const last = await prisma.bid.count({ where: { profileId } });
  return prisma.bid.create({
    data: { userId, profileId, number: last + 1, company, role, location: 'Remote', bidDate: new Date('2026-11-20'), status, createdAt: new Date(Date.now() - 3 * 86_400_000) },
  });
}

beforeEach(async () => {
  inbox.length = 0;
  moved.length = 0;
  created = [];
  await prisma.serverSettings.deleteMany({});
  vi.stubGlobal('fetch', vi.fn(fakeMicrosoft));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Outlook mail', () => {
  it('connects, sorts new mail, changes statuses and moves emails', async () => {
    const { user, profile, account } = await connectedProfile();
    expect(account).toMatchObject({ address: 'avery.lane@outlook.com', active: true });

    const acme = await bid(profile.id, user.id, 'Acme', 'Senior Backend Engineer', 'APPLIED');
    const globex = await bid(profile.id, user.id, 'Globex Corporation', 'Data Engineer', 'APPLIED');
    const initech = await bid(profile.id, user.id, 'Initech', 'Platform Engineer', 'APPLIED');

    inbox.push(
      { id: 'm1', subject: 'Next steps with Acme', from: 'jane@acme.com', fromName: 'Jane at Acme', body: 'Hi Avery, we would like to schedule a phone screen for the Senior Backend Engineer role. Please let me know your availability.', receivedDateTime: minutesAgo(3) },
      { id: 'm2', subject: 'Your application to Globex', from: 'no-reply@greenhouse-mail.io', fromName: 'Globex Corporation', body: 'Thank you for applying. Unfortunately, we have decided to move forward with other candidates.', receivedDateTime: minutesAgo(2) },
      { id: 'm3', subject: 'Thank you for applying to Initech', from: 'talent@initech.com', fromName: 'Initech', body: 'We have received your application and will review it. If your qualifications match, we will reach out to schedule an interview.', receivedDateTime: minutesAgo(1) },
    );
    const summary = await mail.syncAccount(account.id);
    expect(summary).toMatchObject({ read: 3, nextSteps: 1, rejections: 1, statusChanges: 2 });

    expect((await prisma.bid.findUniqueOrThrow({ where: { id: acme.id } })).status).toBe('SCREENING_ROUND_1');
    expect((await prisma.bid.findUniqueOrThrow({ where: { id: globex.id } })).status).toBe('FAILED');
    expect((await prisma.bid.findUniqueOrThrow({ where: { id: initech.id } })).status).toBe('APPLIED');

    // "Failed" found under the Inbox (any case); "Ongoing" made.
    expect(moved).toEqual([
      { id: 'm1', to: 'f-new-Ongoing' },
      { id: 'm2', to: 'f-inbox-failed' },
    ]);
    expect(created).toEqual(['Ongoing']);

    // The bell: the bid's owner (also the share here) once.
    const notes = await prisma.notification.findMany({ where: { recipientId: user.id } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ title: 'Next step: Acme — Senior Backend Engineer', link: `/applications/${acme.id}/edit` });

    // Read again: nothing twice.
    expect((await mail.syncAccount(account.id)).read).toBe(0);

    const view = await mail.profileMail({ id: user.id, role: 'user' }, profile.id);
    expect(view.messages.map((m) => [m.kind, m.statusTo, m.movedTo])).toEqual([
      ['received', null, null],
      ['rejection', 'Failed', 'Failed'],
      ['next_step', 'Screening (Round 1)', 'Ongoing'],
    ]);
  });

  it('hands betaR an emailed code once', async () => {
    const { profile } = await connectedProfile();
    const betaR = { id: 'x', role: 'user' as const, profileId: profile.id };

    const asked = new Date();
    inbox.push({ id: 'c1', subject: 'Security code for your application to Acme', from: 'no-reply@us.greenhouse-mail.io', fromName: 'Acme', body: 'Copy and paste this code into the security code field on your application:\n\nX7kP2mQ9\n', receivedDateTime: new Date().toISOString() });

    const first = await mail.takeCode(betaR, { since: asked, waitMs: 0 });
    expect(first).toMatchObject({ code: 'X7kP2mQ9', link: null, from: 'Acme' });
    const again = await mail.takeCode(betaR, { since: asked, waitMs: 0 });
    expect(again.code).toBeNull();
    // A code email is never moved.
    expect(moved).toEqual([]);
  });

  it('a refused sign-in is said, and the account waits for Connect again', async () => {
    const { profile, account } = await connectedProfile();
    // Microsoft stops taking the access token, and then the refresh token.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) =>
        Promise.resolve(
          String(input).includes('/token')
            ? json({ error: 'invalid_grant', error_description: 'AADSTS70000: expired' }, 400)
            : json({ error: { code: 'InvalidAuthenticationToken' } }, 401),
        ),
      ),
    );
    await expect(mail.syncAccount(account.id)).rejects.toThrow();
    const after = await prisma.mailAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.active).toBe(false);
    expect(after.lastError).toMatch(/Connect again/);
    // betaR is told, not left waiting.
    await expect(mail.takeCode({ id: 'x', role: 'user', profileId: profile.id }, { since: new Date(), waitMs: 0 })).rejects.toThrow(/Connect again/);

    await mail.disconnect({ id: 'a', role: 'admin' }, profile.id);
    expect(await prisma.mailAccount.findUnique({ where: { id: account.id } })).toBeNull();
  });
});
