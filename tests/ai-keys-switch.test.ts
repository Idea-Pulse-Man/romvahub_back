/** Every AI key changes to the owner's next one when it fails (2026-12-23): Remote's too, and a method set to one key. */
import { describe, expect, it } from 'vitest';
import { chatOnKeys } from '../src/ai/config-keys.js';
import { ownAiConfig } from '../src/ai-config/ai-config.service.js';
import { encryptSecret } from '../src/crypto/secret-box.js';
import { prisma } from '../src/prisma.js';
import { routeFor } from '../src/upwork/methods.js';
import { createUser } from './helpers.js';

const addKey = (userId: string, last4: string, position: number) =>
  prisma.userServiceKey.create({ data: { userId, service: 'openai', keyEncrypted: encryptSecret(`sk-key-${last4}`), last4, position } });

describe('AI keys change to the next one', () => {
  it('Remote: the next key answers and is the default from then on; a failure that is not the key’s changes nothing', async () => {
    const user = await createUser();
    const a = await addKey(user.id, 'AAAA', 0);
    const b = await addKey(user.id, 'BBBB', 1);
    await prisma.user.update({ where: { id: user.id }, data: { remoteAi: 'openai' } });
    const asked: string[] = [];
    let fail: Error = Object.assign(new Error('Your credit balance is too low'), { status: 400 });
    const platform = {
      chat: async function* (config: { apiKey: string }) {
        asked.push(config.apiKey.slice(-4));
        if (config.apiKey.endsWith('AAAA') || !/credit/.test(fail.message)) throw fail;
        yield 'Hello';
        yield ' there';
      },
    };
    const say = async () => {
      let text = '';
      for await (const piece of chatOnKeys(platform, (await ownAiConfig(user.id))!, { system: '', messages: [] })) text += piece;
      return text;
    };
    expect(await say()).toBe('Hello there');
    expect(await say()).toBe('Hello there');
    expect(asked).toEqual(['AAAA', 'BBBB', 'BBBB']);
    const order = await prisma.userServiceKey.findMany({ where: { userId: user.id }, orderBy: { position: 'asc' } });
    expect(order.map((k) => [k.id, Boolean(k.problem)])).toEqual([[b.id, false], [a.id, true]]);

    fail = new Error('The socket closed');
    asked.length = 0;
    await expect(say()).rejects.toThrow('The socket closed');
    expect(asked).toEqual(['BBBB']);
  });

  it('Upwork: a method set to a key that failed starts on the owner’s working key', async () => {
    const user = await createUser();
    await prisma.user.update({ where: { id: user.id }, data: { upworkRole: 'USER' } });
    const a = await addKey(user.id, 'AAAA', 0);
    const b = await addKey(user.id, 'BBBB', 1);
    await prisma.upworkUserSettings.create({ data: { userId: user.id, methods: { proposal2: { site: 'chatgpt', via: 'key', keyId: a.id } } } });
    expect((await routeFor(user.id, 'proposal2'))?.key?.id).toBe(a.id);
    await prisma.userServiceKey.update({ where: { id: a.id }, data: { problem: 'The OpenAI API account has no credit left.' } });
    const route = await routeFor(user.id, 'proposal2');
    expect([route?.key?.id, ...(route?.backups ?? []).map((k) => k.id)]).toEqual([b.id, a.id]);
  });
});
