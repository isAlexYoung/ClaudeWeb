import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import { createAuthService } from '../auth.service.js';
import { createLoginLockout } from '../login-lockout.service.js';

type User = { id: number; username: string };
type SessionRow = {
  id: string; user_id: number; password_generation: string; via: string;
  ip: string | null; user_agent: string | null; created_at: number; last_seen_at: number; last_active_at: number;
  mcp_allowed?: number | null;
  cmcp_pairing?: string | null;
};

function createHarness(options: { password?: string | null; generation?: string } = {}) {
  let now = 1_000_000;
  let generation: string | null = options.password === null ? null : (options.generation ?? 'gen-1');
  const password = options.password ?? 'right-password';
  const sessions = new Map<string, SessionRow>();
  const nicknames = new Map<string, string>();
  const attempts = new Map<string, { failures: number; lockedUntil: number; updatedAt: number }>();
  const owner: User = { id: 1, username: 'claudeweb' };
  let verifyCalls = 0;
  let nextSession = 0;

  const makeService = () => createAuthService<User>({
    owner: {
      ensure: () => owner,
      getById: (userId) => (userId === owner.id ? owner : undefined),
      recordLogin: () => undefined,
    },
    sessions: {
      create: (session) => { sessions.set(session.id, { ...session, last_seen_at: session.created_at, last_active_at: session.created_at }); },
      get: (sessionId) => sessions.get(sessionId),
      list: () => [...sessions.values()],
      touch: (sessionId, at) => { const row = sessions.get(sessionId); if (row) row.last_seen_at = at; },
      markActive: (sessionId, at) => { const row = sessions.get(sessionId); if (row) { row.last_active_at = at; row.last_seen_at = at; } },
      setMcpAllowed: (id, allowed) => { const row = sessions.get(id); if (row) row.mcp_allowed = Number(allowed); },
      setCmcpPairing: (id, pairing) => { const row = sessions.get(id); if (row) row.cmcp_pairing = pairing; },
      getCmcpName: (id) => nicknames.get(id),
      setCmcpName: (id, nickname) => { nicknames.set(id, nickname); },
      delete: (sessionId) => { sessions.delete(sessionId); },
      deleteStale: (current, seenBefore) => {
        for (const [id, row] of sessions) {
          if (row.password_generation !== current || row.last_seen_at < seenBefore) sessions.delete(id);
        }
      },
    },
    password: {
      verify: async (candidate) => {
        verifyCalls += 1;
        return generation === null ? null : { matches: candidate === password, generation };
      },
      currentGeneration: () => generation,
    },
    lockout: createLoginLockout({
      store: {
        get: (ip) => attempts.get(ip),
        set: (ip, record) => { attempts.set(ip, record); },
        delete: (ip) => { attempts.delete(ip); },
      },
      now: () => now,
    }),
    signToken: (claims) => `token:${claims.sid}`,
    createSessionId: () => `session-${(nextSession += 1)}`,
    now: () => now,
  });

  return {
    service: makeService(),
    makeService,
    sessions,
    advance: (milliseconds: number) => { now += milliseconds; },
    setGeneration: (value: string | null) => { generation = value; },
    verifyCalls: () => verifyCalls,
  };
}

const login = (harness: ReturnType<typeof createHarness>, password: string, ip = '203.0.113.5', extra: { mode?: string; replace?: string } = {}) =>
  harness.service.login({ password, ip, userAgent: 'test', ...extra });

const rejectsWith = (code: string, check?: (error: AppError) => void) => (error: unknown) => {
  assert.ok(error instanceof AppError, String(error));
  assert.equal(error.code, code);
  check?.(error);
  return true;
};

test('CMCP browser codes reuse the tool session, are one-use, and die when that session signs out', async () => {
  const harness = createHarness();
  const issued = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  const connected = harness.service.redeemCmcpCode({ code: issued.code, ip: '127.0.0.1', userAgent: 'CMCP tools', mode: 'join' });
  const sessionId = [...harness.sessions.keys()][0];
  const browser = harness.service.createCmcpSessionCode(sessionId);
  const joined = harness.service.redeemCmcpCode({ code: browser.code, ip: '127.0.0.1', userAgent: 'Browser' });
  assert.equal(joined.token, connected.token);
  assert.equal(harness.sessions.size, 1, 'the browser must not consume another device slot');
  assert.throws(() => harness.service.redeemCmcpCode({ code: browser.code, ip: '127.0.0.1', userAgent: 'Replay' }), rejectsWith('AUTH_CMCP_CODE_INVALID'));
  const stale = harness.service.createCmcpSessionCode(sessionId);
  harness.service.logout(sessionId);
  assert.throws(() => harness.service.redeemCmcpCode({ code: stale.code, ip: '127.0.0.1', userAgent: 'Browser' }), rejectsWith('AUTH_CMCP_CODE_INVALID'));
});

test('ordinary web sessions cannot mint a CMCP browser handoff', async () => {
  const harness = createHarness();
  await harness.service.login({ password: 'right-password', ip: '127.0.0.1', userAgent: 'Browser' });
  assert.throws(() => harness.service.createCmcpSessionCode([...harness.sessions.keys()][0]), rejectsWith('AUTH_TOKEN_EXPIRED'));
});

test('the right password signs in as the owner and records a session for this device', async () => {
  const harness = createHarness();

  const result = await login(harness, 'right-password');

  assert.equal(result.token, 'token:session-1');
  assert.deepEqual(result.user, { id: 1, username: 'claudeweb' });
  assert.equal(harness.sessions.get('session-1')?.ip, '203.0.113.5');
  assert.equal(harness.sessions.get('session-1')?.password_generation, 'gen-1');
});

test('a wrong password is refused and says how many tries are left', async () => {
  const harness = createHarness();

  await assert.rejects(login(harness, 'nope'), rejectsWith('AUTH_INVALID_PASSWORD', (error) => {
    assert.equal(error.statusCode, 401);
    assert.deepEqual(error.details, { attemptsBeforeLock: 4 });
  }));
  assert.equal(harness.sessions.size, 0);
});

test('five failures lock that IP for a minute without checking passwords; other IPs are unaffected', async () => {
  const harness = createHarness();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await assert.rejects(login(harness, 'nope'), rejectsWith('AUTH_INVALID_PASSWORD'));
  }
  await assert.rejects(login(harness, 'nope'), rejectsWith('AUTH_LOCKED', (error) => {
    assert.equal(error.statusCode, 429);
    assert.deepEqual(error.details, { retryAfterSeconds: 60 });
  }));

  const checked = harness.verifyCalls();
  harness.advance(30_000);
  await assert.rejects(login(harness, 'right-password'), rejectsWith('AUTH_LOCKED', (error) => {
    assert.deepEqual(error.details, { retryAfterSeconds: 30 });
  }));
  assert.equal(harness.verifyCalls(), checked, 'a locked IP never reaches the password check');

  assert.equal((await login(harness, 'right-password', '198.51.100.7')).success, true);
});

test('a success clears the count, and when no password is set login says so', async () => {
  const harness = createHarness();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await assert.rejects(login(harness, 'nope'), rejectsWith('AUTH_INVALID_PASSWORD'));
  }
  await login(harness, 'right-password');
  await assert.rejects(login(harness, 'nope'), rejectsWith('AUTH_INVALID_PASSWORD', (error) => {
    assert.deepEqual(error.details, { attemptsBeforeLock: 4 });
  }));

  const unset = createHarness({ password: null });
  await assert.rejects(login(unset, 'anything'), rejectsWith('AUTH_PASSWORD_NOT_SET', (error) => {
    assert.equal(error.statusCode, 503);
  }));
  assert.deepEqual(unset.service.getStatus(), { passwordConfigured: false, isAuthenticated: false });
  await assert.rejects(login(harness, ''), rejectsWith('AUTH_PASSWORD_REQUIRED'));
});

test('logout ends only this device; a new password ends every device', async () => {
  const harness = createHarness();
  await login(harness, 'right-password');
  await login(harness, 'right-password', '203.0.113.5', { mode: 'join' });

  assert.deepEqual(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), { id: 1, username: 'claudeweb' });
  harness.service.logout('session-1');
  assert.equal(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), null);
  assert.ok(harness.service.authenticateSession({ userId: 1, sid: 'session-2' }));

  harness.setGeneration('gen-2');
  assert.equal(harness.service.authenticateSession({ userId: 1, sid: 'session-2' }), null);
  assert.equal(harness.sessions.has('session-2'), false, 'the old session is removed, not just refused');
});

test('a session is touched at most once a minute', async () => {
  const harness = createHarness();
  await login(harness, 'right-password');
  const seen = () => harness.sessions.get('session-1')?.last_seen_at;
  const first = seen();

  harness.advance(30_000);
  harness.service.authenticateSession({ userId: 1, sid: 'session-1' });
  assert.equal(seen(), first);

  harness.advance(31_000);
  harness.service.authenticateSession({ userId: 1, sid: 'session-1' });
  assert.equal(seen(), (first ?? 0) + 61_000);
});

test('a second device must choose when CMCP is connected; join keeps it and takeover signs it out', async () => {
  const harness = createHarness();
  const first = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  redeem(harness, first.code);
  harness.service.trackSessionConnection('session-1');

  await assert.rejects(login(harness, 'right-password'), rejectsWith('AUTH_CHOICE_REQUIRED', (error) => {
    const details = error.details as { max: number; logins: Array<{ main: boolean; via: string }> };
    assert.equal(details.max, 5);
    assert.equal(details.logins.length, 1);
    assert.equal(details.logins[0].main, true);
  }));
  assert.equal(harness.sessions.size, 1, 'nothing is created before the choice');

  await login(harness, 'right-password', '203.0.113.5', { mode: 'join' });
  assert.equal(harness.sessions.size, 2);

  await login(harness, 'right-password', '203.0.113.5', { mode: 'takeover' });
  assert.deepEqual([...harness.sessions.keys()], ['session-3']);
});

test('five web-only devices can join without a prompt; a sixth needs a slot', async () => {
  const harness = createHarness();
  for (let index = 0; index < 5; index += 1) await login(harness, 'right-password');
  let ref = '';
  await assert.rejects(login(harness, 'right-password'), rejectsWith('AUTH_DEVICE_LIMIT', (error) => {
    ref = (error.details as { logins: Array<{ ref: string }> }).logins[1].ref;
  }));
  await login(harness, 'right-password', '203.0.113.5', { mode: 'another-main', replace: ref });
  assert.deepEqual([...harness.sessions.keys()].sort(), ['session-1', 'session-3', 'session-4', 'session-5', 'session-6']);
  assert.equal(harness.service.listDevices('session-6').logins.at(-1)?.additionalMain, true);
});

test('the device list marks the main (oldest) and current device and never shows session ids', async () => {
  const harness = createHarness();
  await login(harness, 'right-password');
  await login(harness, 'right-password', '198.51.100.2', { mode: 'join' });

  const list = harness.service.listDevices('session-2');
  assert.equal(list.logins.length, 2);
  assert.deepEqual(list.logins.map((login) => [login.main, login.current, login.ip]), [[true, false, '203.0.113.5'], [false, true, '198.51.100.2']]);
  assert.equal(JSON.stringify(list).includes('session-'), false);
  assert.equal(harness.service.isMainDevice('session-1'), true);
  assert.equal(harness.service.isMainDevice('session-2'), false);

  assert.throws(() => harness.service.endDevice('session-2', list.logins[1].ref), rejectsWith('AUTH_DEVICE_NOT_FOUND'));
  harness.service.endDevice('session-2', list.logins[0].ref);
  assert.equal(harness.service.sessionAlive('session-1'), false);
  assert.equal(harness.service.isMainDevice('session-2'), true, 'the oldest remaining device becomes main');
});

test('an open browser login ends after an hour without real use; requests alone do not keep it', async () => {
  const harness = createHarness();
  await login(harness, 'right-password');
  const disconnect = harness.service.trackSessionConnection('session-1');
  harness.advance(50 * 60_000);
  assert.ok(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), 'open tab at 50 minutes still works');
  harness.service.recordActivity('session-1');
  harness.advance(50 * 60_000);
  assert.ok(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), 'real use renewed it');
  harness.advance(11 * 60_000);
  assert.equal(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), null);
  assert.throws(() => harness.service.recordActivity('session-1'), rejectsWith('AUTH_TOKEN_EXPIRED'));
  disconnect();
});

test('closing a browser expires its session after 3 minutes instead of waiting an hour', async () => {
  const harness = createHarness();
  await login(harness, 'right-password');
  const disconnect = harness.service.trackSessionConnection('session-1');

  // While the browser stays open, reading for 10 minutes does not expire it.
  harness.advance(10 * 60_000);
  assert.equal(harness.service.sessionAlive('session-1'), true);

  // Closing the browser starts a 3-minute grace window from the disconnect time.
  disconnect();
  harness.advance(2 * 60_000 + 59_000);
  assert.equal(harness.service.sessionAlive('session-1'), true, 'brief drops / refreshes within 3 minutes survive');

  harness.advance(2_000);
  assert.equal(harness.service.sessionAlive('session-1'), false);
  assert.equal(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }), null);
  assert.equal(harness.sessions.has('session-1'), false);
});

const redeem = (harness: ReturnType<typeof createHarness>, code: string, extra: { mode?: string; replace?: string } = {}) =>
  harness.service.redeemCmcpCode({ code, ip: '127.0.0.1', userAgent: 'test', ...extra });

test('CMCP trades the password for a one-time code; the page signs in with it as a CMCP login', async () => {
  const harness = createHarness();
  const { code, expiresInSeconds } = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  assert.ok(code.length >= 40);
  assert.equal(expiresInSeconds, 120);
  const result = redeem(harness, code);
  assert.equal(result.token, 'token:session-1');
  assert.equal(harness.sessions.get('session-1')?.via, 'cmcp');
  assert.throws(() => redeem(harness, code), rejectsWith('AUTH_CMCP_CODE_INVALID'), 'a code works once');

  // Connected CMCP logins are not ended by the web idle hour and keep last_seen_at fresh.
  const disconnectCmcp = harness.service.trackSessionConnection('session-1');
  harness.advance(3 * 60 * 60_000);
  assert.equal(harness.service.sessionAlive('session-1'), true);
  assert.ok(harness.service.authenticateSession({ userId: 1, sid: 'session-1' }));
  assert.equal(harness.service.listDevices('session-1').logins[0].via, 'cmcp');

  // Closing one of two sockets (e.g. closing browser while /cmcp-ws stays open) keeps it alive.
  const disconnectBrowser = harness.service.trackSessionConnection('session-1');
  disconnectBrowser();
  harness.advance(10 * 60_000);
  assert.equal(harness.service.sessionAlive('session-1'), true);

  // Once the last connection closes, CMCP expires after 3 minutes too.
  disconnectCmcp();
  harness.advance(2 * 60_000);
  assert.equal(harness.service.sessionAlive('session-1'), true, 'CMCP can reconnect within 3 minutes');
  harness.advance(61_000);
  assert.equal(harness.service.sessionAlive('session-1'), false);
});

test('disconnected web and CMCP sessions clear after 3 minutes so CMCP reconnect does not hit AUTH_DEVICE_LIMIT', async () => {
  const harness = createHarness();
  // Fill all five slots with a mix of disconnecting CMCP and web sessions.
  const firstCode = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  redeem(harness, firstCode.code, { mode: 'join' });
  const close1 = harness.service.trackSessionConnection('session-1');
  close1();

  const secondCode = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  redeem(harness, secondCode.code, { mode: 'join' });
  const close2 = harness.service.trackSessionConnection('session-2');
  close2();

  await login(harness, 'right-password', '203.0.113.5', { mode: 'join' });
  const close3 = harness.service.trackSessionConnection('session-3');
  close3();

  await login(harness, 'right-password');
  await login(harness, 'right-password');
  // Within three minutes, all five slots are still occupied.
  const blockedCode = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  assert.throws(() => redeem(harness, blockedCode.code, { mode: 'join' }), rejectsWith('AUTH_DEVICE_LIMIT'));

  // Past 3 minutes with no live connections, the stale slots are purged and CMCP joins cleanly.
  harness.advance(3 * 60_000 + 1_000);
  const freshCode = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  const joined = redeem(harness, freshCode.code, { mode: 'join' });
  assert.equal(joined.token, 'token:session-6');
  assert.deepEqual([...harness.sessions.keys()], ['session-6']);
});

test('a CMCP code needs the right password, counts against the lockout, and expires', async () => {
  const harness = createHarness();
  await assert.rejects(harness.service.createCmcpCode({ password: 'wrong', ip: '127.0.0.1' }), rejectsWith('AUTH_INVALID_PASSWORD'));
  for (let i = 0; i < 3; i += 1) await harness.service.createCmcpCode({ password: 'wrong', ip: '127.0.0.1' }).catch(() => undefined);
  await assert.rejects(harness.service.createCmcpCode({ password: 'wrong', ip: '127.0.0.1' }), rejectsWith('AUTH_LOCKED'));
  await assert.rejects(harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' }), rejectsWith('AUTH_LOCKED'));

  const other = createHarness();
  const { code } = await other.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  other.advance(121_000);
  assert.throws(() => redeem(other, code), rejectsWith('AUTH_CMCP_CODE_INVALID'));
  assert.throws(() => redeem(other, 'made-up'), rejectsWith('AUTH_CMCP_CODE_INVALID'));

  const changed = createHarness();
  const second = await changed.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  changed.setGeneration('gen-2');
  assert.throws(() => redeem(changed, second.code), rejectsWith('AUTH_CMCP_CODE_INVALID'), 'a new password voids codes');
});

test('a CMCP code stays usable while the user chooses between connected devices', async () => {
  const harness = createHarness();
  const first = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  redeem(harness, first.code);
  harness.service.trackSessionConnection('session-1');
  const { code } = await harness.service.createCmcpCode({ password: 'right-password', ip: '127.0.0.1' });
  assert.throws(() => redeem(harness, code), rejectsWith('AUTH_CHOICE_REQUIRED'));
  const joined = redeem(harness, code, { mode: 'join' });
  assert.equal(joined.token, 'token:session-2');
  assert.equal(harness.service.sessionAlive('session-1'), true);
});


test('paired Windows devices stay separate across web and SSH; permission changes and takeover revoke only the intended links', async () => {
  const harness = createHarness();
  const input = { password: 'right-password', ip: '127.0.0.1', userAgent: 'Windows' };
  const pair = (char: string, route: 'web' | 'ssh') => {
    const secret = char.repeat(64);
    const pairing = { id: char.repeat(16), claim: createHash('sha256').update(secret).digest('hex'), platform: 'windows', route };
    return { secret, pairing };
  };
  const home = pair('a', 'web'), desk = pair('b', 'ssh'), spare = pair('c', 'web');
  await harness.service.login({ ...input, pairing: home.pairing });
  assert.equal(harness.service.pairedCmcpStatus(home.secret).paired, true);
  assert.equal(harness.service.authenticatePairedCmcp(home.pairing.claim), null, 'the browser claim cannot open a paired socket');
  await assert.rejects(harness.service.login({ ...input, pairing: desk.pairing }), rejectsWith('AUTH_CHOICE_REQUIRED'));

  await harness.service.login({ ...input, pairing: desk.pairing, mode: 'join' });
  assert.equal(harness.service.authenticatePairedCmcp(desk.secret), null);
  const deskRef = harness.service.listDevices('session-1').logins[1].ref;
  harness.service.renameConnector(desk.pairing.id, '家用');
  harness.service.setDeviceMcp(deskRef, true);
  assert.deepEqual(harness.service.pairedCmcpStatus(desk.secret), { paired: true, allowed: true, label: 'windows-ssh-家用' });

  assert.equal(harness.service.pairedCmcpStatus(desk.secret, 'web').paired, true);
  assert.equal(harness.service.listDevices('session-1').logins[1].connectorName, 'windows-web-家用');

  const revoked: string[] = [];
  harness.service.watchCmcpAccess('session-1', () => revoked.push('home'));
  harness.service.watchCmcpAccess('session-2', () => revoked.push('desk'));
  harness.service.setDeviceMcp(deskRef, false);
  assert.deepEqual(revoked, ['desk']);
  assert.ok(harness.service.authenticatePairedCmcp(home.secret));

  const issued = await harness.service.createCmcpCode({ ...input, pairing: spare.pairing });
  assert.throws(() => harness.service.redeemCmcpCode({ ...input, code: issued.code, pairing: desk.pairing }), rejectsWith('AUTH_CMCP_CODE_INVALID'));
  harness.service.redeemCmcpCode({ ...input, code: issued.code, pairing: spare.pairing, mode: 'another-main' });
  assert.ok(harness.service.authenticatePairedCmcp(spare.secret));
  assert.equal(harness.service.isMainDevice('session-1'), true);
  assert.equal(harness.service.isMainDevice('session-3'), false);

  const agentCode = await harness.service.createCmcpCode({ ...input, pairing: spare.pairing, existingPairOnly: true });
  await harness.service.login({ ...input, mode: 'takeover' });
  assert.deepEqual(revoked, ['desk', 'home']);
  assert.equal(harness.service.pairedCmcpStatus(home.secret).paired, false);
  assert.equal(harness.service.authenticatePairedCmcp(spare.secret), null);
  assert.throws(() => harness.service.redeemCmcpCode({ ...input, code: agentCode.code, pairing: spare.pairing }), rejectsWith('AUTH_CMCP_CODE_INVALID'));
  assert.deepEqual([...harness.sessions.keys()], ['session-4']);
});

test('an authorized CMCP device can reconnect after extended downtime and a server restart', async () => {
  const harness = createHarness();
  const secret = 'c'.repeat(64);
  const pairing = {
    id: 'd'.repeat(16), claim: createHash('sha256').update(secret).digest('hex'),
    platform: 'windows', route: 'web',
  };
  await harness.service.login({ password: 'right-password', ip: '127.0.0.1', userAgent: 'test', pairing });
  const disconnect = harness.service.trackSessionConnection('session-1');
  disconnect();
  harness.advance(10 * 24 * 60 * 60_000);
  const restarted = harness.makeService();
  await restarted.login({ password: 'right-password', ip: '127.0.0.1', userAgent: 'test', mode: 'join' });

  assert.equal(restarted.pairedCmcpStatus(secret).paired, true);
  assert.equal(restarted.authenticatePairedCmcp(secret)?.sessionId, 'session-1');
  const ref = restarted.listDevices('session-2').logins[0].ref;
  restarted.setDeviceMcp(ref, false);
  assert.equal(restarted.authenticatePairedCmcp(secret), null);
  restarted.setDeviceMcp(ref, true);
  assert.equal(restarted.authenticatePairedCmcp(secret)?.sessionId, 'session-1');

  harness.setGeneration('rotated');
  assert.deepEqual(restarted.pairedCmcpStatus(secret), { paired: false });
  assert.equal(restarted.authenticatePairedCmcp(secret), null);
});
