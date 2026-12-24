/**
 * One-off maintenance script: recompute cached product `rating`, `reviewCount`,
 * and `totalSales` from the real `review` and paid `order` collections.
 *
 * Usage: npm run stats:sync
 */
import { env } from '../config/env.js';
import { closeDb, connectDb } from '../config/db.js';
import { syncProductStats } from '../services/product-stats.service.js';

async function run() {
  await connectDb();
  const { ratings, sales } = await syncProductStats();
  console.log(
    `Synced ${ratings.products} products (${ratings.ratedProducts} with real reviews) and ${sales.soldProducts} with paid sales in "${env.DB_NAME}".`,
  );
  await closeDb();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('Product stats sync failed:', err);
  await closeDb();
  process.exit(1);
});
