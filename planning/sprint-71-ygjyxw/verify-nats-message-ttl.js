#!/usr/bin/env node
/**
 * Sprint 71 (BL-018, BL-019): check the NATS driver's stream settings against a REAL, THROWAWAY NATS
 * server: the heartbeat per-message TTL (BL-018) and the stream's 7-day max_age (BL-019).
 *
 * It deletes and re-creates the BITBRAT stream, so it refuses to run against anything but a server
 * on localhost/127.0.0.1. Never point it at staging.
 *
 * Steps:
 *  1. Re-create BITBRAT exactly as ensureStream() did before BL-019 (streams.add({ name, subjects })),
 *     which gives the same config staging's stream has (max_age 0, allow_msg_ttl off).
 *  2. Publish one heartbeat-style message with { ttlSeconds: 2 } and one ordinary message, using the
 *     compiled driver (dist/), the same code the Bits run.
 *  3. Compare the stream config before and after, then wait for the TTL to pass.
 *  4. Race: re-create the stream like staging's and start several separate processes at the same
 *     moment, each publishing a heartbeat (like Bits starting together after a deploy). The stream must
 *     end with max_age 7 days (and allow_msg_ttl on, for --expect ttl), with no failed update.
 *  5. Server behavior: setting max_age on a stream deletes the messages already older than it.
 *
 * --expect ttl       (NATS 2.11+): only max_age, allow_msg_ttl (and the server's _nats.req.level)
 *                    changed; the heartbeat carries Nats-TTL and is gone after the TTL; the other
 *                    message stays.
 * --expect fallback  (NATS < 2.11): only max_age changed; the heartbeat is published without Nats-TTL
 *                    and is still there after the wait (the driver warns, it never fails the publish).
 *
 * Usage: npm run build && node planning/sprint-71-ygjyxw/verify-nats-message-ttl.js \
 *          --url nats://localhost:14222 --expect ttl
 */
'use strict';
const path = require('path');
const { spawn } = require('child_process');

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
delete process.env.NATS_STREAM_MAX_AGE_SECONDS;
const repoRoot = path.resolve(__dirname, '../..');
const { connect } = require(path.join(repoRoot, 'node_modules/nats'));
const driverPath = path.join(repoRoot, 'dist/src/services/message-bus/nats-driver');
const SEVEN_DAYS_NS = 604_800 * 1e9;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Child mode (step 4): one "Bit" that waits for the shared start time, then publishes a heartbeat.
if (args.includes('--child')) {
  const { NatsPublisher } = require(driverPath);
  const at = Number(arg('--at', '0'));
  setTimeout(async () => {
    try {
      await new NatsPublisher('internal.bit.heartbeat.v1').publishJson({ kind: 'heartbeat' }, {}, { ttlSeconds: 300 });
      process.exit(0);
    } catch (e) {
      console.error(e);
      process.exit(1);
    }
  }, Math.max(0, at - Date.now()));
  return;
}

const { NatsPublisher } = require(driverPath);
let failed = 0;
const check = (ok, label, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed++;
};
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])]
  .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

/** Runs `n` child processes that publish a heartbeat at the same moment; returns their log keys. */
function raceChildren(n) {
  const at = Date.now() + 1500;
  return Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--child', '--url', url, '--at', String(at)], {
      env: { ...process.env, LOG_LEVEL: 'debug' },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => {
      const keys = out.split('\n').map((l) => { try { return JSON.parse(l).msg; } catch { return undefined; } }).filter(Boolean);
      resolve({ code, keys });
    });
  })));
}

(async () => {
  const nc = await connect({ servers: url });
  console.log(`server ${nc.info.version} at ${url}, expecting "${expect}"`);
  const jsm = await nc.jetstreamManager();
  const recreateLikeStaging = async () => {
    try { await jsm.streams.delete('BITBRAT'); } catch { /* not there */ }
    return (await jsm.streams.add({ name: 'BITBRAT', subjects: ['verify.>'] })).config;
  };

  const before = await recreateLikeStaging();
  check(before.max_age === 0 && before.retention === 'limits' && !before.allow_msg_ttl,
    'stream created like staging (limits, max_age 0, allow_msg_ttl off)',
    { retention: before.retention, max_age: before.max_age, allow_msg_ttl: before.allow_msg_ttl });

  const hb = new NatsPublisher('internal.bit.heartbeat.v1');
  const other = new NatsPublisher('internal.ingress.v1');
  const hbSeq = Number(await hb.publishJson({ kind: 'heartbeat' }, { type: 'internal.bit.heartbeat.v1' }, { ttlSeconds: 2 }));
  const otherSeq = Number(await other.publishJson({ kind: 'other' }, { type: 'internal.ingress.v1' }));
  check(hbSeq > 0 && otherSeq > 0, 'both publishes succeeded', { hbSeq, otherSeq });

  const after = (await jsm.streams.info('BITBRAT')).config;
  const changed = diff(before, after);
  const metaChanged = diff(before.metadata || {}, after.metadata || {});
  check(after.max_age === SEVEN_DAYS_NS, 'max_age set to 7 days on the existing stream (BL-019)', { max_age: after.max_age });
  if (expect === 'ttl') {
    check(after.allow_msg_ttl === true, 'allow_msg_ttl enabled on the existing stream');
    check(changed.every((k) => ['max_age', 'allow_msg_ttl', 'metadata'].includes(k))
      && metaChanged.every((k) => k === '_nats.req.level'),
    'no other stream setting changed', { changed, metaChanged });
  } else {
    check(changed.filter((k) => k !== 'metadata').every((k) => k === 'max_age'), 'no other stream setting changed', { changed });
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

  // Step 4: Bits starting together after a deploy.
  const ROUNDS = 5;
  const CHILDREN = 8;
  const raceResults = [];
  for (let round = 1; round <= ROUNDS; round++) {
    await recreateLikeStaging();
    const children = await raceChildren(CHILDREN);
    const cfg = (await jsm.streams.info('BITBRAT')).config;
    const count = (key) => children.reduce((n, c) => n + c.keys.filter((k) => k === key).length, 0);
    raceResults.push({
      round,
      exits: children.map((c) => c.code).join(''),
      max_age_ok: cfg.max_age === SEVEN_DAYS_NS,
      allow_msg_ttl: cfg.allow_msg_ttl === true,
      max_age_updated: count('nats.stream.max_age_updated'),
      max_age_retry: count('nats.stream.max_age_retry'),
      ensure_failed: count('nats.stream.ensure_failed'),
      msg_ttl_enabled: count('nats.stream.msg_ttl_enabled'),
      msg_ttl_unavailable: count('nats.stream.msg_ttl_unavailable'),
    });
  }
  console.log('race rounds:', JSON.stringify(raceResults));
  check(raceResults.every((r) => /^0+$/.test(r.exits)), `${ROUNDS} rounds x ${CHILDREN} concurrent processes: every publish succeeded`);
  check(raceResults.every((r) => r.max_age_ok && r.ensure_failed === 0),
    'concurrent starts: max_age ends at 7 days every round, no failed stream update');
  if (expect === 'ttl') {
    check(raceResults.every((r) => r.allow_msg_ttl && r.msg_ttl_unavailable === 0),
      'concurrent starts: allow_msg_ttl ends on every round, no TTL fallback');
  }

  // Step 5: server behavior when max_age is applied to a stream that already holds older messages.
  try { await jsm.streams.delete('BITBRAT'); } catch { /* not there */ }
  await jsm.streams.add({ name: 'BITBRAT', subjects: ['verify.>'], duplicate_window: 1e9 }); // a 2 s max_age needs a shorter window
  const js = nc.jetstream();
  const oldSeq = (await js.publish('verify.internal.ingress.v1', new Uint8Array())).seq;
  await sleep(2500);
  const newSeq = (await js.publish('verify.internal.ingress.v1', new Uint8Array())).seq;
  await jsm.streams.update('BITBRAT', { max_age: 2e9 });
  await sleep(500);
  const oldLeft = await exists(oldSeq);
  const newLeft = await exists(newSeq);
  check(!oldLeft && newLeft, 'applying max_age deletes messages already older than it, keeps newer ones', { oldLeft, newLeft });

  await jsm.streams.delete('BITBRAT');
  await nc.close();
  console.log(`\n${failed === 0 ? 'ALL CHECKS PASSED' : `${failed} CHECK(S) FAILED`}`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
