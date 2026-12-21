/**
 * Create/repair the private Supabase storage bucket used for digital product files.
 * Ensures the bucket is NOT public and enforces the 50 MB file size limit.
 *
 * Usage: npm run storage:setup
 * Requires SUPABASE_URL, SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) and
 * SUPABASE_STORAGE_BUCKET in the environment.
 */
import { env } from '../config/env.js';
import { ensureSupabaseBucket, isSupabaseConfigured } from '../utils/supabaseStorage.js';
import { logger } from '../utils/logger.js';

async function main() {
  if (!isSupabaseConfigured()) {
    logger.error('Supabase storage is not configured. Set SUPABASE_URL, SUPABASE_SECRET_KEY and SUPABASE_STORAGE_BUCKET.');
    process.exitCode = 1;
    return;
  }
  const result = await ensureSupabaseBucket();
  logger.info(
    {
      bucket: result.bucket,
      created: result.created,
      updated: result.updated,
      public: false,
      fileSizeLimitMb: env.SUPABASE.maxFileMb,
    },
    'Supabase private bucket is ready',
  );
}

main().catch((err) => {
  logger.error({ err: err?.message }, 'Failed to configure Supabase storage bucket');
  process.exitCode = 1;
});
