import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { openAiProvider } from '../src/resume/providers/openai.js';

/**
 * The OpenAI adapter against a fake api.openai.com: what it sends (the
 * Responses API, the schema as the text format, low effort for a reasoning
 * model) and what a user reads when OpenAI says no.
 */

const schema = z.object({ company: z.string(), bullets: z.array(z.string()) });
const request = { system: 'You write Resumes.', user: 'Job: …', schema, name: 'resume', label: 'Resume' };
const config = { provider: 'openai' as const, apiKey: 'sk-test', model: 'gpt-6.2-astra', timeoutMs: 5_000 };

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeOpenAi(status: number, body: unknown) {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return answer(status, body);
    }),
  );
  return calls;
}

const okResponse = (text: string, extra: Record<string, unknown> = {}) => ({
  id: 'resp_1',
  object: 'response',
  status: 'completed',
  model: 'gpt-6.2-astra',
  output: [
    {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    },
  ],
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe('OpenAI adapter', () => {
  it('asks the Responses API with the schema and gets the parsed answer back', async () => {
    const calls = fakeOpenAi(200, okResponse(JSON.stringify({ company: 'Pipe', bullets: ['Built it'] })));

    const value = await openAiProvider.generate(config, request);

    expect(value).toEqual({ company: 'Pipe', bullets: ['Built it'] });
    expect(calls[0]!.url).toMatch(/\/responses$/);
    expect(calls[0]!.body.model).toBe('gpt-6.2-astra');
    expect(calls[0]!.body.instructions).toBe('You write Resumes.');
    expect(calls[0]!.body.text.format).toMatchObject({ type: 'json_schema', name: 'resume', strict: true });
    expect(calls[0]!.body.reasoning).toEqual({ effort: 'low' });
  });

  it('sends no effort to a model that takes none', async () => {
    const calls = fakeOpenAi(200, okResponse(JSON.stringify({ company: 'Pipe', bullets: [] })));
    await openAiProvider.generate({ ...config, model: 'gpt-4o' }, request);
    expect(calls[0]!.body.reasoning).toBeUndefined();
  });

  it.each([
    [401, { error: { message: 'Incorrect API key', type: 'invalid_request_error', code: 'invalid_api_key' } }, /refused the API key/],
    [429, { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } }, /no credit left/],
    [429, { error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' } }, /too many requests/],
    [404, { error: { message: 'The model does not exist', type: 'invalid_request_error', code: 'model_not_found' } }, /cannot use the model gpt-6\.2-astra/],
    [403, { error: { message: 'Project does not have access', type: 'invalid_request_error' } }, /may not use gpt-6\.2-astra/],
    [400, { error: { message: "Unsupported parameter: 'reasoning'", type: 'invalid_request_error' } }, /did not accept the request.*reasoning/],
  ])('says why when OpenAI answers %i', async (status, body, message) => {
    fakeOpenAi(status, body);
    await expect(openAiProvider.generate(config, request)).rejects.toMatchObject({ status: 502, message: expect.stringMatching(message) });
  });

  it('passes on a refusal', async () => {
    fakeOpenAi(200, {
      ...okResponse(''),
      output: [
        { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] },
      ],
    });
    await expect(openAiProvider.generate(config, request)).rejects.toThrow(/declined to write this Resume: I cannot help/);
  });

  it('says so when the answer was cut short', async () => {
    fakeOpenAi(200, okResponse('{"company":"Pi', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }));
    await expect(openAiProvider.generate(config, request)).rejects.toThrow(/stopped before the Resume was finished \(max output tokens\)/);
  });
});
