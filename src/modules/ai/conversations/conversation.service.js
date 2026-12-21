import crypto from 'node:crypto';
import { col } from '../../../config/db.js';
import { COLLECTIONS } from '../../../config/constants.js';

/**
 * Conversation persistence.
 *
 * Conversations live embedded in the authenticated user's document
 * (`user.aiConversations`) — the fixed six-collection design stays unchanged.
 * Every read/write is scoped by the server-verified userId; a conversation id alone
 * never grants access to another user's data.
 */

export const MAX_CONVERSATIONS_PER_USER = 40;
export const MAX_MESSAGES_PER_CONVERSATION = 80;

export function newConversationId() {
  return `conv_${crypto.randomUUID()}`;
}

export function newMessageId() {
  return `msg_${crypto.randomUUID()}`;
}

export function conversationTitleFrom(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'New conversation';
  return clean.length > 48 ? `${clean.slice(0, 48).trimEnd()}…` : clean;
}

function iso(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function messageView(m) {
  return {
    id: m.id,
    role: m.role,
    content: m.content || '',
    createdAt: iso(m.createdAt),
    model: m.model || null,
    fallbackUsed: Boolean(m.fallbackUsed),
    toolsUsed: Array.isArray(m.toolsUsed) ? m.toolsUsed : [],
  };
}

export function conversationView(conv, { includeMessages = true } = {}) {
  const messages = Array.isArray(conv.messages) ? conv.messages : [];
  const last = messages[messages.length - 1];
  return {
    id: conv.id,
    title: conv.title || 'New conversation',
    role: conv.role || null,
    messageCount: messages.length,
    preview: last ? String(last.content || '').slice(0, 120) : '',
    createdAt: iso(conv.createdAt),
    updatedAt: iso(conv.updatedAt),
    ...(includeMessages ? { messages: messages.map(messageView) } : {}),
  };
}

async function findUserConversations(userId) {
  const user = await col(COLLECTIONS.USER).findOne(
    { id: userId },
    { projection: { aiConversations: 1 } },
  );
  if (!user) return null;
  return Array.isArray(user.aiConversations) ? user.aiConversations : [];
}

export async function listConversations(userId, { page = 1, limit = 20 } = {}) {
  const all = await findUserConversations(userId);
  if (all === null) return { items: [], total: 0, page, limit };
  const sorted = [...all].sort(
    (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const safePage = Math.max(1, Number(page) || 1);
  const start = (safePage - 1) * safeLimit;
  return {
    items: sorted.slice(start, start + safeLimit).map((c) => conversationView(c, { includeMessages: false })),
    total: sorted.length,
    page: safePage,
    limit: safeLimit,
  };
}

export async function getConversation(userId, conversationId) {
  if (!userId || !conversationId) return null;
  const user = await col(COLLECTIONS.USER).findOne(
    { id: userId, 'aiConversations.id': conversationId },
    { projection: { aiConversations: { $elemMatch: { id: conversationId } } } },
  );
  const conv = user?.aiConversations?.[0];
  return conv || null;
}

export async function createConversation(userId, { title, role, firstMessage } = {}) {
  const now = new Date();
  const conv = {
    id: newConversationId(),
    title: title || conversationTitleFrom(firstMessage),
    role: role || null,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };

  // Ensure the array exists, prepend and cap without loading the whole document.
  await col(COLLECTIONS.USER).updateOne(
    { id: userId },
    {
      $push: {
        aiConversations: {
          $each: [conv],
          $position: 0,
          $slice: MAX_CONVERSATIONS_PER_USER,
        },
      },
      $set: { updatedAt: now },
    },
  );
  return conv;
}

/**
 * Append a message to a conversation owned by userId.
 * Returns the updated conversation or null if the conversation is not owned/does not exist.
 */
export async function appendMessage(userId, conversationId, message) {
  const now = new Date();
  const msg = {
    id: message.id || newMessageId(),
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: String(message.content || '').slice(0, 20000),
    createdAt: now,
    model: message.model || null,
    fallbackUsed: Boolean(message.fallbackUsed),
    toolsUsed: Array.isArray(message.toolsUsed) ? message.toolsUsed.slice(0, 10) : [],
  };

  const result = await col(COLLECTIONS.USER).updateOne(
    { id: userId, 'aiConversations.id': conversationId },
    {
      $push: {
        'aiConversations.$.messages': {
          $each: [msg],
          $slice: -MAX_MESSAGES_PER_CONVERSATION,
        },
      },
      $set: {
        'aiConversations.$.updatedAt': now,
        updatedAt: now,
      },
    },
  );
  if (result.matchedCount === 0) return null;

  // `$set` with undefined is ignored by the driver; fetch the title lazily only if needed.
  return { message: messageView(msg), updatedAt: now };
}

/** Update the conversation role label (verified role at time of message). */
export async function touchConversationRole(userId, conversationId, role) {
  await col(COLLECTIONS.USER).updateOne(
    { id: userId, 'aiConversations.id': conversationId },
    { $set: { 'aiConversations.$.role': role, updatedAt: new Date() } },
  );
}

export async function deleteConversation(userId, conversationId) {
  const result = await col(COLLECTIONS.USER).updateOne(
    { id: userId, 'aiConversations.id': conversationId },
    { $pull: { aiConversations: { id: conversationId } }, $set: { updatedAt: new Date() } },
  );
  return result.modifiedCount > 0;
}
