const assert = require("node:assert/strict")
const SnowModel = require("../SnowModel.js")

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log("  PASS", name)
}

console.log("Running Omarchy Snow model & UI safety tests...")

// ------------------------------------------------------------ UI Safety & Sanitization
test("sanitizeText neutralizes HTML img tracker and markup payloads", () => {
  const payload = 'Reykjavik <img src="https://example.invalid/tracker"> <b>Storm</b>'
  const clean = SnowModel.sanitizeText(payload)
  assert.equal(clean, "Reykjavik Storm")
  assert.equal(clean.includes("<"), false)
  assert.equal(clean.includes(">"), false)
})

test("sanitizeText strips unclosed angle brackets and control chars", () => {
  const clean = SnowModel.sanitizeText("Aspen\x00\x07\n<script\talert(1)>", 100)
  assert.equal(clean, "Aspen")
})

test("sanitizeText enforces max length bound", () => {
  const huge = "A".repeat(500)
  assert.equal(SnowModel.sanitizeText(huge, 60).length, 60)
  assert.equal(SnowModel.sanitizeText(huge).length, 160)
})

test("parseLocationFile rejects oversized/invalid payloads and sanitizes name", () => {
  const malicious = JSON.stringify({
    name: 'Tromso <img src="https://example.invalid/x.png">',
    latitude: 69.6492,
    longitude: 18.9553,
    country: "no"
  })
  const parsed = SnowModel.parseLocationFile(malicious)
  assert.equal(parsed.name, "Tromso")
  assert.equal(parsed.country, "NO")
  assert.equal(SnowModel.hasCoordinates(parsed), true)

  const outOfRange = SnowModel.parseLocationFile(JSON.stringify({ name: "Nowhere", latitude: 120, longitude: 10 }))
  assert.equal(SnowModel.hasCoordinates(outOfRange), false)

  const oversized = " ".repeat(10000)
  assert.equal(SnowModel.hasCoordinates(SnowModel.parseLocationFile(oversized)), false)
})

test("parseGeocodingResults sanitizes names and caps list size", () => {
  const raw = JSON.stringify({
    results: Array.from({ length: 12 }, (_, i) => ({
      name: `City<b>${i}</b>`,
      admin1: '<img src="x">Region',
      country: "Japan",
      country_code: "jp",
      latitude: 43.06,
      longitude: 141.35
    }))
  })
  const results = SnowModel.parseGeocodingResults(raw)
  assert.equal(results.length, 6)
  assert.equal(results[0].name, "City0")
  assert.equal(results[0].description, "Region, Japan")
  assert.equal(results[0].country, "JP")
})

// ------------------------------------------------------------ Weather -> Snow Classification
test("classifyWeather distinguishes clear, flurry, steady, heavy, and blizzard", () => {
  const clear = SnowModel.classifyWeather({
    current: { weather_code: 0, snowfall: 0, temperature_2m: 8.2, wind_speed_10m: 10, wind_direction_10m: 180, is_day: 1 }
  })
  assert.equal(clear.snowing, false)
  assert.equal(clear.preset, "none")
  assert.equal(clear.conditionKey, "condition.clear")

  const flurry = SnowModel.classifyWeather({
    current: { weather_code: 71, snowfall: 0.12, temperature_2m: -1.4, wind_speed_10m: 8, wind_direction_10m: 270, is_day: 1 }
  })
  assert.equal(flurry.snowing, true)
  assert.equal(flurry.preset, "flurry")
  assert.ok(flurry.liveWindBias > 0, "west wind (270°) drifts right (+x)")

  const steady = SnowModel.classifyWeather({
    current: { weather_code: 73, snowfall: 0.65, temperature_2m: -3.0, wind_speed_10m: 14, wind_direction_10m: 90, is_day: 1 }
  })
  assert.equal(steady.snowing, true)
  assert.equal(steady.preset, "steady")
  assert.ok(steady.liveWindBias < 0, "east wind (90°) drifts left (-x)")

  const heavy = SnowModel.classifyWeather({
    current: { weather_code: 75, snowfall: 1.8, temperature_2m: -6.0, wind_speed_10m: 18, wind_direction_10m: 240, is_day: 0 }
  })
  assert.equal(heavy.preset, "heavy")

  const blizzard = SnowModel.classifyWeather({
    current: { weather_code: 75, snowfall: 2.4, temperature_2m: -12.0, wind_speed_10m: 44, wind_direction_10m: 290, is_day: 0 }
  })
  assert.equal(blizzard.preset, "blizzard")
  assert.equal(blizzard.conditionKey, "condition.blizzard")
})

test("classifyWeather rejects malformed or oversized payloads", () => {
  assert.equal(SnowModel.classifyWeather("not json"), null)
  assert.equal(SnowModel.classifyWeather("{}"), null)
  assert.equal(SnowModel.classifyWeather("x".repeat(SnowModel.MAX_RESPONSE_BYTES + 10)), null)
})

// ------------------------------------------------------------ Theme-Adaptive Palette & Sprites
test("deriveSnowPalette adapts to dark themes (Tokyo Night, Gruvbox, Rose Pine)", () => {
  const tokyo = SnowModel.deriveSnowPalette("#1a1b26", "#c0caf5", "#7aa2f7", "#565f89")
  assert.equal(tokyo.isLight, false)
  assert.match(tokyo.core, /^#[0-9a-f]{6}$/)
  assert.match(tokyo.glint, /^#[0-9a-f]{6}$/)

  const gruvbox = SnowModel.deriveSnowPalette("#282828", "#ebdbb2", "#d79921", "#928374")
  assert.equal(gruvbox.isLight, false)
  assert.notEqual(tokyo.glint, gruvbox.glint, "accent tint follows each theme")
})

test("deriveSnowPalette adapts to light themes (Catppuccin Latte, Flexoki Light)", () => {
  const latte = SnowModel.deriveSnowPalette("#eff1f5", "#4c4f69", "#1e66f5", "#8c8fa1")
  assert.equal(latte.isLight, true)
  assert.equal(latte.core, "#ffffff")
  // On light themes, rim must be significantly darker than pure white for crisp readability.
  const rimLuma = SnowModel.relativeLuminance(SnowModel.parseHexColor(latte.rim))
  assert.ok(rimLuma < 0.35, `expected readable frost rim luminance < 0.35, got ${rimLuma}`)
  assert.ok(latte.rimOpacity >= 0.35)
})

test("buildSprites generates 5 valid theme-adapted SVG data URIs for both dark & light themes", () => {
  for (const pal of [
    SnowModel.deriveSnowPalette("#1a1b26", "#c0caf5", "#7aa2f7", "#565f89"),
    SnowModel.deriveSnowPalette("#eff1f5", "#4c4f69", "#1e66f5", "#8c8fa1")
  ]) {
    const sprites = SnowModel.buildSprites(pal)
    assert.equal(sprites.length, 5)
    for (const uri of sprites) {
      assert.ok(uri.startsWith("data:image/svg+xml;utf8,"))
      const decoded = decodeURIComponent(uri.slice("data:image/svg+xml;utf8,".length))
      assert.ok(decoded.startsWith("<svg "))
      assert.ok(decoded.endsWith("</svg>"))
      assert.ok(!decoded.includes("undefined"), "no undefined color tokens in SVG")
      assert.ok(!decoded.includes("NaN"), "no NaN geometry in SVG")
    }
  }
})

// ------------------------------------------------------------ Presets & Settings
test("presetConfig scales density and flake size naturally from flurry to steady to blizzard", () => {
  const flurry = SnowModel.presetConfig("flurry")
  const steady = SnowModel.presetConfig("steady")
  const heavy = SnowModel.presetConfig("heavy")
  const blizzard = SnowModel.presetConfig("blizzard")

  assert.ok(flurry.density < steady.density)
  assert.ok(steady.density < heavy.density)
  assert.ok(heavy.density < blizzard.density)
  assert.ok(steady.maxSize > flurry.maxSize, "steady snow-day has bigger fluffy flakes")
  assert.equal(SnowModel.flakeCountForScreen("none", 1920, 1080), 0)
  assert.ok(SnowModel.flakeCountForScreen("steady", 2560, 1440, 220) <= 220)
})

test("parseSettings validates mode, layer, drifts, opacity, and customLocation safely", () => {
  const bad = SnowModel.parseSettings(JSON.stringify({
    mode: "tornado",
    layer: "evil",
    drifts: "blizzard-pile",
    opacity: 99,
    refreshMinutes: 1,
    customLocation: { name: "<b>Sapporo</b>", latitude: 43.0618, longitude: 141.3545, country: "jp" }
  }))
  assert.equal(bad.mode, "auto")
  assert.equal(bad.layer, "top")
  assert.equal(bad.drifts, "surfaces")
  assert.equal(bad.opacity, 1.0)
  assert.equal(bad.refreshMinutes, 5)
  assert.equal(bad.customLocation.name, "Sapporo")
  assert.equal(bad.customLocation.country, "JP")

  const bottom = SnowModel.parseSettings(JSON.stringify({ drifts: "bottom" }))
  assert.equal(bottom.drifts, "bottom")
  const off = SnowModel.parseSettings(JSON.stringify({ drifts: "off" }))
  assert.equal(off.drifts, "off")
})

// ------------------------------------------------------------ Surfaces & Snowdrifts
test("parseDockConfig resolves user overrides and falls back cleanly to defaults", () => {
  const defaults = JSON.stringify({
    version: 1,
    dock: { position: "bottom", background: "auto", pinned: ["folio", "omarchy-terminal.desktop"] }
  })
  const user = JSON.stringify({
    version: 1,
    dock: { position: "left", visibility: "always", background: "glassy", pinned: ["<b>folio</b>", "omarchy-browser"] }
  })

  const resolved = SnowModel.parseDockConfig(user, defaults)
  assert.equal(resolved.position, "left")
  assert.equal(resolved.visibility, "always")
  assert.equal(resolved.background, "glassy")
  assert.deepEqual(resolved.pinned, ["folio", "omarchy-browser"])

  const fallback = SnowModel.parseDockConfig("not valid json", defaults)
  assert.equal(fallback.position, "bottom")
  assert.equal(fallback.visibility, "first-app")
  assert.deepEqual(fallback.pinned, ["folio", "omarchy-terminal"])

  const legacyAutohide = SnowModel.parseDockConfig(JSON.stringify({ version: 1, dock: { autohide: true } }), defaults)
  assert.equal(legacyAutohide.visibility, "hidden")
})

test("windowRect accepts Qt list geometry and places drifts above the floating frame", () => {
  const list = (...items) => ({ ...items, length: items.length })
  const ipc = {
    at: list(2100, 280), size: list(600, 300), tags: list("omarchy-titlebar*"),
    class: "foot", floating: true
  }
  const framed = SnowModel.windowRect(ipc, 1920, 100)
  assert.deepEqual(framed, { x: 180, y: 150, width: 600, height: 330 })
  const bare = { x: 180, y: 180, width: 600, height: 300 }
  for (const change of [{ floating: false }, { tags: [] }, { class: "chromium" }]) {
    assert.deepEqual(SnowModel.windowRect({ ...ipc, ...change }, 1920, 100), bare)
  }
  assert.equal(SnowModel.windowRect({ ...ipc, size: list(12) }, 0, 0), null)
  assert.equal(SnowModel.windowRect({ ...ipc, at: list(NaN, 0) }, 0, 0), null)
})

test("computeSurfaces builds bottom ground, dock ledge with ground dip, and skips on fullscreen/off", () => {
  const surfaces = SnowModel.computeSurfaces({
    driftMode: "bottom",
    snowLayer: "top",
    screenWidth: 1920,
    screenHeight: 1080,
    reserved: [0, 28, 0, 0],
    barPosition: "top",
    barHidden: false,
    barSize: 28,
    fullscreenMode: 0,
    dock: {
      showing: true,
      position: "bottom",
      shelfVisible: true,
      slotCount: 8,
      slotSize: 48,
      iconSize: 36,
      iconInset: 6,
      gap: 3,
      sm: 4,
      xxs: 2
    },
    windows: [
      { id: "0x1", x: 100, y: 120, width: 600, height: 400, floating: true, focusRank: 0, fullscreen: 0 }
    ]
  })

  // In "bottom" mode, windows are excluded; dock + ground are included.
  const kinds = surfaces.map((s) => s.kind)
  assert.deepEqual(kinds, ["dock", "ground"])

  const dock = surfaces[0]
  const ground = surfaces[1]
  assert.ok(dock.width > 350 && dock.width < 420)
  assert.ok(dock.y > 1000 && dock.y < 1070)
  assert.equal(ground.y, 1080)
  assert.ok(ground.dipWidth > dock.width, "ground drift dips gently under bottom dock")

  // Fullscreen hides all drift surfaces; driftMode="off" hides all drift surfaces.
  assert.equal(SnowModel.computeSurfaces({ driftMode: "off", screenWidth: 1920, screenHeight: 1080 }).length, 0)
  assert.equal(SnowModel.computeSurfaces({ driftMode: "surfaces", screenWidth: 1920, screenHeight: 1080, fullscreenMode: 2 }).length, 0)
})

test("computeSurfaces rests ground on bottom bar and clips occluded window tops", () => {
  const surfaces = SnowModel.computeSurfaces({
    driftMode: "surfaces",
    snowLayer: "top",
    screenWidth: 1920,
    screenHeight: 1080,
    reserved: [0, 0, 0, 32],
    barPosition: "bottom",
    barHidden: false,
    barSize: 32,
    fullscreenMode: 0,
    dock: { showing: false },
    windows: [
      // Tiled background window spanning x: 100..1100 at y: 300
      { id: "0xbase", x: 100, y: 300, width: 1000, height: 600, floating: false, focusRank: 1, fullscreen: 0 },
      // Floating window overlapping the middle of the tiled window's top edge (x: 450..750, y: 200..500)
      { id: "0xfloat", x: 450, y: 200, width: 300, height: 300, floating: true, focusRank: 0, fullscreen: 0 }
    ],
    cornerRadius: 8
  })

  const winSurfaces = surfaces.filter((s) => s.kind === "window")
  // Floating window top + 2 exposed segments of tiled window (left & right of floating window)
  assert.equal(winSurfaces.length, 3)
  assert.equal(winSurfaces[0].id, "win:0xfloat")
  assert.ok(winSurfaces[1].x === 100 && winSurfaces[1].x + winSurfaces[1].width < 450)
  assert.ok(winSurfaces[2].x > 750 && winSurfaces[2].x + winSurfaces[2].width === 1100)

  const ground = surfaces.find((s) => s.kind === "ground")
  assert.equal(ground.y, 1080 - 32, "ground snow rests cleanly on top of a bottom bar")
})

test("snowdrift heightfield deposits, tapers at ledge corners, dips under dock, slumps, and melts cleanly", () => {
  const dockSurf = { id: "dock", kind: "dock", x: 700, y: 1020, width: 400, maxDepth: 13, cornerRadius: 10 }
  const drift = SnowModel.createDriftState(dockSurf, 8)

  // Deposit several flakes near the center of the dock.
  for (let i = 0; i < 40; i++) {
    assert.equal(SnowModel.depositSnow(drift, 900, 12, 1.0, 0.3, 1.0), true)
  }
  for (let s = 0; s < 30; s++) {
    SnowModel.relaxDrift(drift, 0.033, 1.0)
  }
  assert.ok(drift.maxHeight > 3.0 && drift.maxHeight <= 13.5, `expected realistic drift height, got ${drift.maxHeight}`)
  assert.equal(drift.heights[0], 0, "ledge endpoints stay tapered to 0")
  assert.equal(drift.heights[drift.cols - 1], 0, "ledge endpoints stay tapered to 0")

  // Ground dip under dock limits height beneath dock while allowing deep snow beside it.
  const groundSurf = { id: "ground", kind: "ground", x: 0, y: 1080, width: 1920, maxDepth: 26, dipX: 700, dipWidth: 400, dipMaxDepth: 4 }
  const gDrift = SnowModel.createDriftState(groundSurf, 8)
  const capUnderDock = SnowModel.localMaxDepth(gDrift, Math.round(900 / 8), 1.0)
  const capAside = SnowModel.localMaxDepth(gDrift, Math.round(200 / 8), 1.0)
  assert.ok(capUnderDock <= 4.1, `expected dip cap <= 4.1, got ${capUnderDock}`)
  assert.ok(capAside > 18, `expected normal ground cap > 18, got ${capAside}`)

  // Melting brings height smoothly all the way down to zero.
  let alive = true
  for (let m = 0; m < 400 && alive; m++) {
    alive = SnowModel.meltDrift(drift, 0.05, 1.5)
  }
  assert.equal(alive, false)
  assert.ok(drift.maxHeight <= 0.1)
})

test("syncDriftSurfaces preserves snow across minor moves, shakes snow on big jumps, and fades vanished ledges", () => {
  const winSurf = { id: "win:0x1", kind: "window", x: 100, y: 200, width: 500, maxDepth: 12, cornerRadius: 6 }
  let drifts = SnowModel.syncDriftSurfaces([], [winSurf], 8)
  for (let i = 0; i < 30; i++) SnowModel.depositSnow(drifts[0], 350, 12, 1.0, 0, 1.0)
  for (let s = 0; s < 25; s++) SnowModel.relaxDrift(drifts[0], 0.04, 1.0)
  const beforeMove = SnowModel.sampleDriftHeight(drifts[0], 350)
  assert.ok(beforeMove > 2.0)

  // Big window drag shakes off part of the snow and emits a shed shower event.
  const movedSurf = Object.assign({}, winSurf, { x: 400, y: 320 })
  const moveSheds = []
  drifts = SnowModel.syncDriftSurfaces(drifts, [movedSurf], 8, moveSheds)
  const afterShake = SnowModel.sampleDriftHeight(drifts[0], 650)
  assert.ok(afterShake < beforeMove * 0.7 && afterShake > 0.5)
  assert.equal(moveSheds.length, 1, "sharp window drag emits a shedding shower event")
  assert.equal(moveSheds[0].x, 100, "shed shower spawns at the window's previous position")

  // Closing the window marks the drift as dying and emits a shedding shower event once.
  const closeSheds = []
  drifts = SnowModel.syncDriftSurfaces(drifts, [], 8, closeSheds)
  assert.equal(drifts.length, 1)
  assert.equal(drifts[0].dying, true)
  assert.equal(closeSheds.length, 1, "closing snowy window emits a shedding shower event")
  // Subsequent syncs while already dying do not duplicate shed events.
  const repeatSheds = []
  drifts = SnowModel.syncDriftSurfaces(drifts, [], 8, repeatSheds)
  assert.equal(repeatSheds.length, 0)
})

test("clear dock creates per-icon scalloped caps with zero height in icon gaps", () => {
  const surfaces = SnowModel.computeSurfaces({
    driftMode: "bottom",
    snowLayer: "top",
    screenWidth: 1920,
    screenHeight: 1080,
    reserved: [0, 28, 0, 0],
    barPosition: "top",
    barHidden: false,
    barSize: 28,
    fullscreenMode: 0,
    dock: {
      showing: true,
      position: "bottom",
      shelfVisible: false,
      slotCount: 6,
      slotSize: 48,
      iconSize: 36,
      iconInset: 6,
      gap: 3,
      sm: 4,
      xxs: 2
    }
  })

  const dock = surfaces.find((s) => s.kind === "dock")
  assert.equal(dock.scallopSlots, true)
  const drift = SnowModel.createDriftState(dock, 8)
  assert.equal(drift.step, 4, "scalloped clear dock uses finer 4px sampling")

  // Center of first icon (localX = 24) has a generous dome cap; gap between slot 0 & 1 (localX = 48) is 0.
  const iconCenterCol = Math.round(24 / drift.step)
  const gapCol = Math.round(48 / drift.step)
  assert.ok(SnowModel.localMaxDepth(drift, iconCenterCol, 1.0, 0) > 6.5)
  assert.equal(SnowModel.localMaxDepth(drift, gapCol, 1.0, 0), 0)
})

test("computeSurfaces caps lower tiled window maxDepth to vertical gap below upper window", () => {
  const surfaces = SnowModel.computeSurfaces({
    driftMode: "surfaces",
    snowLayer: "top",
    screenWidth: 1920,
    screenHeight: 1080,
    reserved: [0, 28, 0, 0],
    barPosition: "top",
    barHidden: false,
    barSize: 28,
    fullscreenMode: 0,
    dock: { showing: false },
    windows: [
      { id: "0xtop", x: 10, y: 38, width: 940, height: 492, floating: false, focusRank: 0, fullscreen: 0 },
      { id: "0xbot", x: 10, y: 538, width: 940, height: 532, floating: false, focusRank: 1, fullscreen: 0 }
    ]
  })

  const botWin = surfaces.find((s) => s.id === "win:0xbot")
  assert.ok(botWin, "lower tiled window gets a drift surface inside the 8px gap")
  assert.ok(botWin.maxDepth <= 7, `expected maxDepth <= 7 inside 8px tiled gap, got ${botWin.maxDepth}`)
})

test("strong wind banks snow deeper downwind and icicles only form on thick ledges", () => {
  const groundSurf = { id: "ground", kind: "ground", x: 0, y: 1080, width: 1600, maxDepth: 26 }
  const gDrift = SnowModel.createDriftState(groundSurf, 8)
  const leftCap = SnowModel.localMaxDepth(gDrift, 20, 1.0, 0.9)
  const rightCap = SnowModel.localMaxDepth(gDrift, gDrift.cols - 20, 1.0, 0.9)
  assert.ok(rightCap > leftCap * 1.25, `expected strong right wind to bank deeper on right (${rightCap}) than left (${leftCap})`)
  assert.equal(SnowModel.iciclesForDrift(gDrift).length, 0, "ground drifts never grow icicles")

  const ledgeSurf = { id: "win:0xthick", kind: "window", x: 200, y: 240, width: 420, maxDepth: 13, cornerRadius: 6 }
  const lDrift = SnowModel.createDriftState(ledgeSurf, 8)
  assert.equal(SnowModel.iciclesForDrift(lDrift).length, 0, "empty ledge has no icicles")
  for (let i = 0; i < lDrift.cols; i++) {
    const cap = SnowModel.localMaxDepth(lDrift, i, 1.15, 0)
    lDrift.heights[i] = cap
    lDrift.displayHeights[i] = cap
  }
  lDrift.maxHeight = Math.max(...lDrift.displayHeights)
  const icicles = SnowModel.iciclesForDrift(lDrift)
  assert.ok(icicles.length >= 3, `expected subtle frost icicles on thick ledge, got ${icicles.length}`)
  for (const ic of icicles) {
    assert.ok(ic.length >= 2.5 && ic.length <= 8.0)
    assert.ok(ic.width >= 1.4 && ic.width <= 3.0)
  }
})

function loadedBank(surface) {
  const d = SnowModel.createDriftState(surface, 8)
  for (let i = 0; i < d.cols; i++) {
    d.heights[i] = d.displayHeights[i] = SnowModel.localMaxDepth(d, i, 1, 0.35)
  }
  d.maxHeight = Math.max(...d.heights)
  return d
}

const bank = { kind: "window", id: "win:demo", x: 140, y: 210, width: 640, maxDepth: 24 }

test("window snow has stable relief, preserves headroom and tapers at corners", () => {
  const a = loadedBank(bank)
  const b = loadedBank({ ...bank, x: 400 })
  assert.deepEqual(a.heights, b.heights)
  assert.equal(a.heights[0], 0)
  assert.equal(a.heights.at(-1), 0)
  assert.ok(Math.max(...a.heights) - Math.min(...a.heights.slice(10, -10)) > 6)
  const tight = loadedBank({ ...bank, clearance: 6 })
  for (let i = 0; i < tight.cols; i++) {
    assert.ok(SnowModel.localMaxDepth(tight, i, 1.25, 1) <= 6)
  }
})

test("slow movement carries snow, while sub-42px steps on a fast drag shed patches", () => {
  let d = loadedBank(bank)
  const original = d.heights.slice()
  const drops = []
  for (let i = 1; i <= 30; i++) {
    ;[d] = SnowModel.syncDriftSurfaces([d], [{ ...bank, x: bank.x + i }], 8, drops, 1000 + i * 20)
  }
  assert.deepEqual(d.heights, original)
  assert.equal(drops.length, 0)
  for (let i = 1; i <= 22; i++) {
    ;[d] = SnowModel.syncDriftSurfaces([d], [{ ...bank, x: bank.x + 30 - 12 * i }], 8, drops, 1600 + i * 20)
  }
  assert.ok(drops.length > 5)
  assert.ok(drops.every(event => event.vx < 0 && event.mass > 0))
  assert.ok(d.heights.some((h, i) => h < original[i] * 0.25))
  assert.ok(d.heights.some((h, i) => h > original[i] * 0.55))
  assert.deepEqual(d.heights, d.displayHeights)
  const removed = original.reduce((sum, h, i) => sum + (h - d.heights[i]) * d.step, 0)
  assert.ok(Math.abs(removed - drops.reduce((sum, e) => sum + e.mass, 0)) < 0.001)
})

test("tracking drops its visual lead when a drag stops, reverses or jumps", () => {
  let drifts = [loadedBank(bank)]
  const move = (dx, time) => {
    drifts = SnowModel.syncDriftSurfaces(drifts, [{ ...bank, x: bank.x + dx }], 8, [], time)
    const d = drifts[0]
    assert.equal(d.x, bank.x + dx, "collision geometry must never be projected")
    return d.vx * SnowModel.displayLead(d, time, 1 / 60)
  }
  assert.equal(move(10, 1000), 0)
  move(20, 1016)
  const offset = move(30, 1032)
  assert.ok(offset > 0 && offset < 20)
  assert.equal(SnowModel.displayLead(drifts[0], 1082, 1 / 60), 0)
  assert.equal(move(20, 1048), 0)
  assert.ok(move(10, 1064) < 0)
  assert.equal(move(-130, 1080), 0)
  assert.equal(move(-135, 1500), 0)
})

test("a timed drag sheds the same amount at 30, 60 and 120 Hz", () => {
  function remaining(hz) {
    let d = loadedBank(bank)
    d.lastMove = 1000
    for (let i = 1; i <= hz; i++) {
      const rect = { ...bank, x: bank.x + 480 * i / hz }
      ;[d] = SnowModel.syncDriftSurfaces([d], [rect], 8, [], 1000 + 1000 * i / hz)
    }
    return d.heights.reduce((sum, height) => sum + height, 0)
  }
  assert.ok(Math.abs(remaining(30) - remaining(60)) < 0.001)
  assert.ok(Math.abs(remaining(120) - remaining(60)) < 0.001)
})

test("a moving occluder clips a stationary bank without a shower or ghost ledge", () => {
  const existing = loadedBank(bank)
  const areas = [{ x: 140, width: 160 }, { x: 530, width: 250 }].map((segment, i) => ({
    ...bank, ...segment, originX: bank.x, owner: bank.id, id: bank.id + ":" + i
  }))
  const sheds = []
  const split = SnowModel.syncDriftSurfaces([existing], areas, 8, sheds)
  assert.equal(split.length, 2)
  assert.equal(split[0].heights[15], existing.heights[15])
  const [restored] = SnowModel.syncDriftSurfaces(split, [bank], 8, sheds)
  assert.equal(restored.heights[15], existing.heights[15])
  assert.equal(restored.heights[70], 0)
  assert.deepEqual(SnowModel.syncDriftSurfaces([restored], [], 8, sheds, 4000, { [bank.id]: true }), [])
  assert.deepEqual(sheds, [])
})

test("dragging beyond the screen edge keeps shaking snow off visible sections", () => {
  let drifts = [loadedBank(bank)]
  const drops = []
  for (let x = 120; x >= -100; x -= 20) {
    const area = { ...bank, x: Math.max(0, x), originX: x, windowWidth: bank.width,
      width: bank.width + Math.min(0, x) }
    drifts = SnowModel.syncDriftSurfaces(drifts, [area], 8, drops, 1000 - x)
  }
  assert.ok(drifts[0].travel > 0.6)
  assert.ok(drops.filter(drop => drop.x === 0 && drop.vx < 0).length >= 4)
  assert.ok(drops.every(drop => drop.x >= 0))
})

test("a shrinking gap clips both visible snow and collision heights immediately", () => {
  const d = loadedBank(bank)
  SnowModel.relaxDrift(d, 0.03, 1.1, 0.45)
  const squeezed = { ...bank, clearance: 5, maxDepth: 5 }
  const [fit] = SnowModel.syncDriftSurfaces([d], [squeezed], 8, [])
  assert.equal(fit.maxHeight, 5)
  assert.ok(fit.displayHeights.every(h => h <= 5))
  assert.ok(fit.heights.every(h => h <= 5))
  SnowModel.relaxDrift(fit, 0.03, 1.1, 0.45)
  assert.ok(fit.caps.every(h => h <= 5))
})

test("particles launch only from released snow and their count is bounded", () => {
  const event = { x: 50, y: 90, maxHeight: 12, width: 400, step: 4, heights: Array(100).fill(0) }
  assert.deepEqual(SnowModel.shedOrigins(event, () => 0.5), [])
  event.heights.fill(12, 40, 60)
  const origins = SnowModel.shedOrigins(event, () => 0.5)
  assert.ok(origins.length >= 10)
  assert.ok(origins.every(o => o.x >= 210 && o.x < 290 && o.y <= 90))
  assert.ok(SnowModel.shedOrigins({ ...event, heights: Array(2000).fill(50) }, () => 0.5).length <= 144)
})

console.log(`\nAll ${passed} tests passed.`)


test("automatic snowfall respects reduced motion without changing explicit modes", () => {
  for (const preset of ["none", "flurry", "steady", "heavy", "blizzard"]) {
    assert.equal(SnowModel.effectivePresetForMode("auto", preset, false), preset)
    assert.equal(SnowModel.effectivePresetForMode("auto", preset, true), "none")
    if (preset !== "none") {
      assert.equal(SnowModel.effectivePresetForMode(preset, "none", true), preset)
    }
  }
  assert.equal(SnowModel.effectivePresetForMode("off", "heavy", true), "none")
  assert.equal(SnowModel.effectivePresetForMode("invalid", "heavy", false), "none")
  assert.equal(SnowModel.parseSettings(SnowModel.serializeSettings({ mode: "auto" })).mode, "auto")
})

test("sanitizeText removes bidi and invisible spoof controls", () => {
  assert.equal(SnowModel.sanitizeText("A\u202eB\u2066C\u200bD"), "ABCD")
})
