# Lumin UV — Project Lumin's live UV tracker

A "weather radar for UV": an interactive world map that shows how strong the sun's UV is anywhere on Earth, right now and for the next 48 hours, plus a per-location panel that tells you when it's safe to be outside and how to protect yourself.

Part of **Pillar 1 — Digital Ecosystem, Technology & Social Media** (Digital Tools & Trackers).

## Features

- **Live UV map**: the whole world is coloured by UV index, running green → yellow → orange → red → magenta → purple → deep violet up to UV 16+, so the most intense spots stand out. Night is shaded, so you can see the day/night line move.
- **UV contour lines** at 3, 6, 8, 11 and 13 (labelled on the map), plus a **"Highest on Earth" marker** at the current global peak.
- **Vector basemap** (MapLibre + OpenFreeMap): crisp labels at every zoom, down to street level.
- **Timeline scrubber + play button**: drag from 12 hours ago to 48 hours ahead, or press play to animate UV moving across the globe.
- **Hover probe** (desktop): the UV value under your cursor.
- **Location panel**: tap the map, search, or use GPS to see:
  - the current UV index on a gauge, its category, and plain-language advice
  - **today's protection window** (when UV is 3 or higher, e.g. "Protect 9:40 AM – 3:50 PM")
  - time to sunburn for your skin type (Fitzpatrick I–VI)
  - today's peak and when it happens, cloud cover and temperature, sunrise and sunset
  - next-24-hour bars (tap one to move the map to that time)
  - 7-day peak UV forecast
  - a "sun-safe kit" checklist and a 2-hour sunscreen reapply reminder
- **Global hotspots**: the cities with the highest UV at the selected time.
- **Shareable links**: the URL hash (e.g. `#-33.868,151.207`) opens that spot directly.
- **Mobile layout**: the panel becomes a bottom sheet.

## How the UV numbers are produced (and checked)

**UV = calibrated clear-sky UV × cloud & haze factor × altitude factor**

1. **Clear-sky UV** is calculated from the sun's exact position (date, time, latitude and longitude) using the Madronich formula with an ozone-by-latitude estimate. Its **calibration (×0.9)** comes from comparing it with ARPANSA, Australia's radiation agency: their ground-station measurements and clear-sky forecasts at 12 stations from 12°S to 54°S. The raw formula read 10–20% high.
2. The **cloud & haze factor** is the ECMWF/CAMS forecast's all-sky UV divided by its clear-sky UV, so CAMS's own clear-sky bias cancels out. Beyond CAMS's ~4.5-day range (days 5–7 of the outlook), the GFS factor is used.
3. **Altitude** adds about 7% per 1,000 m in the location panel.

**Validation** against 371 half-hourly ARPANSA measurements (Nov 19–20, 2026, 12 stations):

| | Typical error | Within ±1.5 UV | Under-warned by 2+ UV |
|---|---|---|---|
| Open-Meteo's default UV index (GFS), used in v1 | 1.93 | 45% | 14% |
| **Lumin location panel (current)** | **1.61** | **65%** | **5%** |
| **Lumin map, zoomed in (8 stations, 248 readings)** | **1.55** | **63%** | **8%** |

On sunny days Open-Meteo's default UV index ran **20–45% low** (e.g. Brisbane measured 11.8, GFS said 5.9). That's why it's no longer used directly.

What it can't do: no forecast can place individual clouds exactly, so on a patchy-cloud day the real UV at your spot can be higher or lower than shown. The app leans slightly high (bias about +0.9) so it errs toward protection. Snow, water and sand reflection, and the Antarctic ozone hole, are not modelled.

**Map resolution:** the world view uses a 10°×12° global CAMS grid (good for the big picture). When you zoom in (zoom 5.5+), the app fetches a 7×7 CAMS grid for just that view, so local cloud patterns appear. The hotspot list uses exact per-city CAMS data.

| Piece | Source |
|---|---|
| Cloud & haze factor | [CAMS](https://atmosphere.copernicus.eu) global forecast via the Open-Meteo Air Quality API (no key) |
| Days 5–7, cloud %, temperature, sunrise and sunset | Open-Meteo forecast API |
| Validation reference | [ARPANSA UV data](https://www.arpansa.gov.au/our-services/monitoring/ultraviolet-radiation-monitoring/ultraviolet-index-monitoring) |
| UV contours | Marching squares on a 2° global grid, rendered as MapLibre line + label layers |
| Search | Open-Meteo geocoding API |
| Place names on map click | BigDataCloud free client-side reverse geocoding |
| Basemap | [OpenFreeMap](https://openfreemap.org) vector tiles (free, no key), recoloured to Lumin navy, rendered with MapLibre GL JS 4.7.1 |

There's no build step and no backend: it's plain HTML, CSS and JavaScript.

```
index.html          page layout
css/styles.css      all styling (brand colours in :root)
js/uv-model.js      sun position, clear-sky UV model, categories, colours, burn time
js/data.js          the UV method, API calls, global + regional CAMS grids (global cached 1 h)
js/map.js           MapLibre map, GPU UV layer, contours, peak marker, hover probe
js/app.js           timeline, search, panel rendering, hotspots, reminder
assets/                 official Project Lumin logos. *-reverse.png = cream/orange versions used on the
                        dark UI; lumin-lockup/icon/wordmark.png = standard navy versions for light
                        backgrounds; favicon/app icons on navy; untouched originals in assets/src/
```

## Run locally

Open `index.html` in a browser, or serve the folder, which is better because geolocation needs `localhost` or https:

```
npx serve .
```

## Deploy (free)

- **Netlify / Vercel**: drag and drop the folder, or connect the repo. No build command, publish directory `.`
- **GitHub Pages**: push to a repo, then go to Settings → Pages → deploy from the `main` branch root.
- To put it on the Project Lumin site, host it at something like `uv.projectlumin.org` or embed it in an `<iframe>`.

## Limits and notes

- Open-Meteo's free tier is for **non-commercial** use, limited to 10,000 calls a day and 600 a minute **per visitor IP**. One full map load costs about 450 calls (cached for an hour), plus 40 for the hotspot cities. Each zoomed-in region costs 49, at most one every 8 seconds, and each location costs 2. As a student nonprofit project this fits the free tier. If you ever get sponsors, revenue, or very heavy traffic, get an Open-Meteo API key (~$29/mo) or proxy and cache the grid server-side.
- Add `?shot` to the URL to allow clean screenshots of the map canvas (handy for Instagram graphics).
- The world-view map is an overview. For a specific place, zoom in or tap it: the panel is the most accurate number.
