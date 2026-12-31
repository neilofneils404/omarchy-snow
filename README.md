# Omarchy Snow

Snow piles up on your windows and dock. Move a window slowly to carry the snow with it, or flick it to shake the snow off.

[![Snow falls on two windows and the dock. A drag shakes snow off one window, then the bar switches from Steady to Blizzard and Melt clears the drifts.](media/omarchy-snow.webp)](https://github.com/neilofneils404/omarchy-snow/raw/refs/heads/main/media/omarchy-snow.mp4)

[Download the 1080p MP4 · 13 seconds](https://github.com/neilofneils404/omarchy-snow/raw/refs/heads/main/media/omarchy-snow.mp4) · [Install](#install) · [Bar controls](#bar-controls)

The `neil.snow` plugin for [Omarchy](https://omarchy.org) can follow your local weather or make it snow on demand. Choose **Desktop** and **Surfaces** to catch snow on Hyprland windows. The sun icon beside **Drifts** melts accumulated snow while flakes keep falling.

## Features

- **Real-time local weather**: Automatically reads your Omarchy Weather location (or auto-detects via `geo.omarchy.org`) and checks Open-Meteo for live snowfall and wind:
  - **Flurry** — airy, delicate drift when light snow starts outside
  - **Steady** — cozy snow-day with big, fluffy foreground flakes and slow crystalline spin
  - **Heavy** — lush three-plane winter snowfall
  - **Blizzard** — windswept diagonal gusts driven by live wind speed & direction
- **Organic snow accumulation & snowdrifts**:
  - **Screen floor & bottom bar**: Slowly builds a layered, wind-sculpted snowbank along the bottom of each monitor (or along the top edge of a bottom bar), dipping cleanly beneath a bottom dock so icons stay unobstructed.
  - **Omarchy dock**: Automatically tracks your dock's position, visibility, and background style — forming a continuous snowdrift along a glassy dock shelf or individual scalloped snow caps on each icon when the dock is transparent, and shedding snow when the dock tucks away.
  - **Open Hyprland windows** collect uneven drifts along exposed edges. Snow tapers at the corners and fits into narrow gaps between tiles. A quick drag breaks the drift into clumps and fine powder. Clumps can settle on the window below.
  - **Tactile winter details**: Micro settling puffs when flakes touch down, delicate translucent frost icicles on thick ledge drifts, leeward wind banking, and gentle melt-away when snowfall stops.
- **On-demand snow**: Trigger any snow mood right from the bar popup, right-click the bar icon to toggle snow instantly, or control it from the terminal / a Hyprland keybind.
- **Adapts live to every Omarchy theme**: Reads `Commons.Color` reactively so snowflakes and snowdrifts harmonize with dark themes and stay crisp with cool frost rims on light themes.
- **100% click-through & lightweight**: Uses Wayland empty input regions (`mask: Region {}`), pre-rendered theme SVG textures, tightly bounded per-surface drift canvases repainted only when dirty, and pauses completely (0% CPU/GPU) when not snowing or when the screen is locked.
- **Desktop or Wallpaper layer**: Let snow drift gently across your whole desktop (under menus & lock screen) or strictly over your wallpaper behind open windows.

## Install

Install directly with the Omarchy plugin CLI:

```bash
omarchy plugin add https://github.com/neilofneils404/omarchy-snow.git --enable
```

## Remove

Remove the plugin with the Omarchy plugin CLI:

```bash
omarchy plugin remove neil.snow
```

Optionally remove your saved plugin settings as well:

```bash
rm -f ~/.local/state/omarchy/settings/neil-snow.json
```

## Dependencies & Network

Version 1.0.1 fixes an automatic-weather opt-out bypass in earlier versions.

- **Runtime:** Omarchy shell (Quickshell), Hyprland, and `curl` (included with Omarchy).
- **Optional network requests:** When **Live Weather Check** is enabled (you can disable it anytime in the bar popup), the plugin queries fixed HTTPS endpoints via `curl` with timeouts and response-size limits:
  - `https://geo.omarchy.org/` — fallback IP geolocation when neither Omarchy Weather nor a custom city is configured
  - `https://api.open-meteo.com/v1/forecast` — live temperature, snowfall, and wind data
  - `https://geocoding-api.open-meteo.com/v1/search` — on-demand city search from the popup's location picker
- **When Live Weather Check is off:** no automatic geolocation or forecast request runs, including startup, switching snowfall to Live, changing the saved location, or updates to Omarchy Weather. Disabling checks cancels pending network work. You can still explicitly refresh weather (middle-click, refresh button, or `omarchy-shell snow refresh`), which may use IP geolocation if no coordinates are saved, and explicitly search cities online (typed search text is sent to Open-Meteo). Neither action re-enables automatic checks. Last-known weather and manual snowfall remain available.
- **Local files:** Persists its own settings to `~/.local/state/omarchy/settings/neil-snow.json`. Reads `~/.local/state/omarchy/settings/weather.json` and `~/.config/omarchy/shell.json` read-only and never modifies user configuration.

## Bar Controls

- **Left-click**: Open the Snow control card (mode selector, live weather readout, Desktop/Wallpaper layer, Drifts selector & Melt button, Opacity slider, Live Weather Check toggle, and optional city search)
- **Right-click**: Instant toggle ("make it snow on command!")
- **Middle-click**: Refresh live weather now

**Reduced motion:** live/automatic snowfall pauses immediately when Omarchy disables animations.
Weather information and your chosen settings remain available. Selecting a manual
snowfall preset is an explicit opt-in to this visual effect; choosing Live again
respects the global setting. No existing settings are rewritten.

## CLI & Hyprland Keybinds

Control snowfall and snowdrifts from anywhere via `omarchy-shell snow`:

```bash
omarchy-shell snow flurry           # Light flurries
omarchy-shell snow steady           # Cozy snow-day (big fluffy flakes)
omarchy-shell snow heavy            # Heavy snowfall
omarchy-shell snow blizzard         # Windswept blizzard
omarchy-shell snow auto             # Follow live local weather
omarchy-shell snow off              # Gently melt snow away
omarchy-shell snow toggle           # Quick on/off toggle
omarchy-shell snow layer top        # Over windows (under menus/lock)
omarchy-shell snow layer wallpaper  # Behind windows, over wallpaper
omarchy-shell snow drifts surfaces  # Accumulate on screen bottom, dock, and open windows
omarchy-shell snow drifts bottom    # Accumulate on screen bottom and dock only
omarchy-shell snow drifts off       # Disable snow accumulation
omarchy-shell snow clear            # Gently melt accumulated snowdrifts now
omarchy-shell snow opacity 0.65     # Adjust intensity (0.2–1.0)
omarchy-shell snow refresh          # Fetch live weather now
omarchy-shell snow status           # Print current JSON state
```

Example Hyprland keybind (`~/.config/hypr/bindings.conf`):

```ini
bindd = SUPER SHIFT, S, Toggle desktop snow, exec, omarchy-shell snow toggle
```

## Development & Tests

```bash
node tests/snow-model.test.js
omarchy plugin validate .
omarchy agent look plugin .
omarchy agent look plugin . --set previewMode=steady --set previewPreset=steady
```

The optional integration fixture in `tests/privacy-fixture/` uses the
Omarchy compatibility kit’s `isolated_wayland.py` runner. It instantiates the
real service with a synthetic home and an offline stub for `curl` (no external
requests), and checks both existing and missing location files, opt-out startup,
file watcher changes, manual refresh/search, and cancellation. Run it with:

```bash
tests/privacy-fixture/run.sh /path/to/isolated_wayland.py /usr/share/omarchy /new/evidence-dir
```

## License

[MIT](LICENSE)
