/**
 * App-only pairing checks (task-4).
 *
 * Runs the real `src/pair.ts` through Node's TypeScript type stripping and
 * verifies both directions of the protocol:
 *  - payload parsing/validation, legacy claim detection, URL fallback;
 *  - device key P-256 (stable across launches, SPKI base64url);
 *  - claim signature verified the way the server must verify it —
 *    `crypto.verify(..., {dsaEncoding: 'ieee-p1363'})`, because WebCrypto
 *    ECDSA returns raw r||s, not DER.
 *
 * Run: `node --test scripts/check-pair.mjs`
 */
import assert from 'node:assert/strict'
import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { test } from 'node:test'

import {
  APP_VERSION,
  CLAIM_DATA_PREFIX,
  PAYLOAD_PREFIX,
  buildClaimEnvelope,
  buildClaimUrl,
  classifyScannedCode,
  decodeBase64url,
  encodeBase64url,
  loadOrCreateDeviceKey,
  parsePairPayload,
  prepareClaim,
  signClaim,
} from '../src/pair.ts'

const utf8 = text => new TextEncoder().encode(text)
const b64uJson = value => encodeBase64url(utf8(JSON.stringify(value)))

/** Just enough of Storage for the key module. */
function memoryStore() {
  const rows = new Map()
  return {
    rows,
    getItem: key => (rows.has(key) ? rows.get(key) : null),
    setItem: (key, value) => { rows.set(key, String(value)) },
  }
}

const challenge = () => encodeBase64url(randomBytes(32))

function payload(overrides = {}) {
  return {
    v: 1,
    code: 'pair-code-1',
    origin: 'http://192.168.43.119:3090',
    challenge: challenge(),
    expiresAt: Date.now() + 120_000,
    name: 'dsh-ноутбук',
    ...overrides,
  }
}

const payloadQr = value => `${PAYLOAD_PREFIX}${b64uJson(value)}`

test('payload: valid QR decodes to the documented fields', () => {
  const value = payload()
  const parsed = parsePairPayload(payloadQr(value))
  assert.equal(parsed.code, value.code)
  assert.equal(parsed.origin, 'http://192.168.43.119:3090')
  assert.equal(parsed.challenge, value.challenge)
  assert.equal(parsed.name, 'dsh-ноутбук')
  assert.equal(parsed.v, 1)
})

test('payload: origin is normalised to an origin', () => {
  const parsed = parsePairPayload(payloadQr(payload({ origin: 'https://dsh.example.ts.net/sub/' })))
  assert.equal(parsed.origin, 'https://dsh.example.ts.net')
})

test('payload: the public fallback address is carried through', () => {
  // One Harness, two addresses: the app must remember both so the phone keeps
  // working after it leaves the home Wi-Fi.
  const parsed = parsePairPayload(payloadQr(payload({
    origin: 'http://192.168.0.110:3081',
    altOrigin: 'https://tim.lidogenerator.top',
  })))
  assert.equal(parsed.origin, 'http://192.168.0.110:3081')
  assert.equal(parsed.altOrigin, 'https://tim.lidogenerator.top')
})

test('payload: the older tunnelOrigin field still counts as the fallback', () => {
  const parsed = parsePairPayload(payloadQr(payload({ tunnelOrigin: 'https://home.example.ts.net/' })))
  assert.equal(parsed.altOrigin, 'https://home.example.ts.net')
})

test('payload: a broken fallback is ignored, pairing still works', () => {
  for (const altOrigin of ['not a url', 'ftp://host/', 'http://public.example.com', '']) {
    const parsed = parsePairPayload(payloadQr(payload({ altOrigin })))
    assert.equal(parsed.altOrigin, undefined, `altOrigin ${JSON.stringify(altOrigin)} must be dropped`)
    assert.equal(parsed.origin, 'http://192.168.43.119:3090')
  }
})

test('payload: a fallback equal to the primary is not duplicated', () => {
  const parsed = parsePairPayload(payloadQr(payload({ altOrigin: 'http://192.168.43.119:3090/' })))
  assert.equal(parsed.altOrigin, undefined)
})

test('payload: missing name is allowed', () => {
  const value = payload()
  delete value.name
  assert.equal(parsePairPayload(payloadQr(value)).name, undefined)
})

test('payload: a compatibly encoded challenge is not refused client-side', () => {
  // The app signs the challenge string as-is; the server matches it against its
  // own record. A hex-encoded 32-byte challenge (64 chars) must still parse.
  const hex = randomBytes(32).toString('hex')
  const parsed = parsePairPayload(payloadQr(payload({ challenge: hex })))
  assert.equal(parsed.challenge, hex)
  assert.equal(decodeBase64url(hex).length, 48)
})

const badPayloads = [
  ['plain text QR', 'https://example.com', /не является кодом/],
  ['broken base64', `${PAYLOAD_PREFIX}%%%not-base64%%%`, /повреждён/],
  ['broken JSON', `${PAYLOAD_PREFIX}${encodeBase64url(utf8('{oops'))}`, /повреждён/],
  ['not an object', `${PAYLOAD_PREFIX}${encodeBase64url(utf8('"hello"'))}`, /повреждён/],
  ['unknown version', payloadQr(payload({ v: 2 })), /другой версией/],
  ['empty code', payloadQr(payload({ code: '' })), /повреждён/],
  ['short challenge', payloadQr(payload({ challenge: encodeBase64url(randomBytes(8)) })), /повреждён/],
  ['challenge not base64url', payloadQr(payload({ challenge: '!!!' })), /повреждён/],
  ['expiresAt not a number', payloadQr(payload({ expiresAt: 'soon' })), /повреждён/],
  ['expired code', payloadQr(payload({ expiresAt: Date.now() - 10 * 60_000 })), /истёк/],
  ['ftp origin', payloadQr(payload({ origin: 'ftp://host/' })), /неверный адрес/],
  ['origin not a URL', payloadQr(payload({ origin: 'not a url' })), /неверный адрес/],
]

for (const [label, qr, pattern] of badPayloads) {
  test(`payload: refuses ${label} with a Russian message`, () => {
    assert.throws(() => parsePairPayload(qr), pattern)
  })
}

test('classify: payload is parsed before anything else', () => {
  const parsed = classifyScannedCode(payloadQr(payload()))
  assert.equal(parsed.kind, 'payload')
})

test('classify: old claim URL is recognised for backward compatibility', () => {
  const scanned = classifyScannedCode('http://192.168.43.119:3090/dsh-pair/claim?code=abc123&name=x')
  assert.equal(scanned.kind, 'legacy-claim')
  assert.equal(scanned.code, 'abc123')
  assert.equal(scanned.origin, 'http://192.168.43.119:3090')
})

test('classify: plain Harness URL stays a fallback', () => {
  assert.deepEqual(classifyScannedCode('https://host.ts.net/?token=t'), { kind: 'url' })
  assert.deepEqual(classifyScannedCode('just some text'), { kind: 'url' })
})

test('classify: a malformed payload is an error, not a URL fallback', () => {
  assert.throws(() => classifyScannedCode(`${PAYLOAD_PREFIX}${encodeBase64url(utf8('{bad'))}`), /повреждён/)
})

test('key: one key is generated and reused, public key is SPKI base64url', async () => {
  const store = memoryStore()
  const first = await loadOrCreateDeviceKey(store)
  const second = await loadOrCreateDeviceKey(store)

  assert.equal(first.pub, second.pub, 'device key must survive a launcher reload')
  assert.ok(store.rows.size === 1, 'key is stored once')

  const spki = decodeBase64url(first.pub)
  assert.equal(spki.length, 91, 'P-256 SPKI DER is 91 bytes')
  const publicKey = createPublicKey({ key: Buffer.from(spki), format: 'der', type: 'spki' })
  assert.equal(publicKey.asymmetricKeyType, 'ec')
  assert.equal(publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1')
})

test('key: a corrupt stored row is replaced instead of refusing to sign', async () => {
  const store = memoryStore()
  store.setItem('dsh-mobile.device-key.v1', '{not json')
  const key = await loadOrCreateDeviceKey(store)
  assert.equal(key.pub.length > 40, true)
})

test('claim: signature verifies as IEEE P1363 (what the server must use)', async () => {
  const value = payload()
  const store = memoryStore()
  const key = await loadOrCreateDeviceKey(store)
  const signature = await signClaim(key.privateKey, value.code, value.challenge)

  const signatureBytes = decodeBase64url(signature)
  assert.equal(signatureBytes.length, 64, 'raw r||s ECDSA signature is 64 bytes')

  const data = Buffer.from(`${CLAIM_DATA_PREFIX}\n${value.code}\n${value.challenge}`, 'utf8')
  const publicKey = createPublicKey({
    key: Buffer.from(decodeBase64url(key.pub)),
    format: 'der',
    type: 'spki',
  })
  const ok = verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureBytes))
  assert.equal(ok, true, 'P1363 verification must pass')

  const derOnly = verify('sha256', data, publicKey, Buffer.from(signatureBytes))
  assert.equal(derOnly, false, 'DER verification must not pass on a P1363 signature')

  const tampered = Buffer.from(signatureBytes)
  tampered[0] ^= 0xff
  const rejected = verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, tampered)
  assert.equal(rejected, false, 'a tampered signature must fail')
})

test('claim: URL carries only the app fragment, never a query', async () => {
  const value = payload()
  const store = memoryStore()
  const { url, envelope } = await prepareClaim(value, store)

  const parsed = new URL(url)
  assert.equal(parsed.origin, 'http://192.168.43.119:3090')
  assert.equal(parsed.pathname, '/dsh-pair/claim')
  assert.equal(parsed.search, '', 'claim must not travel in the query string')
  assert.ok(parsed.hash.startsWith('#app='))

  const decoded = JSON.parse(new TextDecoder().decode(decodeBase64url(parsed.hash.slice('#app='.length))))
  assert.deepEqual(decoded, {
    code: value.code,
    challenge: value.challenge,
    sig: envelope.sig,
    pub: envelope.pub,
    platform: 'android',
    version: APP_VERSION,
    name: value.name,
  })
})

test('claim: envelope defaults name to Android and matches build helpers', () => {
  const withoutName = payload()
  delete withoutName.name
  const envelope = buildClaimEnvelope(withoutName, 'sig', 'pub')
  assert.equal(envelope.name, 'Android')
  assert.equal(envelope.platform, 'android')
  assert.equal(envelope.version, APP_VERSION)
  assert.equal(buildClaimUrl('https://dsh.example', envelope), `https://dsh.example/dsh-pair/claim#app=${b64uJson(envelope)}`)
})

test('claim: the same device key signs two codes', async () => {
  const store = memoryStore()
  const one = await prepareClaim(payload(), store)
  const two = await prepareClaim(payload(), store)
  assert.equal(one.envelope.pub, two.envelope.pub)
  assert.notEqual(one.envelope.sig, two.envelope.sig)
})
