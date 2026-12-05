import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/rateLimiter.js';
import { validateNickname, sanitizeDisplayText, uniqueNickname, createPlayerToken } from '../src/identity.js';

test('rate limiter blocks excess attempts and reports a retry window', () => {
  let now = 1_000;
  const limiter = new RateLimiter({ limit: 2, windowMs: 100, now: () => now });
  assert.equal(limiter.consume('ip').allowed, true);
  assert.equal(limiter.consume('ip').allowed, true);
  const blocked = limiter.consume('ip');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 100);

  now += 101;
  assert.equal(limiter.consume('ip').allowed, true);
});

test('rate limiter retryAfter is measured from the oldest hit', () => {
  let now = 1_000;
  const limiter = new RateLimiter({ limit: 1, windowMs: 5_000, now: () => now });
  limiter.consume('key');
  now += 1_000;
  const blocked = limiter.consume('key');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 4_000);
  now += 4_000;
  assert.equal(limiter.consume('key').allowed, true);
});

test('nicknames are bounded and dangerous syntax is stripped', () => {
  assert.equal(validateNickname('Alex').nickname, 'Alex');
  assert.equal(validateNickname(' Zoë  ').nickname, 'Zoë');
  assert.equal(validateNickname('DJ <script>').nickname, 'DJ script');
  assert.equal(validateNickname('x'.repeat(25)).code, 'nickname_too_long');
  assert.equal(validateNickname('bad/name').code, 'nickname_invalid');
  assert.equal(sanitizeDisplayText('<b>Hello</b>\u0000', 40), 'bHello/b');
});

test('duplicate nicknames are suffixed without exceeding the limit', () => {
  const room = { players: new Map([['a', { nickname: 'Alex' }], ['b', { nickname: 'Alex (2)' }]]) };
  assert.equal(uniqueNickname(room, 'Alex'), 'Alex (3)');
  const long = 'x'.repeat(20);
  room.players.set('c', { nickname: long });
  const unique = uniqueNickname(room, long);
  assert.ok([...unique].length <= 20);
});

test('resume tokens are long, opaque and unique', () => {
  const first = createPlayerToken();
  const second = createPlayerToken();
  assert.ok(first.length >= 40);
  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]+$/);
});
