import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The app is a thin shell: the Harness Host stays on the laptop or server and
 * the WebView loads that Host's ordinary `dsh web` GUI. The stored primary
 * Harness opens at launch, so navigation must be allowed to any authority.
 */
const config: CapacitorConfig = {
  appId: 'top.lidogenerator.dshmobile',
  appName: 'Lidgen 360 DSH Mobile',
  webDir: 'dist',
  server: {
    // Harness hosts may be plain-http on a LAN during bring-up.
    cleartext: true,
    // The launcher navigates to a user-supplied Host authority.
    allowNavigation: ['*'],
  },
  android: {
    allowMixedContent: true,
    // The phone screen (dsh-mobile-ui) shows its server entry only in the app.
    appendUserAgent: 'DSHMobile/1.8.0',
  },
}

export default config
