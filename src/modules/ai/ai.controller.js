import { col } from '../../config/db.js';
import { COLLECTIONS } from '../../config/constants.js';
import { asyncHandler, ok, paginationMeta } from '../../utils/http.js';
import { paging } from '../../utils/validators.js';
import {
  adminGetAnalytics,
  adminGetHealth,
  adminSyncKnowledge,
  chat,
  generateImage,
  getConversationDetail,
  getConversations,
  getModelInfo,
  removeConversation,
  submitFeedback,
} from './ai.service.js';
import { knowledgeStats } from './knowledge/knowledge.service.js';
import { listToolsForRole } from './tools/tool-registry.js';
import { resolveRole } from './security/permissions.js';

export const aiModels = asyncHandler(async (_req, res) =>
  ok(res, getModelInfo(), { message: 'AI model information fetched' }),
);

export const aiChat = asyncHandler(async (req, res) => {
  const { message, conversationId, history } = req.valid.body;
  const result = await chat({
    auth: req.auth || null,
    message,
    conversationId: conversationId || null,
    guestHistory: history || null,
  });
  return ok(res, result, { message: 'AI response generated' });
});

export const aiChatStream = asyncHandler(async (req, res) => {
  const { message, conversationId, history } = req.valid.body;
  const abortController = new AbortController();
  let streamStarted = false;

  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  const sendEvent = (event) => {
    if (res.destroyed) return;
    streamStarted = true;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    const result = await chat({
      auth: req.auth || null,
      message,
      conversationId: conversationId || null,
      guestHistory: history || null,
      streaming: true,
      signal: abortController.signal,
      onDelta: (delta) => sendEvent({ type: 'delta', text: delta }),
    });
    sendEvent({ type: 'complete', data: result });
    if (!res.destroyed) res.end();
  } catch (err) {
    if (!streamStarted) throw err;
    sendEvent({
      type: 'error',
      message: 'The response was interrupted. Please try again.',
      code: 'AI_STREAM_INTERRUPTED',
    });
    if (!res.destroyed) res.end();
  }
});

export const aiGenerateImage = asyncHandler(async (req, res) => {
  const result = await generateImage({
    auth: req.auth,
    ...req.valid.body,
  });
  return ok(res, result, { message: 'AI image generated' });
});

export const aiListConversations = asyncHandler(async (req, res) => {
  const q = req.valid.query;
  const { page, limit } = paging(q, 20);
  const { items, total } = await getConversations(req.auth.userId, { page, limit });
  return ok(res, items, { message: 'Conversations fetched', meta: paginationMeta(total, page, limit) });
});

export const aiGetConversation = asyncHandler(async (req, res) => {
  const conversation = await getConversationDetail(req.auth.userId, req.valid.params.id);
  return ok(res, conversation, { message: 'Conversation fetched' });
});

export const aiDeleteConversation = asyncHandler(async (req, res) => {
  const data = await removeConversation(req.auth.userId, req.valid.params.id);
  return ok(res, data, { message: 'Conversation deleted' });
});

export const aiFeedback = asyncHandler(async (req, res) => {
  const data = await submitFeedback({ auth: req.auth || null, feedback: req.valid.body });
  return ok(res, data, { status: 201, message: 'Thank you for your feedback' });
});

export const aiMyTools = asyncHandler(async (req, res) => {
  const role = resolveRole(req.auth);
  return ok(res, { role, tools: listToolsForRole(role) }, { message: 'Authorized AI tools fetched' });
});

// ------------------------------- Admin -------------------------------------

export const adminAiAnalytics = asyncHandler(async (req, res) =>
  ok(res, await adminGetAnalytics(req.valid.query), { message: 'AI analytics fetched' }),
);

export const adminAiHealth = asyncHandler(async (_req, res) =>
  ok(res, await adminGetHealth(), { message: 'AI health fetched' }),
);

export const adminAiKnowledgeStats = asyncHandler(async (_req, res) =>
  ok(res, await knowledgeStats(), { message: 'AI knowledge stats fetched' }),
);

export const adminAiKnowledgeSync = asyncHandler(async (_req, res) =>
  ok(res, await adminSyncKnowledge(), { message: 'AI knowledge synchronized' }),
);

export const adminAiFeedbackList = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.valid.query, 20);
  const store = col(COLLECTIONS.NOTIFICATION);
  const filter = { type: 'ai_feedback' };
  const [docs, total] = await Promise.all([
    store.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    store.countDocuments(filter),
  ]);
  const items = docs.map((d) => ({
    id: String(d._id),
    rating: d.meta?.rating || null,
    comment: d.meta?.comment || null,
    role: d.meta?.role || 'guest',
    conversationId: d.meta?.conversationId || null,
    messageId: d.meta?.messageId || null,
    createdAt: d.createdAt,
  }));
  return ok(res, items, { message: 'AI feedback fetched', meta: paginationMeta(total, page, limit) });
});
