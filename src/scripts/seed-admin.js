/**
 * Promote an existing (already registered via Better Auth) user to admin.
 * Usage: npm run seed:admin -- user@example.com
 * The user must register first through the frontend so Better Auth creates the
 * password hash / account record correctly. This script only sets `role: 'admin'`.
 */
import { env } from '../config/env.js';
import { closeDb, col, connectDb } from '../config/db.js';
import { COLLECTIONS, ROLES } from '../config/constants.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run seed:admin -- <registered-user-email>');
  process.exit(1);
}

await connectDb();
const users = col(COLLECTIONS.USER);
const user = await users.findOne({ email });
if (!user) {
  console.error(`No user found with email "${email}" in database "${env.DB_NAME}". Register the account first.`);
  await closeDb();
  process.exit(1);
}
if (user.role === ROLES.ADMIN) {
  console.log(`User ${email} is already an admin.`);
  await closeDb();
  process.exit(0);
}
await users.updateOne(
  { _id: user._id },
  { $set: { role: ROLES.ADMIN, blocked: false, updatedAt: new Date() } },
);
console.log(`User ${email} promoted to admin in database "${env.DB_NAME}".`);
await closeDb();
process.exit(0);
