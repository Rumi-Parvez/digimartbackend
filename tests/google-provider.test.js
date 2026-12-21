import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleProvider, ProviderError } from '../src/modules/ai/providers/google.provider.js';

function createTestProvider({
  response = {
    status: 'completed',
    output_text: 'Ready.',
    steps: [{
      type: 'model_output',
      content: [{
        type: 'text',
        text: 'Ready.',
        annotations: [{
          type: 'url_citation',
          title: 'Source',
          url: 'https://example.com/article',
        }],
      }],
    }],
    usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
  },
  streamEvents = [
    { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
    { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Stream ' } },
    { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'ready.' } },
    {
      event_type: 'step.delta',
      index: 0,
      delta: {
        type: 'text_annotation_delta',
        annotations: [{ type: 'url_citation', title: 'Search source', url: 'https://example.com/search' }],
      },
    },
    { event_type: 'step.stop', index: 0, usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } },
  ],
  imageResponse = {
    status: 'completed',
    output_image: { data: 'aGVsbG8=', mime_type: 'image/png' },
    output_text: 'Generated.',
    usage: { total_tokens: 9 },
  },
  error,
  webSearchEnabled = true,
} = {}) {
  const requests = [];
  const provider = createGoogleProvider({
    apiKey: 'test-key',
    model: 'gemini-helium',
    timeoutMs: 12000,
    webSearchEnabled,
    clientFactory(options) {
      assert.equal(options.apiKey, 'test-key');
      assert.equal(options.httpOptions.apiVersion, 'v1beta');
      return {
        interactions: {
          async create(body, requestOptions) {
            const request = { body, requestOptions };
            requests.push(request);
            if (error) throw error;
            if (body.stream) {
              return (async function* streamEventsIterator() {
                for (const event of streamEvents) yield event;
              }());
            }
            if (body.response_format?.type === 'image') return imageResponse;
            return response;
          },
        },
      };
    },
  });
  return { provider, getRequest: () => requests.at(-1), getRequests: () => requests };
}

test('Interactions API sends role history, system instructions, search grounding, and disables provider storage', async () => {
  const { provider, getRequest } = createTestProvider();
  const result = await provider.generate({
    systemInstruction: 'Use verified marketplace data.',
    contents: [
      { role: 'user', parts: [{ text: 'Earlier question' }] },
      { role: 'model', parts: [{ text: 'Earlier response' }] },
      { role: 'user', parts: [{ text: 'Current question' }] },
    ],
  });
  const { body, requestOptions } = getRequest();

  assert.equal(body.model, 'gemini-helium');
  assert.equal(body.input, 'User: Earlier question\n\nAssistant: Earlier response\n\nUser: Current question');
  assert.equal(body.system_instruction, 'Use verified marketplace data.');
  assert.deepEqual(body.tools, [{ type: 'google_search' }]);
  assert.equal(body.store, false);
  assert.equal(requestOptions.timeout_ms, 12000);
  assert.equal(requestOptions.maxRetries, 0);
  assert.equal(result.text, 'Ready.');
  assert.deepEqual(result.citations, [{
    title: 'Source',
    link: 'https://example.com/article',
  }]);
  assert.deepEqual(result.usage, {
    promptTokens: 12,
    completionTokens: 4,
    totalTokens: 16,
  });
});

test('Google Search can be disabled without disabling the Interactions API', async () => {
  const { provider, getRequest } = createTestProvider({ webSearchEnabled: false });
  await provider.generate({
    systemInstruction: 'Answer safely.',
    contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
  });

  assert.equal(getRequest().body.tools, undefined);
  assert.equal(provider.capabilities.googleSearch, false);
  assert.equal(getRequest().body.store, false);
});

test('Interactions API chat streaming emits text deltas and returns grounded citations', async () => {
  const { provider, getRequest } = createTestProvider();
  const received = [];
  const result = await provider.generateStream({
    systemInstruction: 'Use site knowledge and current web facts.',
    contents: [{ role: 'user', parts: [{ text: 'Stream this answer' }] }],
    onDelta: (delta) => received.push(delta),
  });

  assert.equal(getRequest().body.stream, true);
  assert.equal(getRequest().body.store, false);
  assert.deepEqual(received, ['Stream ', 'ready.']);
  assert.equal(result.text, 'Stream ready.');
  assert.deepEqual(result.citations, [{
    title: 'Search source',
    link: 'https://example.com/search',
  }]);
  assert.deepEqual(result.usage, {
    promptTokens: 7,
    completionTokens: 3,
    totalTokens: 10,
  });
});

test('Interactions API image generation requests a non-persisted image response', async () => {
  const { provider, getRequest } = createTestProvider();
  const result = await provider.generateImage({
    prompt: 'A yellow banana dessert in a restaurant.',
    imageModel: 'gemini-nano-banana-3',
    aspectRatio: '16:9',
    imageSize: '2K',
    timeoutOverrideMs: 90000,
  });

  assert.equal(getRequest().body.model, 'gemini-nano-banana-3');
  assert.equal(getRequest().body.input, 'A yellow banana dessert in a restaurant.');
  assert.deepEqual(getRequest().body.response_format, {
    type: 'image',
    aspect_ratio: '16:9',
    image_size: '2K',
  });
  assert.equal(getRequest().body.store, false);
  assert.equal(getRequest().requestOptions.timeout_ms, 90000);
  assert.deepEqual(result.image, { data: 'aGVsbG8=', mimeType: 'image/png' });
});

test('provider errors are classified without exposing raw SDK messages', async () => {
  const { provider } = createTestProvider({
    error: Object.assign(new Error('request included key=private-value'), { status: 401 }),
  });

  await assert.rejects(
    provider.generate({
      systemInstruction: '',
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
    }),
    (error) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.code, 'AUTH_ERROR');
      assert.equal(error.status, 401);
      assert.equal(error.message.includes('private-value'), false);
      return true;
    },
  );
});
