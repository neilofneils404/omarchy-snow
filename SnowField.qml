import QtQuick
import "SnowModel.js" as SnowModel
import "WindowBank.js" as WindowBank

// Per-monitor GPU-accelerated snowfall field with organic surface snowdrifts.
// Renders pre-baked theme-adapted SVG snowflake sprites across 3 parallax depth
// planes (far mist, mid crystals, big fluffy foreground flakes) with organic
// two-harmonic flutter, slow crystal tumble, surging wind gusts, layered
// snowdrifts (screen floor, dock / per-icon caps, exposed window ledges),
// subtle frost icicles on thick ledges, and tactile landing/shedding puffs.
Item {
  id: root

  property string preset: "none"
  property real userOpacity: 0.85
  property real liveWindBias: 0.35
  property bool useLiveWind: false
  property bool paused: false
  property var sprites: []
  property var palette: null
  property var surfaceLayout: null
  signal windowMoved()
  property bool driftsEnabled: true

  // Emitted once fade-out, drift melting, and shed puffs finish so the host PanelWindow hides cleanly.
  readonly property bool hasDrifts: _maxDriftHeight > 0.25
  readonly property bool visuallyActive: _fade > 0.004 || _activeTarget > 0 || _maxDriftHeight > 0.15 || _activePuffs > 0

  readonly property int maxFlakes: 220
  readonly property int maxDrifts: SnowModel.MAX_DRIFT_SURFACES
  readonly property int maxPuffs: 196
  property int _activeCount: 0
  property int _activeTarget: 0
  property int _activePuffs: 0
  property real _fade: 0.0
  property real _time: 0.0
  property real _maxDriftHeight: 0.0
  property real _paintAccum: 0.0
  property real _driftAccum: 0.0
  property real _frameSeconds: 1 / 60
  property real _followUntil: 0
  property bool _clearing: false
  property string _lastAppliedPreset: "none"
  property string _lastPaletteSig: ""
  property var _cfg: SnowModel.presetConfig("none")
  property var _flakes: []
  property var _drifts: []
  property var _puffs: []
  property int _puffCursor: 0
  property bool _initialized: false

  function clearDrifts() {
    if (_maxDriftHeight > 0.15) {
      _clearing = true
    }
  }

  function _rand(min, max) {
    return min + Math.random() * (max - min)
  }

  function _pickDepth() {
    var r = Math.random()
    if (r < 0.34) return 0       // far plane
    if (r < 0.78) return 1       // mid plane
    return 2                     // near snow-day plane
  }

  function _configureFlake(f, cfg, startRandomY) {
    var w = Math.max(320, root.width)
    var h = Math.max(240, root.height)
    var depth = _pickDepth()
    var spriteIdx = SnowModel.pickWeightedIndex(cfg.spriteWeights, Math.random())

    // Favor oversized dreamy bokeh & fluffy flakes on the near plane,
    // delicate crystals & fluff in the mid plane, soft flakes far away.
    if (depth === 2 && spriteIdx === 3) spriteIdx = Math.random() < 0.55 ? 4 : 1
    if (depth === 0 && spriteIdx === 4) spriteIdx = 0

    var sizeSpan = cfg.maxSize - cfg.minSize
    var size
    var speedFactor
    var baseAlpha
    if (depth === 0) {
      size = cfg.minSize + sizeSpan * _rand(0.0, 0.28)
      speedFactor = _rand(0.42, 0.65)
      baseAlpha = _rand(0.32, 0.54)
    } else if (depth === 1) {
      size = cfg.minSize + sizeSpan * _rand(0.28, 0.68)
      speedFactor = _rand(0.74, 1.05)
      baseAlpha = _rand(0.58, 0.86)
    } else {
      size = (cfg.minSize + sizeSpan * _rand(0.68, 1.0)) * cfg.nearBoost
      speedFactor = _rand(1.05, 1.38)
      baseAlpha = _rand(0.72, 0.96)
    }

    var baseVy = _rand(cfg.speedMin, cfg.speedMax) * speedFactor
    f.depth = depth
    f.spriteIdx = spriteIdx
    f.size = size
    f.vy = baseVy
    f.vxDrift = _rand(-12, 12) * (0.5 + depth * 0.3)
    f.phase1 = _rand(0, Math.PI * 2)
    f.phase2 = _rand(0, Math.PI * 2)
    f.freq1 = _rand(0.45, 1.15)
    f.freq2 = _rand(1.3, 2.4)
    f.amp = cfg.swayAmp * _rand(0.55, 1.25) * (0.55 + depth * 0.35)
    f.rot = _rand(0, 360)
    f.rotSpeed = _rand(-1, 1) * cfg.spinSpeed * (spriteIdx === 1 || spriteIdx === 2 || spriteIdx === 3 ? 1.15 : 0.45)
    f.baseAlpha = baseAlpha
    f.twinkle = (spriteIdx === 1 || spriteIdx === 2 || spriteIdx === 3)
    f.catchRand = Math.random()
    f.x = _rand(-40, w + 40)
    f.y = startRandomY ? _rand(-size, h + size) : -size - _rand(4, 56)
  }

  function _ensurePool() {
    if (_initialized) return
    _initialized = true
    var list = []
    var cfg = SnowModel.presetConfig(preset === "none" ? "steady" : preset)
    for (var i = 0; i < maxFlakes; i++) {
      var f = {}
      _configureFlake(f, cfg, true)
      list.push(f)
    }
    _flakes = list

    var puffs = []
    for (var p = 0; p < maxPuffs; p++) {
      puffs.push({
        drag: 0,
        owner: "",
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        gravity: 0,
        size: 6,
        grow: 0,
        age: 0,
        life: 0.35,
        alpha: 0.6,
        spriteIdx: 0,
        rot: 0,
        rotSpeed: 0
      })
    }
    _puffs = puffs
  }

  function _allocPuff() {
    _ensurePool()
    for (var i = 0; i < maxPuffs; i++) {
      var idx = (_puffCursor + i) % maxPuffs
      if (!_puffs[idx].active) {
        _puffCursor = (idx + 1) % maxPuffs
        return _puffs[idx]
      }
    }
    var fallback = _puffs[_puffCursor]
    _puffCursor = (_puffCursor + 1) % maxPuffs
    return fallback
  }

  // Subtle settling sparkle/powder puff when a foreground or mid flake lands on a drift.
  function _spawnLandingPuff(x, y, flakeSize) {
    var p = _allocPuff()
    p.active = true
    p.x = x - flakeSize * 0.45
    p.y = y - flakeSize * 0.42
    p.vx = _rand(-14, 14)
    p.vy = _rand(-18, -5)
    p.gravity = 42
    p.drag = 0
    p.owner = ""
    p.size = Math.max(4.5, flakeSize * 0.78)
    p.grow = 7.5
    p.age = 0
    p.life = _rand(0.24, 0.38)
    p.alpha = _rand(0.45, 0.72)
    p.spriteIdx = Math.random() < 0.65 ? 0 : 4
    p.rot = _rand(0, 360)
    p.rotSpeed = _rand(-40, 40)
    if (_activePuffs < maxPuffs) _activePuffs++
  }

  // Packed pieces carry some of the ledge's momentum. Loose grains and
  // powder slow down in the air and hang in its wake.
  readonly property string chunkSprite: SnowModel.svgToDataUri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">' +
    '<defs><linearGradient id="ice" x2="0%" y2="100%"><stop stop-color="#ffffff"/>' +
    '<stop offset=".56" stop-color="#eef7ff"/><stop offset="1" stop-color="#93b6d8"/></linearGradient></defs>' +
    '<path fill="url(#ice)" d="M4 26Q1 17 9 16Q11 8 19 10Q28 2 35 14Q44 12 44 23Q49 34 37 33' +
    'Q33 41 23 37Q16 43 12 35Q4 36 4 26Z"/><circle cx="4" cy="12" r="2" fill="white"/></svg>')

  function _spawnShedShower(shed) {
    var origins = SnowModel.shedOrigins(shed, Math.random)
    var vx = shed.vx || 0
    var vy = shed.vy || 0
    var wind = root.useLiveWind ? root.liveWindBias : 0.45
    for (var i = 0; i < origins.length; i++) {
      var p = _allocPuff()
      var choice = Math.random()
      var chunk = choice < 0.23 && shed.maxHeight > 4
      var mist = choice > 0.86
      var size = chunk ? _rand(7, Math.min(19, 7 + shed.maxHeight * 0.9))
                       : mist ? _rand(12, 27) : _rand(2.4, 6.8)
      var carry = chunk ? _rand(0.26, 0.58) : _rand(0.03, 0.30)
      p.active = true
      p.owner = shed.owner
      p.x = origins[i].x - size * 0.5
      p.y = origins[i].y - size * 0.55
      p.vx = vx * carry + _rand(-75, 75) + wind * 18
      p.vy = vy * carry - _rand(12, 82) * (0.55 + shed.intensity)
      p.gravity = chunk ? _rand(660, 880) : mist ? 95 : _rand(270, 540)
      p.drag = chunk ? 0.95 : mist ? 4.8 : 2.4
      p.size = size
      p.grow = mist ? size * 1.25 : -size * 0.48
      p.age = 0
      p.life = chunk ? _rand(0.64, 1.06) : mist ? _rand(0.24, 0.54) : _rand(0.65, 1.32)
      p.alpha = mist ? _rand(0.13, 0.30) : _rand(0.78, 1)
      p.spriteIdx = chunk ? -1 : mist ? 4 : 0
      p.rot = _rand(0, 360)
      p.rotSpeed = _rand(-280, 280) + vx * 0.28
    }
    if (origins.length) _activePuffs = Math.min(maxPuffs, _activePuffs + origins.length)
  }

  function _syncSurfaces() {
    var nextList = driftsEnabled && surfaceLayout ? surfaceLayout.surfaces : []
    var owners = driftsEnabled && surfaceLayout ? surfaceLayout.presentWindows : {}
    var sheds = []
    var moved = false
    for (var k = 0; k < nextList.length; k++) {
      var next = nextList[k]
      var old = _drifts[k]
      if (next.kind === "window" && old && old.id === next.id
          && (old.x !== next.x || old.y !== next.y || old.width !== next.width)) {
        moved = true
        break
      }
    }
    if (moved) {
      windowMoved()
      _followUntil = Date.now() + 90
    }
    _drifts = SnowModel.syncDriftSurfaces(_drifts, nextList, SnowModel.DRIFT_SAMPLE_STEP,
      root.paused || !driftsEnabled || _clearing ? null : sheds, Date.now(), owners)
    for (var i = 0; i < sheds.length; i++) _spawnShedShower(sheds[i])
    _syncDriftItems(false, true)
  }

  function _positionBank(canvas, d, now) {
    var lead = d.kind === "window" ? SnowModel.displayLead(d, now, _frameSeconds) : 0
    canvas.x = Math.round(d.x + (d.vx || 0) * lead)
    canvas.y = Math.round(d.y + (d.vy || 0) * lead - (canvas.height - canvas.padBottom))
  }

  function _syncDriftItems(forcePaint, layoutOnly) {
    var now = Date.now()
    var drifts = _drifts
    var count = drifts ? drifts.length : 0
    var palSig = root.palette && root.palette.signature ? root.palette.signature : ""
    var paletteChanged = palSig !== _lastPaletteSig
    if (paletteChanged) _lastPaletteSig = palSig

    for (var i = 0; i < maxDrifts; i++) {
      var canvas = driftRepeater.itemAt(i)
      if (!canvas) continue
      if (i >= count) {
        if (canvas.visible) {
          canvas.visible = false
          canvas.driftData = null
        }
        continue
      }
      var d = drifts[i]
      var show = d.maxHeight > 0.08 && d.opacity > 0.02 && !(d.kind === "window" && d.dying)
      var replaced = canvas.driftData !== d
      canvas.driftData = d
      var padTop = d.kind === "ground" ? 14 : 10
      // Extra bottom room on window/dock ledges for subtle frost icicles.
      var padBottom = d.kind === "ground" ? 1 : 11
      var targetH = Math.ceil(d.maxDepth + padTop + padBottom)
      canvas.padTop = padTop
      canvas.padBottom = padBottom
      canvas.width = Math.max(8, Math.ceil(d.width))
      canvas.height = Math.max(12, targetH)
      _positionBank(canvas, d, now)
      var fade = d.kind === "window" ? Math.min(1, d.maxHeight / 1.5) : 1
      canvas.opacity = Math.max(0, Math.min(1, fade * d.opacity * root.userOpacity))
      canvas.visible = show

      if (show && (forcePaint || replaced || paletteChanged || d.shedDirty || (!layoutOnly && d.dirty))) {
        d.shedDirty = false
        d.dirty = false
        canvas.requestPaint()
      }
    }
  }

  function _syncPreset() {
    _ensurePool()
    var nextCfg = SnowModel.presetConfig(preset)
    _cfg = nextCfg
    var nextTarget = SnowModel.flakeCountForScreen(preset, width, height, maxFlakes)
    _activeTarget = nextTarget

    if (nextTarget > 0) {
      var prevActive = _activeCount
      var presetSwitched = (_lastAppliedPreset !== preset && _lastAppliedPreset !== "none")
      var startingFresh = (_fade <= 0.01 || prevActive === 0)

      for (var i = 0; i < nextTarget; i++) {
        var f = _flakes[i]
        if (startingFresh) {
          // Spread nicely across the screen on startup so snow feels immediately present
          // as it fades in gently over ~1 second.
          _configureFlake(f, nextCfg, true)
        } else if (i >= prevActive) {
          // Newly added flakes when ramping up (e.g. flurry -> steady) drift in from the top!
          _configureFlake(f, nextCfg, false)
        } else if (presetSwitched) {
          // Existing flakes smoothly adopt the new preset's size, speed, and sprite mix
          // while preserving their current screen position.
          var keepX = f.x
          var keepY = f.y
          _configureFlake(f, nextCfg, true)
          f.x = keepX
          f.y = keepY
        }
        var item = flakeRepeater.itemAt(i)
        if (item) {
          item.width = f.size
          item.height = f.size
          item.spriteIndex = f.spriteIdx
          item.z = f.depth === 2 ? 2 : 0
          item.visible = true
        }
      }

      // Hide any excess slots when stepping down (e.g. heavy -> flurry).
      for (var j = nextTarget; j < _activeCount; j++) {
        var extra = flakeRepeater.itemAt(j)
        if (extra) extra.visible = false
      }
      _activeCount = nextTarget
      _lastAppliedPreset = preset
    }
  }

  onPresetChanged: _syncPreset()
  onSurfaceLayoutChanged: _syncSurfaces()
  onDriftsEnabledChanged: _syncSurfaces()
  onPaletteChanged: _syncDriftItems(true)
  onUserOpacityChanged: _syncDriftItems(false)
  onWidthChanged: if (width > 0 && height > 0) { _syncPreset(); _syncSurfaces() }
  onHeightChanged: if (width > 0 && height > 0) { _syncPreset(); _syncSurfaces() }
  Component.onCompleted: if (width > 0 && height > 0) { _syncPreset(); _syncSurfaces() }

  Repeater {
    id: flakeRepeater
    model: root.maxFlakes

    Image {
      id: flakeImg
      property int spriteIndex: 0
      visible: false
      z: 0
      source: (root.sprites && root.sprites.length > spriteIndex) ? root.sprites[spriteIndex] : ""
      sourceSize: Qt.size(48, 48)
      smooth: true
      mipmap: true
      cache: true
      asynchronous: false
      transformOrigin: Item.Center
    }
  }

  // Tightly-bounded per-surface snowdrift canvases (sits between far/mid flakes and near bokeh flakes).
  Repeater {
    id: driftRepeater
    model: root.maxDrifts

    Canvas {
      id: driftCanvas
      property var driftData: null
      property int padTop: 10
      property int padBottom: 11
      visible: false
      z: 1
      renderStrategy: Canvas.Cooperative
      antialiasing: true

      onPaint: {
        var ctx = getContext("2d")
        if (!ctx) return
        ctx.clearRect(0, 0, width, height)

        var d = driftData
        if (!d || d.maxHeight <= 0.08 || !d.displayHeights || d.cols < 2) return

        var pal = root.palette || SnowModel.deriveSnowPalette("#101315", "#cacccc", "#7aa2f7", "#707880")
        var hs = d.displayHeights
        var n = d.cols
        var step = d.step
        var baseY = height - padBottom
        var isLedge = d.kind !== "ground"
        var isScalloped = Boolean(d.scallopSlots)

        function buildTopCurve(c, yOffset, scaleH, shiftCols) {
          var shift = shiftCols || 0
          function ptY(idx) {
            var k = Math.max(0, Math.min(n - 1, idx + shift))
            var h = hs[k] * scaleH
            var off = (isScalloped && yOffset > 0) ? (yOffset * Math.min(1, h / 1.5)) : yOffset
            return baseY - h + off
          }
          c.moveTo(0, ptY(0))
          for (var i = 0; i < n - 1; i++) {
            var x0 = Math.min(width, i * step)
            var y0 = ptY(i)
            var x1 = Math.min(width, (i + 1) * step)
            var y1 = ptY(i + 1)
            var midX = (x0 + x1) * 0.5
            var midY = (y0 + y1) * 0.5
            c.quadraticCurveTo(x0, y0, midX, midY)
          }
          c.lineTo(width, ptY(n - 1))
        }

        function traceBottomEdge(c) {
          if (!isLedge) {
            c.lineTo(width, baseY + padBottom)
            c.lineTo(0, baseY + padBottom)
            return
          }
          // Soft pillowed tuck along dock/window border; stays cleanly flush at 0 inside clear-dock icon gaps.
          for (var i = n - 1; i >= 0; i--) {
            var x = Math.min(width, i * step)
            var hVal = hs[i]
            var droop = (isScalloped && hVal < 0.3) ? 0 : Math.min(2.2, hVal * 0.22)
            c.lineTo(x, baseY + droop)
          }
        }

        // 0. Layered back snowbank ridge on the screen floor for wintry depth.
        if (!isLedge && d.maxHeight >= 3.2) {
          ctx.save()
          ctx.beginPath()
          // Subtle phase-shifted secondary snow ridge peeking slightly behind the foreground bank.
          var backShift = Math.max(3, Math.min(10, Math.round(n * 0.04)))
          c_back: {
            var b0 = Math.max(0, Math.min(n - 1, backShift))
            var firstBH = Math.min(d.maxDepth * 1.18, hs[b0] * 1.14 + (hs[b0] > 1.5 ? 1.8 : 0))
            ctx.moveTo(0, baseY - firstBH)
            for (var bi = 0; bi < n - 1; bi++) {
              var bx0 = Math.min(width, bi * step)
              var bk0 = Math.min(n - 1, bi + backShift)
              var bh0 = Math.min(d.maxDepth * 1.18, hs[bk0] * 1.12 + (hs[bk0] > 1.5 ? 1.5 : 0))
              var bx1 = Math.min(width, (bi + 1) * step)
              var bk1 = Math.min(n - 1, bi + 1 + backShift)
              var bh1 = Math.min(d.maxDepth * 1.18, hs[bk1] * 1.12 + (hs[bk1] > 1.5 ? 1.5 : 0))
              ctx.quadraticCurveTo(bx0, baseY - bh0, (bx0 + bx1) * 0.5, baseY - (bh0 + bh1) * 0.5)
            }
            ctx.lineTo(width, baseY - hs[n - 1] * 1.1)
            ctx.lineTo(width, baseY + padBottom)
            ctx.lineTo(0, baseY + padBottom)
            ctx.closePath()
          }
          var backGrad = ctx.createLinearGradient(0, Math.max(0, baseY - d.maxHeight * 1.2), 0, baseY)
          backGrad.addColorStop(0.0, pal.driftMid || pal.soft)
          backGrad.addColorStop(1.0, pal.driftBase || pal.glint)
          ctx.globalAlpha = pal.isLight ? 0.52 : 0.44
          ctx.fillStyle = backGrad
          ctx.fill()
          ctx.restore()
        }

        // 1. Delicate translucent frost icicles hanging beneath thick dock/window snow caps.
        if (isLedge && d.maxHeight >= 7.0) {
          var icicles = SnowModel.iciclesForDrift(d)
          if (icicles.length > 0) {
            ctx.save()
            for (var ic = 0; ic < icicles.length; ic++) {
              var drop = icicles[ic]
              var ix = drop.x
              var iy = baseY + 1.4
              var iw = drop.width
              var ilen = drop.length
              var iceGrad = ctx.createLinearGradient(ix, iy, ix, iy + ilen)
              iceGrad.addColorStop(0.0, pal.driftTop || pal.core)
              iceGrad.addColorStop(0.55, pal.driftBase || pal.glint)
              iceGrad.addColorStop(1.0, pal.isLight ? (pal.driftCrest || pal.rim) : "#ffffff")

              ctx.beginPath()
              ctx.moveTo(ix - iw * 0.5, iy)
              ctx.quadraticCurveTo(ix - iw * 0.25, iy + ilen * 0.65, ix, iy + ilen)
              ctx.quadraticCurveTo(ix + iw * 0.25, iy + ilen * 0.65, ix + iw * 0.5, iy)
              ctx.closePath()
              ctx.globalAlpha = drop.alpha * (pal.isLight ? 0.95 : 0.82)
              ctx.fillStyle = iceGrad
              ctx.fill()

              // Tiny specular highlight bead on the icicle tip.
              ctx.beginPath()
              ctx.arc(ix, iy + ilen * 0.72, 0.55, 0, Math.PI * 2)
              ctx.globalAlpha = drop.alpha * 0.9
              ctx.fillStyle = "#ffffff"
              ctx.fill()
            }
            ctx.restore()
          }
        }

        if (d.kind === "window") {
          WindowBank.paint(ctx, d, baseY, pal)
          return
        }

        // 2. Soft contact shadow grounding the drift on docks and windows.
        if (isLedge) {
          ctx.save()
          ctx.beginPath()
          buildTopCurve(ctx, 1.3, 0.92, 0)
          for (var sb = n - 1; sb >= 0; sb--) {
            var sx = Math.min(width, sb * step)
            var sh = hs[sb]
            var sDroop = (isScalloped && sh < 0.35) ? 0 : Math.min(3.1, sh * 0.28 + (sh > 0.35 ? 0.7 : 0))
            ctx.lineTo(sx, baseY + sDroop)
          }
          ctx.closePath()
          ctx.globalAlpha = pal.isLight ? 0.22 : 0.32
          ctx.fillStyle = pal.driftShadow || pal.rim
          ctx.fill()
          ctx.restore()
        }

        // 3. Main sculpted snowdrift body with theme-adapted gradient.
        ctx.save()
        ctx.beginPath()
        buildTopCurve(ctx, 0, 1.0, 0)
        traceBottomEdge(ctx)
        ctx.closePath()

        var gradTop = Math.max(0, baseY - Math.max(4, d.maxHeight))
        var grad = ctx.createLinearGradient(0, gradTop, 0, baseY + 2)
        grad.addColorStop(0.0, pal.driftTop || pal.core)
        grad.addColorStop(0.52, pal.driftMid || pal.soft)
        grad.addColorStop(1.0, pal.driftBase || pal.glint)
        ctx.globalAlpha = pal.isLight ? 0.96 : 0.94
        ctx.fillStyle = grad
        ctx.fill()

        // 4. Subtle lower pillow contour for storybook 3D depth.
        if (d.maxHeight > 4.8) {
          ctx.clip()
          ctx.beginPath()
          buildTopCurve(ctx, 2.2, 0.56, 0)
          ctx.lineTo(width, baseY + padBottom + 2)
          ctx.lineTo(0, baseY + padBottom + 2)
          ctx.closePath()
          ctx.globalAlpha = pal.isLight ? 0.16 : 0.14
          ctx.fillStyle = pal.driftBase || pal.glint
          ctx.fill()
        }
        ctx.restore()

        // 5. Crisp crest highlight (dark themes) or cool frost rim (light themes).
        // For scalloped clear-dock icon caps, skip stroking across empty gaps between icons.
        function strokeCrest(c, yOffset, scaleH) {
          c.beginPath()
          if (!isScalloped) {
            buildTopCurve(c, yOffset, scaleH, 0)
            c.stroke()
            return
          }
          var drawing = false
          for (var ci = 0; ci < n - 1; ci++) {
            var h0 = hs[ci] * scaleH
            var h1 = hs[ci + 1] * scaleH
            if (h0 <= 0.18 && h1 <= 0.18) {
              drawing = false
              continue
            }
            var cx0 = Math.min(width, ci * step)
            var cy0 = baseY - h0 + yOffset
            var cx1 = Math.min(width, (ci + 1) * step)
            var cy1 = baseY - h1 + yOffset
            if (!drawing) {
              c.moveTo(cx0, cy0)
              drawing = true
            }
            c.quadraticCurveTo(cx0, cy0, (cx0 + cx1) * 0.5, (cy0 + cy1) * 0.5)
          }
          c.stroke()
        }

        ctx.save()
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        if (pal.isLight) {
          ctx.strokeStyle = pal.driftCrest || pal.rim
          ctx.lineWidth = 1.25
          ctx.globalAlpha = 0.44
          strokeCrest(ctx, 0.4, 1.0)
          ctx.strokeStyle = "#ffffff"
          ctx.lineWidth = 1.0
          ctx.globalAlpha = 0.72
          strokeCrest(ctx, 1.4, 0.96)
        } else {
          ctx.strokeStyle = pal.driftCrest || "#ffffff"
          ctx.lineWidth = 1.15
          ctx.globalAlpha = 0.64
          strokeCrest(ctx, 0.4, 1.0)
        }
        ctx.restore()

        // 6. Whisper-soft deterministic frost glints on thicker snow peaks.
        if (d.maxHeight >= 4.5) {
          ctx.save()
          ctx.fillStyle = "#ffffff"
          var stride = Math.max(6, Math.floor(n / 9))
          var seedOffset = (d.hash % stride)
          for (var g = seedOffset; g < n - 1; g += stride) {
            if (hs[g] < 4.2) continue
            var gx = Math.min(width - 2, g * step)
            var gy = baseY - hs[g] + 1.8
            var twinkle = 0.65 + 0.35 * Math.sin(root._time * 2.6 + g * 1.7 + d.hash)
            ctx.globalAlpha = (pal.isLight ? 0.85 : 0.68) * twinkle
            ctx.beginPath()
            ctx.arc(gx, gy, 1.1, 0, Math.PI * 2)
            ctx.fill()
          }
          ctx.restore()
        }
      }
    }
  }

  // Tactile landing micro-puffs & falling snow-shedding shower particles (reuses cached sprites).
  Repeater {
    id: puffRepeater
    model: root.maxPuffs

    Image {
      id: puffImg
      property int spriteIndex: 0
      visible: false
      z: 3
      source: spriteIndex === -1 ? root.chunkSprite : (root.sprites && root.sprites.length > spriteIndex) ? root.sprites[spriteIndex] : ""
      sourceSize: Qt.size(32, 32)
      smooth: true
      mipmap: true
      cache: true
      asynchronous: false
      transformOrigin: Item.Center
    }
  }

  FrameAnimation {
    id: anim
    running: !root.paused && root.width > 0 && root.height > 0
      && (root._activeTarget > 0 || root._fade > 0.004 || root._maxDriftHeight > 0.15 || root._activePuffs > 0)

    onTriggered: {
      var dt = Math.min(frameTime, 0.05)
      if (dt <= 0) return

      root._frameSeconds += (dt - root._frameSeconds) * 0.12
      if (root._followUntil) {
        var now = Date.now()
        for (var wi = 0; wi < root._drifts.length; wi++) {
          var bank = root._drifts[wi]
          if (bank.kind !== "window") continue
          var canvas = driftRepeater.itemAt(wi)
          if (canvas) root._positionBank(canvas, bank, now)
        }
        if (now >= root._followUntil) root._followUntil = 0
      }
      root._time += dt
      var t = root._time

      // Smooth fade-in (~0.9s) and gentle melt-away fade-out (~1.25s).
      var targetFade = root._activeTarget > 0 ? 1.0 : 0.0
      if (root._fade < targetFade) {
        root._fade = Math.min(targetFade, root._fade + dt * 1.15)
      } else if (root._fade > targetFade) {
        root._fade = Math.max(targetFade, root._fade - dt * 0.80)
      }

      if (root._fade <= 0.004 && root._activeTarget === 0 && root._activeCount > 0) {
        root._fade = 0.0
        for (var h = 0; h < root._activeCount; h++) {
          var hiddenItem = flakeRepeater.itemAt(h)
          if (hiddenItem) hiddenItem.visible = false
        }
        root._activeCount = 0
        root._lastAppliedPreset = "none"
      }

      var cfg = root._cfg
      var w = root.width
      var height = root.height
      var count = root._activeCount
      var flakes = root._flakes
      var drifts = root._drifts
      var driftCount = drifts ? drifts.length : 0
      var canDeposit = root.driftsEnabled && cfg.active && !root._clearing && driftCount > 0 && root._fade > 0.25

      // Two-harmonic wind gust field. In Live Weather mode, outdoor wind direction
      // and speed tilt both the snowfall and the leeward drift sculpture.
      var windDir = root.useLiveWind ? root.liveWindBias : (cfg.name === "blizzard" ? 0.85 : 0.45)
      var gustWave = 0.65 * Math.sin(t * 0.27) + 0.35 * Math.sin(t * 0.69 + 1.4)
      var globalWind = (cfg.windBase * windDir) + (cfg.windGust * (0.45 * windDir + 0.55) * gustWave)

      var masterOpacity = root._fade * root.userOpacity * (cfg.active ? cfg.opacityScale : 0.9)
      var margin = 48

      for (var i = 0; i < count; i++) {
        var f = flakes[i]
        var prevY = f.y
        var depthWindScale = 0.45 + f.depth * 0.38
        var flutter = Math.cos(t * f.freq1 + f.phase1) * f.amp
                    + 0.4 * Math.cos(t * f.freq2 + f.phase2) * f.amp

        f.x += (globalWind * depthWindScale + f.vxDrift + flutter) * dt
        f.y += f.vy * dt
        f.rot = (f.rot + f.rotSpeed * dt) % 360

        // Wrap horizontally seamlessly across monitor edges.
        if (f.x > w + margin) f.x = -margin
        else if (f.x < -margin) f.x = w + margin

        // Check if this falling flake lands on a surface snowdrift.
        var landed = false
        if (canDeposit) {
          var cx = f.x + f.size * 0.5
          var prevBottom = prevY + f.size * 0.72
          var currBottom = f.y + f.size * 0.72
          for (var di = 0; di < driftCount; di++) {
            var d = drifts[di]
            if (d.dying) continue
            if (cx < d.x + 2 || cx > d.x + d.width - 2) continue
            if (d.kind === "dock") {
              if (f.depth < 1 || f.catchRand > 0.62) continue
            } else if (d.kind === "window") {
              if (f.depth < 1 || f.catchRand > 0.46) continue
            } else {
              if (f.depth === 0 && f.catchRand > 0.70) continue
            }

            var surfY = d.y - SnowModel.sampleDriftHeight(d, cx)
            if (prevBottom <= surfY + 5 && currBottom >= surfY - 1) {
              var deposited = SnowModel.depositSnow(d, cx, f.size, cfg.accumulationRate, windDir, cfg.driftDepthScale)
              if (deposited && f.depth >= 1 && Math.random() < (f.depth === 2 ? 0.55 : 0.22)) {
                root._spawnLandingPuff(cx, surfY, f.size)
              }
              root._configureFlake(f, cfg, false)
              landed = true
              break
            }
          }
        }

        // Recycle softly above the top once a flake drifts below the bottom.
        if (!landed && f.y > height + f.size + 8) {
          if (cfg.active) {
            root._configureFlake(f, cfg, false)
          } else {
            f.y = -f.size - 16
          }
        }

        var item = flakeRepeater.itemAt(i)
        if (!item) continue

        // Gentle edge fade-in at top & soft melt near bottom edge.
        var edgeFade = 1.0
        if (f.y < 36) edgeFade = Math.max(0.0, (f.y + f.size) / (36 + f.size))
        else if (f.y > height - 42 && !canDeposit) edgeFade = Math.max(0.0, (height - f.y + 8) / 50)

        var shimmer = f.twinkle ? (0.86 + 0.14 * Math.sin(t * 2.2 + f.phase1)) : 1.0

        item.x = f.x
        item.y = f.y
        item.rotation = f.rot
        item.opacity = Math.max(0.0, Math.min(1.0, f.baseAlpha * masterOpacity * edgeFade * shimmer))
        if (item.width !== f.size) {
          item.width = f.size
          item.height = f.size
        }
        if (item.spriteIndex !== f.spriteIdx) {
          item.spriteIndex = f.spriteIdx
        }
        var targetZ = f.depth === 2 ? 2 : 0
        if (item.z !== targetZ) item.z = targetZ
      }

      // Advance landing micro-puffs and shed snow shower particles.
      if (root._activePuffs > 0 && root._puffs.length === root.maxPuffs) {
        var alivePuffs = 0
        for (var pi = 0; pi < root.maxPuffs; pi++) {
          var pf = root._puffs[pi]
          if (!pf.active) continue
          var pItem = puffRepeater.itemAt(pi)
          pf.age += dt
          if (pf.age >= pf.life || pf.y > height + 30) {
            pf.active = false
            if (pItem) pItem.visible = false
            continue
          }
          alivePuffs++
          var oldBottom = pf.y + pf.size * 0.8
          pf.vy += pf.gravity * dt
          if (pf.drag) {
            var damping = 1 / (1 + pf.drag * dt)
            pf.vx *= damping
            pf.vy *= damping
          }
          pf.x += pf.vx * dt
          pf.y += pf.vy * dt
          // A tumbling clump can land on a lower ledge, but never on its source.
          if (pf.spriteIdx === -1 && pf.vy > 0 && canDeposit) {
            var landingX = pf.x + pf.size * 0.5
            for (var li = 0; li < driftCount; li++) {
              var ledge = drifts[li]
              if (ledge.dying || ledge.owner === pf.owner || landingX < ledge.x
                  || landingX > ledge.x + ledge.width) continue
              var top = ledge.y - SnowModel.sampleDriftHeight(ledge, landingX)
              if (oldBottom <= top && pf.y + pf.size * 0.8 >= top) {
                SnowModel.depositSnow(ledge, landingX, pf.size, 0.65, windDir, cfg.driftDepthScale)
                pf.vy = -24
                pf.gravity = 84
                pf.spriteIdx = 4
                pf.grow = pf.size
                pf.life = 0.22
                pf.age = 0
                break
              }
            }
          }
          pf.rot = (pf.rot + pf.rotSpeed * dt) % 360
          var lifeU = pf.age / pf.life
          var fadeEnv = pf.drag ? 1 - SnowModel.smoothstep((lifeU - 0.30) / 0.70)
                               : (lifeU < 0.18 ? lifeU / 0.18 : (1 - lifeU) / 0.82)
          var sz = Math.max(2.5, pf.size + pf.grow * lifeU)
          if (pItem) {
            pItem.x = pf.x
            pItem.y = pf.y
            pItem.width = sz
            pItem.height = sz
            pItem.rotation = pf.rot
            pItem.spriteIndex = pf.spriteIdx
            pItem.opacity = Math.max(0, Math.min(1, pf.alpha * fadeEnv * root.userOpacity))
            pItem.visible = true
          }
        }
        root._activePuffs = alivePuffs
      }

      // Advance snowdrift physics (slumping + wind-drift creep while snowing, melting when off/clearing/dying).
      root._paintAccum += dt
      root._driftAccum += dt
      if (root._driftAccum < 1 / 30 - 0.001) return
      var driftDt = root._driftAccum
      root._driftAccum = 0
      var maxH = 0.0
      var keepDrifts = null
      for (var k = 0; k < driftCount; k++) {
        var drift = drifts[k]
        var shouldMelt = drift.dying || root._clearing || !cfg.active || !root.driftsEnabled
        if (shouldMelt) {
          var meltSpeed = root._clearing ? 4.2 : (drift.dying ? 3.6 : (!root.driftsEnabled ? 3.5 : 0.65))
          var alive = SnowModel.meltDrift(drift, driftDt, meltSpeed)
          if (!alive && drift.dying) {
            if (!keepDrifts) keepDrifts = drifts.slice(0, k)
            continue
          }
        } else {
          SnowModel.relaxDrift(drift, driftDt, cfg.driftDepthScale, windDir)
        }
        if (keepDrifts) keepDrifts.push(drift)
        if (drift.maxHeight > maxH) maxH = drift.maxHeight
      }

      if (keepDrifts) {
        root._drifts = keepDrifts
      }
      root._maxDriftHeight = maxH
      if (root._clearing && maxH <= 0.15) {
        root._clearing = false
      }

      // Throttle snowdrift Canvas repaints to ~14 Hz (only repaints dirty surfaces).
      if (root._paintAccum >= 0.065 || keepDrifts || maxH <= 0.15) {
        root._paintAccum = 0.0
        root._syncDriftItems(false)
      }
    }
  }
}
