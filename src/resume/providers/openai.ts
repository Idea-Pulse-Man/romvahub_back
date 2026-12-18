import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { BadGatewayError } from '../../http/errors.js';
import type {
  AiConfig,
  AiPlatform,
  ChatRequest,
  ModelOption,
  StructuredRequest,
} from './index.js';

/**
 * OpenAI lists everything the key can reach — embeddings, speech, images and
 * moderation alongside the chat models. Only the last of those can write a
 * Resume.
 *
 * This excludes the families that cannot rather than listing the ones that can,
 * so a chat model released after this was written still appears. The cost of
 * that choice is that a new *non-chat* family shows up until the pattern is
 * extended, which is the cheaper mistake: a model that should not be in the
 * list is a bad row, a model missing from it is a feature someone cannot use.
 */
const NOT_CHAT =
  /embed|tts|whisper|audio|transcribe|speech|dall-e|image|moderation|realtime|search|similarity|edit|davinci|babbage|ada|curie/i;

/**
 * The reasoning models (GPT-5 and later, the o-series) think before answering,
 * and at their default effort a whole Resume can take longer than the request's
 * budget. Low effort is plenty for rewriting a Resume against a job and keeps it
 * well inside the time. The `-chat` variants and older models take no effort
 * setting at all, so they are left alone. A user's own key may choose more.
 */
function reasoningFor(config: AiConfig): { reasoning?: { effort: 'low' | 'medium' | 'high' } } {
  if (!/^(gpt-([5-9]|\d\d)|o\d)/i.test(config.model) || /chat/i.test(config.model)) return {};
  return { reasoning: { effort: config.effort && config.effort !== 'none' ? config.effort : 'low' } };
}

/**
 * The SDK's error, as the sentence a user can act on. Before this every one of
 * them — a wrong key, an empty account, a model the key cannot use — came out
 * as "The AI service could not be reached", which sends people to check the
 * network when the fix is on platform.openai.com.
 *
 * A timeout is returned untouched: `src/ai/generate.ts` recognises it and
 * answers with its own message about choosing a faster model.
 */
function translate(error: unknown, model: string): unknown {
  if (error instanceof OpenAI.APIConnectionTimeoutError) return error;
  if (error instanceof OpenAI.AuthenticationError) {
    return new BadGatewayError('OpenAI refused the API key. Check the key in My profile → keys (or AI Settings).');
  }
  if (error instanceof OpenAI.PermissionDeniedError) {
    return new BadGatewayError(`This OpenAI API key may not use ${model}. Check the key's project permissions on platform.openai.com.`);
  }
  if (error instanceof OpenAI.NotFoundError) {
    return new BadGatewayError(`This OpenAI API key cannot use the model ${model}. Choose another model on the AI Settings screen.`);
  }
  if (error instanceof OpenAI.RateLimitError) {
    return /quota|billing|insufficient/i.test(`${error.code ?? ''} ${error.message}`)
      ? new BadGatewayError('The OpenAI API account has no credit left. Add credit on platform.openai.com → Billing.')
      : new BadGatewayError('OpenAI: too many requests right now. Try again in a minute.');
  }
  if (error instanceof OpenAI.BadRequestError) {
    return new BadGatewayError(`OpenAI did not accept the request for ${model}: ${error.message}`);
  }
  if (error instanceof OpenAI.APIError && error.status) {
    return new BadGatewayError(`OpenAI could not answer (${error.status}). Please try again.`);
  }
  return error;
}

async function generate(config: AiConfig, request: StructuredRequest): Promise<unknown> {
  // `maxRetries: 0` is the important half. The SDK retries twice by default, so
  // one slow generation could be attempted three times inside a single request
  // budget — guaranteeing the whole request times out rather than any one
  // attempt failing cleanly.
  const client = new OpenAI({
    apiKey: config.apiKey,
    timeout: config.timeoutMs,
    maxRetries: 0,
  });

  // The Responses API: the one OpenAI's current models are built for (Chat
  // Completions is the older one), and the one romva's Upwork search already
  // uses with the same keys.
  let response;
  try {
    response = await client.responses.parse({
      model: config.model,
      instructions: request.system,
      input: request.user,
      text: { format: zodTextFormat(request.schema, request.name) },
      ...reasoningFor(config),
    });
  } catch (error) {
    throw translate(error, config.model);
  }

  for (const item of response.output ?? []) {
    if (item.type !== 'message') continue;
    for (const part of item.content) {
      if (part.type === 'refusal') {
        throw new BadGatewayError(`The AI declined to write this ${request.label}: ${part.refusal}`);
      }
    }
  }
  if (response.status === 'incomplete') {
    const why = response.incomplete_details?.reason;
    throw new BadGatewayError(
      `OpenAI stopped before the ${request.label} was finished${why ? ` (${why.replace(/_/g, ' ')})` : ''}. Please try again.`,
    );
  }
  if (response.output_parsed == null) {
    throw new BadGatewayError(`The AI returned an empty ${request.label}.`);
  }

  return response.output_parsed;
}

/**
 * The reply to a conversation, a fragment at a time.
 *
 * `maxRetries: 0` for the reason it is zero everywhere else here — but it
 * matters more on a stream: the SDK cannot replay a response the caller has
 * already begun rendering, so a retry halfway through would restart the answer
 * from the top under the same reader.
 */
async function* chat(config: AiConfig, request: ChatRequest): AsyncIterable<string> {
  const client = new OpenAI({ apiKey: config.apiKey, timeout: config.timeoutMs, maxRetries: 0 });

  let stream;
  try {
    stream = await client.responses.create({
      model: config.model,
      stream: true,
      instructions: request.system,
      input: request.messages.map((message) => ({ role: message.role, content: message.content })),
      ...reasoningFor(config),
    });
  } catch (error) {
    throw translate(error, config.model);
  }

  for await (const event of stream) {
    if (event.type === 'response.output_text.delta' && event.delta) yield event.delta;
    else if (event.type === 'error') throw new BadGatewayError(`OpenAI stopped replying: ${event.message}`);
  }
}

async function listModels(apiKey: string): Promise<ModelOption[]> {
  // Listing is cheap and fast; the default retries are fine here.
  const client = new OpenAI({ apiKey, timeout: 20_000 });

  const models: { id: string; created: number }[] = [];
  // `list` auto-paginates; OpenAI returns the whole catalogue in one page today,
  // but iterating keeps that true if it stops doing so.
  try {
    for await (const model of client.models.list()) {
      if (NOT_CHAT.test(model.id)) continue;
      models.push({ id: model.id, created: model.created });
    }
  } catch (error) {
    throw translate(error, 'its models');
  }

  // Newest first: the catalogue is long, and the model someone wants is far
  // more often the one released last month than the one released in 2023.
  return models
    .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
    .map(({ id }) => ({ id, displayName: id }));
}

export const openAiProvider: AiPlatform = { generate, chat, listModels };
