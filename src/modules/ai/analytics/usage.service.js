import { col } from '../../../config/db.js';
import { COLLECTIONS } from '../../../config/constants.js';
import { env } from '../../../config/env.js';
import { logger } from '../../../utils/logger.js';
import { describeModelConfig } from '../providers/provider.factory.js';
import { knowledgeStats } from '../knowledge/knowledge.service.js';

/**
 * AI usage analytics & health.
 *
 * Daily aggregates are persisted as documents in the existing `notification`
 * collection (`type: 'ai_analytics'`, `audience: 'admin'`) so no extra collection is
 * needed. No prompts, answers, emails or API keys are ever stored here.
 */

export const ANALYTICS_TYPE = 'ai_analytics';

const runtime = {
  lastSuccessAt: null,
  lastFailureAt: null,
  lastFailureCode: null,
  lastFailureMessage: null,
  lastRateLimitAt: null,
  processStartedAt: new Date().toISOString(),
};

function todayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function safeKey(value) {
  return String(value || 'unknown').replace(/[.$]/g, '_').slice(0, 80);
}

export function getRuntimeSnapshot() {
  return { ...runtime };
}

/**
 * Record one AI chat outcome. Metrics are aggregated per UTC day.
 * @param {{ outcome:'success'|'failure', modelUsed?:string, provider?:string, fallbackUsed?:boolean, latencyMs?:number, usage?:object, errorCode?:string, toolsUsed?:string[] }} entry
 */
export async function recordAiUsage(entry = {}) {
  const date = todayKey();
  const now = new Date();
  const metrics = entry.outcome === 'success' ? entry.usage || {} : {};
  const tokens = Number(metrics.totalTokens) || 0;
  const promptTokens = Number(metrics.promptTokens) || 0;
  const completionTokens = Number(metrics.completionTokens) || 0;
  const latency = Math.max(0, Math.round(Number(entry.latencyMs) || 0));

  const inc = { 'meta.metrics.totalRequests': 1 };
  if (entry.outcome === 'success') {
    inc['meta.metrics.successfulRequests'] = 1;
    inc['meta.metrics.totalLatencyMs'] = latency;
    inc['meta.metrics.totalTokens'] = tokens;
    inc['meta.metrics.promptTokens'] = promptTokens;
    inc['meta.metrics.completionTokens'] = completionTokens;
    runtime.lastSuccessAt = now.toISOString();
    if (entry.fallbackUsed) inc['meta.metrics.fallbackUsed'] = 1;
    if (entry.modelUsed) inc[`meta.metrics.byModel.${safeKey(entry.modelUsed)}`] = 1;
  } else {
    inc['meta.metrics.failedRequests'] = 1;
    inc['meta.metrics.providerFailures'] = 1;
    runtime.lastFailureAt = now.toISOString();
    runtime.lastFailureCode = entry.errorCode || 'AI_ERROR';
    runtime.lastFailureMessage = String(entry.errorCode || 'AI request failed').slice(0, 120);
    if (entry.modelUsed) inc[`meta.metrics.byModel.${safeKey(entry.modelUsed)}`] = 1;
    if (entry.errorCode) inc[`meta.metrics.errorsByCode.${safeKey(entry.errorCode)}`] = 1;
  }

  for (const tool of Array.isArray(entry.toolsUsed) ? entry.toolsUsed.slice(0, 10) : []) {
    inc[`meta.metrics.toolUsage.${safeKey(tool)}`] = 1;
  }

  try {
    await col(COLLECTIONS.NOTIFICATION).updateOne(
      { type: ANALYTICS_TYPE, 'meta.date': date },
      {
        $inc: inc,
        $setOnInsert: {
          userId: null,
          audience: 'admin',
          type: ANALYTICS_TYPE,
          title: `AI usage ${date}`,
          message: 'Daily AI usage aggregate',
          link: null,
          read: true,
          createdAt: now,
          'meta.date': date,
        },
      },
      { upsert: true },
    );
  } catch (err) {
    // Analytics must never break the user-facing request.
    logger.warn({ err: err.message }, 'Failed to persist AI usage metrics');
  }
}

export async function recordRateLimitHit() {
  const date = todayKey();
  runtime.lastRateLimitAt = new Date().toISOString();
  try {
    await col(COLLECTIONS.NOTIFICATION).updateOne(
      { type: ANALYTICS_TYPE, 'meta.date': date },
      {
        $inc: { 'meta.metrics.rateLimitHits': 1 },
        $setOnInsert: {
          userId: null,
          audience: 'admin',
          type: ANALYTICS_TYPE,
          title: `AI usage ${date}`,
          message: 'Daily AI usage aggregate',
          link: null,
          read: true,
          createdAt: new Date(),
          'meta.date': date,
        },
      },
      { upsert: true },
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'Failed to persist AI rate-limit metric');
  }
}

function emptyTotals() {
  return {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    fallbackUsed: 0,
    providerFailures: 0,
    rateLimitHits: 0,
    totalLatencyMs: 0,
    totalTokens: 0,
    promptTokens: 0,
    completionTokens: 0,
  };
}

/** Authorized admin analytics: totals, per-model counts, tool usage, errors and daily trend. */
export async function getAnalytics({ days = 30 } = {}) {
  const safeDays = Math.min(180, Math.max(1, Number(days) || 30));
  const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const docs = await col(COLLECTIONS.NOTIFICATION)
    .find({ type: ANALYTICS_TYPE, 'meta.date': { $gte: cutoff } })
    .sort({ 'meta.date': 1 })
    .limit(200)
    .toArray();

  const totals = emptyTotals();
  const byModel = {};
  const toolUsage = {};
  const errorsByCode = {};
  const daily = [];

  const addMap = (target, source) => {
    if (!source || typeof source !== 'object') return;
    for (const [k, v] of Object.entries(source)) target[k] = (target[k] || 0) + (Number(v) || 0);
  };

  for (const doc of docs) {
    const m = doc.meta?.metrics || {};
    for (const key of Object.keys(totals)) totals[key] += Number(m[key]) || 0;
    addMap(byModel, m.byModel);
    addMap(toolUsage, m.toolUsage);
    addMap(errorsByCode, m.errorsByCode);
    daily.push({
      date: doc.meta?.date || null,
      totalRequests: Number(m.totalRequests) || 0,
      successfulRequests: Number(m.successfulRequests) || 0,
      failedRequests: Number(m.failedRequests) || 0,
      fallbackUsed: Number(m.fallbackUsed) || 0,
      rateLimitHits: Number(m.rateLimitHits) || 0,
      totalTokens: Number(m.totalTokens) || 0,
      avgResponseTimeMs:
        m.successfulRequests > 0 ? Math.round((Number(m.totalLatencyMs) || 0) / m.successfulRequests) : 0,
    });
  }

  const avgResponseTimeMs =
    totals.successfulRequests > 0 ? Math.round(totals.totalLatencyMs / totals.successfulRequests) : 0;
  const errorRate =
    totals.totalRequests > 0 ? Math.round((totals.failedRequests / totals.totalRequests) * 1000) / 10 : 0;

  return {
    windowDays: safeDays,
    totals: {
      ...totals,
      avgResponseTimeMs,
      errorRatePercent: errorRate,
    },
    byModel,
    toolUsage,
    errorsByCode,
    daily,
    generatedAt: new Date().toISOString(),
  };
}

/** Admin health: config state (no secrets), runtime failures, knowledge stats. */
export async function getAiHealth() {
  const models = describeModelConfig(env.AI);
  let knowledge = null;
  try {
    knowledge = await knowledgeStats();
  } catch (err) {
    knowledge = { error: 'unavailable', message: err.message };
  }
  return {
    enabled: env.AI.enabled,
    apiKeyConfigured: env.AI.hasApiKey,
    provider: env.AI.primaryProvider,
    models,
    features: {
      fallbackEnabled: env.AI.fallbackEnabled,
      streamingEnabled: env.AI.streamingEnabled,
      streamingSupported: true,
      webSearchEnabled: env.AI.webSearchEnabled,
      knowledgeEnabled: env.AI.knowledgeEnabled,
      ragEnabled: env.AI.ragEnabled,
      vectorSearchEnabled: env.AI.vectorSearchEnabled,
      toolMode: 'server-side authorized routing',
    },
    limits: {
      maxHistoryMessages: env.AI.maxHistoryMessages,
      maxMessageLength: env.AI.maxMessageLength,
      requestTimeoutMs: env.AI.requestTimeoutMs,
      maxRetries: env.AI.maxRetries,
      rateLimitMaxRequests: env.AI.rateLimitMaxRequests,
      rateLimitWindowMs: env.AI.rateLimitWindowMs,
    },
    runtime: getRuntimeSnapshot(),
    knowledge,
    checkedAt: new Date().toISOString(),
  };
}
