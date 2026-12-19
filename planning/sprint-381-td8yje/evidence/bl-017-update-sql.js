// Sprint 381 BL-017: SQL that replaces the stored image.generate_with_notes:1 definition with the
// examples/compositions YAML (corrected notes pointer). Run after `npm run build`; prints SQL to stdout.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const { CompositionParser } = require(path.join(root, 'dist/src/common/composition/parser'));
const { CompositionCompiler } = require(path.join(root, 'dist/src/common/composition/compiler'));

const quiet = { trace() {}, debug() {}, info() {}, warn() {}, error() {} };
const yaml = fs.readFileSync(path.join(root, 'examples/compositions/image-generate-with-notes.yaml'), 'utf8');
const def = new CompositionParser().parse(yaml);
const compiled = new CompositionCompiler({ getTool: (id) => ({ id }) }, quiet).compile(def);

const json = JSON.stringify(def);
const tag = '$gwn$';
if (json.includes(tag)) throw new Error('dollar-quote tag collides with the definition');

const lines = [
  'BEGIN;',
  "CREATE TABLE IF NOT EXISTS compositions_backup_s381_gwn_v1 AS SELECT * FROM compositions WHERE id = 'image.generate_with_notes:1';",
  `UPDATE compositions SET content_hash = '${compiled.contentHash}', definition = ${tag}${json}${tag}::jsonb, updated_at = NOW()`,
  "  WHERE id = 'image.generate_with_notes:1';",
  "SELECT id, version, content_hash, definition->'spec'->'steps'->1->'if'->'condition'->'exists'->'$ref'->>'pointer' AS notes_pointer",
  "  FROM compositions WHERE name = 'image.generate_with_notes';",
  'SELECT count(*) AS backup_rows FROM compositions_backup_s381_gwn_v1;',
  '',
];
process.stdout.write(lines.join('\n'));
