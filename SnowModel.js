// Pure JS model for Omarchy Snow: weather classification, theme-adaptive snow
// color palette, procedural SVG snowflake sprite synthesis, settings validation,
// and strict UI text sanitization. Exported for both QML and Node.js tests.

var MAX_RESPONSE_BYTES = 65536
var MAX_TEXT_LENGTH = 160
var VALID_MODES = ["auto", "off", "flurry", "steady", "heavy", "blizzard"]
var VALID_LAYERS = ["top", "wallpaper"]
var VALID_DRIFTS = ["surfaces", "bottom", "off"]
var MAX_DRIFT_SURFACES = 14
var DRIFT_SAMPLE_STEP = 8

// ------------------------------------------------------------ UI Safety

// Neutralize HTML/rich-text markup and control characters before passing
// dynamic text into shared Omarchy tooltip, notification, or Text sinks.
function sanitizeText(value, maxLength) {
  var limit = (typeof maxLength === "number" && maxLength > 0) ? Math.floor(maxLength) : MAX_TEXT_LENGTH
  var str = String(value === undefined || value === null ? "" : value)
  // Strip C0/C1 control characters and Unicode bidi/zero-width spoof chars.
  str = str.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
  str = str.replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
  // Strip any HTML-like tags and stray angle brackets so AutoText never triggers.
  str = str.replace(/<[^>]*>/g, "")
  str = str.replace(/[<>]/g, "")
  str = str.replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "")
  if (str.length > limit) str = str.slice(0, limit)
  return str
}

// The ambient, automatic effect respects the shell's reduced-motion setting.
// Selecting a manual preset is an explicit request for this decorative effect.
function effectivePresetForMode(mode, livePreset, reduceMotion) {
  if (mode === "off") return "none"
  if (mode === "auto") return reduceMotion ? "none" : livePreset
  return VALID_MODES.indexOf(mode) >= 2 ? mode : "none"
}

function clamp(value, min, max) {
  var n = Number(value)
  if (!isFinite(n)) return min
  return Math.max(min, Math.min(max, n))
}

function safeJsonParse(raw, maxBytes) {
  var limit = maxBytes || MAX_RESPONSE_BYTES
  var text = String(raw || "")
  if (text.length === 0 || text.length > limit) return null
  try {
    var parsed = JSON.parse(text)
    return (parsed && typeof parsed === "object") ? parsed : null
  } catch (e) {
    return null
  }
}

function countryCode(value) {
  var code = sanitizeText(value, 8).toUpperCase()
  return /^[A-Z]{2}$/.test(code) ? code : ""
}

// ------------------------------------------------------------ Location

// Parses Omarchy's ~/.local/state/omarchy/settings/weather.json or
// https://geo.omarchy.org/ responses into a validated location record.
function parseLocationFile(raw) {
  var unset = { name: "", latitude: null, longitude: null, country: "" }
  var data = safeJsonParse(raw, 8192)
  if (!data || Array.isArray(data)) return unset

  var lat = parseFloat(data.latitude)
  var lon = parseFloat(data.longitude)
  var hasCoords = isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
  return {
    name: sanitizeText(data.name || "", 80),
    latitude: hasCoords ? Number(lat.toFixed(4)) : null,
    longitude: hasCoords ? Number(lon.toFixed(4)) : null,
    country: countryCode(data.country)
  }
}

function isAutoLocation(state) {
  if (!state || typeof state !== "object") return true
  return sanitizeText(state.name || "", 80) === ""
    && (state.latitude === null || state.latitude === undefined || !isFinite(Number(state.latitude)))
}

function hasCoordinates(state) {
  if (!state || typeof state !== "object") return false
  var lat = Number(state.latitude)
  var lon = Number(state.longitude)
  return state.latitude !== null && state.longitude !== null
    && isFinite(lat) && isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
}

function effectiveLocation(customLocation, omarchyLocation, detectedLocation) {
  if (hasCoordinates(customLocation)) return customLocation
  if (hasCoordinates(omarchyLocation)) return omarchyLocation
  if (hasCoordinates(detectedLocation)) return detectedLocation
  return { name: "", latitude: null, longitude: null, country: "" }
}

function parseGeocodingResults(raw) {
  var data = safeJsonParse(raw, MAX_RESPONSE_BYTES)
  if (!data || !Array.isArray(data.results)) return []
  var out = []
  var cap = Math.min(data.results.length, 6)
  for (var i = 0; i < cap; i++) {
    var r = data.results[i]
    if (!r || typeof r !== "object") continue
    var lat = Number(r.latitude)
    var lon = Number(r.longitude)
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    var name = sanitizeText(r.name || "", 60)
    if (!name) continue
    var admin = sanitizeText(r.admin1 || "", 50)
    var country = sanitizeText(r.country || "", 50)
    var region = [admin, country].filter(function(p) { return p.length > 0 }).join(", ")
    out.push({
      name: name,
      description: region,
      latitude: Number(lat.toFixed(4)),
      longitude: Number(lon.toFixed(4)),
      country: countryCode(r.country_code)
    })
  }
  return out
}

// ------------------------------------------------------------ Weather -> Snow

function conditionKeyForWmo(code, isBlizzard) {
  if (isBlizzard) return "condition.blizzard"
  var c = parseInt(String(code), 10)
  if (!isFinite(c)) return "condition.unknown"
  if (c === 0) return "condition.clear"
  if (c === 1 || c === 2) return "condition.partlyCloudy"
  if (c === 3) return "condition.overcast"
  if (c === 45 || c === 48) return "condition.fog"
  if (c === 51 || c === 53 || c === 55) return "condition.drizzle"
  if (c === 56 || c === 57 || c === 66 || c === 67) return "condition.sleet"
  if (c === 61 || c === 63 || c === 65 || c === 80 || c === 81 || c === 82) return "condition.rain"
  if (c === 71 || c === 77 || c === 85) return "condition.flurry"
  if (c === 73) return "condition.steady"
  if (c === 75 || c === 86) return "condition.heavy"
  if (c === 95 || c === 96 || c === 99) return "condition.storm"
  return "condition.unknown"
}

// Classifies an Open-Meteo `current` payload into a concrete snow preset,
// normalized horizontal wind drift (-1..1), and safe display telemetry.
function classifyWeather(raw) {
  var data = (typeof raw === "string") ? safeJsonParse(raw, MAX_RESPONSE_BYTES) : raw
  if (!data || typeof data !== "object" || !data.current || typeof data.current !== "object") {
    return null
  }
  var cur = data.current
  var code = parseInt(String(cur.weather_code), 10)
  if (!isFinite(code)) code = -1

  var tempC = isFinite(Number(cur.temperature_2m)) ? clamp(Number(cur.temperature_2m), -90, 65) : null
  var snowfallCmH = isFinite(Number(cur.snowfall)) ? clamp(Number(cur.snowfall), 0, 50) : 0
  var windKmh = isFinite(Number(cur.wind_speed_10m)) ? clamp(Number(cur.wind_speed_10m), 0, 250) : 0
  var windDirDeg = isFinite(Number(cur.wind_direction_10m)) ? ((Number(cur.wind_direction_10m) % 360) + 360) % 360 : 270
  var isDay = Number(cur.is_day) !== 0

  var isSnowCode = (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86)
  var preset = "none"

  if (code === 75 || code === 86 || snowfallCmH >= 1.0) {
    preset = windKmh >= 32 ? "blizzard" : "heavy"
  } else if (code === 73 || snowfallCmH >= 0.25) {
    preset = windKmh >= 42 ? "blizzard" : "steady"
  } else if (isSnowCode || snowfallCmH > 0.0) {
    preset = "flurry"
  }

  // Convert meteorological wind direction (where wind comes FROM: 270° = West,
  // blowing East / right across screen) into horizontal screen drift in [-1, 1].
  var rad = (windDirDeg * Math.PI) / 180
  var eastComponent = -Math.sin(rad)
  // Give a slight gentle bias when wind is straight N/S so snowflakes still drift naturally.
  if (Math.abs(eastComponent) < 0.18) {
    eastComponent = eastComponent < 0 ? -0.18 : 0.18
  }
  var windMagnitude = clamp(windKmh / 45, 0.08, 1.0)
  var liveWindBias = Number((eastComponent * windMagnitude).toFixed(3))

  return {
    valid: true,
    weatherCode: code,
    snowing: preset !== "none",
    preset: preset,
    conditionKey: conditionKeyForWmo(code, preset === "blizzard"),
    tempC: tempC !== null ? Math.round(tempC) : null,
    tempF: tempC !== null ? Math.round((tempC * 9 / 5) + 32) : null,
    snowfallCmH: Number(snowfallCmH.toFixed(2)),
    windKmh: Math.round(windKmh),
    windMph: Math.round(windKmh * 0.621371),
    windDirDeg: Math.round(windDirDeg),
    liveWindBias: liveWindBias,
    isDay: isDay
  }
}

function shouldUseImperial(localeName, countryCodeValue) {
  var cc = countryCode(countryCodeValue)
  if (cc) return cc === "US" || cc === "LR" || cc === "MM"
  var loc = String(localeName || "").replace(".", "_")
  return /^[a-z]{2,3}[_-](US|LR|MM)($|[_.-])/i.test(loc)
}

// ------------------------------------------------------------ Presets & Physics

// Each preset shapes a distinct winter feeling:
// - flurry: airy, sparse, delicate crystals floating on a quiet breeze
// - steady: cozy snow-day with big fluffy foreground flakes & dreamy lazy drift
// - heavy: rich 3-plane snowfall with lush depth and crisp crystals
// - blizzard: windswept diagonal squall with swirling gusts
function presetConfig(presetName) {
  switch (String(presetName || "none")) {
    case "flurry":
      return {
        name: "flurry",
        active: true,
        density: 38,          // flakes per 1080p screen area
        minSize: 3.5,
        maxSize: 10.0,
        nearBoost: 1.05,
        speedMin: 24,         // px/s
        speedMax: 58,
        windBase: 14,         // px/s horizontal drift
        windGust: 20,
        swayAmp: 26,
        spinSpeed: 22,
        opacityScale: 0.78,
        accumulationRate: 0.45,
        driftDepthScale: 0.58,
        spriteWeights: [0.34, 0.28, 0.22, 0.12, 0.04] // fluffy, dendrite, star, crystal, bokeh
      }
    case "steady":
      return {
        name: "steady",
        active: true,
        density: 92,
        minSize: 4.5,
        maxSize: 18.5,        // big fluffy snow-day flakes!
        nearBoost: 1.32,
        speedMin: 30,
        speedMax: 76,
        windBase: 18,
        windGust: 26,
        swayAmp: 38,
        spinSpeed: 28,
        opacityScale: 0.92,
        accumulationRate: 1.0,
        driftDepthScale: 1.0,
        spriteWeights: [0.34, 0.22, 0.14, 0.06, 0.24] // generous fluffy + big bokeh + dendrites
      }
    case "heavy":
      return {
        name: "heavy",
        active: true,
        density: 158,
        minSize: 4.0,
        maxSize: 20.0,
        nearBoost: 1.35,
        speedMin: 52,
        speedMax: 122,
        windBase: 42,
        windGust: 52,
        swayAmp: 34,
        spinSpeed: 42,
        opacityScale: 0.96,
        accumulationRate: 1.35,
        driftDepthScale: 1.15,
        spriteWeights: [0.36, 0.20, 0.14, 0.08, 0.22]
      }
    case "blizzard":
      return {
        name: "blizzard",
        active: true,
        density: 210,
        minSize: 3.5,
        maxSize: 16.5,
        nearBoost: 1.22,
        speedMin: 95,
        speedMax: 205,
        windBase: 145,
        windGust: 115,
        swayAmp: 22,
        spinSpeed: 88,
        opacityScale: 0.95,
        accumulationRate: 1.55,
        driftDepthScale: 1.25,
        spriteWeights: [0.42, 0.16, 0.16, 0.12, 0.14]
      }
    default:
      return {
        name: "none",
        active: false,
        density: 0,
        minSize: 4,
        maxSize: 12,
        nearBoost: 1.0,
        speedMin: 30,
        speedMax: 60,
        windBase: 12,
        windGust: 15,
        swayAmp: 24,
        spinSpeed: 20,
        opacityScale: 0.0,
        accumulationRate: 0.0,
        driftDepthScale: 0.0,
        spriteWeights: [0.35, 0.25, 0.20, 0.10, 0.10]
      }
  }
}

function flakeCountForScreen(presetName, width, height, maxPool) {
  var cfg = presetConfig(presetName)
  if (!cfg.active || cfg.density <= 0) return 0
  var cap = maxPool || 220
  var w = Math.max(640, Number(width) || 1920)
  var h = Math.max(480, Number(height) || 1080)
  // Scale gently by sqrt of area ratio so ultrawide/4K monitors feel lush
  // without exploding particle counts.
  var areaRatio = Math.sqrt((w * h) / (1920 * 1080))
  var scaled = Math.round(cfg.density * clamp(areaRatio, 0.65, 1.45))
  return Math.max(1, Math.min(cap, scaled))
}

// ------------------------------------------------------------ Theme Palette

function parseHexColor(colorStr, fallback) {
  var raw = String(colorStr || "").replace(/^\s+|\s+$/g, "")
  var match = raw.match(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/)
  if (!match) {
    return fallback || { r: 255, g: 255, b: 255 }
  }
  var hex = match[1]
  // Qt color strings with alpha are #AARRGGBB; strip leading AA when 8 chars.
  if (hex.length === 8) hex = hex.slice(2)
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16)
  }
}

function toHex(rgb) {
  function part(n) {
    var v = Math.round(clamp(n, 0, 255))
    return (v < 16 ? "0" : "") + v.toString(16)
  }
  return "#" + part(rgb.r) + part(rgb.g) + part(rgb.b)
}

function mixRgb(a, b, t) {
  var k = clamp(t, 0, 1)
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k
  }
}

function relativeLuminance(rgb) {
  function chan(c) {
    var s = clamp(c, 0, 255) / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * chan(rgb.r) + 0.7152 * chan(rgb.g) + 0.0722 * chan(rgb.b)
}

// Derives a cohesive, readable snowflake palette for ANY Omarchy theme:
// - Dark themes get luminous snow white subtly harmonized with foreground/accent
//   plus a faint dark ambient cushion so flakes stay crisp over white browser tabs.
// - Light themes get bright sunlit snow cores framed by a soft cool frost rim
//   derived from the theme's foreground & accent so flakes never vanish into bright skies.
function deriveSnowPalette(bgHex, fgHex, accentHex, mutedHex) {
  var white = { r: 255, g: 255, b: 255 }
  var coolIce = { r: 226, g: 240, b: 255 }
  var slateIce = { r: 78, g: 102, b: 132 }
  var darkTint = { r: 12, g: 18, b: 28 }

  var bg = parseHexColor(bgHex, { r: 16, g: 19, b: 21 })
  var fg = parseHexColor(fgHex, { r: 202, g: 204, b: 204 })
  var accent = parseHexColor(accentHex, { r: 122, g: 162, b: 247 })
  var muted = parseHexColor(mutedHex, { r: 112, g: 120, b: 128 })

  var bgLuma = relativeLuminance(bg)
  var isLight = bgLuma >= 0.44

  if (isLight) {
    // On light themes: sunlit frost-white core + delicate theme-kissed winter rim
    var rimBase = mixRgb(mixRgb(fg, accent, 0.38), slateIce, 0.25)
    var softBase = mixRgb(white, accent, 0.12)
    var glintBase = mixRgb(mixRgb(accent, fg, 0.28), white, 0.18)
    return {
      isLight: true,
      bgLuma: Number(bgLuma.toFixed(3)),
      core: "#ffffff",
      soft: toHex(softBase),
      glint: toHex(glintBase),
      rim: toHex(rimBase),
      rimOpacity: 0.42,
      crystalStroke: toHex(mixRgb(rimBase, fg, 0.25)),
      crystalGlow: toHex(softBase),
      haloOpacity: 0.34,
      bankMid: toHex(mixRgb(coolIce, accent, 0.035)),
      bankBlue: toHex(mixRgb({ r: 168, g: 200, b: 232 }, accent, 0.055)),
      bankShade: toHex(mixRgb(slateIce, accent, 0.08)),
      driftTop: "#ffffff",
      driftMid: toHex(mixRgb(white, accent, 0.08)),
      driftBase: toHex(mixRgb(softBase, rimBase, 0.24)),
      driftShadow: toHex(rimBase),
      driftCrest: toHex(mixRgb(rimBase, accent, 0.22)),
      signature: "L:" + toHex(bg) + ":" + toHex(fg) + ":" + toHex(accent)
    }
  }

  // On dark themes: luminous snow harmonized with the theme's temperature & accent
  var fgWarmOrCool = mixRgb(white, fg, 0.20)
  var core = mixRgb(white, fg, 0.10)
  var soft = mixRgb(fgWarmOrCool, coolIce, 0.14)
  var glint = mixRgb(white, accent, 0.26)
  var rim = mixRgb(bg, darkTint, 0.45)

  return {
    isLight: false,
    bgLuma: Number(bgLuma.toFixed(3)),
    core: toHex(core),
    soft: toHex(soft),
    glint: toHex(glint),
    rim: toHex(rim),
    rimOpacity: 0.22,
    crystalStroke: toHex(mixRgb(core, glint, 0.35)),
    crystalGlow: toHex(glint),
    haloOpacity: 0.45,
    bankMid: toHex(mixRgb(coolIce, accent, 0.035)),
    bankBlue: toHex(mixRgb({ r: 168, g: 200, b: 232 }, accent, 0.055)),
    bankShade: toHex(mixRgb(slateIce, accent, 0.08)),
    driftTop: toHex(core),
    driftMid: toHex(soft),
    driftBase: toHex(mixRgb(soft, glint, 0.32)),
    driftShadow: toHex(rim),
    driftCrest: "#ffffff",
    signature: "D:" + toHex(bg) + ":" + toHex(fg) + ":" + toHex(accent) + ":" + toHex(muted)
  }
}

// ------------------------------------------------------------ SVG Sprites

function svgToDataUri(svg) {
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg)
}

// Builds 5 distinct theme-adapted snowflake sprite URIs (64x64 viewBox):
//   0: fluffy   — soft puffy snow-day flake with luminous center & subtle contrast rim
//   1: dendrite — classic 6-fold stellar dendritic ice crystal with side branches
//   2: star     — delicate 6-pointed frosted winter starflake
//   3: crystal  — faceted hexagonal ice plate / diamond glint
//   4: bokeh    — dreamy oversized soft-focus foreground flake
function buildSprites(palette) {
  var p = palette || deriveSnowPalette("#101315", "#cacccc", "#7aa2f7", "#707880")
  var rimAlpha = p.isLight ? "0.42" : "0.18"
  var coreShadowAlpha = p.isLight ? "0.38" : "0.20"

  // 0: Soft Fluffy Flake (multi-stop feathered radial gradient + gentle edge definition)
  var fluffySvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<defs>' +
    '<radialGradient id="g0" cx="46%" cy="44%" r="54%">' +
    '<stop offset="0%" stop-color="' + p.core + '" stop-opacity="0.98"/>' +
    '<stop offset="46%" stop-color="' + p.soft + '" stop-opacity="0.88"/>' +
    '<stop offset="76%" stop-color="' + p.glint + '" stop-opacity="0.34"/>' +
    '<stop offset="100%" stop-color="' + p.soft + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '<radialGradient id="r0" cx="50%" cy="50%" r="50%">' +
    '<stop offset="56%" stop-color="' + p.rim + '" stop-opacity="0"/>' +
    '<stop offset="78%" stop-color="' + p.rim + '" stop-opacity="' + rimAlpha + '"/>' +
    '<stop offset="100%" stop-color="' + p.rim + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '</defs>' +
    '<circle cx="32" cy="32" r="29" fill="url(#r0)"/>' +
    '<circle cx="32" cy="32" r="25" fill="url(#g0)"/>' +
    '<circle cx="29" cy="28" r="8" fill="' + p.core + '" opacity="0.55"/>' +
    '</svg>'

  // 1: 6-fold Stellar Dendrite Snowflake (crisp crystalline arms + branches + center hex)
  var armPath =
    'M 0 -4 L 0 -24 ' +
    'M 0 -11 L -5.5 -15.5 M 0 -11 L 5.5 -15.5 ' +
    'M 0 -17.5 L -4.5 -21.5 M 0 -17.5 L 4.5 -21.5'
  var dendriteArmsShadow = ""
  var dendriteArmsLight = ""
  for (var a = 0; a < 6; a++) {
    var deg = a * 60
    dendriteArmsShadow += '<path d="' + armPath + '" transform="translate(32,32) rotate(' + deg + ')"/>'
    dendriteArmsLight += '<path d="' + armPath + '" transform="translate(32,32) rotate(' + deg + ')"/>'
  }
  var dendriteSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<defs>' +
    '<radialGradient id="g1" cx="50%" cy="50%" r="50%">' +
    '<stop offset="0%" stop-color="' + p.crystalGlow + '" stop-opacity="0.45"/>' +
    '<stop offset="65%" stop-color="' + p.soft + '" stop-opacity="0.10"/>' +
    '<stop offset="100%" stop-color="' + p.soft + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '</defs>' +
    '<circle cx="32" cy="32" r="26" fill="url(#g1)"/>' +
    '<g fill="none" stroke="' + p.rim + '" stroke-opacity="' + coreShadowAlpha + '" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">' +
    dendriteArmsShadow +
    '<polygon points="32,26 37,29 37,35 32,38 27,35 27,29"/>' +
    '</g>' +
    '<g fill="none" stroke="' + (p.isLight ? p.core : p.crystalStroke) + '" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    dendriteArmsLight +
    '<polygon points="32,26.5 36.6,29.2 36.6,34.8 32,37.5 27.4,34.8 27.4,29.2" fill="' + p.core + '" fill-opacity="0.55"/>' +
    '</g>' +
    '<circle cx="32" cy="32" r="2.2" fill="' + p.core + '"/>' +
    '</svg>'

  // 2: Delicate 6-Point Winter Starflake
  var starArms = ""
  for (var s = 0; s < 6; s++) {
    var sDeg = s * 60
    starArms += '<path d="M 0 -5 L 2.2 -13 L 0 -22 L -2.2 -13 Z" transform="translate(32,32) rotate(' + sDeg + ')"/>'
  }
  var starSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<defs>' +
    '<radialGradient id="g2" cx="50%" cy="50%" r="50%">' +
    '<stop offset="0%" stop-color="' + p.core + '" stop-opacity="0.50"/>' +
    '<stop offset="100%" stop-color="' + p.glint + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '</defs>' +
    '<circle cx="32" cy="32" r="24" fill="url(#g2)"/>' +
    '<g fill="' + p.rim + '" fill-opacity="' + coreShadowAlpha + '" stroke="' + p.rim + '" stroke-opacity="' + coreShadowAlpha + '" stroke-width="2.2" stroke-linejoin="round">' +
    starArms +
    '</g>' +
    '<g fill="' + p.core + '" fill-opacity="0.92" stroke="' + p.glint + '" stroke-opacity="0.55" stroke-width="0.9" stroke-linejoin="round">' +
    starArms +
    '</g>' +
    '<circle cx="32" cy="32" r="4.2" fill="' + p.core + '"/>' +
    '</svg>'

  // 3: Faceted Hexagonal Crystal Plate
  var crystalSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<defs>' +
    '<radialGradient id="g3" cx="42%" cy="38%" r="58%">' +
    '<stop offset="0%" stop-color="' + p.core + '" stop-opacity="0.96"/>' +
    '<stop offset="68%" stop-color="' + p.glint + '" stop-opacity="0.72"/>' +
    '<stop offset="100%" stop-color="' + p.soft + '" stop-opacity="0.25"/>' +
    '</radialGradient>' +
    '</defs>' +
    '<polygon points="32,12 49,22 49,42 32,52 15,42 15,22" fill="' + p.rim + '" fill-opacity="' + (p.isLight ? "0.28" : "0.14") + '" transform="scale(1.06) translate(-1.8,-1.8)"/>' +
    '<polygon points="32,13 48,22.5 48,41.5 32,51 16,41.5 16,22.5" fill="url(#g3)" stroke="' + (p.isLight ? p.rim : p.core) + '" stroke-opacity="' + (p.isLight ? "0.52" : "0.65") + '" stroke-width="1.5"/>' +
    '<polygon points="32,21 41,26.5 41,37.5 32,43 23,37.5 23,26.5" fill="none" stroke="' + p.core + '" stroke-opacity="0.75" stroke-width="1.2"/>' +
    '</svg>'

  // 4: Dreamy Big Fluffy Foreground Bokeh Flake (snow-day signature!)
  var bokehSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<defs>' +
    '<radialGradient id="g4" cx="47%" cy="45%" r="52%">' +
    '<stop offset="0%" stop-color="' + p.core + '" stop-opacity="0.92"/>' +
    '<stop offset="36%" stop-color="' + p.soft + '" stop-opacity="0.74"/>' +
    '<stop offset="66%" stop-color="' + p.glint + '" stop-opacity="0.28"/>' +
    '<stop offset="100%" stop-color="' + p.soft + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '<radialGradient id="r4" cx="50%" cy="50%" r="50%">' +
    '<stop offset="48%" stop-color="' + p.rim + '" stop-opacity="0"/>' +
    '<stop offset="74%" stop-color="' + p.rim + '" stop-opacity="' + (p.isLight ? "0.34" : "0.12") + '"/>' +
    '<stop offset="100%" stop-color="' + p.rim + '" stop-opacity="0"/>' +
    '</radialGradient>' +
    '</defs>' +
    '<circle cx="32" cy="32" r="31" fill="url(#r4)"/>' +
    '<circle cx="32" cy="32" r="29" fill="url(#g4)"/>' +
    '<circle cx="28" cy="27" r="10" fill="' + p.core + '" opacity="0.40"/>' +
    '<circle cx="37" cy="36" r="8" fill="' + p.soft + '" opacity="0.32"/>' +
    '</svg>'

  return [
    svgToDataUri(fluffySvg),
    svgToDataUri(dendriteSvg),
    svgToDataUri(starSvg),
    svgToDataUri(crystalSvg),
    svgToDataUri(bokehSvg)
  ]
}

// ------------------------------------------------------------ Surfaces & Snowdrifts

var VALID_DOCK_POSITIONS = ["top", "bottom", "left", "right"]
var VALID_DOCK_VISIBILITIES = ["always", "first-app", "hidden", "off"]

function hashString(str) {
  var s = String(str || "")
  var h = 2166136261
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul ? Math.imul(h, 16777619) : ((h * 16777619) | 0)
  }
  return (h >>> 0)
}

function normalizeDesktopId(value) {
  var id = sanitizeText(value || "", 80)
  if (id.slice(-8) === ".desktop") id = id.slice(0, -8)
  return id
}

// Mirrors Omarchy's shell.json dock config resolution (user overrides defaults).
function parseDockConfig(userRaw, defaultsRaw) {
  var userObj = typeof userRaw === "string" ? safeJsonParse(userRaw, MAX_RESPONSE_BYTES) : userRaw
  var defObj = typeof defaultsRaw === "string" ? safeJsonParse(defaultsRaw, MAX_RESPONSE_BYTES) : defaultsRaw
  var active = (userObj && userObj.version === 1) ? userObj : (defObj && defObj.version === 1 ? defObj : {})
  var dock = (active && active.dock && typeof active.dock === "object") ? active.dock : {}
  var defDock = (defObj && defObj.dock && typeof defObj.dock === "object") ? defObj.dock : {}

  var pos = String(dock.position || defDock.position || "bottom").trim().toLowerCase()
  if (VALID_DOCK_POSITIONS.indexOf(pos) === -1) pos = "bottom"

  var visRaw = String(dock.visibility || "").trim().toLowerCase()
  var vis
  if (VALID_DOCK_VISIBILITIES.indexOf(visRaw) !== -1) {
    vis = visRaw
  } else if (dock.autohide === true) {
    vis = "hidden"
  } else {
    var defVis = String(defDock.visibility || "").trim().toLowerCase()
    vis = VALID_DOCK_VISIBILITIES.indexOf(defVis) !== -1 ? defVis : "first-app"
  }

  var bg = String(dock.background || "").trim().toLowerCase()
  if (bg !== "auto" && bg !== "glassy" && bg !== "none") {
    if (dock.backdrop === false) bg = "none"
    else if (dock.backdrop === true) bg = "glassy"
    else bg = String(defDock.background || "auto").trim().toLowerCase()
  }
  if (bg !== "auto" && bg !== "glassy" && bg !== "none") bg = "auto"

  var srcPinned = Array.isArray(dock.pinned) ? dock.pinned : (Array.isArray(defDock.pinned) ? defDock.pinned : [])
  var pinned = []
  var cap = Math.min(srcPinned.length, 32)
  for (var i = 0; i < cap; i++) {
    var pid = normalizeDesktopId(srcPinned[i])
    if (pid && pinned.indexOf(pid) === -1) pinned.push(pid)
  }

  return {
    position: pos,
    visibility: vis,
    background: bg,
    pinned: pinned
  }
}

// Subtracts interval [cutStart, cutEnd] from an array of [a, b] segments.
function subtractInterval(segments, cutStart, cutEnd) {
  if (cutEnd <= cutStart) return segments
  var out = []
  for (var i = 0; i < segments.length; i++) {
    var a = segments[i][0]
    var b = segments[i][1]
    if (cutEnd <= a || cutStart >= b) {
      out.push([a, b])
    } else {
      if (cutStart > a) out.push([a, cutStart])
      if (cutEnd < b) out.push([cutEnd, b])
    }
  }
  return out
}

// Quickshell IPC exposes at, size and tags as Qt lists, not JS arrays.
// Hyprland reports client coordinates, excluding Omarchy's floating titlebar.
function windowRect(ipc, monX, monY) {
  if (!ipc || !ipc.at || !(ipc.at.length >= 2) || !ipc.size || !(ipc.size.length >= 2)) return null
  var x = Number(ipc.at[0]) - monX
  var y = Number(ipc.at[1]) - monY
  var w = Number(ipc.size[0])
  var h = Number(ipc.size[1])
  if (!isFinite(x) || !isFinite(y) || !isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return null

  // Match the stock workspace-modes.lua titlebar and its self-framed exceptions.
  var tags = ipc.tags || []
  var bar = 0
  if (ipc.floating && !ipc.fullscreen) {
    for (var i = 0; i < tags.length; i++) {
      var tag = String(tags[i]).replace(/\*$/, "")
      if (tag === "pip") { bar = 0; break }
      if (tag === "omarchy-titlebar") bar = 30
    }
    if (/^((google-)?chrome|chromium|brave(-browser|-origin)?|microsoft-edge|vivaldi-stable|helium|WebcamOverlay-.*)$/i.test(ipc.class)
        || (ipc.class === "Hermes" && ipc.title === "Hermes HUD")) bar = 0
  }
  return { x: x, y: y - bar, width: w, height: h + bar }
}

// Computes the ordered list of snow-catching horizontal ledges on one monitor
// in screen-local logical coordinates:
//   - "dock": top of Omarchy's dock when persistently showing
//   - "window": exposed top ledges of open Hyprland windows (in "surfaces" + "top" layer)
//   - "ground": bottom of the screen (or top of a bottom bar), dipping gently under a bottom dock
function computeSurfaces(opts) {
  if (!opts || typeof opts !== "object") return []
  var driftMode = String(opts.driftMode || "surfaces").toLowerCase()
  if (driftMode === "off") return []

  var screenW = Math.max(0, Number(opts.screenWidth) || 0)
  var screenH = Math.max(0, Number(opts.screenHeight) || 0)
  if (screenW < 120 || screenH < 120) return []

  var fullscreenMode = Number(opts.fullscreenMode) || 0
  if (fullscreenMode >= 2) return []

  var res = Array.isArray(opts.reserved) && opts.reserved.length >= 4 ? opts.reserved : [0, 0, 0, 0]
  var resLeft = Math.max(0, Number(res[0]) || 0)
  var resTop = Math.max(0, Number(res[1]) || 0)
  var resRight = Math.max(0, Number(res[2]) || 0)
  var resBottom = Math.max(0, Number(res[3]) || 0)

  var barPos = String(opts.barPosition || "top").toLowerCase()
  var barHidden = Boolean(opts.barHidden)
  var barSize = barHidden ? 0 : Math.max(0, Number(opts.barSize) || 0)
  var topBound = Math.max(resTop, barPos === "top" ? barSize : 0)
  var bottomBound = Math.max(resBottom, barPos === "bottom" ? barSize : 0)
  var leftBound = Math.max(resLeft, barPos === "left" ? barSize : 0)
  var rightBound = Math.max(resRight, barPos === "right" ? barSize : 0)

  var surfaces = []
  var bottomDockDip = null

  // 1. Omarchy Dock surface (when dock is persistently visible on this screen).
  var dock = opts.dock
  if (dock && dock.showing && fullscreenMode === 0) {
    var dPos = String(dock.position || "bottom").toLowerCase()
    var slotCount = Math.max(1, Math.min(32, Math.round(Number(dock.slotCount) || 1)))
    var iconSize = Math.max(16, Number(dock.iconSize) || 36)
    var iconInset = Math.max(2, Number(dock.iconInset) || 6)
    var slotSize = Math.max(iconSize + 4, Number(dock.slotSize) || (iconSize + iconInset * 2))
    var gap = Math.max(0, Number(dock.gap) || 3)
    var sm = Math.max(1, Number(dock.sm) || 4)
    var xxs = Math.max(0, Number(dock.xxs) || 2)
    var inset = Math.max(0, iconInset - sm)
    var shelfVisible = Boolean(dock.shelfVisible)

    if (dPos === "bottom") {
      var bodyW = Math.min(screenW - leftBound - rightBound - 16, slotCount * slotSize)
      if (bodyW >= slotSize) {
        var availW = screenW - leftBound - rightBound
        var bodyX = leftBound + Math.round((availW - bodyW) / 2)
        var bodyTopY = screenH - bottomBound - (slotSize + gap)
        var dockX = shelfVisible ? (bodyX - xxs) : bodyX
        var dockW = shelfVisible ? (bodyW + xxs * 2) : bodyW
        var dockY = shelfVisible ? (bodyTopY + inset) : (bodyTopY + iconInset)
        var dockRadius = shelfVisible ? Math.round(slotSize * 0.2) : Math.round(iconSize * 0.25)

        if (dockY > topBound + 20 && dockY < screenH - 12) {
          var dockSurf = {
            id: "dock",
            kind: "dock",
            x: Math.max(0, dockX),
            y: dockY,
            width: Math.min(screenW, dockW),
            maxDepth: shelfVisible ? 13 : 11,
            cornerRadius: dockRadius,
            scallopSlots: !shelfVisible,
            slotSize: slotSize,
            iconInset: iconInset,
            iconSize: iconSize
          }
          surfaces.push(dockSurf)
          // Keep the ground snowbank tucked neatly below the floating bottom dock.
          bottomDockDip = {
            dipX: Math.max(0, dockX - 12),
            dipWidth: Math.min(screenW, dockW + 24),
            dipMaxDepth: Math.max(3, Math.min(6, gap + inset + 1))
          }
        }
      }
    } else if (dPos === "left" || dPos === "right") {
      var bodyH = Math.min(screenH - topBound - bottomBound - 16, slotCount * slotSize)
      var availH = screenH - topBound - bottomBound
      var bodyY = topBound + Math.round((availH - bodyH) / 2)
      var vX = dPos === "left" ? (leftBound + gap) : (screenW - rightBound - gap - slotSize)
      var vY = shelfVisible ? (bodyY - xxs) : (bodyY + iconInset)
      if (vY > topBound + 16 && vY < screenH - bottomBound - 20) {
        surfaces.push({
          id: "dock",
          kind: "dock",
          x: Math.max(0, vX),
          y: vY,
          width: slotSize,
          maxDepth: 10,
          cornerRadius: Math.round(slotSize * 0.2)
        })
      }
    }
  }

  // 2. Open Hyprland window top ledges (only in "surfaces" mode on "top" layer).
  var snowLayer = String(opts.snowLayer || "top").toLowerCase()
  if (driftMode === "surfaces" && snowLayer === "top" && Array.isArray(opts.windows) && opts.windows.length > 0) {
    var winRadius = clamp(Number(opts.cornerRadius) || 0, 0, 14)
    var sorted = opts.windows.slice().sort(function(a, b) {
      var fa = a.floating ? 1 : 0
      var fb = b.floating ? 1 : 0
      if (fb !== fa) return fb - fa
      var ra = isFinite(Number(a.focusRank)) ? Number(a.focusRank) : 9999
      var rb = isFinite(Number(b.focusRank)) ? Number(b.focusRank) : 9999
      return ra - rb
    })

    var occluders = []
    var winLimit = MAX_DRIFT_SURFACES - surfaces.length - 1 // leave 1 slot for ground

    for (var i = 0; i < sorted.length && surfaces.length < winLimit + 1; i++) {
      var w = sorted[i]
      if (!w) continue
      var wx = Number(w.x)
      var wy = Number(w.y)
      var ww = Number(w.width)
      var wh = Number(w.height)
      if (!isFinite(wx) || !isFinite(wy) || !isFinite(ww) || !isFinite(wh)) continue
      if (Number(w.fullscreen) >= 2 || ww < 90 || wh < 60) {
        occluders.push({ x: wx, y: wy, width: ww, height: wh })
        continue
      }

      var x1 = Math.max(leftBound, wx)
      var x2 = Math.min(screenW - rightBound, wx + ww)
      var headroom = wy - topBound

      if (x2 - x1 >= 90 && headroom >= 5 && wy < screenH - bottomBound - 36) {
        var segs = [[x1, x2]]
        for (var o = 0; o < occluders.length; o++) {
          var occ = occluders[o]
          if (occ.y - 3 <= wy && (occ.y + occ.height) >= wy - 2) {
            segs = subtractInterval(segs, occ.x - 2, occ.x + occ.width + 2)
            if (segs.length === 0) break
          }
        }
        var baseId = sanitizeText(w.id || ("w" + i), 40)
        for (var s = 0; s < segs.length; s++) {
          var segX1 = segs[s][0]
          var segX2 = segs[s][1]
          var segW = segX2 - segX1
          if (segW < 64) continue
          if (surfaces.length >= MAX_DRIFT_SURFACES - 1) break

          // Respect vertical clearance against any window stacked directly above this segment
          // (e.g. tiled rows separated by a narrow gap) so snow never covers an upper window's bottom bar.
          var ceiling = topBound
          for (var u = 0; u < sorted.length; u++) {
            var upper = sorted[u]
            if (!upper || upper === w) continue
            var ux = Number(upper.x)
            var uy = Number(upper.y)
            var uw = Number(upper.width)
            var uh = Number(upper.height)
            if (!isFinite(ux) || !isFinite(uy) || !isFinite(uw) || !isFinite(uh)) continue
            var uBottom = uy + uh
            if (uBottom <= wy + 3 && uBottom > ceiling && ux < segX2 - 4 && (ux + uw) > segX1 + 4) {
              ceiling = uBottom
            }
          }
          var segHeadroom = wy - ceiling
          if (segHeadroom < 5) continue
          var winMaxDepth = clamp(Math.floor(segHeadroom - 1), 5, 24)

          surfaces.push({
            id: "win:" + baseId + (segs.length > 1 ? ":" + s : ""),
            kind: "window",
            owner: "win:" + baseId,
            originX: wx,
            windowWidth: ww,
            clearance: Math.floor(segHeadroom - 1),
            x: segX1,
            y: wy,
            width: segW,
            maxDepth: winMaxDepth,
            cornerRadius: winRadius
          })
        }
      }

      occluders.push({ x: wx, y: wy, width: ww, height: wh })
    }
  }

  // 3. Bottom of screen (or top of bottom bar).
  var groundW = screenW - leftBound - rightBound
  if (groundW >= 120) {
    var groundY = (barPos === "bottom" && !barHidden) ? (screenH - bottomBound) : screenH
    var ground = {
      id: "ground",
      kind: "ground",
      x: leftBound,
      y: groundY,
      width: groundW,
      maxDepth: 26,
      cornerRadius: 0
    }
    if (bottomDockDip) {
      ground.dipX = bottomDockDip.dipX
      ground.dipWidth = bottomDockDip.dipWidth
      ground.dipMaxDepth = bottomDockDip.dipMaxDepth
    }
    surfaces.push(ground)
  }

  return surfaces
}

// A fixed profile in window-local pixels keeps the same pockets and overhangs
// as the window moves. Interpolate seeded samples at several length scales.
function snowNoise(seed, x, span) {
  var v = x / span
  var i = Math.floor(v)
  function sample(index) {
    var a = Math.imul(index ^ seed, 0x45d9f3b)
    a = Math.imul(a ^ (a >>> 16), 0x45d9f3b)
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296
  }
  return sample(i) + (sample(i + 1) - sample(i)) * smoothstep(v - i)
}

function makeWindowProfile(drift) {
  var seed = drift.hash
  var profile = []
  var offset = drift.x - drift.originX
  for (var i = 0; i < drift.cols; i++) {
    var x = offset + i * drift.step
    var bank = snowNoise(seed, x, 78)
    var billow = snowNoise(seed ^ 157, x, 29)
    var fine = snowNoise(seed ^ 271, x, 9)
    var pocket = snowNoise(seed ^ 677, x, 19)
    var height = 0.10 + 0.43 * bank + 0.41 * billow + 0.20 * fine
    profile.push({
      depth: height,
      lip: 0.45 + 2.8 * pocket * pocket + 0.8 * fine,
      release: 0.1 + 1.25 * snowNoise(seed ^ 419, x, 36) + 0.20 * fine,
      grain: snowNoise(seed ^ 923, x, 4)
    })
  }
  return profile
}

function driftStep(surface, step) {
  return surface.scallopSlots || surface.kind === "window" ? Math.min(4, step) : step
}

function createDriftState(surface, sampleStep) {
  var scallop = Boolean(surface.scallopSlots)
  var step = driftStep(surface, sampleStep || DRIFT_SAMPLE_STEP)
  var width = Math.max(step * 4, Number(surface.width) || 120)
  var cols = Math.max(8, Math.ceil(width / step) + 1)
  var heights = new Array(cols)
  var displayHeights = new Array(cols)
  for (var i = 0; i < cols; i++) {
    heights[i] = 0
    displayHeights[i] = 0
  }
  var drift = {
    owner: surface.owner || surface.id,
    originX: surface.originX !== undefined ? surface.originX : surface.x,
    windowWidth: surface.windowWidth || width,
    clearance: surface.clearance || Infinity,
    travel: 0,
    lastMove: 0,
    vx: 0, vy: 0,
    id: String(surface.id || "ground"),
    kind: String(surface.kind || "ground"),
    hash: hashString(surface.owner || surface.id || "ground"),
    x: Number(surface.x) || 0,
    y: Number(surface.y) || 0,
    width: width,
    maxDepth: Math.max(4, Number(surface.maxDepth) || 12),
    cornerRadius: Math.max(0, Number(surface.cornerRadius) || 0),
    scallopSlots: scallop,
    slotSize: Number(surface.slotSize) || 0,
    iconInset: Number(surface.iconInset) || 0,
    iconSize: Number(surface.iconSize) || 0,
    dipX: surface.dipX !== undefined ? Number(surface.dipX) : -1,
    dipWidth: surface.dipWidth !== undefined ? Number(surface.dipWidth) : 0,
    dipMaxDepth: surface.dipMaxDepth !== undefined ? Number(surface.dipMaxDepth) : Math.max(4, Number(surface.maxDepth) || 12),
    step: step,
    cols: cols,
    heights: heights,
    displayHeights: displayHeights,
    maxHeight: 0,
    dying: false,
    opacity: 1.0,
    dirty: false
  }
  if (drift.kind === "window") drift.profile = makeWindowProfile(drift)
  return drift
}

function smoothstep(t) {
  var c = clamp(t, 0, 1)
  return c * c * (3 - 2 * c)
}

// Maximum natural snow height at a given heightfield column, incorporating
// rounded corner taper on finite ledges (dock/windows), per-icon scalloped caps
// on a clear dock, bottom-dock clearance dip on the screen floor, and wind-sculpted
// leeward banking.
function localMaxDepth(drift, colIdx, depthScale, windBias) {
  var scale = (depthScale !== undefined && depthScale > 0) ? depthScale : 1.0
  var cap = drift.maxDepth * clamp(scale, 0.35, 1.35)
  var localX = colIdx * drift.step
  var u = drift.width > 0 ? clamp(localX / drift.width, 0, 1) : 0.5
  var wBias = clamp(Number(windBias) || 0, -1, 1)

  if (drift.kind === "window") {
    var end = Math.min(localX, drift.width - localX)
    var taper = Math.sqrt(smoothstep((end - drift.cornerRadius * 0.5) / 17))
    var driftBias = 1 + wBias * (u - 0.5) * 0.28
    return Math.min(drift.clearance, cap * drift.profile[colIdx].depth * driftBias * taper)
  }

  // Gentle wind-sculpted dune profile so full drifts look organic, never flat bars.
  var phase = (drift.hash % 1000) * 0.006283185
  var dune = 0.80 + 0.20 * (0.5 + 0.5 * Math.sin(u * Math.PI * 3.1 + phase) * Math.cos(u * Math.PI * 1.7 + phase * 0.6))
  cap *= dune

  // Wind-driven leeward banking: snow piles subtly deeper downwind and against the leeward edge.
  if (drift.kind === "ground") {
    var leeTilt = 1.0 + wBias * (u - 0.5) * 0.44
    var leeEdge = wBias >= 0 ? smoothstep((u - 0.78) / 0.22) : smoothstep((0.22 - u) / 0.22)
    cap *= clamp(leeTilt + Math.abs(wBias) * leeEdge * 0.20, 0.68, 1.36)
  } else {
    cap *= clamp(1.0 + wBias * (u - 0.5) * 0.26, 0.80, 1.22)
  }

  if (drift.scallopSlots && drift.slotSize > 0 && drift.iconSize > 0) {
    // Individual pillowy snow cap on each dock icon when the clear dock has no shelf.
    var slotPos = localX % drift.slotSize
    var pad = Math.max(1, drift.iconInset + 1)
    var span = Math.max(8, drift.iconSize - 2)
    if (localX <= 1 || localX >= drift.width - 1 || slotPos <= pad || slotPos >= pad + span) {
      return 0
    }
    var iconU = clamp((slotPos - pad) / span, 0, 1)
    var dome = Math.pow(Math.sin(iconU * Math.PI), 0.62)
    cap *= dome
  } else if (drift.kind !== "ground") {
    var taper = Math.max(14, drift.cornerRadius + 10)
    var leftFactor = smoothstep(localX / taper)
    var rightFactor = smoothstep((drift.width - localX) / taper)
    cap *= Math.min(leftFactor, rightFactor)
  } else if (drift.dipWidth > 0 && drift.dipX >= 0) {
    var screenX = drift.x + localX
    var dipStart = drift.dipX
    var dipEnd = drift.dipX + drift.dipWidth
    var feather = 26
    if (screenX > dipStart - feather && screenX < dipEnd + feather) {
      var inDip = 1.0
      if (screenX < dipStart) inDip = smoothstep((screenX - (dipStart - feather)) / feather)
      else if (screenX > dipEnd) inDip = smoothstep(((dipEnd + feather) - screenX) / feather)
      var targetDip = Math.min(cap, drift.dipMaxDepth)
      cap = cap + (targetDip - cap) * inDip
    }
  }

  return Math.max(0, cap)
}

function sampleDriftHeight(drift, screenX) {
  if (!drift || drift.cols < 2) return 0
  var f = (screenX - drift.x) / drift.step
  if (f < 0 || f > drift.cols - 1) return 0
  var i0 = Math.floor(f)
  var i1 = Math.min(drift.cols - 1, i0 + 1)
  var t = f - i0
  var height = drift.heights[i0] * (1 - t) + drift.heights[i1] * t
  return drift.kind === "window" ? Math.min(height, drift.clearance) : height
}

// Deposits a soft Gaussian puff of snow onto a drift when a flake lands.
function depositSnow(drift, screenX, flakeSize, accumulationRate, windBias, depthScale) {
  if (!drift || drift.dying) return false
  var rate = Number(accumulationRate)
  if (!isFinite(rate) || rate <= 0) return false
  if (screenX < drift.x - 6 || screenX > drift.x + drift.width + 6) return false

  var centerCol = (screenX - drift.x) / drift.step
  var size = clamp(Number(flakeSize) || 8, 3, 24)
  // Finer footprint for scalloped dock icons; wide soft Gaussian for continuous drifts.
  var rawSigmaPx = drift.scallopSlots ? (8 + size * 0.45) : (16 + size * 0.9)
  if (drift.kind === "window") rawSigmaPx = 6 + size * 0.68
  var sigmaCols = clamp(rawSigmaPx / drift.step, 1.8, 5.2)
  var radius = Math.ceil(sigmaCols * 2.2)
  var peak = (0.34 + size * 0.032) * rate
  if (drift.kind === "window") peak *= 2.45
  else if (drift.kind !== "ground") peak *= 0.85

  var windLean = clamp(Number(windBias) || 0, -1, 1) * (drift.scallopSlots ? 0.45 : 1.15)
  var minC = Math.max(0, Math.floor(centerCol - radius))
  var maxC = Math.min(drift.cols - 1, Math.ceil(centerCol + radius))
  var changed = false

  for (var c = minC; c <= maxC; c++) {
    var dist = (c - (centerCol + windLean)) / sigmaCols
    var w = Math.exp(-0.5 * dist * dist)
    if (w < 0.04) continue
    var cap = localMaxDepth(drift, c, depthScale, windBias)
    if (cap <= 0.15) continue
    var cur = drift.heights[c]
    if (cur >= cap) continue
    // Asymptotic headroom taper so drifts approach equilibrium organically.
    var headroomRatio = clamp(1 - (cur / cap), 0.08, 1.0)
    var next = Math.min(cap, cur + peak * w * headroomRatio)
    if (next > cur + 0.001) {
      drift.heights[c] = next
      changed = true
    }
  }

  if (changed) drift.dirty = true
  return changed
}

// Performs gentle angle-of-repose slumping, optional downwind wind-drift creep,
// cap clamping, and smooth display catch-up.
function relaxDrift(drift, dt, depthScale, windBias) {
  if (!drift || drift.cols < 2) return false
  var stepDt = clamp(dt, 0.001, 0.1)
  var h = drift.heights
  var d = drift.displayHeights
  var n = drift.cols
  var wBias = clamp(Number(windBias) || 0, -1, 1)
  var maxSlope = drift.kind === "window" ? 3.15 : (drift.scallopSlots ? 1.45 : 1.15)
  var relaxRate = Math.min(0.45, stepDt * 3.8)
  var changed = false

  for (var i = 0; i < n - 1; i++) {
    var diff = h[i] - h[i + 1]
    if (diff > maxSlope) {
      var transfer = (diff - maxSlope) * relaxRate
      h[i] -= transfer
      h[i + 1] += transfer
    } else if (diff < -maxSlope) {
      var transferR = (-diff - maxSlope) * relaxRate
      h[i + 1] -= transferR
      h[i] += transferR
    }
  }

  // Subtle downwind wind-drift creep during strong wind / blizzards.
  var absWind = Math.abs(wBias)
  if (!drift.scallopSlots && absWind > 0.35) {
    var creep = (absWind - 0.35) * 0.24 * stepDt
    if (wBias > 0) {
      for (var cw = n - 2; cw >= 1; cw--) {
        if (h[cw] > 0.5) {
          var moveR = h[cw] * creep
          h[cw] -= moveR
          h[cw + 1] += moveR
        }
      }
    } else {
      for (var cwl = 1; cwl < n - 1; cwl++) {
        if (h[cwl] > 0.5) {
          var moveL = h[cwl] * creep
          h[cwl] -= moveL
          h[cwl - 1] += moveL
        }
      }
    }
  }

  // Pin finite ledge endpoints smoothly to 0 and ease any excess above local cap.
  if (drift.kind !== "ground") {
    h[0] = 0
    h[n - 1] = 0
  }

  var caps = drift.caps
  if (!caps || drift.capScale !== depthScale || drift.capWind !== wBias) {
    caps = new Array(n)
    for (var col = 0; col < n; col++) caps[col] = localMaxDepth(drift, col, depthScale, wBias)
    drift.caps = caps
    drift.capScale = depthScale
    drift.capWind = wBias
  }
  var blend = Math.min(1.0, stepDt * 4.2)
  var maxH = 0
  for (var j = 0; j < n; j++) {
    var cap = caps[j]
    if (h[j] > cap) {
      h[j] = Math.max(cap, h[j] - Math.max(0.6, (h[j] - cap) * 3.0) * stepDt)
    }
    var delta = h[j] - d[j]
    if (Math.abs(delta) > 0.02) {
      d[j] += delta * blend
      changed = true
    } else if (d[j] !== h[j]) {
      d[j] = h[j]
      changed = true
    }
    if (d[j] > maxH) maxH = d[j]
  }

  drift.maxHeight = maxH
  if (changed) drift.dirty = true
  return changed
}

// Computes subtle deterministic icicle drops hanging beneath thick ledge snowdrifts.
function iciclesForDrift(drift) {
  if (!drift || drift.kind === "ground" || drift.maxHeight < 7.0 || !drift.displayHeights) return []
  var hs = drift.displayHeights
  var n = drift.cols
  var step = drift.step
  var out = []
  var minSpacingPx = drift.scallopSlots ? Math.max(18, drift.slotSize * 0.45) : 34
  var stride = Math.max(2, Math.round(minSpacingPx / step))
  var offset = 2 + (drift.hash % Math.max(1, stride - 1))

  for (var i = offset; i < n - 2; i += stride + Math.round((snowNoise(drift.hash, i, 1) - 0.5) * stride)) {
    var h = hs[i]
    if (h < 6.8) continue
    // Require neighboring snow support so icicles never float in an empty gap.
    if (hs[i - 1] < 4.0 || hs[i + 1] < 4.0) continue
    var jitter = snowNoise(drift.hash ^ 388, i, 1)
    var depthRatio = clamp((h - 6.5) / 5.5, 0, 1)
    var len = 2.6 + depthRatio * (2.6 + jitter * 2.4)
    var w = 1.5 + depthRatio * (0.5 + jitter)
    if (drift.kind === "window" && jitter < 0.32) continue
    out.push({
      x: Math.min(drift.width - 3, i * step + (jitter - 0.5) * 4),
      length: Number(len.toFixed(2)),
      width: Number(w.toFixed(2)),
      alpha: Number((0.28 + depthRatio * 0.34).toFixed(2))
    })
  }
  return out
}

// Smoothly melts a drift down toward zero (when snow stops, surface vanishes, or user clears).
function meltDrift(drift, dt, meltSpeed) {
  if (!drift || drift.cols < 2) return false
  var stepDt = clamp(dt, 0.001, 0.1)
  var speed = Math.max(0.2, Number(meltSpeed) || 1.0)
  var h = drift.heights
  var d = drift.displayHeights
  var n = drift.cols
  var maxH = 0
  var changed = false

  for (var i = 0; i < n; i++) {
    if (h[i] > 0) {
      var drop = (0.85 + h[i] * 0.24) * speed * stepDt
      h[i] = Math.max(0, h[i] - drop)
      changed = true
    }
    if (d[i] > 0) {
      var dDrop = (1.0 + d[i] * 0.30) * speed * stepDt
      d[i] = Math.max(0, d[i] - dDrop)
      if (d[i] < 0.06) d[i] = 0
      changed = true
    }
    if (d[i] > maxH) maxH = d[i]
  }

  if (drift.dying) {
    drift.opacity = Math.max(0, drift.opacity - stepDt * 2.6)
    changed = true
  }

  drift.maxHeight = maxH
  if (changed) drift.dirty = true
  return maxH > 0.05 && (!drift.dying || drift.opacity > 0.02)
}

function resampleArray(src, nextCols) {
  var out = new Array(nextCols)
  if (!src || src.length === 0) {
    for (var z = 0; z < nextCols; z++) out[z] = 0
    return out
  }
  if (src.length === nextCols) return src.slice()
  var last = src.length - 1
  for (var i = 0; i < nextCols; i++) {
    var pos = nextCols > 1 ? (i / (nextCols - 1)) * last : 0
    var i0 = Math.floor(pos)
    var i1 = Math.min(last, i0 + 1)
    var t = pos - i0
    out[i] = src[i0] * (1 - t) + src[i1] * t
  }
  return out
}

// Quickshell receives client geometry asynchronously. Project only the visual
// position by about one render frame, never the physics or collision bounds.
// Reject one-off teleports, reverse direction immediately and drop the lead
// when samples stop arriving.
function trackWindow(d, dx, dy, dt, continuous) {
  var valid = continuous && dt >= 0.005 && dt < 0.09 && Math.abs(dx) + Math.abs(dy) < 105
  function velocity(prev, delta) {
    if (!valid || !delta) return 0
    var v = delta / dt
    if (prev * v < 0) return 0
    return clamp(0.46 * prev + 0.54 * v, -1250, 1250)
  }
  d.vx = velocity(d.vx, dx)
  d.vy = velocity(d.vy, dy)
}

function displayLead(d, now, frameSeconds) {
  var age = Math.max(0, (now - d.lastMove) / 1000)
  var frame = clamp(frameSeconds || 1 / 60, 0.007, 0.021)
  return 1.28 * frame * (1 - smoothstep((age - frame) / (frame * 1.5)))
}

// Break the bank along its natural weak spots. Loss depends on travel at
// speed, so a stream of small position updates still produces one cascade.
function shakeWindow(d, dx, dy, now, shedOut) {
  var distance = Math.sqrt(dx * dx + dy * dy)
  if (!distance) return
  var elapsed = (now - d.lastMove) / 1000
  var dt = elapsed > 0 && elapsed < 0.15 ? elapsed : 0.05
  trackWindow(d, dx, dy, elapsed, d.lastMove > 0)
  if (elapsed > 0.18) d.travel = 0
  d.lastMove = now
  if (d.maxHeight < 0.6) return
  var speed = distance / dt
  var strength = smoothstep((speed - 75) / 510)
  if (!strength) return
  var old = d.travel
  if (old >= 2.2) return
  d.travel = Math.min(2.2, old + distance * strength / 310)
  var powder = Math.exp(-0.48 * (d.travel - old))
  var lost = []
  var mass = 0
  var tallest = 0
  for (var i = 0; i < d.cols; i++) {
    var p = d.profile[i]
    var u = i * d.step / d.width
    var threshold = p.release + 0.32 * (dx < 0 ? 1 - u : u)
    var residual = 0.045 + 0.35 * p.grain * p.grain
    var start = 1 - (1 - residual) * smoothstep((old - threshold) / 0.34)
    var end = 1 - (1 - residual) * smoothstep((d.travel - threshold) / 0.34)
    // Loose powder goes first. Denser sections stay until their bond breaks.
    var keep = Math.max(0.15, powder * end / start)
    var depth = d.displayHeights[i]
    var drop = depth * (1 - keep)
    lost.push(drop)
    mass += drop * d.step
    d.heights[i] *= keep
    d.displayHeights[i] *= keep
    tallest = Math.max(tallest, d.displayHeights[i])
  }
  if (mass > 0) {
    if (shedOut) shedOut.push({
      kind: "window", x: d.x, y: d.y, width: d.width, owner: d.owner,
      maxHeight: d.maxHeight, intensity: strength, heights: lost,
      step: d.step, mass: mass, vx: clamp(dx / dt, -1150, 1150),
      vy: clamp(dy / dt, -750, 750)
    })
    d.maxHeight = tallest
    d.shedDirty = true
    d.dirty = true
  }
}

// Sample only where snow actually came loose. Area rather than event count
// controls the number of particles even at high refresh rates.
function shedOrigins(shed, rand) {
  var origins = []
  var heights = shed.heights
  if (!heights || !heights.length) return origins
  var unit = Math.max(46, (shed.mass || 0) / 130, shed.width * 0.055)
  var balance = rand() * unit
  for (var i = 0; i < heights.length; i++) {
    var h = heights[i]
    if (h < 0.02) continue
    balance += h * shed.step
    while (balance >= unit && origins.length < 144) {
      balance -= unit
      origins.push({
        x: shed.x + clamp((i + rand() - 0.5) * shed.step, 0, shed.width),
        y: shed.y - rand() * Math.min(shed.maxHeight, 1.6 + h * 2)
      })
    }
  }
  return origins
}

// Reproject snow into the newly exposed sections when occlusion changes.
// The window's own coordinates stay fixed even as the visible edge slides.
function copyVisibleSnow(target, sources) {
  var source = sources[0]
  target.lastMove = source.lastMove
  target.travel = source.travel
  target.vx = source.vx
  target.vy = source.vy
  for (var i = 1; i < target.cols - 1; i++) {
    var local = target.x - target.originX + i * target.step
    for (var j = 0; j < sources.length; j++) {
      var src = sources[j]
      var offset = local - (src.x - src.originX)
      if (offset < 0 || offset >= src.width) continue
      var k = Math.min(src.cols - 1, Math.round(offset / src.step))
      target.heights[i] = Math.min(src.heights[k], target.clearance)
      target.displayHeights[i] = Math.min(src.displayHeights[k], target.clearance)
      target.maxHeight = Math.max(target.maxHeight, target.displayHeights[i])
      break
    }
  }
  target.dirty = true
}

// Reconciles existing drift heightfields against a fresh surface list from the desktop.
// Preserves accumulated snow across minor moves/resizes, shakes off snow on big jumps,
// emits optional shedding events for falling snow showers, and gracefully fades removed surfaces.
function syncDriftSurfaces(existingDrifts, nextSurfaces, sampleStep, shedOut, nowMs, presentWindows) {
  var now = nowMs === undefined ? Date.now() : nowMs
  var sections = {}
  var owners = {}
  var baseStep = sampleStep || DRIFT_SAMPLE_STEP
  var emitShed = Array.isArray(shedOut)
  var byId = {}
  var list = Array.isArray(existingDrifts) ? existingDrifts : []
  for (var i = 0; i < list.length; i++) {
    var item = list[i]
    if (!item || !item.id) continue
    byId[item.id] = item
    if (item.kind === "window" && !item.dying) {
      if (!sections[item.owner]) sections[item.owner] = []
      sections[item.owner].push(item)
    }
  }

  var seen = {}
  var out = []
  var surfaces = Array.isArray(nextSurfaces) ? nextSurfaces : []

  for (var j = 0; j < surfaces.length && out.length < MAX_DRIFT_SURFACES; j++) {
    var s = surfaces[j]
    if (!s || !s.id) continue
    seen[s.id] = true
    var prev = byId[s.id]
    if (s.kind === "window") {
      var owner = s.owner || s.id
      var originX = s.originX !== undefined ? s.originX : s.x
      // Process each old section once, before clipping to a new screen edge.
      // A resize or a moving occluder alone should not dislodge any snow.
      var sources = sections[owner]
      if (!owners[owner] && sources && sources[0].windowWidth === (s.windowWidth || s.width)) {
        for (var k = 0; k < sources.length; k++) {
          var src = sources[k]
          shakeWindow(src, originX - src.originX, s.y - src.y, now, emitShed ? shedOut : null)
        }
      }
      owners[owner] = true
      var clipped = !prev || prev.dying || prev.width !== s.width
        || prev.windowWidth !== (s.windowWidth || s.width)
        || prev.x - prev.originX !== s.x - originX
      if (clipped) {
        var next = createDriftState(s, baseStep)
        if (sources) copyVisibleSnow(next, sources)
        out.push(next)
        continue
      }
      prev.originX = originX
      var clearance = s.clearance || Infinity
      if (prev.clearance !== clearance) {
        prev.caps = null
        prev.clearance = clearance
        if (clearance < prev.maxHeight) {
          // Clip the collision surface along with the rendered edge.
          for (var col = 0; col < prev.cols; col++) {
            prev.heights[col] = Math.min(prev.heights[col], clearance)
            prev.displayHeights[col] = Math.min(prev.displayHeights[col], clearance)
          }
          prev.maxHeight = clearance
          prev.dirty = true
          prev.shedDirty = true
        }
      }
    }
    if (prev) {
      var scallop = Boolean(s.scallopSlots)
      var step = driftStep(s, baseStep)
      var nextCols = Math.max(8, Math.ceil(Math.max(step * 4, s.width) / step) + 1)
      if (nextCols !== prev.cols || step !== prev.step) {
        prev.heights = resampleArray(prev.heights, nextCols)
        prev.displayHeights = resampleArray(prev.displayHeights, nextCols)
        prev.caps = null
        prev.cols = nextCols
        prev.step = step
        prev.dirty = true
      }
      var geomChanged = prev.width !== s.width
        || prev.maxDepth !== s.maxDepth
        || prev.cornerRadius !== (Number(s.cornerRadius) || 0)
        || prev.iconSize !== (Number(s.iconSize) || 0)
        || prev.iconInset !== (Number(s.iconInset) || 0)
        || prev.scallopSlots !== scallop
        || prev.slotSize !== (Number(s.slotSize) || 0)
        || (s.kind === "ground" && prev.x !== s.x)
        || prev.dipMaxDepth !== (s.dipMaxDepth !== undefined ? s.dipMaxDepth : s.maxDepth)
        || prev.dipX !== (s.dipX !== undefined ? s.dipX : -1)
        || prev.dipWidth !== (s.dipWidth !== undefined ? s.dipWidth : 0)
      prev.x = Number(s.x) || 0
      prev.y = Number(s.y) || 0
      prev.width = Math.max(step * 4, Number(s.width) || 120)
      prev.maxDepth = Math.max(4, Number(s.maxDepth) || 12)
      prev.cornerRadius = Math.max(0, Number(s.cornerRadius) || 0)
      prev.scallopSlots = scallop
      prev.slotSize = Number(s.slotSize) || 0
      prev.iconInset = Number(s.iconInset) || 0
      prev.iconSize = Number(s.iconSize) || 0
      prev.dipX = s.dipX !== undefined ? Number(s.dipX) : -1
      prev.dipWidth = s.dipWidth !== undefined ? Number(s.dipWidth) : 0
      prev.dipMaxDepth = s.dipMaxDepth !== undefined ? Number(s.dipMaxDepth) : prev.maxDepth
      prev.dying = false
      prev.opacity = 1.0
      if (geomChanged) {
        prev.caps = null
        prev.dirty = true
      }
      out.push(prev)
    } else {
      out.push(createDriftState(s, baseStep))
    }
  }

  // Keep vanished surfaces that still hold visible snow briefly so they fade/melt cleanly,
  // and trigger a falling snow shower when a snowy dock/window first vanishes.
  for (var m = 0; m < list.length && out.length < MAX_DRIFT_SURFACES; m++) {
    var old = list[m]
    if (!old || seen[old.id]) continue
    if (old.kind === "window" && (owners[old.owner] || (presentWindows && presentWindows[old.owner]))) continue
    if (old.maxHeight > 0.4 && old.opacity > 0.04) {
      if (!old.dying && emitShed && old.maxHeight > 0.8) {
        shedOut.push({
          x: old.x,
          y: old.y,
          width: old.width,
          maxHeight: old.maxHeight,
          owner: old.owner,
          heights: old.displayHeights.slice(),
          step: old.step,
          intensity: 0.9,
          kind: old.kind
        })
      }
      old.dying = true
      out.push(old)
    }
  }

  return out
}

// ------------------------------------------------------------ Settings Persistence

function defaultSettings() {
  return {
    mode: "auto",           // auto | off | flurry | steady | heavy | blizzard
    layer: "top",           // top (over windows, under menus/lock) | wallpaper (over wallpaper, behind windows)
    drifts: "surfaces",     // surfaces (bottom + dock + windows) | bottom (bottom + dock) | off
    opacity: 0.85,          // 0.2 .. 1.0
    refreshEnabled: true,   // explicit user toggle for periodic Open-Meteo checks
    refreshMinutes: 15,     // 5 .. 60
    customLocation: null    // null -> follow Omarchy weather.json or geo.omarchy.org
  }
}

function parseSettings(raw) {
  var defaults = defaultSettings()
  var data = safeJsonParse(raw, 8192)
  if (!data || Array.isArray(data)) return defaults

  var mode = String(data.mode || defaults.mode).toLowerCase()
  if (VALID_MODES.indexOf(mode) === -1) mode = defaults.mode

  var layer = String(data.layer || defaults.layer).toLowerCase()
  if (VALID_LAYERS.indexOf(layer) === -1) layer = defaults.layer

  var drifts = String(data.drifts || defaults.drifts).toLowerCase()
  if (VALID_DRIFTS.indexOf(drifts) === -1) drifts = defaults.drifts

  var opacity = clamp(data.opacity !== undefined ? data.opacity : defaults.opacity, 0.2, 1.0)
  var refreshEnabled = data.refreshEnabled !== undefined ? Boolean(data.refreshEnabled) : defaults.refreshEnabled
  var refreshMinutes = Math.round(clamp(data.refreshMinutes !== undefined ? data.refreshMinutes : defaults.refreshMinutes, 5, 60))

  var customLocation = null
  if (data.customLocation && typeof data.customLocation === "object") {
    var parsedLoc = parseLocationFile(JSON.stringify(data.customLocation))
    if (hasCoordinates(parsedLoc)) customLocation = parsedLoc
  }

  return {
    mode: mode,
    layer: layer,
    drifts: drifts,
    opacity: Number(opacity.toFixed(2)),
    refreshEnabled: refreshEnabled,
    refreshMinutes: refreshMinutes,
    customLocation: customLocation
  }
}

function serializeSettings(settings) {
  var clean = parseSettings(JSON.stringify(settings || {}))
  return JSON.stringify(clean, null, 2) + "\n"
}

function pickWeightedIndex(weights, unitRand) {
  var r = clamp(unitRand, 0, 0.999999)
  var acc = 0
  for (var i = 0; i < weights.length; i++) {
    acc += Number(weights[i]) || 0
    if (r < acc) return i
  }
  return Math.max(0, weights.length - 1)
}

if (typeof module !== "undefined") {
  module.exports = {
    MAX_RESPONSE_BYTES: MAX_RESPONSE_BYTES,
    VALID_MODES: VALID_MODES,
    VALID_LAYERS: VALID_LAYERS,
    VALID_DRIFTS: VALID_DRIFTS,
    MAX_DRIFT_SURFACES: MAX_DRIFT_SURFACES,
    DRIFT_SAMPLE_STEP: DRIFT_SAMPLE_STEP,
    sanitizeText: sanitizeText,
    effectivePresetForMode: effectivePresetForMode,
    clamp: clamp,
    safeJsonParse: safeJsonParse,
    countryCode: countryCode,
    parseLocationFile: parseLocationFile,
    isAutoLocation: isAutoLocation,
    hasCoordinates: hasCoordinates,
    effectiveLocation: effectiveLocation,
    parseGeocodingResults: parseGeocodingResults,
    conditionKeyForWmo: conditionKeyForWmo,
    classifyWeather: classifyWeather,
    shouldUseImperial: shouldUseImperial,
    presetConfig: presetConfig,
    flakeCountForScreen: flakeCountForScreen,
    parseHexColor: parseHexColor,
    toHex: toHex,
    mixRgb: mixRgb,
    relativeLuminance: relativeLuminance,
    deriveSnowPalette: deriveSnowPalette,
    buildSprites: buildSprites,
    hashString: hashString,
    parseDockConfig: parseDockConfig,
    subtractInterval: subtractInterval,
    windowRect: windowRect,
    computeSurfaces: computeSurfaces,
    createDriftState: createDriftState,
    localMaxDepth: localMaxDepth,
    sampleDriftHeight: sampleDriftHeight,
    depositSnow: depositSnow,
    relaxDrift: relaxDrift,
    iciclesForDrift: iciclesForDrift,
    meltDrift: meltDrift,
    displayLead: displayLead,
    shedOrigins: shedOrigins,
    syncDriftSurfaces: syncDriftSurfaces,
    defaultSettings: defaultSettings,
    parseSettings: parseSettings,
    serializeSettings: serializeSettings,
    pickWeightedIndex: pickWeightedIndex
  }
}
