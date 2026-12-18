import { z } from 'zod';

/** Treat empty query strings ("?x=") as undefined so optional params stay optional. */
export const optional = (schema) =>
  z.preprocess((v) => (v === '' || v === 'undefined' || v === 'null' ? undefined : v), schema.optional());

export const pageSchema = z.coerce.number().int().min(1).default(1);
export const limitSchema = (max = 100, def = 12) => z.coerce.number().int().min(1).max(max).default(def);

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const searchSchema = z.string().trim().min(1).max(120);

export const paginationQuery = {
  page: optional(pageSchema),
  limit: optional(limitSchema()),
};

export const idParam = z.object({ id: objectIdSchema });

/** Convert validated pagination (with possible undefineds) into safe numbers. */
export function paging(query, defaultLimit = 12) {
  const page = Math.max(1, Number(query?.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query?.limit) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function escapeRegex(input = '') {
  return String(input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function searchRegex(input) {
  return new RegExp(escapeRegex(String(input || '').trim()), 'i');
}

/** Normalize a value that may arrive as JSON string (multipart) or array. */
export function parseJsonish(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed);
  } catch {
    return fallback;
  }
}

export function toStringArray(value) {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch {
        /* fall through to comma split */
      }
    }
    return trimmed.split(',').map((v) => v.trim()).filter(Boolean);
  }
  return [];
}

export function toNumberOrUndefined(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
