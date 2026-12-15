/**
 * Zod compiles object schemas with `new Function` when the page allows it. The Bit sends `default-src 'self'` (no
 * 'unsafe-eval'), and a browser reports that probe as a policy violation in the console even though Zod catches it.
 * `jitless` skips the probe and the compiled fast path. The flag is read when a schema is created, so this module
 * must be the first import of `main.tsx` (src/test/zod-config.test.ts checks that), before the contracts are loaded.
 */
import { z } from 'zod';

z.config({ jitless: true });
