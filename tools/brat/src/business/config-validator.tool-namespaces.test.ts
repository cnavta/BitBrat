/**
 * Sprint 381 BL-003: `brat config validate` with the toolNamespaces section, against the real JSON schema
 * (documentation/schemas/architecture.v1.json) and real files. config-validator.test.ts mocks fs, so these
 * cases live here.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { validateConfig } from './config-validator';

const repoRoot = path.resolve(__dirname, '../../../..');

describe('validateConfig: toolNamespaces', () => {
  let dir: string;
  let base: any;

  beforeAll(() => {
    base = yaml.load(fs.readFileSync(path.join(repoRoot, 'architecture.yaml'), 'utf8'));
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-tool-ns-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function validate(toolNamespaces: unknown) {
    const doc = { ...base };
    if (toolNamespaces === undefined) delete doc.toolNamespaces;
    else doc.toolNamespaces = toolNamespaces;
    const file = path.join(dir, 'architecture.yaml');
    fs.writeFileSync(file, yaml.dump(doc));
    return validateConfig({ repoRoot, architecturePath: file });
  }

  it('the repository architecture.yaml is valid', () => {
    expect(validateConfig({ repoRoot }).issues).toEqual([]);
  });

  it('a document without the section is valid', () => {
    expect(validate(undefined)).toMatchObject({ valid: true, issues: [] });
  });

  it('a valid section passes both schemas and the semantic rules', () => {
    const result = validate({
      chat: { kind: 'group', description: 'Audience-facing interaction' },
      'chat/bidding': { kind: 'capability', description: 'Bidding', audience: ['chat'], tools: ['utility:bid.*'] },
      'research/web': {
        kind: 'capability',
        description: 'Web',
        tools: [{ match: 'tavily-web-search:tavily-search', as: 'web.search' }],
      },
      fleet: { kind: 'holding', description: 'Control plane of one Bit' },
    });
    expect(result.issues).toEqual([]);
  });

  it('reports semantic violations with the entry path and code tool-namespaces', () => {
    const result = validate({ 'chat/bidding': { kind: 'capability', description: 'Bidding', tools: ['utilty:bid.*'] } });
    expect(result.valid).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'tool-namespaces', path: 'toolNamespaces.chat/bidding.tools[0]', message: expect.stringContaining("unknown service 'utilty'") }),
    ]);
  });

  it('reports structural violations from both the zod and the JSON schema', () => {
    const result = validate({ 'chat/memory': { kind: 'view', tools: ['state-engine:state.get'] } });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code).sort()).toEqual(expect.arrayContaining(['json-schema', 'zod']));
  });
});
