/**
 * Sprint 70 (BL-013): every message-bus subscription must ack.
 *
 * Bit.onMessage defaults to `ack: 'explicit'`, and the NATS driver only auto-acks in `'auto'` mode, so a
 * handler that never calls ctx.ack() leaves each message unacked. JetStream then redelivers it after
 * NATS_ACK_WAIT_SECONDS (60). The in-process dedupe drops that redelivery, which hides the bug until the
 * consumer restarts inside the window and processes the message again. Found on staging:
 * tool-orchestrator's internal.mcp.registration.v1 subscription (22 `message_consumer.dedupe.drop`).
 *
 * Source guard: each `<x>.onMessage(...)` call in src/apps and src/common must either call an ack
 * (`ctx.ack()` / `ack()`) or opt into `ack: 'auto'`.
 */
import * as fs from 'fs';
import * as path from 'path';

const SRC = path.join(__dirname, '..', '..');
const ROOTS = ['apps', 'common'].map((d) => path.join(SRC, d));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!/node_modules|__tests__|__fixtures__/.test(p)) sourceFiles(p, out);
    } else if (/\.ts$/.test(e.name) && !/\.(test|spec)\.ts$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** Text of every `<ident>.onMessage(...)` call, found by parenthesis matching. */
function onMessageCalls(src: string): Array<{ line: number; text: string }> {
  const calls: Array<{ line: number; text: string }> = [];
  const re = /\b[A-Za-z_$][\w$]*\.onMessage\s*(?:<[^>]*>)?\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) break;
    }
    calls.push({ line: src.slice(0, m.index).split('\n').length, text: src.slice(m.index, i + 1) });
  }
  return calls;
}

describe('onMessage subscriptions ack (source guard, BL-013)', () => {
  it('every onMessage call in src/apps and src/common acks or uses ack: auto', () => {
    const offenders: string[] = [];
    let total = 0;
    for (const file of ROOTS.flatMap((r) => sourceFiles(r))) {
      const src = fs.readFileSync(file, 'utf8');
      for (const call of onMessageCalls(src)) {
        // Skip the definition in base-server.ts and other non-subscription matches (no handler argument).
        if (!/=>|function\s*\(/.test(call.text)) continue;
        total++;
        if (!/\bctx\.ack\(|\back\(\)|ack:\s*'auto'/.test(call.text)) {
          offenders.push(`${path.relative(SRC, file)}:${call.line}`);
        }
      }
    }
    expect(total).toBeGreaterThan(20);
    expect(offenders).toEqual([]);
  });
});
