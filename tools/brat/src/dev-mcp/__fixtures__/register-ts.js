'use strict';
// Test fixture preload: runs TypeScript sources directly. experimentalResolver
// lets ts-node resolve the `./x.js` import specifiers used in tools/brat to
// their `./x.ts` sources, as Jest's moduleNameMapper does for in-process tests.
require('ts-node').register({ transpileOnly: true, experimentalResolver: true });
