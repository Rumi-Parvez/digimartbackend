import { z } from 'zod';

/** Only buyer and seller can be self-selected during registration — admin is never an option. */
export const selectRoleSchema = z
  .object({
    role: z.enum(['buyer', 'seller']),
  })
  .strict();
