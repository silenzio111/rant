{
  const invoke = (name, args) => window.__TAURI__.core.invoke(name, args)
  const imageData = (bytes) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',', 2)[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([bytes]))
  })
  const onDesktop = (name, listener) => {
    const receive = (event) => listener(event.detail)
    window.addEventListener(name, receive)
    return () => window.removeEventListener(name, receive)
  }
  const send = (name, args) => { void invoke(name, args).catch(() => {}) }
  const onPopup = (key, listener) => {
    let previous
    return onDesktop('rant:request-popup-state', (state) => {
      const identity = key === 'wanted' ? state.wantedRevision : JSON.stringify(state[key])
      if (identity === previous) return
      previous = identity
      listener(state[key])
    })
  }
  const bridge = {
    platform: 'darwin',
    nativeDropPaths: true,
    onFullScreenChange: (listener) => {
      let revision = 0
      const update = () => {
        const current = ++revision
        invoke('title_bar_fullscreen').then((fullScreen) => {
          if (current === revision) listener(fullScreen)
        }).catch(() => {})
      }
      update()
      window.addEventListener('resize', update)
      return () => {
        revision++
        window.removeEventListener('resize', update)
      }
    },
    compactTitleBar: (compact) => send('title_bar_compact', { compact }),
    dragTitleBar: () => send('title_bar_drag'),
    getCoreEndpoint: () => invoke('get_core_endpoint').catch(() => null),
    backendLocation: () => invoke('backend_location'),
    backendAccess: () => invoke('backend_access'),
    setBackendLocation: (location) => invoke('backend_location_set', { location }),
    putDropped: (path) => invoke('put_dropped', { path }),
    pickFolder: (defaultPath, title) => invoke('pick_folder', { defaultPath, title }),
    pickPlugin: (kind) => invoke('pick_plugin', { kind }).catch(() => null),
    appVersion: () => invoke('app_version'),
    setLanguage: (locale) => invoke('set_language', { locale }),
    setTheme: (theme) => invoke('set_theme', { theme }),
    wallpaperGet: () => invoke('wallpaper_get'),
    wallpaperPick: () => invoke('wallpaper_pick', { locale: document.documentElement?.lang }),
    wallpaperSetBytes: async (bytes) => invoke('wallpaper_set_bytes', { data: await imageData(bytes) }),
    wallpaperClear: () => invoke('wallpaper_clear'),
    visualizationCreate: (document) => invoke('visualization_create', { document }),
    visualizationRemove: (url) => invoke('visualization_remove', { url }).catch(() => {}),
    pluginPageCreate: (files) => invoke('plugin_page_create', { files }),
    pluginPageRemove: (url) => invoke('plugin_page_remove', { url }).catch(() => {}),
    previewHost: window.__RANT_PREVIEW_HOST,
    previewCreate: (path) => invoke('preview_create', { path }),
    previewRemove: (url) => invoke('preview_remove', { url }).catch(() => {}),
    browserPreviewCreate: (path, conversationId) => invoke('browser_preview_create', { path, conversationId }),
    openFile: (path) => invoke('open_file', { path }).then(() => '', String),
    revealFile: (candidates) => invoke('reveal_file', { candidates }).catch(() => null),
    openWithApps: () => invoke('open_with_apps').catch(() => []),
    openWith: (path, app) => invoke('open_with', { path, app }).then(() => '', String),
    browserStage: (tabId, bounds) => invoke('browser_stage', { tabId, bounds }),
    browserOccluded: (occluded) => invoke('browser_occluded', { occluded }).catch(() => {}),
    browserHomepage: () => invoke('browser_homepage'),
    bookmarkSources: () => invoke('bookmark_sources'),
    readBookmarks: (id) => invoke('bookmark_read', { id }),
    pickBookmarksFile: () => invoke('bookmark_pick_html', { locale: document.documentElement?.lang }),
    onBrowserFocused: (listener) => {
      const receive = (event) => listener(event.detail)
      window.addEventListener('rant:browser-focused', receive)
      return () => window.removeEventListener('rant:browser-focused', receive)
    },
    onBrowserPopup: (listener) => {
      const receive = (event) => listener(event.detail)
      window.addEventListener('rant:browser-popup', receive)
      return () => window.removeEventListener('rant:browser-popup', receive)
    },
    syncBrowserShortcuts: (bindings) => send('browser_shortcuts', { bindings }),
    onBrowserShortcut: (listener) => onDesktop('rant:browser-shortcut', listener),
    openPanelWindow: (kind, commands) => invoke('panel_window_open', { kind, commands, locale: document.documentElement?.lang }),
    focusPanelWindow: (kind) => invoke('panel_window_focus', { kind }),
    closePanelWindow: (kind) => invoke('panel_window_close', { kind }),
    sendPanelCommand: (kind, command) => send('panel_window_command', { kind, command }),
    onPanelWindows: (listener) => onDesktop('rant:panel-windows', listener),
    onPanelCommand: (listener) => onDesktop('rant:panel-command', listener),
    dockPanelWindow: ({ docked, ...handoff }) => send('panel_window_handoff', { handoff, docked: true }),
    hidePanelWindow: (handoff) => send('panel_window_handoff', { handoff, docked: false }),
    onPanelRequestClose: (listener) => onDesktop('rant:panel-request-close', listener),
    panelHostReady: () => send('panel_host_ready'),
    panelWindowReady: () => send('panel_window_ready'),
    panelReceipt: (receipt) => send('panel_receipt', receipt),
    sendPanelQuote: (action) => invoke('panel_deliver', { action, kind: 'quote' }),
    sendPanelBrowserContext: (action) => invoke('panel_deliver', { action, kind: 'browser-context' }),
    forwardPanelShortcut: (shortcut) => send('panel_shortcut', { shortcut }),
    onPanelShortcut: (listener) => onDesktop('rant:panel-shortcut', listener),
    notify: (notice) => invoke('notify', { notice }).catch(() => {}),
    setBadge: (count) => invoke('set_badge', { count }).catch(() => {}),
    onNotificationClick: (listener) => onDesktop('rant:notification-click', listener),
    notificationReady: () => send('notification_ready'),
    requestPopup: (wanted) => invoke('request_popup_wanted', { wanted }),
    requestPopupDefaultMode: () => invoke('request_popup_default_mode'),
    requestPopupMode: (mode) => invoke('request_popup_mode', { mode }),
    requestPopupAttention: (unseen) => send('request_popup_attention', { unseen }),
    requestPopupReady: () => send('request_popup_ready'),
    onRequestPopupWanted: (listener) => onPopup('wanted', listener),
    onRequestPopupAttention: (listener) => onPopup('unseen', listener),
    onRequestPopupGeometry: (listener) => onPopup('geometry', listener),
    requestPopupLayout: (layout) => {
      const bounds = layout.visible ? document.querySelector('.island')?.getBoundingClientRect() : null
      send('request_popup_layout', {
        ...layout,
        hitArea: bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null
      })
    },
    openFromRequestPopup: (target) => invoke('request_popup_open', { target }),
    updateState: () => invoke('update_state'),
    checkForUpdate: () => invoke('update_action', { action: { kind: 'check' } }),
    installUpdate: () => invoke('update_action', { action: { kind: 'install' } }),
    skipUpdate: (version) => invoke('update_action', { action: { kind: 'skip', version } }),
    setUpdateAutomatic: (value) => invoke('update_action', { action: { kind: 'automatic', value } }),
    setUpdatePrerelease: (value) => invoke('update_action', { action: { kind: 'prerelease', value } }),
    onUpdate: (listener) => onDesktop('rant:update', listener)
  }
  Object.defineProperty(window, 'antumi', { value: Object.freeze(bridge) })
}
