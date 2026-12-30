#!/usr/bin/env bash
# ESLint must report no errors beyond the four no-case-declarations errors already on main
# (accepted in sprint-384). Files this sprint changed must be clean.
npx eslint . --quiet -f json | node -e '
const accepted = new Set(["src/services/utility/scope-resolver.ts:167", "tools/brat/src/test-migration.ts:177", "tools/brat/src/test-migration.ts:182", "tools/brat/src/test-migration.ts:206"]);
const data = JSON.parse(require("fs").readFileSync(0, "utf8"));
const errors = data.flatMap((f) => f.messages.map((m) => ({ at: `${require("path").relative(process.cwd(), f.filePath)}:${m.line}`, rule: m.ruleId, text: m.message })));
const unexpected = errors.filter((e) => !(accepted.has(e.at) && e.rule === "no-case-declarations"));
unexpected.forEach((e) => console.log(`${e.at} ${e.rule} ${e.text}`));
console.log(`${errors.length - unexpected.length} accepted baseline error(s), ${unexpected.length} unexpected`);
process.exit(unexpected.length ? 1 : 0);'
