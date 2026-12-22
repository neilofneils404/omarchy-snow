// Paint the two contours from the same samples used for collisions and
// shedding. The overhang is small enough to leave the titlebar usable.
function paint(ctx, d, base, pal) {
  var n = d.cols
  var hs = d.displayHeights
  var shape = d.profile
  var w = d.width
  var step = d.step
  var last = n - 1
  var top = []
  var lip = []
  for (var i = 0; i < n; i++) {
    var h = Math.min(d.clearance, hs[i])
    // A fine, fixed dusting keeps the skyline granular even at saturation.
    var grit = (shape[i].grain - 0.5) * Math.min(1.55, h * 0.25)
    top.push(-Math.min(d.clearance, h + grit))
    lip.push(Math.min(1, h * 0.17) * shape[i].lip)
  }

  // Blend short quadratic arcs, preserving little shoulders on each crest.
  function contour(from, to, mix, shift, reverse) {
    var start = reverse ? last : 0
    var end = reverse ? 0 : last
    var dir = reverse ? -1 : 1
    var x = reverse ? w : 0
    var y = base
    if (reverse) ctx.lineTo(x, y)
    else ctx.moveTo(x, y)
    for (var j = start + dir; j !== end; j += dir) {
      var nx = Math.min(w, j * step)
      var ny = base + from[j] + (to[j] - from[j]) * mix + shift * Math.min(1, hs[j] / 4)
      ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2)
      x = nx
      y = ny
    }
    ctx.quadraticCurveTo(x, y, reverse ? 0 : w, base)
  }

  function band(upper, lower, shift, color, alpha) {
    ctx.beginPath()
    contour(top, lip, upper, 0, false)
    contour(top, lip, lower, shift, true)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.globalAlpha = alpha
    ctx.fill()
  }

  ctx.save()
  var depth = Math.max(4, d.maxHeight)
  var grad = ctx.createLinearGradient(0, base - depth, 0, base + 4)
  grad.addColorStop(0, "#ffffff")
  grad.addColorStop(0.55, pal.bankMid)
  grad.addColorStop(0.87, pal.bankBlue)
  grad.addColorStop(1, pal.bankShade)

  band(0, 1, 2.4, pal.driftShadow, pal.isLight ? 0.32 : 0.64)
  band(0, 1, 0, grad, 1)
  band(0, 0.56, 0, "#f8fcff", 0.53)
  band(0, 0.19, 0.2, "#ffffff", 0.85)

  // Scattered facets, anchored to the bank. No frame-to-frame noise.
  ctx.fillStyle = "#ffffff"
  for (var k = 1; k < last; k++) {
    var grain = shape[k].grain
    if (hs[k] < 3 || grain < 0.46) continue
    var gx = k * step
    var gy = base + top[k] * (0.15 + 0.46 * shape[k].depth)
    ctx.globalAlpha = (grain - 0.38) * 0.86
    ctx.beginPath()
    ctx.arc(gx, gy, 0.48 + grain * 0.69, 0, 2 * Math.PI)
    ctx.fill()
    if (grain > 0.77 && hs[k] + 2 < d.clearance) {
      ctx.globalAlpha = 0.84
      ctx.beginPath()
      ctx.arc(gx, base + top[k] + 0.6, 1.25, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
  ctx.beginPath()
  contour(top, lip, 0, 0, false)
  ctx.strokeStyle = pal.isLight ? pal.driftCrest : "#ffffff"
  ctx.lineWidth = pal.isLight ? 1.15 : 0.85
  ctx.globalAlpha = 0.53 * Math.min(1, d.maxHeight / 5)
  ctx.stroke()
  ctx.restore()
}
