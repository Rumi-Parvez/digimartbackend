import { env } from '../../../config/env.js';
import { ProviderError, createGoogleProvider, googleProviderInfo } from './google.provider.js';

/**
 * Provider registry / factory.
 *
 * The rest of the AI module only depends on the normalized provider interface:
 *   { generate({ systemInstruction, contents, generationConfig }) -> NormalizedResponse }
 * Adding another provider later only requires registering a factory here.
 */

const SUPPORTED_PROVIDERS = Object.freeze({
  google: {
    name: 'google',
    create: (options) => createGoogleProvider(options),
    capabilities: googleProviderInfo.capabilities,
  },
});

/** Test seam: lets tests register a fake provider without touching Google. */
const factoryOverrides = new Map();

export function setProviderFactory(providerName, factory) {
  if (typeof factory === 'function') factoryOverrides.set(providerName, factory);
}

export function resetProviderFactories() {
  factoryOverrides.clear();
}

export function isSupportedProvider(providerName) {
  return Boolean(SUPPORTED_PROVIDERS[String(providerName || '').toLowerCase()] || factoryOverrides.has(providerName));
}

/**
 * Resolve a configured model descriptor ({ provider, model }) into a provider instance.
 * Throws ProviderError(PROVIDER_NOT_CONFIGURED) when credentials are missing.
 */
export function resolveProvider({ provider, model, aiConfig = env.AI }) {
  const name = String(provider || '').toLowerCase();
  if (!name) {
    throw new ProviderError('AI provider is not configured.', { code: 'PROVIDER_NOT_CONFIGURED' });
  }
  if (!model) {
    throw new ProviderError(`No model configured for provider "${name}".`, {
      provider: name,
      code: 'MODEL_NOT_CONFIGURED',
    });
  }

  const options = {
    apiKey: aiConfig.apiKey,
    model,
    temperature: aiConfig.temperature,
    maxOutputTokens: aiConfig.maxOutputTokens,
    timeoutMs: aiConfig.requestTimeoutMs,
    webSearchEnabled: aiConfig.webSearchEnabled,
  };

  if (factoryOverrides.has(name)) {
    return factoryOverrides.get(name)(options);
  }

  const definition = SUPPORTED_PROVIDERS[name];
  if (!definition) {
    throw new ProviderError(`Unsupported AI provider "${name}".`, {
      provider: name,
      model,
      code: 'UNSUPPORTED_PROVIDER',
    });
  }
  if (!aiConfig.apiKey) {
    throw new ProviderError(
      `AI provider "${name}" is not configured. Set GOOGLE_AI_API_KEY on the backend.`,
      { provider: name, model, code: 'PROVIDER_NOT_CONFIGURED' },
    );
  }
  return definition.create(options);
}

/** Safe provider/model status for GET /ai/models and admin health (never returns keys). */
export function describeModelConfig(aiConfig = env.AI) {
  const primary = {
    provider: aiConfig.primaryProvider,
    model: aiConfig.primaryModel,
    role: 'primary',
    configured: isSupportedProvider(aiConfig.primaryProvider) && Boolean(aiConfig.apiKey),
    capabilities: SUPPORTED_PROVIDERS[aiConfig.primaryProvider]?.capabilities || null,
  };
  const fallback =
    aiConfig.fallbackEnabled
      ? {
          provider: aiConfig.fallbackProvider,
          model: aiConfig.fallbackModel,
          role: 'fallback',
          configured: isSupportedProvider(aiConfig.fallbackProvider) && Boolean(aiConfig.apiKey),
          capabilities: SUPPORTED_PROVIDERS[aiConfig.fallbackProvider]?.capabilities || null,
        }
      : null;
  return { primary, fallback };
}
