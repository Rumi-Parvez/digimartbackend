import { Router } from 'express';
import { optionalAuth, verifyAdmin, verifyToken } from '../../middleware/verifyToken.js';
import { validate } from '../../middleware/validate.js';
import { aiLimiter } from '../../middleware/rateLimit.js';
import {
  adminAiAnalytics,
  adminAiFeedbackList,
  adminAiHealth,
  adminAiKnowledgeStats,
  adminAiKnowledgeSync,
  aiChat,
  aiChatStream,
  aiDeleteConversation,
  aiFeedback,
  aiGenerateImage,
  aiGetConversation,
  aiListConversations,
  aiModels,
  aiMyTools,
} from './ai.controller.js';
import {
  analyticsQuerySchema,
  chatBodySchema,
  conversationParamsSchema,
  conversationsQuerySchema,
  feedbackBodySchema,
  imageBodySchema,
} from './ai.validation.js';

/** Mounted at /api/v1/ai */
export const aiRouter = Router();

aiRouter.get('/models', aiModels);
aiRouter.post('/chat', optionalAuth, aiLimiter, validate({ body: chatBodySchema }), aiChat);
aiRouter.post('/chat/stream', optionalAuth, aiLimiter, validate({ body: chatBodySchema }), aiChatStream);
aiRouter.post('/images', verifyToken, aiLimiter, validate({ body: imageBodySchema }), aiGenerateImage);
aiRouter.post('/feedback', optionalAuth, validate({ body: feedbackBodySchema }), aiFeedback);

// Conversation management (always scoped to the authenticated user's own conversations)
aiRouter.get('/conversations', verifyToken, validate({ query: conversationsQuerySchema }), aiListConversations);
aiRouter.get('/conversations/:id', verifyToken, validate({ params: conversationParamsSchema }), aiGetConversation);
aiRouter.delete('/conversations/:id', verifyToken, validate({ params: conversationParamsSchema }), aiDeleteConversation);
aiRouter.get('/tools', optionalAuth, aiMyTools);

/** Mounted at /api/v1/admin/ai */
export const adminAiRouter = Router();

adminAiRouter.use(verifyToken, verifyAdmin);
adminAiRouter.get('/analytics', validate({ query: analyticsQuerySchema }), adminAiAnalytics);
adminAiRouter.get('/health', adminAiHealth);
adminAiRouter.get('/knowledge', adminAiKnowledgeStats);
adminAiRouter.post('/knowledge/sync', adminAiKnowledgeSync);
adminAiRouter.get('/feedback', validate({ query: conversationsQuerySchema }), adminAiFeedbackList);
