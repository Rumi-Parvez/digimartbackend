import { GoogleGenAI } from '@google/genai';

/**
 * Google GenAI Interactions API provider. Google Search grounding supplies current
 * web knowledge; verified site tools and retrieved DigiMart docs remain server-side.
 */

function buildInteractionInput(contents) {
  return (Array.isArray(contents) ? contents : [])
    .map((content) => {
      const speaker = content.role === 'model' ? 'Assistant' : 'User';
      const text = (content.parts || [])
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .filter(Boolean)
        .join('\n');
      return text ? `${speaker}: ${text}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function normalizeResponse(interaction, { model, latencyMs }) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  const outputSteps = steps.filter((step) => step?.type === 'model_output');
  const textFromSteps = outputSteps
    .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
    .filter((content) => content?.type === 'text' && typeof content.text === 'string')
    .map((content) => content.text)
    .join('');
  const citations = outputSteps
    .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
    .flatMap((content) => (Array.isArray(content.annotations) ? content.annotations : []))
    .filter((annotation) =>
      annotation?.type === 'url_citation' && typeof annotation.url === 'string')
    .map((annotation) => ({
      title: typeof annotation.title === 'string' && annotation.title.trim()
        ? annotation.title.trim()
        : annotation.url,
      link: annotation.url,
    }));
  const usage = interaction?.usage || {};

  return {
    ok: true,
    text: String(interaction?.output_text || textFromSteps).trim(),
    provider: 'google',
    model,
    finishReason: interaction?.status || null,
    blocked: false,
    citations,
    usage: {
      promptTokens: usage.input_tokens ?? usage.inputTokens ?? null,
      completionTokens: usage.output_tokens ?? usage.outputTokens ?? null,
      totalTokens: usage.total_tokens ?? usage.totalTokens ?? null,
    },
    latencyMs,
  };
}

function classifySdkError(err, model) {
  const status = Number(err?.status || err?.response?.status) || null;
  if (status === 404) {
    return new ProviderError(`Model "${model}" is not available for this API key.`, {
      model,
      status,
      code: 'MODEL_NOT_FOUND',
      fallbackWorthy: true,
    });
  }
  if (status === 401 || status === 403) {
    return new ProviderError('Google AI rejected the API key or project permissions.', {
      model,
      status,
      code: 'AUTH_ERROR',
    });
  }
  if (status === 429 || status === 408 || status >= 500) {
    return new ProviderError(`Google AI is temporarily unavailable (HTTP ${status}).`, {
      model,
      status,
      code: status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE',
      retryable: true,
      fallbackWorthy: true,
      timeout: status === 408,
    });
  }
  if (status === 400) {
    return new ProviderError('Google AI rejected the interaction request. Check the model and request configuration.', {
      model,
      status,
      code: 'INVALID_REQUEST',
      fallbackWorthy: true,
    });
  }

  const timeout = /timeout|timed out/i.test(String(err?.name || err?.message || ''));
  return new ProviderError(
    timeout ? 'Google AI request timed out.' : 'Could not reach Google AI.',
    {
      model,
      code: timeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      retryable: true,
      fallbackWorthy: true,
      timeout,
    },
  );
}

function buildTextRequest({
  model,
  systemInstruction,
  contents,
  generationConfig,
  temperature,
  maxOutputTokens,
  webSearchEnabled,
  stream = false,
}) {
  return {
    model,
    input: buildInteractionInput(contents),
    system_instruction: systemInstruction,
    generation_config: {
      temperature: generationConfig.temperature ?? temperature,
      max_output_tokens: generationConfig.maxOutputTokens ?? maxOutputTokens,
      top_p: generationConfig.topP ?? 0.95,
    },
    ...(webSearchEnabled ? { tools: [{ type: 'google_search' }] } : {}),
    store: false,
    ...(stream ? { stream: true } : {}),
  };
}

export class ProviderError extends Error {
  constructor(message, {
    provider = 'google',
    model = null,
    status = null,
    code = 'PROVIDER_ERROR',
    retryable = false,
    fallbackWorthy = false,
    timeout = false,
  } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.model = model;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.fallbackWorthy = fallbackWorthy;
    this.timeout = timeout;
  }
}

/**
 * Create a Google AI provider instance bound to one model.
 * Capability flags are exposed so the router can adapt without guessing.
 */
export function createGoogleProvider({
  apiKey,
  model,
  temperature = 0.4,
  maxOutputTokens = 2048,
  timeoutMs = 30000,
  webSearchEnabled = true,
  clientFactory = (options) => new GoogleGenAI(options),
}) {
  if (!apiKey) {
    throw new ProviderError(
      'Google AI is not configured. Set GOOGLE_AI_API_KEY on the backend.',
      { provider: 'google', model, code: 'PROVIDER_NOT_CONFIGURED' },
    );
  }

  const client = clientFactory({
    apiKey,
    httpOptions: { apiVersion: 'v1beta' },
  });

  return {
    provider: 'google',
    model,
    capabilities: {
      streaming: true,
      nativeTools: false,
      systemInstruction: true,
      googleSearch: webSearchEnabled,
      imageGeneration: true,
    },

    /**
     * Generate one grounded interaction without persisting user data at Google.
     * If Google Search grounding hits a quota/permission/request error, retries once
     * without grounding so chat still succeeds cleanly.
     * @param {{ systemInstruction: string, contents: Array<{role:'user'|'model', parts:Array<{text:string}>}>, generationConfig?: object }} input
     */
    async generate({ systemInstruction, contents, generationConfig = {}, signal }) {
      const startedAt = Date.now();
      const run = async (useSearch) => {
        const interaction = await client.interactions.create({
          ...buildTextRequest({
            model,
            systemInstruction,
            contents,
            generationConfig,
            temperature,
            maxOutputTokens,
            webSearchEnabled: useSearch,
          }),
        }, {
          timeout_ms: timeoutMs,
          maxRetries: 0,
          ...(signal ? { signal } : {}),
        });
        return normalizeResponse(interaction, {
          model,
          latencyMs: Date.now() - startedAt,
        });
      };

      try {
        return await run(webSearchEnabled);
      } catch (err) {
        const classified = err instanceof ProviderError ? err : classifySdkError(err, model);
        if (
          webSearchEnabled &&
          ['RATE_LIMITED', 'INVALID_REQUEST', 'UPSTREAM_UNAVAILABLE'].includes(classified.code)
        ) {
          try {
            return await run(false);
          } catch (retryErr) {
            if (retryErr instanceof ProviderError) throw retryErr;
            throw classifySdkError(retryErr, model);
          }
        }
        throw classified;
      }
    },

    async generateStream({ systemInstruction, contents, generationConfig = {}, onDelta = () => {}, signal }) {
      const startedAt = Date.now();
      const runStream = async (useSearch) => {
        let emitted = false;
        try {
          const stream = await client.interactions.create({
            ...buildTextRequest({
              model,
              systemInstruction,
              contents,
              generationConfig,
              temperature,
              maxOutputTokens,
              webSearchEnabled: useSearch,
              stream: true,
            }),
          }, {
            timeout_ms: timeoutMs,
            maxRetries: 0,
            ...(signal ? { signal } : {}),
          });

          const modelOutputIndices = new Set();
          const textParts = [];
          const annotations = [];
          let usage = {};

          for await (const event of stream) {
            if (event?.event_type === 'step.start' && event.step?.type === 'model_output') {
              modelOutputIndices.add(event.index);
            }
            if (event?.event_type === 'step.delta' && modelOutputIndices.has(event.index)) {
              if (event.delta?.type === 'text' && typeof event.delta.text === 'string') {
                emitted = true;
                textParts.push(event.delta.text);
                onDelta(event.delta.text);
              } else if (event.delta?.type === 'text_annotation_delta' && Array.isArray(event.delta.annotations)) {
                annotations.push(...event.delta.annotations);
              }
            }
            if (event?.metadata?.total_usage) usage = event.metadata.total_usage;
            if (event?.usage) usage = event.usage;
          }

          const text = textParts.join('');
          return normalizeResponse({
            output_text: text,
            status: 'completed',
            usage,
            steps: [{
              type: 'model_output',
              content: [{ type: 'text', text, annotations }],
            }],
          }, {
            model,
            latencyMs: Date.now() - startedAt,
          });
        } catch (err) {
          const classified = err instanceof ProviderError ? err : classifySdkError(err, model);
          classified.emitted = emitted;
          throw classified;
        }
      };

      try {
        return await runStream(webSearchEnabled);
      } catch (err) {
        if (
          webSearchEnabled &&
          !err?.emitted &&
          ['RATE_LIMITED', 'INVALID_REQUEST', 'UPSTREAM_UNAVAILABLE'].includes(err?.code)
        ) {
          return await runStream(false);
        }
        throw err;
      }
    },

    async generateImage({ prompt, aspectRatio = '1:1', imageSize = '1K', imageModel = model, timeoutOverrideMs }) {
      const startedAt = Date.now();
      try {
        const interaction = await client.interactions.create({
          model: imageModel,
          input: prompt,
          response_format: {
            type: 'image',
            aspect_ratio: aspectRatio,
            image_size: imageSize,
          },
          store: false,
        }, {
          timeout_ms: timeoutOverrideMs || timeoutMs,
          maxRetries: 0,
        });

        const image = interaction?.output_image || (Array.isArray(interaction?.steps)
          ? interaction.steps
              .filter((step) => step?.type === 'model_output')
              .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
              .find((content) => content?.type === 'image')
          : null);
        const data = image?.data;
        const mimeType = image?.mime_type || 'image/png';
        if (typeof data !== 'string' || !data || data.length > 12_000_000) {
          throw new ProviderError('Google AI did not return a usable image.', {
            model: imageModel,
            code: 'INVALID_IMAGE_OUTPUT',
          });
        }
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
          throw new ProviderError('Google AI returned an unsupported image format.', {
            model: imageModel,
            code: 'INVALID_IMAGE_FORMAT',
          });
        }

        return {
          ok: true,
          provider: 'google',
          model: imageModel,
          text: typeof interaction?.output_text === 'string' ? interaction.output_text : '',
          image: { data, mimeType },
          usage: interaction?.usage || null,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        throw classifySdkError(err, imageModel);
      }
    },
  };
}

export const googleProviderInfo = Object.freeze({
  provider: 'google',
  api: 'interactions',
  capabilities: Object.freeze({
    streaming: true,
    nativeTools: false,
    systemInstruction: true,
    googleSearch: true,
    imageGeneration: true,
  }),
});
