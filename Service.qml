import QtQuick
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import "SnowModel.js" as SnowModel

// Persistent background service for Omarchy Snow (`neil.snow`).
// - Tracks Omarchy's active theme live and synthesizes theme-adapted snowflake sprites
// - Polls real-time snowfall & wind from Open-Meteo (using Omarchy's location or a custom city)
// - Renders click-through multi-monitor snowfall overlays via wlr-layer-shell
// - Exposes `omarchy-shell snow <command>` IPC for instant command-line / keybind control
Item {
  id: root

  property var shell: null

  readonly property string home: Quickshell.env("HOME")
  property string omarchyPath: Quickshell.env("OMARCHY_PATH") || "/usr/share/omarchy"
  readonly property string stateSettingsDir: home + "/.local/state/omarchy/settings"
  readonly property string settingsPath: stateSettingsDir + "/neil-snow.json"
  readonly property string omarchyWeatherLocPath: stateSettingsDir + "/weather.json"
  readonly property string userShellConfigPath: home + "/.config/omarchy/shell.json"
  readonly property string defaultShellConfigPath: omarchyPath + "/config/omarchy/shell.json"
  readonly property string userAgent: "omarchy-snow/1.0.1 (+https://github.com/omacom/omarchy)"

  // ---- Persisted user settings
  property string mode: "auto"          // auto | off | flurry | steady | heavy | blizzard
  property string snowLayer: "top"      // top | wallpaper
  property string driftMode: "surfaces" // surfaces | bottom | off
  property real snowOpacity: 0.85       // 0.2 .. 1.0
  property bool refreshEnabled: true
  property int refreshMinutes: 15
  property var customLocation: null     // { name, latitude, longitude, country } or null

  property bool _settingsLoaded: false
  property bool _omarchyLocationLoaded: false
  // Permission belongs to a single request chain. Disabling automatic checks
  // also invalidates in-flight requests so completion cannot start a follow-up.
  property bool _geoRequestActive: false
  property bool _geoRequestExplicit: false
  property bool _weatherRequestActive: false
  property bool _searchRequestActive: false
  property bool _pendingSearchExplicit: false

  // ---- Dock & desktop surface tracking
  property string _userShellRaw: ""
  property string _defaultShellRaw: ""
  readonly property var dockConfig: SnowModel.parseDockConfig(_userShellRaw, _defaultShellRaw)
  property int _surfaceRevision: 0

  // ---- Location state
  property var omarchyLocation: ({ name: "", latitude: null, longitude: null, country: "" })
  property var detectedLocation: ({ name: "", latitude: null, longitude: null, country: "" })
  property bool detectingLocation: false
  readonly property var activeLocation: SnowModel.effectiveLocation(customLocation, omarchyLocation, detectedLocation)
  readonly property bool hasLocationCoords: SnowModel.hasCoordinates(activeLocation)
  readonly property string locationLabel: activeLocation && activeLocation.name ? activeLocation.name : ""
  readonly property bool hasCustomLocation: SnowModel.hasCoordinates(customLocation)

  // ---- Live weather state
  property var weather: null
  property bool fetchingWeather: false
  property bool weatherError: false
  property real lastUpdatedMs: 0
  readonly property string lastUpdatedText: lastUpdatedMs > 0
    ? new Date(lastUpdatedMs).toLocaleTimeString(Qt.locale(Commons.I18n.formatLocale), Locale.ShortFormat)
    : ""

  // ---- Geocoding search state (for optional city picker in the popup)
  property var searchResults: []
  property bool searchingLocation: false
  property string _pendingSearchQuery: ""

  // ---- Unit detection (follows location country -> locale)
  readonly property string unitLocale: Quickshell.env("LC_ALL") || Quickshell.env("LC_MEASUREMENT") || Quickshell.env("LANG") || Qt.locale().name
  readonly property bool useImperial: SnowModel.shouldUseImperial(unitLocale, activeLocation ? activeLocation.country : "")

  // ---- Effective snow output
  readonly property string livePreset: (weather && weather.valid) ? weather.preset : "none"
  readonly property bool autoMotionSuppressed: mode === "auto" && Style.reduceMotion
  readonly property string effectivePreset: SnowModel.effectivePresetForMode(mode, livePreset, Style.reduceMotion)
  // Immediately hide and pause ambient motion; do not even animate its exit.
  readonly property bool effectPaused: sessionLocked || (Style.reduceMotion && !isManual)
  readonly property bool isSnowing: effectivePreset !== "none"
  readonly property bool isManual: mode !== "auto" && mode !== "off"
  readonly property bool sessionLocked: !!(shell && shell.sessionLocked)

  // ---- Live Omarchy theme-adapted snow palette & SVG sprites
  readonly property var snowPalette: SnowModel.deriveSnowPalette(
    String(Commons.Color.background),
    String(Commons.Color.foreground),
    String(Commons.Color.accent),
    String(Commons.Color.muted)
  )
  readonly property var snowSprites: SnowModel.buildSprites(snowPalette)

  // Keep PanelWindows mounted while snow is active OR drifts are gently melting away.
  property bool _anyScreenVisuallyActive: false
  property bool hasDrifts: false

  function _recomputeScreenActivity() {
    var active = false
    var drifts = false
    for (var i = 0; i < snowWindows.instances.length; i++) {
      var w = snowWindows.instances[i]
      if (w && w.fieldActive) active = true
      if (w && w.fieldHasDrifts) drifts = true
    }
    _anyScreenVisuallyActive = active
    hasDrifts = drifts
  }

  // ---- Desktop surface computation (dock + Hyprland windows + screen floor/bar)
  function _computeDockSlotCount() {
    var pinned = dockConfig && Array.isArray(dockConfig.pinned) ? dockConfig.pinned : []
    var seen = {}
    var count = 1 // Apps grid button slot
    var hasRegistry = typeof DesktopEntries !== "undefined" && DesktopEntries && DesktopEntries.applications

    for (var i = 0; i < pinned.length; i++) {
      var pid = pinned[i]
      if (!pid || seen[pid]) continue
      if (!hasRegistry || DesktopEntries.byId(pid)) {
        seen[pid] = true
        count++
      }
    }

    var toplevels = (typeof Hyprland !== "undefined" && Hyprland && Hyprland.toplevels)
      ? Hyprland.toplevels.values
      : []
    for (var j = 0; j < toplevels.length; j++) {
      var tl = toplevels[j]
      var wl = tl ? tl.wayland : null
      if (!wl || !wl.appId) continue
      var ws = tl.workspace
      var minimized = !!ws && String(ws.name || "") === "special:minimized"
      if (wl.parent && !minimized) continue
      if (!minimized && (!ws || !(ws.id >= 1))) continue

      var entry = hasRegistry ? DesktopEntries.heuristicLookup(wl.appId) : null
      if (!minimized && (!entry || entry.noDisplay)) continue
      var key = entry ? entry.id : String(wl.appId)
      if (!seen[key]) {
        seen[key] = true
        count++
      }
    }
    return count
  }

  function surfacesForScreen(screenObj, screenW, screenH) {
    // Establish reactive dependencies on surface revision, dock config, bar state, and style tokens.
    var _rev = root._surfaceRevision
    var _cfg = root.dockConfig
    var _barPos = (root.shell && root.shell.bar && root.shell.bar.position) ? String(root.shell.bar.position) : "top"
    var _barHidden = !!(root.shell && root.shell.bar && root.shell.bar.barHidden)
    var _barSize = (!_barHidden && root.shell && root.shell.bar && typeof root.shell.bar.barSizeFor === "function")
      ? Number(root.shell.bar.barSizeFor(screenObj ? screenObj.name : ""))
      : 0

    if (root.driftMode === "off" || !(screenW > 0) || !(screenH > 0)) return null

    var monitor = (screenObj && typeof Hyprland !== "undefined" && Hyprland)
      ? Hyprland.monitorFor(screenObj)
      : null
    var monIpc = monitor ? monitor.lastIpcObject : null
    var monX = (monIpc && isFinite(Number(monIpc.x))) ? Number(monIpc.x) : 0
    var monY = (monIpc && isFinite(Number(monIpc.y))) ? Number(monIpc.y) : 0
    var reserved = (monIpc && monIpc.reserved && monIpc.reserved.length >= 4)
      ? [monIpc.reserved[0], monIpc.reserved[1], monIpc.reserved[2], monIpc.reserved[3]]
      : [0, 0, 0, 0]
    var workspace = monitor ? monitor.activeWorkspace : null
    var workspaceId = workspace ? workspace.id : -1
    var specialObj = monIpc ? monIpc.specialWorkspace : null
    var specialName = (specialObj && specialObj.name) ? String(specialObj.name) : ""

    var toplevels = (typeof Hyprland !== "undefined" && Hyprland && Hyprland.toplevels)
      ? Hyprland.toplevels.values
      : []

    var occupied = false
    var fullscreenMode = 0
    var visibleWindows = []
    var presentWindows = {}

    for (var i = 0; i < toplevels.length; i++) {
      var tl = toplevels[i]
      if (!tl) continue
      var ws = tl.workspace
      var ipc = tl.lastIpcObject || {}
      var windowId = String(tl.address || ipc.address || ("w" + i))
      presentWindows["win:" + windowId] = true
      var wsId = ws ? ws.id : (ipc.workspace ? Number(ipc.workspace.id) : -1)
      var wsName = ws ? String(ws.name || "") : (ipc.workspace ? String(ipc.workspace.name || "") : "")

      if (wsId === workspaceId && workspaceId >= 1) {
        occupied = true
      }

      var onVisibleWorkspace = specialName
        ? (wsName === specialName)
        : (wsId === workspaceId && workspaceId >= 1)
      var isPinned = Boolean(ipc.pinned)

      if (!onVisibleWorkspace && !isPinned) continue
      if (ipc.mapped === false || ipc.hidden === true) continue

      var fs = Number(ipc.fullscreen) || 0
      if (fs > fullscreenMode) fullscreenMode = fs

      var rect = SnowModel.windowRect(ipc, monX, monY)
      if (!rect || rect.x + rect.width <= 0 || rect.x >= screenW
          || rect.y + rect.height <= 0 || rect.y >= screenH) continue

      rect.id = windowId
      rect.floating = Boolean(ipc.floating)
      rect.focusRank = isFinite(Number(ipc.focusHistoryID)) ? Number(ipc.focusHistoryID) : 9999
      rect.fullscreen = fs
      visibleWindows.push(rect)
    }

    var vis = _cfg ? _cfg.visibility : "first-app"
    var dockShowing = (vis !== "off")
      && (fullscreenMode === 0)
      && (specialName === "")
      && (vis === "always" || (vis === "first-app" && !occupied))
    var dockBg = _cfg ? _cfg.background : "auto"
    var shelfVisible = (dockBg === "glassy") || (dockBg === "auto" && occupied)

    var iconSize = Math.round(36 * Style.fontScale)
    var iconInset = Style.spacing.md
    var slotSize = iconSize + iconInset * 2

    var surfaces = SnowModel.computeSurfaces({
      driftMode: root.driftMode,
      snowLayer: root.snowLayer,
      screenWidth: screenW,
      screenHeight: screenH,
      reserved: reserved,
      barPosition: _barPos,
      barHidden: _barHidden,
      barSize: _barSize,
      fullscreenMode: fullscreenMode,
      dock: {
        showing: dockShowing,
        position: _cfg ? _cfg.position : "bottom",
        shelfVisible: shelfVisible,
        slotCount: dockShowing ? root._computeDockSlotCount() : 0,
        slotSize: slotSize,
        iconSize: iconSize,
        iconInset: iconInset,
        gap: Style.spacing.xs,
        sm: Style.spacing.sm,
        xxs: Style.spacing.xxs
      },
      windows: visibleWindows,
      cornerRadius: Style.cornerRadius
    })
    return { surfaces: surfaces, presentWindows: presentWindows }
  }

  // ---- Settings persistence
  function _saveSettings() {
    if (!_settingsLoaded) return
    var payload = SnowModel.serializeSettings({
      mode: mode,
      layer: snowLayer,
      drifts: driftMode,
      opacity: snowOpacity,
      refreshEnabled: refreshEnabled,
      refreshMinutes: refreshMinutes,
      customLocation: customLocation
    })
    settingsFile.setText(payload)
  }

  function _applyLoadedSettings(raw) {
    var s = SnowModel.parseSettings(raw)
    mode = s.mode
    snowLayer = s.layer
    driftMode = s.drifts
    snowOpacity = s.opacity
    refreshEnabled = s.refreshEnabled
    refreshMinutes = s.refreshMinutes
    customLocation = s.customLocation
    _settingsLoaded = true
    Qt.callLater(refreshIfNeeded)
  }

  // ---- Public control API (used by BarWidget & ShellIpc)
  function setMode(nextMode) {
    var m = String(nextMode || "").toLowerCase().trim()
    if (SnowModel.VALID_MODES.indexOf(m) === -1) return false
    mode = m
    _saveSettings()
    if (m === "auto" && !weather) refreshIfNeeded()
    return true
  }

  function toggleSnow() {
    if (isSnowing) {
      // If manually snowing, return to Live (Auto) if live isn't snowing, otherwise Off.
      if (isManual && livePreset === "none") setMode("auto")
      else setMode("off")
    } else {
      // Instant cozy snow-day!
      setMode("steady")
    }
  }

  function setLayer(nextLayer) {
    var l = String(nextLayer || "").toLowerCase().trim()
    if (SnowModel.VALID_LAYERS.indexOf(l) === -1) return false
    snowLayer = l
    _saveSettings()
    return true
  }

  function setDriftMode(nextMode) {
    var d = String(nextMode || "").toLowerCase().trim()
    if (SnowModel.VALID_DRIFTS.indexOf(d) === -1) return false
    driftMode = d
    _saveSettings()
    _surfaceRevision++
    return true
  }

  function clearDrifts() {
    for (var i = 0; i < snowWindows.instances.length; i++) {
      var w = snowWindows.instances[i]
      if (w) w.clearFieldDrifts()
    }
  }

  function setSnowOpacity(value) {
    snowOpacity = Number(SnowModel.clamp(value, 0.2, 1.0).toFixed(2))
    _saveSettings()
  }

  function setRefreshEnabled(enabled) {
    refreshEnabled = !!enabled
    _saveSettings()
    if (refreshEnabled) refreshIfNeeded()
  }

  onRefreshEnabledChanged: if (!refreshEnabled) _cancelNetworkRequests()

  function _networkAllowed(explicit) {
    // Never begin even a startup request before the persisted choice loads.
    return _settingsLoaded && (refreshEnabled || explicit === true)
  }

  function _cancelNetworkRequests() {
    // Invalidate first: a stopped process can still deliver completion signals.
    _geoRequestActive = false
    _geoRequestExplicit = false
    _weatherRequestActive = false
    _searchRequestActive = false
    _pendingSearchExplicit = false
    _pendingSearchQuery = ""
    geocodeDebounce.stop()
    geoProc.running = false
    weatherProc.running = false
    geocodeProc.running = false
    detectingLocation = false
    fetchingWeather = false
    searchingLocation = false
    searchResults = []
  }

  function setCustomLocation(loc) {
    if (!loc || !SnowModel.hasCoordinates(loc)) {
      customLocation = null
    } else {
      customLocation = {
        name: SnowModel.sanitizeText(loc.name || "", 80),
        latitude: Number(Number(loc.latitude).toFixed(4)),
        longitude: Number(Number(loc.longitude).toFixed(4)),
        country: SnowModel.countryCode(loc.country || "")
      }
    }
    searchResults = []
    _saveSettings()
    Qt.callLater(refreshIfNeeded)
  }

  function clearCustomLocation() {
    setCustomLocation(null)
  }

  function searchLocations(query, explicit) {
    var clean = SnowModel.sanitizeText(query || "", 60)
    if (clean.length < 2 || !_networkAllowed(explicit)) {
      _pendingSearchQuery = ""
      _pendingSearchExplicit = false
      _searchRequestActive = false
      searchResults = []
      searchingLocation = false
      geocodeDebounce.stop()
      geocodeProc.running = false
      return
    }
    _pendingSearchQuery = clean
    _pendingSearchExplicit = explicit === true
    searchingLocation = true
    geocodeDebounce.restart()
  }

  function _runGeocodeSearch() {
    if (!_pendingSearchQuery || _pendingSearchQuery.length < 2 || !_networkAllowed(_pendingSearchExplicit)) {
      searchingLocation = false
      return
    }
    if (geocodeProc.running) {
      _searchRequestActive = false
      geocodeProc.running = false
      geocodeDebounce.restart()
      return
    }
    var url = "https://geocoding-api.open-meteo.com/v1/search?name="
      + encodeURIComponent(_pendingSearchQuery)
      + "&count=5&language=en&format=json"
    geocodeProc.command = [
      "curl", "-fsS", "--max-time", "5", "--max-filesize", "65536",
      "-A", root.userAgent, url
    ]
    _searchRequestActive = true
    geocodeProc.running = true
  }

  function detectLocation(explicit) {
    if (!_networkAllowed(explicit) || geoProc.running) return
    _geoRequestActive = true
    _geoRequestExplicit = explicit === true
    detectingLocation = true
    geoProc.running = true
  }

  function refreshIfNeeded() {
    if (!_networkAllowed(false)) return
    // Use an existing Omarchy location before falling back to IP geolocation.
    if (!hasCustomLocation && !_omarchyLocationLoaded) return
    refreshWeather(false)
  }

  function refreshWeather(explicit) {
    if (!_networkAllowed(explicit)) return
    if (!hasLocationCoords) {
      detectLocation(explicit)
      return
    }
    if (weatherProc.running) return
    _weatherRequestActive = true
    fetchingWeather = true
    weatherError = false
    var lat = activeLocation.latitude
    var lon = activeLocation.longitude
    var url = "https://api.open-meteo.com/v1/forecast"
      + "?latitude=" + encodeURIComponent(String(lat))
      + "&longitude=" + encodeURIComponent(String(lon))
      + "&current=temperature_2m,weather_code,snowfall,wind_speed_10m,wind_direction_10m,is_day"
      + "&timezone=auto"
    weatherProc.command = [
      "curl", "-fsS", "--max-time", "6", "--max-filesize", "65536",
      "-A", root.userAgent, url
    ]
    weatherProc.running = true
  }

  function statusJson() {
    return JSON.stringify({
      mode: mode,
      effectivePreset: effectivePreset,
      isSnowing: isSnowing,
      layer: snowLayer,
      drifts: driftMode,
      hasDrifts: hasDrifts,
      opacity: snowOpacity,
      themeMode: snowPalette.isLight ? "light" : "dark",
      location: locationLabel,
      livePreset: livePreset,
      autoMotionSuppressed: autoMotionSuppressed,
      refreshEnabled: refreshEnabled,
      weather: weather
    })
  }

  // ---- Persistence & Omarchy weather.json watchers
  FileView {
    id: settingsFile
    path: root.settingsPath
    watchChanges: false
    printErrors: false
    onLoaded: root._applyLoadedSettings(text())
    onLoadFailed: root._applyLoadedSettings("")
  }

  FileView {
    id: omarchyLocationFile
    path: root.omarchyWeatherLocPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.omarchyLocation = SnowModel.parseLocationFile(text())
      root._omarchyLocationLoaded = true
      if (!root.hasCustomLocation) root.refreshIfNeeded()
    }
    onLoadFailed: {
      root.omarchyLocation = SnowModel.parseLocationFile("")
      root._omarchyLocationLoaded = true
      if (!root.hasCustomLocation) root.refreshIfNeeded()
    }
  }

  FileView {
    id: defaultShellConfigFile
    path: root.defaultShellConfigPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: { root._defaultShellRaw = text(); root._surfaceRevision++ }
    onLoadFailed: { root._defaultShellRaw = ""; root._surfaceRevision++ }
  }

  FileView {
    id: userShellConfigFile
    path: root.userShellConfigPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: { root._userShellRaw = text(); root._surfaceRevision++ }
    onLoadFailed: { root._userShellRaw = ""; root._surfaceRevision++ }
  }

  // Refresh surface geometry whenever Hyprland windows, workspaces, or fullscreen states change.
  Connections {
    target: Hyprland
    function onRawEvent(event) {
      if (root.effectPaused || root.driftMode === "off" || (!root.isSnowing && !root._anyScreenVisuallyActive)) return
      var name = event ? String(event.name || "") : ""
      switch (name) {
      case "openwindow": case "closewindow": case "movewindow": case "movewindowv2":
      case "activewindowv2": case "workspace": case "workspacev2": case "focusedmon":
      case "focusedmonv2": case "changefloatingmode": case "fullscreen":
      case "activespecial": case "activespecialv2": case "pin":
      case "moveintogroup": case "moveoutofgroup": case "configreloaded":
        hyprSurfaceDebounce.restart()
        break
      }
    }
  }

  Timer {
    id: hyprSurfaceDebounce
    interval: 80
    repeat: false
    onTriggered: {
      Hyprland.refreshMonitors()
      Hyprland.refreshWorkspaces()
      Hyprland.refreshToplevels()
      hyprSurfaceSettle.restart()
    }
  }

  Timer {
    id: hyprSurfaceSettle
    interval: 60
    repeat: false
    onTriggered: root._surfaceRevision++
  }

  // Tiled desktops need only an occasional check between compositor events.
  readonly property bool _hasActiveFloatingWindows: {
    var _rev = root._surfaceRevision
    if (typeof Hyprland === "undefined" || !Hyprland || !Hyprland.toplevels || !Hyprland.monitors) return false
    var activeWs = {}
    var mons = Hyprland.monitors.values
    for (var m = 0; m < mons.length; m++) {
      var ws = mons[m] ? mons[m].activeWorkspace : null
      if (ws && ws.id >= 1) activeWs[ws.id] = true
    }
    var tls = Hyprland.toplevels.values
    for (var i = 0; i < tls.length; i++) {
      var tl = tls[i]
      if (!tl) continue
      var ipc = tl.lastIpcObject || {}
      if (!ipc.floating || ipc.mapped === false || ipc.hidden === true) continue
      var wsId = tl.workspace ? tl.workspace.id : (ipc.workspace ? Number(ipc.workspace.id) : -1)
      if (activeWs[wsId] || ipc.pinned) return true
    }
    return false
  }

  // lastIpcObject changes drive the surface binding directly. Only request
  // per-frame geometry while a window is actually moving. No subprocesses.
  Timer {
    id: windowGeometrySync
    property int fastFrames: 0
    interval: fastFrames > 0 ? 16 : (root._hasActiveFloatingWindows ? 56 : 1200)
    repeat: true
    running: !root.effectPaused && root.driftMode === "surfaces" && root.snowLayer === "top"
      && (root.isSnowing || root._anyScreenVisuallyActive)
    onTriggered: {
      if (fastFrames > 0) fastFrames--
      Hyprland.refreshToplevels()
    }
  }

  onIsSnowingChanged: if (isSnowing && driftMode !== "off") hyprSurfaceDebounce.restart()

  // ---- Network processes (fixed HTTPS URLs, bounded sizes, argv-only — no shell)
  Process {
    id: geoProc
    command: ["curl", "-fsS", "--max-time", "5", "--max-filesize", "8192", "-A", root.userAgent, "https://geo.omarchy.org/"]
    stdout: StdioCollector {
      onStreamFinished: {
        if (!root._geoRequestActive) return
        var explicit = root._geoRequestExplicit
        root._geoRequestActive = false
        root._geoRequestExplicit = false
        root.detectingLocation = false
        if (!root._networkAllowed(explicit)) return
        var parsed = SnowModel.parseLocationFile(text)
        if (SnowModel.hasCoordinates(parsed)) {
          root.detectedLocation = parsed
          root.refreshWeather(explicit)
        } else {
          root.weatherError = true
        }
      }
    }
    onExited: function(exitCode) {
      if (exitCode !== 0 && root._geoRequestActive) {
        root._geoRequestActive = false
        root._geoRequestExplicit = false
        root.detectingLocation = false
        root.weatherError = true
      }
    }
  }

  Process {
    id: weatherProc
    stdout: StdioCollector {
      onStreamFinished: {
        if (!root._weatherRequestActive) return
        root._weatherRequestActive = false
        root.fetchingWeather = false
        var parsed = SnowModel.classifyWeather(text)
        if (parsed && parsed.valid) {
          root.weather = parsed
          root.weatherError = false
          root.lastUpdatedMs = Date.now()
        } else {
          root.weatherError = true
        }
      }
    }
    onExited: function(exitCode) {
      if (exitCode !== 0 && root._weatherRequestActive) {
        root._weatherRequestActive = false
        root.fetchingWeather = false
        root.weatherError = true
      }
    }
  }

  Process {
    id: geocodeProc
    stdout: StdioCollector {
      onStreamFinished: {
        if (!root._searchRequestActive) return
        root._searchRequestActive = false
        root.searchingLocation = false
        root.searchResults = SnowModel.parseGeocodingResults(text)
      }
    }
    onExited: function(exitCode) {
      if (exitCode !== 0 && root._searchRequestActive) {
        root._searchRequestActive = false
        root.searchingLocation = false
        root.searchResults = []
      }
    }
  }

  Timer {
    id: geocodeDebounce
    interval: 320
    repeat: false
    onTriggered: root._runGeocodeSearch()
  }

  // Periodic live weather check (only active when user enables live weather checks).
  Timer {
    id: weatherTimer
    interval: Math.max(5, root.refreshMinutes) * 60 * 1000
    running: root._settingsLoaded && root.refreshEnabled
    repeat: true
    onTriggered: root.refreshIfNeeded()
  }

  // ---- Command-line / keybind IPC: `omarchy-shell snow <command>`
  ShellIpc {
    target: "snow"

    function auto(): string { root.setMode("auto"); return "auto" }
    function off(): string { root.setMode("off"); return "off" }
    function flurry(): string { root.setMode("flurry"); return "flurry" }
    function steady(): string { root.setMode("steady"); return "steady" }
    function heavy(): string { root.setMode("heavy"); return "heavy" }
    function blizzard(): string { root.setMode("blizzard"); return "blizzard" }
    function toggle(): string { root.toggleSnow(); return root.effectivePreset }
    function refresh(): string { root.refreshWeather(true); return "ok" }
    function status(): string { return root.statusJson() }

    function mode(name: string): string {
      return root.setMode(name) ? root.mode : "invalid"
    }

    function layer(name: string): string {
      return root.setLayer(name) ? root.snowLayer : "invalid"
    }

    function drifts(name: string): string {
      return root.setDriftMode(name) ? root.driftMode : "invalid"
    }

    function clear(): string {
      root.clearDrifts()
      return "ok"
    }

    function opacity(value: string): string {
      var n = parseFloat(value)
      if (!isFinite(n)) return "invalid"
      root.setSnowOpacity(n)
      return String(root.snowOpacity)
    }
  }

  // ---- Click-through multi-monitor snow overlays
  Variants {
    id: snowWindows
    model: Quickshell.screens

    PanelWindow {
      id: snowWin
      required property var modelData
      readonly property bool fieldActive: snowField.visuallyActive
      readonly property bool fieldHasDrifts: snowField.hasDrifts
      function clearFieldDrifts() { snowField.clearDrifts() }

      screen: modelData
      visible: !root.effectPaused && (root.isSnowing || snowField.visuallyActive)
      anchors { top: true; bottom: true; left: true; right: true }
      color: "transparent"

      WlrLayershell.namespace: "neil-snow"
      WlrLayershell.layer: root.snowLayer === "wallpaper" ? WlrLayer.Bottom : WlrLayer.Top
      WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
      exclusionMode: ExclusionMode.Ignore

      // Empty input region: 100% click-through on Wayland so snow never
      // intercepts clicks, drags, or scrolling on any window or the bar.
      mask: Region {}

      onFieldActiveChanged: root._recomputeScreenActivity()
      onFieldHasDriftsChanged: root._recomputeScreenActivity()

      SnowField {
        id: snowField
        anchors.fill: parent
        preset: root.effectivePreset
        userOpacity: root.snowOpacity
        liveWindBias: (root.weather && root.weather.valid) ? root.weather.liveWindBias : 0.35
        useLiveWind: root.mode === "auto" && !!(root.weather && root.weather.valid)
        paused: root.effectPaused
        sprites: root.snowSprites
        palette: root.snowPalette
        driftsEnabled: root.driftMode !== "off"
        onWindowMoved: windowGeometrySync.fastFrames = 14
        surfaceLayout: root.surfacesForScreen(snowWin.modelData, snowField.width, snowField.height)
      }
    }
  }
}
