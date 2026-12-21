import { env } from '../../../config/env.js';
import { ProviderError } from '../providers/google.provider.js';
import { resolveProvider } from '../providers/provider.factory.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class AiRouterError extends Error {
  constructor(message, { attempts = [], errors = [] } = {}) {
    super(message);
    this.name = 'AiRouterError';
    this.code = 'AI_UNAVAILABLE';
    this.attempts = attempts;
    this.errors = errors;
  }
}

function normalizeError(err, candidate) {
  if (err instanceof ProviderError) {
    if (err.provider === 'google' && err.model) return err;
    return new ProviderError(err.message, {
      provider: candidate.provider,
      model: candidate.model,
      status: err.status,
      code: err.code,
      retryable: err.retryable,
      fallbackWorthy: err.fallbackWorthy,
      timeout: err.timeout,
    });
  }
  return new ProviderError('AI provider request failed.', {
    provider: candidate.provider,
    model: candidate.model,
    code: 'PROVIDER_ERROR',
    retryable: true,
    fallbackWorthy: true,
  });
}

/**
 * Route one generation through the primary model, with bounded retries for transient
 * failures and an optional fallback model for technical failures (timeout, 429, 5xx,
 * model not found, network error). Never runs both models for a normal successful request
 * and never retries infinitely: candidates × (1 + maxRetries) is a hard upper bound.
 */
export async function generateWithFallback({
  systemInstruction,
  contents,
  generationConfig = {},
  aiConfig = env.AI,
  resolver = null,
  onAttempt = null,
  streaming = false,
  onDelta = null,
  signal = null,
}) {
  const resolve = resolver || ((candidate) => resolveProvider({ ...candidate, aiConfig }));
  if (!aiConfig.enabled) {
    throw new AiRouterError('The AI assistant is currently disabled.', {});
  }

  const candidates = [
    { role: 'primary', provider: aiConfig.primaryProvider, model: aiConfig.primaryModel },
  ];
  if (aiConfig.fallbackEnabled) {
    const fallback = {
      role: 'fallback',
      provider: aiConfig.fallbackProvider,
      model: aiConfig.fallbackModel,
    };
    const isDuplicate =
      fallback.provider === candidates[0].provider && fallback.model === candidates[0].model;
    if (!isDuplicate) candidates.push(fallback);
  }

  const attemptLog = [];
  const errors = [];
  const maxAttemptsPerCandidate = 1 + Math.max(0, Math.min(Number(aiConfig.maxRetries) || 0, 3));

  for (let ci = 0; ci < candidates.length; ci += 1) {
    const candidate = candidates[ci];
    let provider;
    try {
      provider = resolve(candidate);
    } catch (err) {
      const pErr = normalizeError(err, candidate);
      errors.push({ role: candidate.role, provider: candidate.provider, model: candidate.model, code: pErr.code, status: pErr.status, message: pErr.message });
      attemptLog.push({ role: candidate.role, provider: candidate.provider, model: candidate.model, ok: false, code: pErr.code });
      onAttempt?.({ role: candidate.role, provider: candidate.provider, model: candidate.model, ok: false, error: pErr });
      // Not configured / unsupported: another candidate on the same provider won't help either.
      if (pErr.code === 'PROVIDER_NOT_CONFIGURED' || pErr.code === 'UNSUPPORTED_PROVIDER') break;
      continue;
    }

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttemptsPerCandidate; attempt += 1) {
      let emittedContent = false;
      const emitDelta = (delta) => {
        if (typeof delta !== 'string' || !delta) return;
        emittedContent = true;
        onDelta?.(delta);
      };
      try {
        const input = {
          systemInstruction,
          contents,
          generationConfig,
          signal,
        };
        const result = streaming && typeof provider.generateStream === 'function'
          ? await provider.generateStream({ ...input, onDelta: emitDelta })
          : await provider.generate(input);
        if (streaming && typeof provider.generateStream !== 'function') emitDelta(result.text);
        const normalized = {
          ...result,
          provider: result.provider || candidate.provider,
          model: result.model || candidate.model,
          role: candidate.role,
          fallbackUsed: ci > 0,
          attempts: attemptLog.length + 1,
          attemptLog: [
            ...attemptLog,
            { role: candidate.role, provider: candidate.provider, model: candidate.model, ok: true },
          ],
        };
        onAttempt?.({
          role: candidate.role,
          provider: candidate.provider,
          model: candidate.model,
          ok: true,
          fallbackUsed: ci > 0,
          usage: normalized.usage,
          latencyMs: normalized.latencyMs,
        });
        return normalized;
      } catch (err) {
        const pErr = normalizeError(err, candidate);
        if (emittedContent || signal?.aborted) {
          pErr.retryable = false;
          pErr.fallbackWorthy = false;
        }
        lastError = pErr;
        attemptLog.push({
          role: candidate.role,
          provider: candidate.provider,
          model: candidate.model,
          attempt,
          ok: false,
          code: pErr.code,
          status: pErr.status,
          timeout: pErr.timeout,
        });
        onAttempt?.({
          role: candidate.role,
          provider: candidate.provider,
          model: candidate.model,
          ok: false,
          error: pErr,
          attempt,
        });

        if (!pErr.retryable || attempt >= maxAttemptsPerCandidate) break;
        // Small bounded backoff before retrying the same model (skipped for timeouts to
        // avoid doubling a long wait).
        if (!pErr.timeout) await sleep(150 * attempt);
      }
    }

    if (lastError) {
      errors.push({
        role: candidate.role,
        provider: candidate.provider,
        model: candidate.model,
        code: lastError.code,
        status: lastError.status,
        message: lastError.message,
      });
      // Only technical failures move on to the fallback model. Auth / invalid request
      // errors would fail identically on the fallback and are surfaced directly.
      if (!lastError.fallbackWorthy) break;
    }
  }

  const last = errors[errors.length - 1];
  const message = ['PROVIDER_NOT_CONFIGURED', 'UNSUPPORTED_PROVIDER', 'MODEL_NOT_CONFIGURED'].includes(last?.code)
    ? 'The AI provider is not configured on the server.'
    : 'The AI service is temporarily unavailable. Please try again in a moment.';
  throw new AiRouterError(message, { attempts: attemptLog, errors });
}
