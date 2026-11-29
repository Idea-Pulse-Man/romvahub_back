import { describe, expect, it } from 'vitest';
import { prisma } from '../src/prisma.js';
import { newProfileToken } from '../src/auth/profile-tokens.js';
import { ApplyDefaultsDocSchema } from '../src/profiles/apply-defaults.schemas.js';
import { questionKey } from '../src/profiles/apply-defaults.service.js';
import { createAdmin, createUser, request } from './helpers.js';

async function standaloneProfile(): Promise<string> {
  const row = await prisma.profile.create({
    data: { firstName: 'Avery', lastName: 'Lane', gender: 'Female', veteranStatus: 'I am not a protected veteran' },
    select: { id: true },
  });
  return row.id;
}

/** A Profile token for `profileId`, made by `createdById` (as the Tokens page does). */
async function tokenFor(profileId: string, createdById: string): Promise<string> {
  const { token, tokenHash, prefix } = newProfileToken();
  await prisma.profileToken.create({ data: { profileId, tokenHash, prefix, label: 'test', createdById } });
  return token;
}

const DOC = {
  schema: 1,
  personal: { preferredName: 'Avery' },
  allSites: { questions: { workAuthorized: 'Yes', sponsorship: 'No' } },
  qa: [{ id: 'felony', question: 'Have you ever been convicted of a felony?', answer: 'No', match: 'felony|convicted' }],
  sites: { workday: { autoSubmit: 'dry', answers: { 'questions.hearAbout': 'Company website' } } },
};

describe('questionKey', () => {
  it('ignores case, punctuation and repeated spaces', () => {
    expect(questionKey('  Are you   legally authorized to work in the U.S.? ')).toBe('are you legally authorized to work in the u s');
    expect(questionKey('Are you legally authorized to work in the U.S.')).toBe(questionKey('ARE YOU LEGALLY AUTHORIZED TO WORK IN THE U.S.?'));
  });
});

describe('ApplyDefaultsDocSchema', () => {
  it('accepts a document, fills left-out parts and keeps unknown keys', () => {
    const doc = ApplyDefaultsDocSchema.parse({ schema: 1, extra: { a: 1 } });
    expect(doc).toMatchObject({ schema: 1, personal: {}, allSites: {}, qa: [], sites: {}, extra: { a: 1 } });
  });

  it('refuses another schema, a bad key and a bad switch', () => {
    expect(ApplyDefaultsDocSchema.safeParse({ ...DOC, schema: 2 }).success).toBe(false);
    expect(ApplyDefaultsDocSchema.safeParse({ ...DOC, personal: { 'bad key': 'x' } }).success).toBe(false);
    expect(ApplyDefaultsDocSchema.safeParse({ ...DOC, sites: { workday: { autoSubmit: 'yes', answers: {} } } }).success).toBe(false);
  });
});

describe('/api/profiles/:id/apply-defaults', () => {
  it('starts at version 0 with the Profile’s own answers as the seed', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();

    const empty = await admin.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200);
    expect(empty.body).toMatchObject({ version: 0, savedAt: null, savedBy: '', defaults: null, saved: [], hasJobSitePassword: false });
    expect(empty.body.seed).toMatchObject({ gender: 'Female', veteranStatus: 'I am not a protected veteran' });
    expect(empty.body.seed).not.toHaveProperty('ethnicity');
  });

  it('saves versions, refuses a save made on an older one (409 with the newer), and keeps History', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();

    const first = await admin.agent
      .put(`/api/profiles/${id}/apply-defaults`)
      .send({ baseVersion: 0, defaults: DOC, summary: 'First answers', computer: 'chrome · aaaa' })
      .expect(200);
    expect(first.body.version).toBe(1);
    expect(first.body.savedBy).toMatch(/· chrome · aaaa$/);

    const changed = { ...DOC, allSites: { questions: { workAuthorized: 'Yes', sponsorship: 'Yes' } } };
    await admin.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 1, defaults: changed, summary: 'Sponsorship Yes' }).expect(200);

    // A second computer still on version 1.
    const stale = await admin.agent
      .put(`/api/profiles/${id}/apply-defaults`)
      .send({ baseVersion: 1, defaults: DOC, summary: 'Old copy' })
      .expect(409);
    expect(stale.body.error.code).toBe('CONFLICT');
    expect(stale.body.error.data).toMatchObject({ version: 2, defaults: { allSites: { questions: { sponsorship: 'Yes' } } } });

    const read = await admin.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200);
    expect(read.body).toMatchObject({ version: 2, defaults: changed });

    const history = await admin.agent.get(`/api/profiles/${id}/apply-defaults/history`).expect(200);
    expect(history.body.map((row: { version: number; summary: string }) => [row.version, row.summary])).toEqual([
      [2, 'Sponsorship Yes'],
      [1, 'First answers'],
    ]);
  });

  it('refuses a document that is not one', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();
    await admin.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: { schema: 9 } }).expect(400);
    await admin.agent
      .put(`/api/profiles/${id}/apply-defaults`)
      .send({ baseVersion: 0, defaults: { ...DOC, qa: [{ id: 'x', question: '', answer: 'No' }] } })
      .expect(400);
  });

  it('lets only an admin restore a version, as a new one', async () => {
    const admin = await createAdmin();
    const shared = await createUser();
    const id = await standaloneProfile();
    await admin.agent.put(`/api/admin/profiles/${id}/shares`).send({ userIds: [shared.id] }).expect(200);

    await shared.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: DOC }).expect(200);
    await shared.agent
      .put(`/api/profiles/${id}/apply-defaults`)
      .send({ baseVersion: 1, defaults: { ...DOC, personal: {} } })
      .expect(200);

    await shared.agent.post(`/api/profiles/${id}/apply-defaults/restore/1`).expect(403);
    await admin.agent.post(`/api/profiles/${id}/apply-defaults/restore/9`).expect(404);
    const restored = await admin.agent.post(`/api/profiles/${id}/apply-defaults/restore/1`).expect(200);
    expect(restored.body.version).toBe(3);

    const read = await shared.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200);
    expect(read.body.defaults.personal).toEqual({ preferredName: 'Avery' });
    const history = await shared.agent.get(`/api/profiles/${id}/apply-defaults/history`).expect(200);
    expect(history.body[0]).toMatchObject({ version: 3, summary: 'Restored version 1' });
  });

  it('keeps one saved answer per question, shared at once, and deletes it', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();

    const one = await admin.agent
      .post(`/api/profiles/${id}/apply-defaults/saved`)
      .send({ question: 'Do you have a valid driver’s license?', answer: 'Yes', site: 'workday', computer: 'chrome · aaaa' })
      .expect(200);
    // The same question, other case and punctuation: the same row, answer replaced.
    const again = await admin.agent
      .post(`/api/profiles/${id}/apply-defaults/saved`)
      .send({ question: 'DO YOU HAVE A VALID DRIVER’S LICENSE', answer: ['Yes', 'Class C'], site: 'greenhouse' })
      .expect(200);
    expect(again.body.id).toBe(one.body.id);

    const read = await admin.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200);
    expect(read.body.saved).toHaveLength(1);
    expect(read.body.saved[0]).toMatchObject({ answer: ['Yes', 'Class C'], site: 'greenhouse' });
    // A saved answer is not a save of the document.
    expect(read.body.version).toBe(0);

    await admin.agent.delete(`/api/profiles/${id}/apply-defaults/saved/${one.body.id}`).expect(204);
    await admin.agent.delete(`/api/profiles/${id}/apply-defaults/saved/${one.body.id}`).expect(404);
  });

  it('keeps the job-site password encrypted, apart from the document and its version', async () => {
    const admin = await createAdmin();
    const id = await standaloneProfile();

    await admin.agent.put(`/api/profiles/${id}/job-site-password`).send({ password: 'Sample!Pass-2026' }).expect(200);
    const row = await prisma.profileApplyDefaults.findUniqueOrThrow({ where: { profileId: id } });
    expect(row.jobSitePassword).toBeTruthy();
    expect(row.jobSitePassword).not.toContain('Sample!Pass-2026');
    expect(row.version).toBe(0);

    const read = await admin.agent.get(`/api/profiles/${id}/job-site-password`).expect(200);
    expect(read.body).toEqual({ password: 'Sample!Pass-2026' });
    expect(read.headers['cache-control']).toBe('no-store');
    const defaults = await admin.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200);
    expect(defaults.body).toMatchObject({ version: 0, defaults: null, hasJobSitePassword: true });
    expect(JSON.stringify(defaults.body)).not.toContain('Sample!Pass-2026');

    // Saving the document keeps the password.
    await admin.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 0, defaults: DOC }).expect(200);
    expect((await admin.agent.get(`/api/profiles/${id}/job-site-password`).expect(200)).body.password).toBe('Sample!Pass-2026');

    await admin.agent.put(`/api/profiles/${id}/job-site-password`).send({ password: '' }).expect(200);
    expect((await admin.agent.get(`/api/profiles/${id}/job-site-password`).expect(200)).body).toEqual({ password: '' });
  });

  it('is open to the Profile’s token and its shared Users, and hidden from anyone else', async () => {
    const admin = await createAdmin();
    const shared = await createUser();
    const stranger = await createUser();
    const id = await standaloneProfile();
    const other = await standaloneProfile();
    await admin.agent.put(`/api/admin/profiles/${id}/shares`).send({ userIds: [shared.id] }).expect(200);
    const token = await tokenFor(id, admin.id);
    const bearer = `Bearer ${token}`;

    await request().put(`/api/profiles/${id}/apply-defaults`).set('authorization', bearer).send({ baseVersion: 0, defaults: DOC, computer: 'chrome · bbbb' }).expect(200);
    const viaToken = await request().get(`/api/profiles/${id}/apply-defaults`).set('authorization', bearer).expect(200);
    expect(viaToken.body).toMatchObject({ version: 1, savedBy: 'token · chrome · bbbb' });
    await request().get(`/api/profiles/${id}/apply-defaults/history`).set('authorization', bearer).expect(200);
    await request().post(`/api/profiles/${id}/apply-defaults/saved`).set('authorization', bearer).send({ question: 'Pronouns?', answer: '' }).expect(200);
    await request().put(`/api/profiles/${id}/job-site-password`).set('authorization', bearer).send({ password: 'x1' }).expect(200);
    await request().get(`/api/profiles/${id}/job-site-password`).set('authorization', bearer).expect(200);
    // A token never restores, and never reaches another Profile.
    await request().post(`/api/profiles/${id}/apply-defaults/restore/1`).set('authorization', bearer).expect(403);
    await request().get(`/api/profiles/${other}/apply-defaults`).set('authorization', bearer).expect(403);

    // The shared User sees the token's save at once.
    expect((await shared.agent.get(`/api/profiles/${id}/apply-defaults`).expect(200)).body.version).toBe(1);
    await stranger.agent.get(`/api/profiles/${id}/apply-defaults`).expect(404);
    await stranger.agent.put(`/api/profiles/${id}/apply-defaults`).send({ baseVersion: 1, defaults: DOC }).expect(404);
    await stranger.agent.get(`/api/profiles/${id}/job-site-password`).expect(404);
    await request().get(`/api/profiles/${id}/apply-defaults`).expect(401);
  });
});
