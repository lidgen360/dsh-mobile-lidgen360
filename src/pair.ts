/**
 * App-only pairing (contract: dsh-pair-access/docs/SENIOR-VERSION.md §6).
 *
 * The owner panel puts a payload string in the QR, not a URL:
 *
 *     DSHMOBILE1:<base64url(JSON {v, code, origin, challenge, expiresAt, name})>
 *
 * A plain camera/scanner can only display that string, so pairing works only
 * from this app: the app decodes the payload, signs
 * `dsh-pair-claim\n<code>\n<challenge>` with a device key (WebCrypto ECDSA
 * P-256/SHA-256) and opens `<origin>/dsh-pair/claim#app=<base64url(JSON)>`.
 * The server verifies the signature before it mints the device cookie.
 *
 * WebCrypto ECDSA produces an IEEE P1363 signature (raw r||s, 64 bytes), not
 * DER; the server must verify it with `dsaEncoding: "ieee-p1363"`.
 */

/** Marker that turns an ordinary QR string into a pairing payload. */
export const PAYLOAD_PREFIX = 'DSHMOBILE1:'
/** Path the app opens to hand the signed claim to the Harness. */
export const CLAIM_PATH = '/dsh-pair/claim'
/** Prefix of the exact bytes that are signed. */
export const CLAIM_DATA_PREFIX = 'dsh-pair-claim'
/** localStorage key of the device key (launcher page). */
export const DEVICE_KEY_STORAGE = 'dsh-mobile.device-key.v1'
/** Version reported in the claim; matches the Android release. */
export const APP_VERSION = '1.1'
/** Clock skew we tolerate before calling a freshly minted code expired. */
const CLOCK_SKEW_MS = 60_000

export interface PairPayload {
  readonly v: 1
  readonly code: string
  /** Address the owner paired from: the code's primary server address. */
  readonly origin: string
  /**
   * Same Harness at a second address (usually the public https one), handed
   * over so the launcher can fall back when the primary stops answering —
   * e.g. the phone left the home Wi-Fi.
   */
  readonly altOrigin?: string
  readonly challenge: string
  readonly expiresAt: number
  readonly name?: string
}

export interface ClaimEnvelope {
  readonly code: string
  readonly challenge: string
  readonly sig: string
  readonly pub: string
  readonly platform: 'android'
  readonly version: string
  readonly name: string
}

/** Result of classifying one scanned QR string. */
export type ScannedCode =
  | { readonly kind: 'payload'; readonly payload: PairPayload }
  | { readonly kind: 'legacy-claim'; readonly url: string; readonly origin: string; readonly code: string }
  | { readonly kind: 'url' }

/** The subset of Storage this module needs; tests pass a plain object. */
export interface KeyStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface DeviceKey {
  readonly privateKey: CryptoKey
  readonly publicKey: CryptoKey
  /** Public key as SPKI DER, base64url (no padding). */
  readonly pub: string
}

function bytesToBinary(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += String.fromCharCode(byte)
  return out
}

function binaryToBytes(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** base64url without padding, as used by the pairing contract. */
export function encodeBase64url(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true
  if (/^127\./.test(host)) return true
  if (/^10\./.test(host)) return true
  if (/^192\.168\./.test(host)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true
  return false
}

export function decodeBase64url(text: string): Uint8Array {
  const trimmed = text.trim()
  // Строго base64url: только A–Z a–z 0–9 - _ и максимум два знака '=' в конце.
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(trimmed) || trimmed.length % 4 === 1) {
    throw new Error('повреждённая base64url-строка')
  }
  const normalized = trimmed.replaceAll('-', '+').replaceAll('_', '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const bytes = binaryToBytes(atob(padded))
  // Неканонические строки (лишние биты в последнем символе) декодируются в те же
  // байты — сравниваем перекодировку, чтобы такие входы отвергались.
  if (encodeBase64url(bytes) !== trimmed.replace(/=+$/, '')) {
    throw new Error('повреждённая base64url-строка')
  }
  return bytes
}

function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  // A fresh Uint8Array over an ArrayBuffer keeps TS's BufferSource typing happy
  // (TextEncoder may return a view over a shared buffer).
  return new Uint8Array(new TextEncoder().encode(text))
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

export function encodeBase64urlJson(value: unknown): string {
  return encodeBase64url(encodeUtf8(JSON.stringify(value)))
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Validate the optional second address of a pairing code. A broken fallback is
 * ignored instead of blocking pairing: the primary address still works.
 * @param value - raw `altOrigin`/`tunnelOrigin` from the payload.
 * @returns normalized origin, or undefined.
 */
function optionalOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.protocol === 'http:' && !isPrivateHostname(url.hostname)) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

/**
 * Decode and validate a `DSHMOBILE1:` payload.
 *
 * Messages are user-facing Russian: the caller shows them as-is in the
 * launcher status line.
 */
export function parsePairPayload(raw: string): PairPayload {
  const trimmed = raw.trim()
  if (!trimmed.startsWith(PAYLOAD_PREFIX)) {
    throw new Error('Этот QR не является кодом спаривания Lidgen 360 DSH Mobile')
  }
  const encoded = trimmed.slice(PAYLOAD_PREFIX.length).trimEnd()
  if (encoded === '') throw new Error('Код спаривания повреждён — создайте новый в панели')

  let decoded: unknown
  try {
    decoded = JSON.parse(decodeUtf8(decodeBase64url(encoded)))
  } catch {
    throw new Error('Код спаривания повреждён — создайте новый в панели')
  }
  if (!isObject(decoded)) throw new Error('Код спаривания повреждён — создайте новый в панели')

  const version = decoded.v
  if (version !== 1) {
    throw new Error('Код создан другой версией панели — обновите панель и приложение')
  }
  const code = decoded.code
  const challenge = decoded.challenge
  const origin = decoded.origin
  const expiresAt = decoded.expiresAt
  if (!nonEmptyString(code) || !nonEmptyString(challenge) || !nonEmptyString(origin)) {
    throw new Error('Код спаривания повреждён — создайте новый в панели')
  }
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
    throw new Error('Код спаривания повреждён — создайте новый в панели')
  }

  let challengeLength: number
  try {
    challengeLength = decodeBase64url(challenge).length
  } catch {
    throw new Error('Код спаривания повреждён — создайте новый в панели')
  }
  // The contract mints a 32-byte base64url challenge. The app only signs the
  // challenge string as-is, so any plausible token (16–64 bytes) is accepted:
  // a compatible server encoding must not be refused client-side, and the
  // server still matches the challenge against its own record.
  if (challengeLength < 16 || challengeLength > 64) {
    throw new Error('Код спаривания повреждён — создайте новый в панели')
  }

  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    throw new Error('В коде спаривания указан неверный адрес сервера')
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
    throw new Error('В коде спаривания указан неверный адрес сервера')
  }
  // Внешний сервер обязан быть https: иначе claim и cookie устройства уходят открытым текстом.
  if (originUrl.protocol === 'http:' && !isPrivateHostname(originUrl.hostname)) {
    throw new Error('Внешний сервер открывается только по https — иначе доступ уйдёт в открытом виде')
  }
  if (Date.now() > expiresAt + CLOCK_SKEW_MS) {
    throw new Error('Срок действия кода истёк — создайте новый в панели')
  }

  // `tunnelOrigin` is the field the older panel filled in; read both so a code
  // minted by either version carries its fallback address.
  const alt = optionalOrigin(decoded.altOrigin) ?? optionalOrigin(decoded.tunnelOrigin)
  return {
    v: 1,
    code,
    origin: originUrl.origin,
    ...(alt !== undefined && alt !== originUrl.origin ? { altOrigin: alt } : {}),
    challenge,
    expiresAt,
    ...(nonEmptyString(decoded.name) ? { name: decoded.name.trim() } : {}),
  }
}

/**
 * Classify one scanned string.
 *
 * Payload is checked first — that is the app-only path. A claim URL minted by
 * the previous panel version (`/dsh-pair/claim?code=…`) is still opened, with a
 * hint to update the panel. Anything else keeps working as a plain Harness URL.
 *
 * @throws when the string starts with the payload prefix but is malformed, so
 *   a damaged app-only code is reported instead of being opened as a URL.
 */
export function classifyScannedCode(raw: string): ScannedCode {
  const trimmed = raw.trim()
  if (trimmed.startsWith(PAYLOAD_PREFIX)) {
    return { kind: 'payload', payload: parsePairPayload(trimmed) }
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { kind: 'url' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'url' }
  const code = url.searchParams.get('code')
  if (code !== null && code !== '' && url.pathname.endsWith(CLAIM_PATH)) {
    return { kind: 'legacy-claim', url: trimmed, origin: url.origin, code }
  }
  return { kind: 'url' }
}

function subtle(): SubtleCrypto {
  const cryptoObject: Crypto | undefined = globalThis.crypto
  if (cryptoObject?.subtle === undefined) {
    throw new Error('Приложение не может подписать код: WebCrypto недоступен — обновите Android System WebView')
  }
  return cryptoObject.subtle
}

const ECDSA_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const
const ECDSA_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const

interface StoredDeviceKey {
  readonly jwk: JsonWebKey
  readonly pub: string
}

async function createDeviceKey(store: KeyStore): Promise<DeviceKey> {
  const crypto = subtle()
  const pair = await crypto.generateKey(ECDSA_KEY, true, ['sign', 'verify'])
  const publicKey = pair.publicKey
  if (publicKey === undefined) throw new Error('Не удалось создать ключ устройства')

  const jwk = await crypto.exportKey('jwk', pair.privateKey)
  const spki = new Uint8Array(await crypto.exportKey('spki', publicKey))
  const pub = encodeBase64url(spki)
  try {
    store.setItem(DEVICE_KEY_STORAGE, JSON.stringify({ jwk, pub } satisfies StoredDeviceKey))
  } catch (error) {
    // Раньше молчали: ключ терялся при перезапуске, и устройство переставало
    // подходить к уже выданному доступу. Теперь человек видит причину.
    throw new Error(`Не удалось сохранить ключ устройства: ${(error as Error).message}`)
  }
  return { privateKey: pair.privateKey, publicKey, pub }
}

function isStoredDeviceKey(value: unknown): value is StoredDeviceKey {
  if (!isObject(value)) return false
  const pub = value.pub
  const jwk = value.jwk
  if (typeof pub !== 'string' || pub === '') return false
  if (!isObject(jwk)) return false
  return jwk.kty === 'EC' && jwk.crv === 'P-256'
}

async function importStoredDeviceKey(store: KeyStore, stored: StoredDeviceKey): Promise<DeviceKey> {
  const crypto = subtle()
  const privateKey = await crypto.importKey('jwk', stored.jwk, ECDSA_KEY, true, ['sign'])
  const publicKey = await crypto.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: stored.jwk.x, y: stored.jwk.y },
    ECDSA_KEY,
    true,
    ['verify'],
  )
  return { privateKey, publicKey, pub: stored.pub }
}

/**
 * Load the device key from the launcher's localStorage, generating it once.
 * Public key: SPKI DER, base64url.
 */
let deviceKeyInFlight: Promise<DeviceKey> | undefined

export async function loadOrCreateDeviceKey(store: KeyStore): Promise<DeviceKey> {
  // Двойной тап «сканировать» или гонка двух экранов иначе создают два ключа:
  // заявка уходит с одним, а в хранилище остаётся другой — устройство «теряется».
  if (deviceKeyInFlight !== undefined) return deviceKeyInFlight
  deviceKeyInFlight = loadOrCreateDeviceKeyOnce(store).finally(() => { deviceKeyInFlight = undefined })
  return deviceKeyInFlight
}

async function loadOrCreateDeviceKeyOnce(store: KeyStore): Promise<DeviceKey> {
  let stored: StoredDeviceKey | undefined
  try {
    const raw = store.getItem(DEVICE_KEY_STORAGE)
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw)
      if (isStoredDeviceKey(parsed)) stored = parsed
    }
  } catch {
    stored = undefined
  }
  if (stored !== undefined) {
    try {
      return await importStoredDeviceKey(store, stored)
    } catch {
      // A key that cannot be imported (corrupt row, WebView migration) is
      // replaced: the panel can be asked for a fresh code.
    }
  }
  return createDeviceKey(store)
}

/** Sign `dsh-pair-claim\n<code>\n<challenge>`; returns base64url (P1363). */
export async function signClaim(privateKey: CryptoKey, code: string, challenge: string): Promise<string> {
  const data = encodeUtf8(`${CLAIM_DATA_PREFIX}\n${code}\n${challenge}`)
  const signature = await subtle().sign(ECDSA_SIGN, privateKey, data)
  return encodeBase64url(new Uint8Array(signature))
}

/** Build the JSON the claim page receives in the URL fragment. */
export function buildClaimEnvelope(
  payload: PairPayload,
  signature: string,
  pub: string,
  version = APP_VERSION,
): ClaimEnvelope {
  return {
    code: payload.code,
    challenge: payload.challenge,
    sig: signature,
    pub,
    platform: 'android',
    version,
    name: payload.name ?? 'Android',
  }
}

/** `<origin>/dsh-pair/claim#app=<base64url(JSON)>` — never a query string. */
export function buildClaimUrl(origin: string, envelope: ClaimEnvelope): string {
  return `${origin}${CLAIM_PATH}#app=${encodeBase64urlJson(envelope)}`
}

/** Sign one payload end to end; the caller only has to open the URL. */
export async function prepareClaim(
  payload: PairPayload,
  store: KeyStore,
): Promise<{ readonly url: string; readonly envelope: ClaimEnvelope }> {
  const key = await loadOrCreateDeviceKey(store)
  const signature = await signClaim(key.privateKey, payload.code, payload.challenge)
  const envelope = buildClaimEnvelope(payload, signature, key.pub)
  return { url: buildClaimUrl(payload.origin, envelope), envelope }
}
