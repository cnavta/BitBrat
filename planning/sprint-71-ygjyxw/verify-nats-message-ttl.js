#!/usr/bin/env node
/**
 * Sprint 71 (BL-018): check the NATS driver's per-message TTL against a REAL, THROWAWAY NATS server.
 *
 * It deletes and re-creates the BITBRAT stream, so it refuses to run against anything but a server
 * on localhost/127.0.0.1. Never point it at staging.
 *
 * Steps:
 *  1. Re-create BITBRAT exactly as ensureStream() does (streams.add({ name, subjects })), which gives
 *     the same config staging's stream has.
 *  2. Publish one heartbeat-style message with { ttlSeconds: 2 } and one ordinary message, using the
 *     compiled driver (dist/), the same code the Bits run.
 *  3. Compare the stream config before and after, then wait for the TTL to pass.
 *
 * --expect ttl       (NATS 2.11+): only allow_msg_ttl (and the server's _nats.req.level) changed; the
 *                    heartbeat carries Nats-TTL and is gone after the TTL; the other message stays.
 * --expect fallback  (NATS < 2.11): config unchanged; the heartbeat is published without Nats-TTL and
 *                    is still there after the wait (the driver warns, it never fails the publish).
 *
 * Usage: npm run build && node planning/sprint-71-ygjyxw/verify-nats-message-ttl.js \
 *          --url nats://localhost:14222 --expect ttl
 */
'use strict';
const path = require('path');

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const url = arg('--url', 'nats://localhost:4222');
const expect = arg('--expect', 'ttl');
if (!['ttl', 'fallback'].includes(expect)) { console.error('--expect must be ttl or fallback'); process.exit(2); }
const host = new URL(url.replace(/^nats:/, 'http:')).hostname;
if (!['localhost', '127.0.0.1'].includes(host)) {
  console.error(`Refusing to run against ${host}: this script deletes the BITBRAT stream (throwaway servers only).`);
  process.exit(2);
}

process.env.NATS_URL = url;
process.env.BUS_PREFIX = 'verify.';
process.env.MESSAGE_BUS_DRIVER = 'nats';
const repoRoot = path.resolve(__dirname, '../..');
const { connect } = require(path.join(repoRoot, 'node_modules/nats'));
const { NatsPublisher } = require(path.join(repoRoot, 'dist/src/services/message-bus/nats-driver'));

let failed = 0;
const check = (ok, label, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const nc = await connect({ servers: url });
  console.log(`server ${nc.info.version} at ${url}, expecting "${expect}"`);
  const jsm = await nc.jetstreamManager();
  try { await jsm.streams.delete('BITBRAT'); } catch { /* not there */ }
  const before = (await jsm.streams.add({ name: 'BITBRAT', subjects: ['verify.>'] })).config;
  check(before.max_age === 0 && before.retention === 'limits' && !before.allow_msg_ttl,
    'stream created like staging (limits, max_age 0, allow_msg_ttl off)',
    { retention: before.retention, max_age: before.max_age, allow_msg_ttl: before.allow_msg_ttl });

  const hb = new NatsPublisher('internal.bit.heartbeat.v1');
  const other = new NatsPublisher('internal.ingress.v1');
  const hbSeq = Number(await hb.publishJson({ kind: 'heartbeat' }, { type: 'internal.bit.heartbeat.v1' }, { ttlSeconds: 2 }));
  const otherSeq = Number(await other.publishJson({ kind: 'other' }, { type: 'internal.ingress.v1' }));
  check(hbSeq > 0 && otherSeq > 0, 'both publishes succeeded', { hbSeq, otherSeq });

  const after = (await jsm.streams.info('BITBRAT')).config;
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  const metaChanged = Object.keys({ ...before.metadata, ...after.metadata })
    .filter((k) => before.metadata?.[k] !== after.metadata?.[k]);
  if (expect === 'ttl') {
    check(after.allow_msg_ttl === true, 'allow_msg_ttl enabled on the existing stream');
    check(changed.every((k) => k === 'allow_msg_ttl' || k === 'metadata')
      && metaChanged.every((k) => k === '_nats.req.level'),
    'no other stream setting changed', { changed, metaChanged });
  } else {
    check(changed.filter((k) => k !== 'metadata').length === 0, 'stream config unchanged', { changed });
  }

  const hbMsg = await jsm.streams.getMessage('BITBRAT', { seq: hbSeq });
  const ttlHeader = hbMsg.header?.get('Nats-TTL') || undefined;
  check(expect === 'ttl' ? ttlHeader === '2s' : ttlHeader === undefined,
    expect === 'ttl' ? 'heartbeat stored with Nats-TTL 2s' : 'heartbeat stored without Nats-TTL', { ttlHeader });

  await sleep(3500);
  const exists = async (seq) => { try { await jsm.streams.getMessage('BITBRAT', { seq }); return true; } catch { return false; } };
  const hbLeft = await exists(hbSeq);
  check(expect === 'ttl' ? !hbLeft : hbLeft,
    expect === 'ttl' ? 'heartbeat expired after its TTL' : 'heartbeat still stored (no TTL support)', { hbLeft });
  check(await exists(otherSeq), 'message without a TTL is retained');

  if (expect === 'ttl') {
    let disableError;
    try { await jsm.streams.update('BITBRAT', { allow_msg_ttl: false }); } catch (e) { disableError = e.message; }
    check(!!disableError, 'server refuses to disable allow_msg_ttl again (irreversible)', { disableError });
  }

  await jsm.streams.delete('BITBRAT');
  await nc.close();
  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
