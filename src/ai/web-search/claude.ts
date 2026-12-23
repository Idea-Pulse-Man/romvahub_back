/**
 * Claude with its web search tool, through the Anthropic SDK and the user's own
 * key. The server runs the searches itself; a long turn can stop with
 * `pause_turn` and is sent back to go on. A decline by the model's safety
 * classifiers is answered by the server-side fallback ("default": it picks the
 * fallback model by the kind of decline). The answer is asked for as JSON text
 * in the question: the answer's citations do not go with a forced JSON format.
 */
import Anthropic from '@anthropic-ai/sdk';
import { AiError, AiKeyError, WEB_SEARCH_MODELS, WEB_SEARCH_TIMEOUT_MS, type ApiChoice, type AskOptions, type SearchLevel, type Turn, type WebSearchAi } from './index.js';

/** Paused turns sent back at most this often (each resumes up to 10 server steps). */
const MAX_CONTINUATIONS = 3;

function translate(error: unknown): Error {
  if (error instanceof Anthropic.AuthenticationError) return new AiKeyError('Claude refused the API key.');
  if (error instanceof Anthropic.PermissionDeniedError) return new AiKeyError('This Claude API key may not be used for this.');
  // Prepaid credit gone, the account's own spend limit ("reached your specified API usage limits"), or a payment due (402).
  if (error instanceof Anthropic.APIError && (error.status === 402 || (error.status === 400 && /credit balance|usage limits/i.test(error.message)))) {
    return new AiKeyError('The Claude API account has no credit left.', 'credits');
  }
  if (error instanceof Anthropic.RateLimitError) return new AiError('Claude: too many requests now. Try again in a minute.', true);
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiError('Claude did not answer in time.');
  if (error instanceof Anthropic.APIError) return new AiError(`Claude could not answer (${error.status ?? 'no answer'}).`);
  return new AiError('Claude could not be reached.');
}

const client = (apiKey: string) => new Anthropic({ apiKey, timeout: WEB_SEARCH_TIMEOUT_MS, maxRetries: 1 });

export const claudeSearch: WebSearchAi = {
  async ask(apiKey: string, turns: Turn[], level: SearchLevel, choice?: ApiChoice, options: AskOptions = {}): Promise<string> {
    const search = options.webSearch !== false;
    const effort = choice?.effort && choice.effort !== 'none' ? choice.effort : level === 'light' ? 'low' : 'high';
    const claude = client(apiKey);
    const messages: Anthropic.Beta.BetaMessageParam[] = turns.map((turn) => ({ role: turn.role, content: turn.text }));
    try {
      for (let step = 0; step <= MAX_CONTINUATIONS; step += 1) {
        const response = await claude.beta.messages.create({
          model: choice?.model ?? WEB_SEARCH_MODELS.claude[level],
          max_tokens: 16_000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          // Light: few, consolidated searches. Deep: a thorough look.
          output_config: { effort },
          ...(search ? { tools: [{ type: 'web_search_20260209' as const, name: 'web_search', max_uses: 5 }] } : {}),
          messages,
        });
        if (response.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: response.content });
          continue;
        }
        if (response.stop_reason === 'refusal') {
          throw new AiError(`Claude declined: ${response.stop_details?.explanation ?? 'no reason given'}.`);
        }
        return response.content
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('');
      }
      throw new AiError('Claude did not finish searching.');
    } catch (error) {
      if (error instanceof AiError || error instanceof AiKeyError) throw error;
      throw translate(error);
    }
  },

  async check(apiKey: string) {
    try {
      await client(apiKey).models.list({ limit: 1 });
      return {};
    } catch (error) {
      throw translate(error);
    }
  },
};
