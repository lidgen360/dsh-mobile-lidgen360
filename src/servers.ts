/**
 * Saved Harness endpoints and the "which address answers now" order.
 *
 * One Harness can be reachable at two addresses at once:
 *
 *  - `url` — the address the owner paired from (often the LAN address
 *    `http://192.168.x.x:3080/`, fast at home);
 *  - `alt` — the same Harness at a public address (`https://…`), handed over by
 *    the pairing code when the owner opened the panel through a tunnel.
 *
 * The launcher keeps both together and opens whichever answers first: the phone
 * must not die at "Safari can't open the page" just because the user left the
 * home Wi-Fi. `lastGood` remembers the address that worked so the next launch
 * tries it before the others.
 *
 * Pure module: no Capacitor, no DOM — the pairing checks run it under Node.
 */

export type ServerKind = 'lan' | 'tls'

export interface SavedServer {
  /** Address the owner paired from (or typed in). */
  readonly url: string
  /** Same Harness at its public address; tried when `url` does not answer. */
  readonly alt?: string
  readonly label: string
  /** The Harness the launcher offers first; exactly one entry carries it. */
  readonly primary?: boolean
  /** Last time this Harness answered, so a stale entry is visible at a glance. */
  readonly lastSeen?: number
  /** Address that answered last time; opened first next time. */
  readonly lastGood?: string
}

/** Input the launcher's own form produces. */
export interface ParsedServer {
  readonly url: string
  readonly token?: string
}

/**
 * Local address: only those may use plain http.
 * A public server must be https, otherwise the pairing code and the device
 * cookie travel in the clear.
 * @param hostname - host name from a URL.
 * @returns true for loopback, private ranges and `.local`.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true
  if (/^127\./.test(host)) return true
  if (/^10\./.test(host)) return true
  if (/^192\.168\./.test(host)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
  return false
}

/**
 * Normalize one absolute http(s) address: origin only, trailing slash, no query
 * or fragment. `http` stays legal only for private hosts.
 * @param value - raw address from storage, a QR payload or the form.
 * @returns normalized address, or undefined when it is not a usable server URL.
 */
export function normalizeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) return undefined
    return `${url.origin}/`
  } catch {
    return undefined
  }
}

/** @param url - normalized server address @returns display label for the list */
export function serverLabel(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? `${parsed.host} · сервер` : `${parsed.host} · локально`
  } catch {
    return url
  }
}

/** @param url - normalized address @returns `lan` or `tls` */
export function kindOf(url: string): ServerKind {
  return url.startsWith('https:') ? 'tls' : 'lan'
}

/**
 * Addresses of one Harness in the order to try them: the one that answered last
 * time, then the paired address, then the public alternative. Duplicates and
 * unusable entries are dropped.
 * @param server - saved Harness entry.
 * @returns ordered, unique candidate addresses.
 */
export function candidateUrls(server: SavedServer): string[] {
  const ordered: string[] = []
  for (const raw of [server.lastGood, server.url, server.alt]) {
    const url = normalizeUrl(raw)
    if (url === undefined) continue
    if (!ordered.includes(url)) ordered.push(url)
  }
  return ordered
}

/**
 * First candidate the probe called reachable, or undefined when none answered.
 * @param server - saved Harness entry.
 * @param isUp - probe result lookup by address.
 * @returns address to open, or undefined.
 */
export function pickFirstReachable(
  server: SavedServer,
  isUp: (url: string) => boolean,
): string | undefined {
  return candidateUrls(server).find(url => isUp(url))
}

/**
 * Prefer the local address when both answered: at home the LAN route is faster
 * and keeps working when the tunnel is down; the public one is the fallback.
 * @param answered - addresses that answered, in probe order.
 * @returns the address to open, or undefined when nothing answered.
 */
export function preferredAnswered(answered: readonly string[]): string | undefined {
  const local = answered.find((url) => {
    try {
      return isPrivateHost(new URL(url).hostname)
    } catch {
      return false
    }
  })
  return local ?? answered[0]
}

/**
 * Copy of the entry with the freshly answered address recorded.
 * @param server - saved Harness entry.
 * @param answeredUrl - address that just answered.
 * @param now - timestamp for `lastSeen`.
 * @returns updated entry.
 */
export function withAnswer(server: SavedServer, answeredUrl: string, now: number): SavedServer {
  const url = normalizeUrl(answeredUrl) ?? server.url
  return { ...server, lastGood: url, lastSeen: now }
}

/**
 * Parse the stored server list. Garbage, duplicate and unusable entries are
 * dropped instead of breaking the launcher; an entry without `label` gets one
 * generated from its address (older builds stored no labels for alternatives).
 * @param raw - `localStorage` value.
 * @returns saved entries, at most one primary.
 */
export function parseSavedServers(raw: string | null): SavedServer[] {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const servers: SavedServer[] = []
  let hasPrimary = false
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue
    const row = item as {
      url?: unknown
      alt?: unknown
      label?: unknown
      primary?: unknown
      lastSeen?: unknown
      lastGood?: unknown
    }
    const url = normalizeUrl(row.url)
    if (url === undefined) continue
    if (servers.some(server => server.url === url)) continue
    const alt = normalizeUrl(row.alt)
    const lastGood = normalizeUrl(row.lastGood)
    // Only one entry may be primary: the first one wins, the rest drop the flag.
    const primary = row.primary === true && !hasPrimary
    if (primary) hasPrimary = true
    servers.push({
      url,
      label: typeof row.label === 'string' && row.label !== '' ? row.label : serverLabel(url),
      ...(alt !== undefined && alt !== url ? { alt } : {}),
      ...(primary ? { primary: true } : {}),
      ...(typeof row.lastSeen === 'number' && Number.isFinite(row.lastSeen) ? { lastSeen: row.lastSeen } : {}),
      ...(lastGood !== undefined && lastGood !== url ? { lastGood } : lastGood === url ? { lastGood: url } : {}),
    })
  }
  return servers
}

/**
 * One entry to save for a freshly paired or typed Harness: keeps the pairing
 * address first and its public alternative next to it, never duplicating a
 * Harness whose already-saved address matches either of them.
 * @param servers - current list.
 * @param target - address plus optional alternative.
 * @param now - timestamp.
 * @returns new list with the entry first.
 */
export function upsertServer(
  servers: readonly SavedServer[],
  target: { url: string; alt?: string; label?: string },
  now: number,
): SavedServer[] {
  const url = normalizeUrl(target.url)
  if (url === undefined) return [...servers]
  const alt = normalizeUrl(target.alt)
  const existing = servers.find(server =>
    server.url === url || server.alt === url || (alt !== undefined && (server.url === alt || server.alt === alt)))
  // Pairing twice must not turn one Harness into two rows: keep the address it
  // was first paired with as the main one and collect every other known address
  // as the fallback.
  const primaryUrl = existing?.url ?? url
  const others: string[] = []
  for (const candidate of [url, alt, existing?.url, existing?.alt]) {
    const normalized = normalizeUrl(candidate)
    if (normalized === undefined || normalized === primaryUrl) continue
    if (!others.includes(normalized)) others.push(normalized)
  }
  const entry: SavedServer = {
    url: primaryUrl,
    label: target.label ?? existing?.label ?? serverLabel(primaryUrl),
    ...(others.length === 0 ? {} : { alt: others[0] }),
    ...(existing?.primary === true ? { primary: true } : {}),
    lastSeen: now,
    ...(existing?.lastGood !== undefined ? { lastGood: existing.lastGood } : {}),
  }
  const rest = servers.filter(server => server !== existing)
  const isFirst = rest.length === 0
  return [{ ...entry, ...(isFirst ? { primary: true } : {}) }, ...rest].slice(0, 10)
}
