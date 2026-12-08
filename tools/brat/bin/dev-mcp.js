#!/usr/bin/env node
'use strict';

/**
 * Launcher for the BitBrat dev MCP server (`brat dev-mcp start`).
 *
 * MCP clients start this file with node and talk to it over stdio:
 *
 *   node tools/brat/bin/dev-mcp.js --context staging
 *
 * Every argument is passed on to `brat dev-mcp start`.
 *
 * Why not `npm run brat -- dev-mcp start`:
 *   - npm prints a banner on stdout, which belongs to the MCP protocol.
 *   - A new git worktree has no dist/ until it is built, so the npm script exits
 *     at once and the client reports "Connection closed".
 *
 * What it does:
 *   1. Uses this checkout's build (dist/tools/brat/src/oclif-entry.js) when it exists.
 *   2. Otherwise uses the build of the main checkout that this worktree belongs
 *      to, and says so in one line on stderr. The tools then run the main
 *      checkout's code, not this worktree's.
 *   3. Otherwise exits with status 1 and one line on stderr that says what to run.
 *
 * Only JSON-RPC lines from the server reach stdout. Any other line the server
 * writes to its stdout is moved to stderr, so an older build cannot break the
 * protocol stream.
 *
 * This file is plain JavaScript with no dependencies outside Node.js, so it
 * runs before `npm install` and `npm run build`. It never prints environment
 * values.
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const TAG = '[bitbrat-dev-mcp]';
const ENTRY = path.join('dist', 'tools', 'brat', 'src', 'oclif-entry.js');
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function note(message) {
  process.stderr.write(`${TAG} ${message}\n`);
}

function realPath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/**
 * The main checkout of the repository `dir` is a worktree of, or null when
 * `dir` is the main checkout itself, is not in a git repository, or git is
 * not available.
 */
function findMainCheckout(dir) {
  try {
    const env = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    delete env.GIT_COMMON_DIR;
    const out = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return null;
    const commonDir = path.resolve(dir, out);
    if (path.basename(commonDir) !== '.git') return null;
    const main = path.dirname(commonDir);
    return realPath(main) === realPath(dir) ? null : main;
  } catch {
    return null;
  }
}

/**
 * Decide which build to run for the checkout at `repoRoot`.
 * @returns {{ entry: string, root: string, fallback: boolean } | { error: string }}
 */
function resolveBuild(repoRoot) {
  const localEntry = path.join(repoRoot, ENTRY);
  if (fs.existsSync(localEntry)) {
    return { entry: localEntry, root: repoRoot, fallback: false };
  }

  const main = findMainCheckout(repoRoot);
  if (main) {
    const mainEntry = path.join(main, ENTRY);
    if (fs.existsSync(mainEntry)) {
      return { entry: mainEntry, root: main, fallback: true };
    }
  }

  const looked = main ? `${repoRoot} or ${main}` : repoRoot;
  return {
    error: `No brat build found (${ENTRY} is missing in ${looked}). Run "npm install && npm run build" in ${repoRoot}, then reconnect.`,
  };
}

/** True when a stdout line from the server is an MCP (JSON-RPC 2.0) message. */
function isProtocolLine(line) {
  if (!line.includes('"jsonrpc"')) return false;
  try {
    const parsed = JSON.parse(line);
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    return messages.length > 0 && messages.every((m) => m !== null && typeof m === 'object' && m.jsonrpc === '2.0');
  } catch {
    return false;
  }
}

function main() {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const build = resolveBuild(repoRoot);
  if (build.error) {
    note(build.error);
    // exitCode, not exit(): the line above must reach a piped stderr first.
    process.exitCode = 1;
    return;
  }
  if (build.fallback) {
    note(
      `No build in ${repoRoot}; using the build in ${build.root}. Tools run that checkout's code. Run "npm run build" in ${repoRoot} to use this one.`
    );
  }

  const child = spawn(process.execPath, [build.entry, 'dev-mcp', 'start', ...process.argv.slice(2)], {
    stdio: ['inherit', 'pipe', 'inherit'],
  });

  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    (isProtocolLine(line) ? process.stdout : process.stderr).write(`${line}\n`);
  });

  for (const signal of FORWARDED_SIGNALS) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }

  child.on('error', (err) => {
    note(`Could not start node for ${build.entry}: ${err.message}`);
    process.exitCode = 1;
  });

  // 'close' fires after the server's stdout has been read to the end. Setting
  // exitCode lets the last lines reach the client before this process ends.
  child.on('close', (code) => {
    process.exitCode = code === null ? 1 : code;
  });
}

if (require.main === module) {
  main();
}

module.exports = { resolveBuild, findMainCheckout, isProtocolLine, ENTRY };
