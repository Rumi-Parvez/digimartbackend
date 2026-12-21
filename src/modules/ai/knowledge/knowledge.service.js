import crypto from 'node:crypto';
import { col } from '../../../config/db.js';
import { COLLECTIONS } from '../../../config/constants.js';
import { env } from '../../../config/env.js';
import { logger } from '../../../utils/logger.js';
import { KNOWLEDGE_DOCS } from './knowledge.docs.js';

/**
 * Knowledge base + retrieval.
 *
 * Storage: knowledge chunks are stored in the existing `notification` collection
 * (type: 'ai_knowledge', audience: 'admin') — no extra collection is introduced.
 * Retrieval: TF-IDF lexical cosine similarity over chunks. This works on ANY MongoDB
 * deployment (local, Atlas free tier without Vector Search, etc.). Atlas Vector Search
 * is NOT required and is not assumed to exist; `AI_VECTOR_SEARCH_ENABLED` is accepted
 * for future use but the lexical engine remains the documented fallback.
 */

export const KNOWLEDGE_TYPE = 'ai_knowledge';

const STOPWORDS = new Set(
  'a an the and or but if then else of to in on at by for with from as is are was were be been being it its this that these those you your yours i me my we our ours they them their he she his her do does did done can could should would will shall may might must have has had not no yes so such than too very just about into over after before between under again further once here there when where why how what which who whom'.split(
    ' ',
  ),
);

export function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(text) {
  const tokens = normalizeText(text)
    // Unicode-aware: letters/digits from any script (supports Bangla etc.)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2 && t.length <= 40 && !STOPWORDS.has(t));
  return tokens;
}

function stem(token) {
  if (token.length <= 3) return token;
  return token.replace(/(ings?|edly|ed|es|s)$/i, (m) => (m.toLowerCase() === 'ss' ? m : ''));
}

function tokenizeForIndex(text) {
  return tokenize(text).map(stem);
}

/** Split a document into overlapping chunks (prefers paragraph boundaries). */
export function chunkText(text, { maxChars = 900, overlap = 120 } = {}) {
  const clean = String(text || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';

  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      flush();
      // Hard-split long paragraphs with overlap.
      for (let start = 0; start < paragraph.length; start += maxChars - overlap) {
        const piece = paragraph.slice(start, start + maxChars).trim();
        if (piece) chunks.push(piece);
        if (start + maxChars >= paragraph.length) break;
      }
      continue;
    }
    if ((current + '\n\n' + paragraph).length > maxChars) {
      flush();
      if (chunks.length) {
        const prev = chunks[chunks.length - 1];
        const tail = prev.slice(-overlap).trim();
        current = tail ? `${tail}\n\n${paragraph}` : paragraph;
      } else {
        current = paragraph;
      }
      if (current.length > maxChars) current = current.slice(0, maxChars);
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  flush();
  return chunks;
}

function hashContent(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

// ---------------------------------------------------------------------------
// Index building & retrieval
// ---------------------------------------------------------------------------

let cachedIndex = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60_000;

export function invalidateKnowledgeCache() {
  cachedIndex = null;
  cachedAt = 0;
}

async function loadSyncedChunks() {
  try {
    const docs = await col(COLLECTIONS.NOTIFICATION)
      .find({ type: KNOWLEDGE_TYPE }, { projection: { meta: 1, title: 1, createdAt: 1 } })
      .limit(500)
      .toArray();
    return docs
      .filter((d) => d.meta && typeof d.meta.content === 'string')
      .map((d) => ({
        id: `${d.meta.docId || 'doc'}#${d.meta.chunkIndex ?? 0}`,
        docId: d.meta.docId || null,
        title: d.title || d.meta.title || 'DigiMart Documentation',
        category: d.meta.category || 'platform',
        link: d.meta.link || d.meta.docLink || null,
        content: d.meta.content,
        source: d.meta.source || 'synced',
        version: d.meta.version || 1,
      }));
  } catch (err) {
    logger.warn({ err: err.message }, 'Knowledge sync store unavailable; using built-in docs only');
    return [];
  }
}

function builtinChunks() {
  const chunks = [];
  for (const doc of KNOWLEDGE_DOCS) {
    if (doc.category === 'admin' && env.AI && env.AI.ragEnabled === false) continue;
    const pieces = chunkText(doc.content);
    pieces.forEach((content, index) => {
      chunks.push({
        id: `${doc.id}#${index}`,
        docId: doc.id,
        title: pieces.length > 1 ? `${doc.title} (${index + 1}/${pieces.length})` : doc.title,
        category: doc.category,
        link: doc.link || null,
        content,
        source: 'builtin',
        version: doc.version || 1,
      });
    });
  }
  return chunks;
}

/** Build the in-memory TF-IDF index (chunks + document frequencies). */
export async function buildKnowledgeIndex({ force = false } = {}) {
  if (!force && cachedIndex && Date.now() - cachedAt < CACHE_TTL_MS) return cachedIndex;

  const builtin = builtinChunks();
  const synced = env.AI?.knowledgeEnabled !== false ? await loadSyncedChunks() : [];
  // Synced chunks (versioned copies of the same docs) should not duplicate built-in ones:
  // keep the newest version per docId, preferring synced custom docs.
  const byDoc = new Map();
  for (const chunk of builtin) {
    const key = `${chunk.docId}::${chunk.id.split('#')[1]}`;
    byDoc.set(key, chunk);
  }
  for (const chunk of synced) {
    if (chunk.source === 'custom') {
      byDoc.set(`custom::${chunk.id}`, chunk);
      continue;
    }
    const key = `${chunk.docId}::${chunk.id.split('#')[1]}`;
    const existing = byDoc.get(key);
    if (!existing || (chunk.version || 0) >= (existing.version || 0)) byDoc.set(key, chunk);
  }

  const chunks = [...byDoc.values()].map((chunk) => {
    const tokens = tokenizeForIndex(`${chunk.title} ${chunk.title} ${chunk.content}`);
    const tf = new Map();
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1);
    return { ...chunk, tf, length: tokens.length };
  });

  const df = new Map();
  for (const chunk of chunks) {
    for (const term of chunk.tf.keys()) df.set(term, (df.get(term) || 0) + 1);
  }
  const totalDocs = Math.max(1, chunks.length);
  const idf = (term) => Math.log(1 + totalDocs / (1 + (df.get(term) || 0)));

  for (const chunk of chunks) {
    let norm = 0;
    chunk.vector = new Map();
    for (const [term, count] of chunk.tf) {
      const weight = (1 + Math.log(count)) * idf(term);
      chunk.vector.set(term, weight);
      norm += weight * weight;
    }
    chunk.norm = Math.sqrt(norm) || 1;
  }

  cachedIndex = { chunks, df, totalDocs, idf };
  cachedAt = Date.now();
  return cachedIndex;
}

/** Semantic-ish retrieval via TF-IDF cosine similarity. */
export async function searchKnowledge(query, { limit = 4, minScore = 0.02, categories = null } = {}) {
  const index = await buildKnowledgeIndex();
  const queryTokens = tokenizeForIndex(query);
  if (queryTokens.length === 0 || index.chunks.length === 0) return [];

  const queryTf = new Map();
  for (const t of queryTokens) queryTf.set(t, (queryTf.get(t) || 0) + 1);
  let queryNorm = 0;
  const queryVector = new Map();
  for (const [term, count] of queryTf) {
    // Unknown terms still contribute a tiny idf so rare/unseen words don't dominate.
    const weight = (1 + Math.log(count)) * index.idf(term);
    queryVector.set(term, weight);
    queryNorm += weight * weight;
  }
  queryNorm = Math.sqrt(queryNorm) || 1;

  const scored = [];
  for (const chunk of index.chunks) {
    if (Array.isArray(categories) && categories.length && !categories.includes(chunk.category)) continue;
    let dot = 0;
    for (const [term, qWeight] of queryVector) {
      const cWeight = chunk.vector.get(term);
      if (cWeight) dot += qWeight * cWeight;
    }
    const score = dot / (queryNorm * chunk.norm);
    if (score >= minScore) {
      scored.push({
        id: chunk.id,
        docId: chunk.docId,
        title: chunk.title,
        category: chunk.category,
        link: chunk.link,
        content: chunk.content,
        source: chunk.source,
        version: chunk.version,
        score: Math.round(score * 10000) / 10000,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, Math.min(limit, 8)));
}

/** Compact knowledge objects injected into the system prompt. */
export async function retrieveContext(query, { limit = 4 } = {}) {
  if (env.AI && env.AI.ragEnabled === false) return [];
  try {
    const hits = await searchKnowledge(query, { limit });
    return hits.map((h) => ({
      source: h.source === 'custom' ? h.title : `DigiMart documentation: ${h.title}`,
      link: h.link,
      category: h.category,
      excerpt: h.content.slice(0, 900),
      relevance: h.score,
    }));
  } catch (err) {
    logger.warn({ err: err.message }, 'Knowledge retrieval failed');
    return [];
  }
}

/** Documentation lookup tool (topic based). */
export async function getPlatformDocumentation(topic = '') {
  const hits = await searchKnowledge(topic || 'DigiMart documentation', { limit: 5 });
  const docs = hits.length ? hits : (await buildKnowledgeIndex()).chunks.slice(0, 5);
  return {
    topic: topic || 'overview',
    documents: docs.map((d) => ({
      title: d.title,
      category: d.category,
      link: d.link,
      excerpt: (d.content || '').slice(0, 700),
    })),
  };
}

/**
 * Re-chunk and synchronize the built-in documentation into MongoDB.
 * Idempotent: unchanged chunks are left untouched, stale ones are removed.
 */
export async function syncKnowledge() {
  const store = col(COLLECTIONS.NOTIFICATION);
  const now = new Date();
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let removed = 0;
  let totalChunks = 0;

  for (const doc of KNOWLEDGE_DOCS) {
    const pieces = chunkText(doc.content);
    totalChunks += pieces.length;
    const keepHashes = new Set();

    for (let i = 0; i < pieces.length; i += 1) {
      const content = pieces[i];
      const hash = hashContent(content);
      keepHashes.add(hash);
      const filter = {
        type: KNOWLEDGE_TYPE,
        'meta.docId': doc.id,
        'meta.chunkIndex': i,
      };
      const existing = await store.findOne(filter, { projection: { _id: 1, meta: 1 } });
      if (!existing) {
        await store.insertOne({
          userId: null,
          audience: 'admin',
          type: KNOWLEDGE_TYPE,
          title: doc.title,
          message: content.slice(0, 240),
          link: doc.link || null,
          meta: {
            docId: doc.id,
            chunkIndex: i,
            content,
            category: doc.category,
            link: doc.link || null,
            version: doc.version || 1,
            source: 'builtin',
            hash,
            updatedAt: now,
          },
          read: true,
          createdAt: now,
        });
        created += 1;
      } else if (existing.meta?.hash !== hash || existing.meta?.version !== (doc.version || 1)) {
        await store.updateOne(
          { _id: existing._id },
          {
            $set: {
              title: doc.title,
              message: content.slice(0, 240),
              link: doc.link || null,
              meta: {
                docId: doc.id,
                chunkIndex: i,
                content,
                category: doc.category,
                link: doc.link || null,
                version: doc.version || 1,
                source: 'builtin',
                hash,
                updatedAt: now,
              },
            },
          },
        );
        updated += 1;
      } else {
        unchanged += 1;
      }
    }

    // Remove trailing chunks that no longer exist.
    const stale = await store
      .find({ type: KNOWLEDGE_TYPE, 'meta.docId': doc.id, 'meta.chunkIndex': { $gte: pieces.length } }, { projection: { _id: 1 } })
      .toArray();
    if (stale.length) {
      const result = await store.deleteMany({ _id: { $in: stale.map((s) => s._id) } });
      removed += result.deletedCount || 0;
    }
  }

  invalidateKnowledgeCache();

  return {
    documents: KNOWLEDGE_DOCS.length,
    chunks: totalChunks,
    created,
    updated,
    unchanged,
    removed,
    engine: 'tfidf-lexical',
    retrievedAt: now.toISOString(),
  };
}

/** Summary of the knowledge base for admin health. */
export async function knowledgeStats() {
  const index = await buildKnowledgeIndex();
  const byCategory = {};
  for (const chunk of index.chunks) {
    byCategory[chunk.category] = (byCategory[chunk.category] || 0) + 1;
  }
  return {
    documents: new Set(index.chunks.map((c) => c.docId)).size,
    chunks: index.chunks.length,
    byCategory,
    engine: 'tfidf-lexical',
    vectorSearch: {
      enabled: Boolean(env.AI?.vectorSearchEnabled),
      available: false,
      note: 'Atlas Vector Search is not assumed; lexical TF-IDF retrieval is the supported default.',
    },
  };
}
