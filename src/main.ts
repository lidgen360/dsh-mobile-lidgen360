/**
 * DSH Mobile launcher.
 *
 * The launcher stores Harness endpoints and navigates the WebView to the chosen
 * one. Chat management, streaming, files, terminal, and settings are the
 * ordinary `dsh web` GUI; the app only supplies entry and storage.
 */
import './style.css'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import { classifyScannedCode, prepareClaim } from './pair'

interface SavedServer {
  readonly url: string
  readonly label: string
  /** The Harness the launcher opens first; exactly one entry carries it. */
  readonly primary?: boolean
  /** Last time this Harness answered, so a stale entry is visible at a glance. */
  readonly lastSeen?: number
  /** `lan` — локальная сеть, `tls` — домен сервера через интернет. */
  readonly kind?: 'lan' | 'tls'
}

interface ParsedServer {
  readonly url: string
  readonly token?: string
}

const STORAGE_KEY = 'dsh-mobile.servers.v1'
const AUTO_OPEN_KEY = 'dsh-mobile.autoopen.v1'
const MAX_SERVERS = 10

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (node === null) throw new Error(`dsh-mobile: missing element #${id}`)
  return node as T
}

function loadServers(): SavedServer[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const servers: SavedServer[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const candidate = item as { url?: unknown; label?: unknown; primary?: unknown; lastSeen?: unknown }
      if (typeof candidate.url !== 'string' || typeof candidate.label !== 'string') continue
      servers.push({
        url: candidate.url,
        label: candidate.label,
        ...(candidate.primary === true ? { primary: true } : {}),
        ...(typeof candidate.lastSeen === 'number' ? { lastSeen: candidate.lastSeen } : {}),
      })
    }
    return servers
  } catch {
    return []
  }
}

function saveServers(servers: readonly SavedServer[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(servers.slice(0, MAX_SERVERS)))
  } catch {
    // Storage may be unavailable; connecting still works for this session.
  }
}

/** Accept a bare base URL or the tokenized URL printed by `dsh web`. */
export function parseServerInput(input: string): ParsedServer {
  const trimmed = input.trim()
  if (trimmed === '') throw new Error('Укажите адрес сервера')
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new Error('Некорректный адрес')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Нужен http(s) адрес')
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
    throw new Error('Внешний адрес сервера открывается только по https — иначе cookie устройства уйдёт в открытом виде')
  }
  const token = url.searchParams.get('token') ?? undefined
  url.searchParams.delete('token')
  url.hash = ''
  return token === undefined ? { url: url.toString() } : { url: url.toString(), token }
}

function firstValue(barcodes: readonly { rawValue?: string }[]): string | undefined {
  for (const barcode of barcodes) {
    const value = barcode.rawValue
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

/**
 * Локальный ли адрес: только для таких разрешаем обычный http.
 * Внешний сервер обязан быть https, иначе cookie устройства уходит открытым текстом.
 * @param hostname - имя хоста из URL.
 * @returns true для loopback, частных диапазонов и .local.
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

function labelOf(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' ? `${parsed.host} · сервер` : `${parsed.host} · локально`
  } catch {
    return url
  }
}

/** Build the URL the browser should open for one parsed server. */
function destinationFor(target: ParsedServer, tokenOverride: string): string {
  const token = tokenOverride.trim() !== '' ? tokenOverride.trim() : target.token
  const separator = target.url.includes('?') ? '&' : '?'
  return token === undefined
    ? target.url
    : `${target.url}${separator}token=${encodeURIComponent(token)}`
}

/**
 * Open a URL in the system in-app browser.
 *
 * A browser navigation has no cross-site initiator, so the Harness
 * `SameSite=Lax` session cookie survives its token-exchange redirect. The
 * in-app browser also gives a reliable way back to the launcher.
 */
async function openUrl(destination: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: destination, presentationStyle: 'fullscreen' })
    return
  }
  window.location.assign(destination)
}

async function connect(target: ParsedServer, tokenOverride: string): Promise<void> {
  await openUrl(destinationFor(target, tokenOverride))
}

function renderServers(
  servers: readonly SavedServer[],
  onOpen: (server: SavedServer) => void,
  onDelete: (server: SavedServer) => void,
  onPrimary: (server: SavedServer) => void,
  reachability: ReadonlyMap<string, 'unknown' | 'up' | 'down'>,
): void {
  const list = byId<HTMLUListElement>('servers')
  list.replaceChildren()
  if (servers.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'empty'
    empty.textContent = 'Сохранённых серверов пока нет'
    list.append(empty)
    return
  }
  for (const server of servers) {
    const row = document.createElement('li')
    row.className = 'server'

    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'server-open'
    const label = document.createElement('span')
    label.className = 'server-label'
    label.textContent = server.primary === true ? `${server.label} · основной` : server.label
    const url = document.createElement('span')
    url.className = 'server-url'
    const state = reachability.get(server.url) ?? 'unknown'
    const mark = state === 'up' ? ' ●' : state === 'down' ? ' ○' : ''
    url.textContent = `${server.url}${mark}`
    open.append(label, url)
    open.addEventListener('click', () => onOpen(server))

    if (server.primary !== true) {
      const star = document.createElement('button')
      star.type = 'button'
      star.className = 'server-delete'
      star.setAttribute('aria-label', `Сделать ${server.label} основным`)
      star.textContent = '\u2605'
      star.addEventListener('click', (event) => {
        event.stopPropagation()
        onPrimary(server)
      })
      row.append(star)
    }

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'server-delete'
    remove.setAttribute('aria-label', `Удалить ${server.label}`)
    remove.textContent = '\u00d7'
    remove.addEventListener('click', () => onDelete(server))

    row.append(open, remove)
    list.append(row)
  }
}

function main(): void {
  const urlInput = byId<HTMLInputElement>('server-url')
  const tokenInput = byId<HTMLInputElement>('server-token')
  const status = byId<HTMLParagraphElement>('status')
  const form = byId<HTMLFormElement>('connect-form')

  let servers = loadServers()
  // Reachability of each stored Harness: the launcher shows it before a tap.
  const reachability = new Map<string, 'unknown' | 'up' | 'down'>()

  const showStatus = (message: string, kind: 'error' | 'info'): void => {
    status.textContent = message
    status.dataset.kind = kind
  }

  const persist = (): void => {
    servers = servers.slice(0, MAX_SERVERS)
    saveServers(servers)
  }

  const primaryButton = byId<HTMLButtonElement>('open-primary')

  const refresh = (): void => {
    renderServers(servers, openSaved, deleteSaved, makePrimary, reachability)
    const primary = servers.find(server => server.primary === true)
    primaryButton.hidden = primary === undefined
    if (primary !== undefined) primaryButton.textContent = `Открыть ${primary.label}`
  }

  /** One Harness is primary: it is the entry the launcher offers first. */
  const makePrimary = (server: SavedServer): void => {
    servers = servers.map(item => ({ ...item, primary: item.url === server.url }))
    persist()
    refresh()
  }

  /**
   * Probe every stored Harness without reading the answer: a cross-origin
   * `no-cors` request only tells us the host answered at all, which is exactly
   * the "is it running" signal the launcher needs.
   */
  const probeServers = async (): Promise<void> => {
    await Promise.all(servers.map(async (server) => {
      try {
        await fetch(server.url, { mode: 'no-cors', signal: AbortSignal.timeout(4000) })
        reachability.set(server.url, 'up')
      } catch {
        reachability.set(server.url, 'down')
      }
    }))
    refresh()
  }

  // First entry becomes primary so the launcher always has a one-tap target.
  if (servers.length > 0 && servers.every(server => server.primary !== true)) {
    servers = servers.map((server, index) => (index === 0 ? { ...server, primary: true } : server))
    persist()
  }
  refresh()
  void probeServers()

  // Сервер вскоре будет всегда включён: по настройке сразу открываем основной харнес.
  const autoOpen = byId<HTMLInputElement>('auto-open')
  let autoOpenEnabled = false
  try {
    autoOpenEnabled = localStorage.getItem(AUTO_OPEN_KEY) === '1'
  } catch {
    autoOpenEnabled = false
  }
  autoOpen.checked = autoOpenEnabled
  autoOpen.addEventListener('change', () => {
    try {
      localStorage.setItem(AUTO_OPEN_KEY, autoOpen.checked ? '1' : '0')
    } catch {
      /* настройка не сохранится — не повод ломать запуск */
    }
  })
  const primaryForLaunch = servers.find(server => server.primary === true)
  if (autoOpenEnabled && primaryForLaunch !== undefined) {
    setTimeout(() => { openSaved(primaryForLaunch) }, 600)
  }

  const remember = (target: ParsedServer): void => {
    const label = labelOf(target.url)
    const existing = servers.find(server => server.url === target.url)
    const isFirst = servers.length === 0
    servers = [
      existing === undefined
        ? {
            url: target.url,
            label,
            kind: target.url.startsWith('https:') ? 'tls' : 'lan',
            lastSeen: Date.now(),
            ...(isFirst ? { primary: true } : {}),
          }
        : { ...existing, lastSeen: Date.now() },
      ...servers.filter(server => server.url !== target.url),
    ]
    persist()
    refresh()
  }

  /**
   * Scan the QR the Harness panel shows and pair this device.
   *
   * The panel encodes an app-only payload (`DSHMOBILE1:<base64url JSON>`), not
   * a URL: only this app can decode it, sign the claim with the device key and
   * hand it to `<origin>/dsh-pair/claim#app=…`. A plain camera/scanner would
   * just display the string, so a scanned ordinary URL is only a fallback.
   *
   * `scan()` runs the Google code scanner, which needs Play Services and its
   * barcode module. Where that is unavailable (AOSP builds, some vendor ROMs) the
   * app falls back to ML Kit's own camera preview, whose model ships in the APK.
   */
  async function scanQr(): Promise<void> {
    const permission = await BarcodeScanner.requestPermissions()
    if (permission.camera !== 'granted' && permission.camera !== 'limited') {
      throw new Error('Нет доступа к камере — разрешите его в настройках приложения')
    }

    let raw = await scanWithGoogleScanner()
    if (raw === undefined) raw = await scanWithPreview()
    if (raw === undefined) {
      throw new Error('Сканер недоступен — вставьте адрес панели в поле «Адрес сервера»')
    }

    const scanned = classifyScannedCode(raw)
    if (scanned.kind === 'payload') {
      showStatus('Спариваю устройство…', 'info')
      const claim = await prepareClaim(scanned.payload, localStorage)
      remember({ url: `${scanned.payload.origin}/` })
      showStatus('Открываю подтверждение в панели…', 'info')
      await openUrl(claim.url)
      return
    }

    if (scanned.kind === 'legacy-claim') {
      // A code minted by the previous panel: still a claim URL. It opens as
      // before, but it carries no challenge, so tell the owner to update.
      remember({ url: `${scanned.origin}/` })
      showStatus('Код от старой панели — подключаюсь. Для безопасного спаривания обновите плагин', 'info')
      await openUrl(scanned.url)
      return
    }

    // Fallback: a plain Harness URL in the QR, as before app-only pairing.
    const target = parseServerInput(raw)
    remember({ url: `${new URL(target.url).origin}/` })
    showStatus('Спариваю устройство…', 'info')
    await openUrl(raw)
  }

  /** Google code scanner; undefined when the device or module cannot run it. */
  async function scanWithGoogleScanner(): Promise<string | undefined> {
    const { supported } = await BarcodeScanner.isSupported().catch(() => ({ supported: false }))
    if (!supported) return undefined
    try {
      const { barcodes } = await BarcodeScanner.scan()
      return firstValue(barcodes)
    } catch {
      return undefined
    }
  }

  /** Bundled-model preview scan; needs the page transparent behind the overlay. */
  async function scanWithPreview(): Promise<string | undefined> {
    const overlay = byId<HTMLElement>('scanner')
    const cancel = byId<HTMLButtonElement>('scanner-cancel')
    let listener: { remove: () => Promise<void> } | undefined

    document.body.classList.add('scanning')
    overlay.hidden = false
    try {
      const scanned = new Promise<string | undefined>((resolve) => {
        void BarcodeScanner.addListener('barcodesScanned', (event) => {
          const value = firstValue(event.barcodes)
          if (value !== undefined) resolve(value)
        }).then((handle) => { listener = handle })
        cancel.addEventListener('click', () => resolve(undefined), { once: true })
      })
      await BarcodeScanner.startScan({ formats: [BarcodeFormat.QrCode] })
      return await scanned
    } catch {
      return undefined
    } finally {
      await BarcodeScanner.stopScan().catch(() => undefined)
      await listener?.remove().catch(() => undefined)
      overlay.hidden = true
      document.body.classList.remove('scanning')
    }
  }

  const fail = (error: unknown): void => {
    showStatus(error instanceof Error ? error.message : 'Ошибка', 'error')
  }

  function openSaved(server: SavedServer): void {
    showStatus(`Подключаюсь к ${server.label}…`, 'info')
    servers = servers.map(item => (item.url === server.url ? { ...item, lastSeen: Date.now() } : item))
    persist()
    void connect({ url: server.url }, '').catch(fail)
  }

  primaryButton.addEventListener('click', () => {
    const primary = servers.find(server => server.primary === true)
    if (primary !== undefined) openSaved(primary)
  })

  function deleteSaved(server: SavedServer): void {
    servers = servers.filter(item => item.url !== server.url)
    persist()
    refresh()
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    // В поле адреса иногда вставляют текст кода из панели (DSHMOBILE1:…):
    // это не URL, но человек уже скопировал — ведём его тем же путём, что и сканер.
    const typed = urlInput.value.trim()
    if (typed.startsWith('DSHMOBILE1:') || typed.includes('/dsh-pair/claim')) {
      try {
        const scanned = classifyScannedCode(typed)
        if (scanned.kind === 'payload') {
          showStatus('Спариваю устройство…', 'info')
          void (async () => {
            const claim = await prepareClaim(scanned.payload, localStorage)
            remember({ url: `${scanned.payload.origin}/` })
            showStatus('Открываю подтверждение в панели…', 'info')
            await openUrl(claim.url)
          })().catch(fail)
          return
        }
        if (scanned.kind === 'legacy-claim') {
          remember({ url: `${scanned.origin}/` })
          showStatus('Код от старой панели — подключаюсь', 'info')
          void openUrl(scanned.url).catch(fail)
          return
        }
      } catch (error) {
        fail(error)
        return
      }
    }
    let target: ParsedServer
    try {
      target = parseServerInput(urlInput.value)
      remember(target)
    } catch (error) {
      fail(error)
      return
    }
    showStatus('Открываю харнес…', 'info')
    void connect(target, tokenInput.value).catch(fail)
  })

  const scanButton = byId<HTMLButtonElement>('scan')
  scanButton.addEventListener('click', () => {
    showStatus('Открываю сканер…', 'info')
    void scanQr().catch(fail)
  })

  if (servers.length > 0) {
    urlInput.value = servers[0].url
    showStatus('Выберите сохранённый сервер или введите новый адрес', 'info')
  }
  refresh()
}

main()
