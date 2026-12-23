/**
 * DSH Mobile launcher.
 *
 * The launcher stores Harness endpoints and navigates the WebView to the chosen
 * one. Chat management, streaming, files, terminal, and settings are the
 * ordinary `dsh web` GUI; the app only supplies entry and storage.
 */
import './style.css'
import { Capacitor } from '@capacitor/core'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import { registerPlugin } from '@capacitor/core'

/** Нативный обмен token→cookie: см. AuthCookiePlugin.java. */
const AuthCookie = registerPlugin<{ exchange(options: { url: string }): Promise<{ ok: boolean; origin: string }> }>('AuthCookie')
/** Launcher → native configuration; unavailable in a plain browser. */
const MobileBridge = registerPlugin<{ setTrustedOrigins(options: { origins: string }): Promise<{ ok: boolean }> }>('MobileBridge')
import { classifyScannedCode, prepareClaim } from './pair'
import {
  candidateUrls,
  isPrivateHost,
  normalizeUrl,
  parseSavedServers,
  preferredAnswered,
  upsertServer,
  withAnswer,
  type ParsedServer,
  type SavedServer,
} from './servers'

const STORAGE_KEY = 'dsh-mobile.servers.v1'
const MAX_SERVERS = 10

/**
 * Pairing payload → saved entry target: the paired origin plus, when the panel
 * handed it over, the public address of the same Harness as a fallback.
 */
function withAlternative(origin: string, alt: string | undefined): { url: string; alt?: string } {
  const primary = `${origin.replace(/\/+$/, '')}/`
  if (alt === undefined || alt.trim() === '') return { url: primary }
  return { url: primary, alt: `${alt.trim().replace(/\/+$/, '')}/` }
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (node === null) throw new Error(`dsh-mobile: missing element #${id}`)
  return node as T
}

function loadServers(): SavedServer[] {
  try {
    // Хранилище может держать и старый формат (без alt/lastGood): разбор
    // дополняет запись, а не падает на ней.
    return parseSavedServers(localStorage.getItem(STORAGE_KEY))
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
  const normalized = normalizeUrl(url.toString())
  if (normalized === undefined) throw new Error('Некорректный адрес')
  return token === undefined ? { url: normalized } : { url: normalized, token }
}

function firstValue(barcodes: readonly { rawValue?: string }[]): string | undefined {
  for (const barcode of barcodes) {
    const value = barcode.rawValue
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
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
  // 04.12.2026: раньше здесь был Browser.open (Chrome Custom Tab). Токен-вход в
  // Custom Tab не доезжал до веб-приложения: сервер отвечал 401, потому что cookie
  // сессии оставалась в контексте Custom Tab, а не в WebView приложения. Проверено
  // на двух телефонах. Теперь вход идёт в собственном WebView приложения — там же
  // лежит cookie, поэтому следующие запросы авторизованы.
  if (Capacitor.isNativePlatform()) {
    window.location.assign(destination)
    return
  }
  window.location.assign(destination)
}

/**
 * Обменять token-URL на cookie до открытия GUI.
 *
 * В WebView cookie из ответа 303 не успевает примениться к следующему запросу —
 * сервер отдаёт 401 (проверено сниффером 04.12.2026). Нативный плагин делает
 * запрос сам и кладёт Set-Cookie в CookieManager до навигации.
 */
async function preAuth(destination: string): Promise<string> {
  const parsed = new URL(destination)
  if (!parsed.searchParams.has('token')) return destination
  const origin = `${parsed.protocol}//${parsed.host}/`
  try {
    await AuthCookie.exchange({ url: parsed.toString() })
  } catch {
    // Если плагин недоступен (старый билд/веб), идём как раньше — но тогда возможен 401.
  }
  return origin
}

async function connect(target: ParsedServer, tokenOverride: string): Promise<void> {
  const destination = destinationFor(target, tokenOverride)
  // В WebView cookie из ответа 303 на следующем запросе ещё не видна: сервер отдаёт 401.
  // Поэтому сначала явно забираем token запросом (cookie оседает в WebView), затем идём в GUI.
  const entry = await preAuth(destination)
  await openUrl(entry)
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
    empty.textContent = 'Серверов пока нет — добавьте первый'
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
    // Один харнес может жить на двух адресах: отмечаем тот, что отвечает.
    const candidates = candidateUrls(server)
    const answering = candidates.find(candidate => reachability.get(candidate) === 'up')
    const state = answering !== undefined
      ? 'up'
      : candidates.every(candidate => reachability.get(candidate) === 'down') ? 'down' : 'unknown'
    const mark = state === 'up' ? ' ●' : state === 'down' ? ' ○' : ''
    url.textContent = `${answering ?? server.url}${mark}`
    open.append(label, url)
    if (answering !== undefined && answering !== server.url) {
      const paired = document.createElement('span')
      paired.className = 'server-url'
      paired.textContent = `спарен как ${server.url}`
      open.append(paired)
    } else if (server.alt !== undefined) {
      const alt = document.createElement('span')
      alt.className = 'server-url'
      alt.textContent = `резерв: ${server.alt}`
      open.append(alt)
    }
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
  const app = byId<HTMLElement>('app')
  const urlInput = byId<HTMLInputElement>('server-url')
  const tokenInput = byId<HTMLInputElement>('server-token')
  const status = byId<HTMLParagraphElement>('status')
  const form = byId<HTMLFormElement>('connect-form')
  const bootStatus = byId<HTMLParagraphElement>('boot-status')
  const bootSpinner = byId<HTMLElement>('boot-spinner')
  const bootActions = byId<HTMLDivElement>('boot-actions')
  const settingsDone = byId<HTMLButtonElement>('settings-done')
  const onboardingSlot = byId<HTMLElement>('onboarding-slot')
  const settingsSlot = byId<HTMLElement>('settings-slot')

  let servers = loadServers()
  // Origins allowed to use the native voice bridge. Updated with every saved
  // server change so a foreign page in the WebView cannot open the microphone.
  const syncTrustedOrigins = (): void => {
    if (!Capacitor.isNativePlatform()) return
    const origins = new Set<string>()
    for (const server of servers) {
      for (const url of candidateUrls(server)) {
        try { origins.add(new URL(url).origin) } catch { /* unusable address */ }
      }
    }
    try {
      void MobileBridge.setTrustedOrigins({ origins: [...origins].join('\n') })
    } catch {
      /* old build without the bridge: voice falls back to the web path */
    }
  }
  // Reachability of each stored Harness: the settings list shows it before a tap.
  const reachability = new Map<string, 'unknown' | 'up' | 'down'>()

  const showStatus = (message: string, kind: 'error' | 'info'): void => {
    status.textContent = message
    status.dataset.kind = kind
  }

  const showBoot = (message: string, kind: 'error' | 'info'): void => {
    bootStatus.textContent = message
    bootStatus.dataset.kind = kind
    bootSpinner.hidden = kind === 'error'
  }

  const fail = (error: unknown): void => {
    showStatus(error instanceof Error ? error.message : 'Ошибка', 'error')
  }

  const persist = (): void => {
    servers = servers.slice(0, MAX_SERVERS)
    saveServers(servers)
    syncTrustedOrigins()
  }

  const primaryOf = (): SavedServer | undefined => servers.find(server => server.primary === true)

  const refresh = (): void => {
    renderServers(servers, selectSaved, deleteSaved, makePrimary, reachability)
    settingsDone.disabled = primaryOf() === undefined
  }

  /** Always exactly one primary while at least one server exists. */
  const ensurePrimary = (): void => {
    if (servers.length > 0 && !servers.some(server => server.primary === true)) {
      servers = servers.map((server, index) => (index === 0 ? { ...server, primary: true } : server))
      persist()
    }
  }

  /**
   * One screen at a time. The connect form is shared: it lives in the
   * onboarding view on first run and under «Подключить сервер» in settings.
   */
  const showView = (view: 'boot' | 'onboarding' | 'settings'): void => {
    app.dataset.view = view
    for (const section of document.querySelectorAll<HTMLElement>('.view')) {
      section.hidden = section.dataset.view !== view
    }
    const slot = view === 'settings' ? settingsSlot : view === 'onboarding' ? onboardingSlot : null
    if (slot !== null) slot.append(form)
    form.hidden = slot === null
  }

  /** One Harness is primary: it is the entry the launcher opens on launch. */
  const makePrimary = (server: SavedServer): void => {
    servers = servers.map(item => ({ ...item, primary: item.url === server.url }))
    persist()
    refresh()
    showStatus(`Основной сервер — ${server.label}`, 'info')
  }

  /**
   * Probe every stored Harness without reading the answer: a cross-origin
   * `no-cors` request only tells us the host answered at all, which is exactly
   * the "is it running" signal the launcher needs.
   */
  const probeOne = async (url: string, timeoutMs = 4000): Promise<boolean> => {
    try {
      await fetch(url, {
        mode: 'no-cors',
        signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
      })
      return true
    } catch {
      return false
    }
  }

  const probeServers = async (): Promise<void> => {
    const urls = new Set<string>()
    for (const server of servers) for (const url of candidateUrls(server)) urls.add(url)
    await Promise.all([...urls].map(async (url) => {
      reachability.set(url, (await probeOne(url)) ? 'up' : 'down')
    }))
    refresh()
  }

  /**
   * Save the Harness just paired or typed. A pairing code may hand over two
   * addresses of the same Harness — the primary and a public fallback — and both
   * stay on one entry. The server the owner just connected to becomes primary,
   * so the next launch opens it without asking.
   */
  const remember = (target: { url: string; alt?: string }): void => {
    servers = upsertServer(servers, target, Date.now())
    servers = servers.map((item, index) => (
      index === 0
        ? { ...item, primary: true }
        : (item.primary === true ? { ...item, primary: false } : item)
    ))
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
      remember(withAlternative(scanned.payload.origin, scanned.payload.altOrigin))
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

  /**
   * Адрес, который сейчас отвечает. Пробы идут параллельно: дома LAN отвечает
   * за миллисекунды, публичный адрес — чуть позже; из-за дома LAN в приоритете.
   */
  async function pickAnswered(candidates: readonly string[], timeoutMs = 2500): Promise<string | undefined> {
    const results = await Promise.all(candidates.map(async url => ({ url, up: await probeOne(url, timeoutMs) })))
    const answered = results.filter(result => result.up).map(result => result.url)
    return preferredAnswered(answered)
  }

  /**
   * Open a stored Harness. From the boot screen there is no form: a failure
   * shows «Повторить» and «Настройки» instead of the server chooser.
   */
  function openSaved(server: SavedServer, fromBoot = false): void {
    const candidates = candidateUrls(server)
    if (fromBoot) {
      showView('boot')
      bootActions.hidden = true
      showBoot(`Подключаюсь к ${server.label}…`, 'info')
    } else {
      showStatus(`Подключаюсь к ${server.label}…`, 'info')
    }
    void (async () => {
      // У одного харнеса бывает два адреса: LAN и публичный. Открываем тот,
      // что отвечает сейчас, и запоминаем его — иначе телефон вне дома просто
      // покажет ошибку страницы вместо чатов.
      const answered = await pickAnswered(candidates)
      if (answered === undefined) {
        for (const url of candidates) reachability.set(url, 'down')
        refresh()
        const message = `Ни один адрес не ответил: ${candidates.join(' и ')}. Проверьте, что харнес запущен и телефон в сети.`
        if (fromBoot) {
          bootActions.hidden = false
          showBoot(message, 'error')
        } else {
          showStatus(message, 'error')
        }
        return
      }
      servers = servers.map(item => (item === server ? withAnswer(item, answered, Date.now()) : item))
      persist()
      refresh()
      if (fromBoot) showBoot(`Харнес отвечает: ${answered}. Открываю…`, 'info')
      else showStatus(`Харнес отвечает: ${answered}`, 'info')
      await connect({ url: answered }, '')
    })().catch((error) => {
      if (fromBoot) {
        bootActions.hidden = false
        showBoot(error instanceof Error ? error.message : 'Ошибка подключения', 'error')
      } else {
        fail(error)
      }
    })
  }

  function selectSaved(server: SavedServer): void {
    servers = servers.map(item => ({ ...item, primary: item.url === server.url }))
    persist()
    refresh()
    openSaved(server)
  }

  function deleteSaved(server: SavedServer): void {
    servers = servers.filter(item => item.url !== server.url)
    if (servers.length > 0) ensurePrimary()
    persist()
    refresh()
    showStatus(servers.length === 0 ? 'Серверов не осталось — добавьте новый.' : 'Сервер удалён', 'info')
  }

  const openSettings = (): void => {
    showView('settings')
    showStatus('', 'info')
    refresh()
    void probeServers()
  }

  /** The launch screen only waits and then opens the primary; no chooser. */
  function startLaunch(): void {
    ensurePrimary()
    syncTrustedOrigins()
    refresh()
    const requestedSettings = new URLSearchParams(location.search).get('view') === 'settings' || location.hash === '#settings'
    if (requestedSettings) {
      openSettings()
      return
    }
    const primary = primaryOf()
    if (primary === undefined) {
      showView('onboarding')
      return
    }
    openSaved(primary, true)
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
            remember(withAlternative(scanned.payload.origin, scanned.payload.altOrigin))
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

  const bootRetry = byId<HTMLButtonElement>('boot-retry')
  bootRetry.addEventListener('click', () => {
    const primary = primaryOf()
    if (primary !== undefined) openSaved(primary, true)
    else showView('onboarding')
  })

  const bootSettings = byId<HTMLButtonElement>('boot-settings')
  bootSettings.addEventListener('click', openSettings)

  settingsDone.addEventListener('click', () => {
    const primary = primaryOf()
    if (primary !== undefined) openSaved(primary, true)
  })

  startLaunch()
}

main()
