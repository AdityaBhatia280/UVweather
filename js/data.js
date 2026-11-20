/* Lumin UV — data access & the UV method shared by the panel and the map.
 *
 * UV = calibrated clear-sky UV (sun position physics, see uv-model.js)
 *      × cloud/aerosol factor from CAMS (ECMWF Copernicus Atmosphere Monitoring Service)
 *      × altitude factor (panel only)
 *
 * The cloud factor is CAMS all-sky UV ÷ CAMS clear-sky UV, so CAMS's own clear-sky bias
 * cancels out. Beyond CAMS's ~4.5-day horizon the GFS factor (via Open-Meteo) is used.
 * Validated against ARPANSA ground measurements (417 half-hourly readings, 12 stations):
 * mean absolute error 1.35 UV vs 1.81 for Open-Meteo's default (GFS) UV index.
 */
(function () {
  const L = (window.Lumin = window.Lumin || {});
  const OM = 'https://api.open-meteo.com/v1/forecast';
  const CAMS = 'https://air-quality-api.open-meteo.com/v1/air-quality';

  async function getJSON(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
    return res.json();
  }

  function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} }
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } }

  /** Linear interpolation of an hourly series (unix seconds) at ms. */
  function seriesAt(times, values, ms) {
    const t = ms / 1000;
    if (!times || !times.length) return null;
    if (t <= times[0]) return values[0];
    for (let i = 0; i < times.length - 1; i++) {
      if (t < times[i + 1]) {
        const a = values[i], b = values[i + 1];
        if (a == null || b == null) return a ?? b;
        return a + (b - a) * ((t - times[i]) / (times[i + 1] - times[i]));
      }
    }
    return values[values.length - 1];
  }

  /** all-sky ÷ clear-sky, only where the sun is high enough for the ratio to be meaningful. */
  function ratio(uv, clear) {
    if (uv == null || clear == null || clear < 0.5) return null;
    return Math.max(0.05, Math.min(1.15, uv / clear));
  }
  /** Fill gaps (night, twilight) with the nearest valid value in time; 1 if none. */
  function fillGaps(f) {
    let last = null;
    for (let t = 0; t < f.length; t++) { if (f[t] != null) last = f[t]; else if (last != null) f[t] = last; }
    last = null;
    for (let t = f.length - 1; t >= 0; t--) { if (f[t] != null) last = f[t]; else f[t] = last ?? 1; }
    return f;
  }

  /* ---------- Point forecast ---------- */
  async function fetchPoint(lat, lon) {
    const base = { latitude: lat.toFixed(4), longitude: lon.toFixed(4), timeformat: 'unixtime', past_days: '1' };
    const [om, cams] = await Promise.all([
      getJSON(`${OM}?${new URLSearchParams({
        ...base, timezone: 'auto', forecast_days: '7',
        current: 'temperature_2m,cloud_cover,is_day',
        hourly: 'uv_index,uv_index_clear_sky,cloud_cover,temperature_2m',
        daily: 'sunrise,sunset',
      })}`),
      getJSON(`${CAMS}?${new URLSearchParams({ ...base, timezone: 'GMT', forecast_days: '5', hourly: 'uv_index,uv_index_clear_sky' })}`)
        .catch(() => null),
    ]);
    return buildPoint(om, cams, lat, lon);
  }

  function buildPoint(d, cams, lat, lon) {
    const h = d.hourly;
    const camsR = new Map();
    if (cams && cams.hourly) cams.hourly.time.forEach((t, i) => {
      const r = ratio(cams.hourly.uv_index[i], cams.hourly.uv_index_clear_sky[i]);
      if (r != null) camsR.set(t, r);
    });
    // Prefer CAMS; fall back to GFS only for hours CAMS doesn't cover (days 5–7).
    const camsEnd = cams && cams.hourly ? Math.max(...cams.hourly.time.filter((t, i) => cams.hourly.uv_index[i] != null)) : -Infinity;
    const f = h.time.map((t, i) => (t <= camsEnd ? camsR.get(t) ?? null : ratio(h.uv_index[i], h.uv_index_clear_sky[i])));
    d.ratio = fillGaps(f);
    d.lat = lat; d.lon = lon;
    d.elevF = L.elevationFactor(d.elevation);
    d.source = camsR.size ? 'CAMS' : 'GFS';

    h.uv_clear = h.time.map(t => L.clearSkyAt(lat, lon, t * 1000).uv * d.elevF);
    h.uv_index = h.time.map(t => pointUVAt(d, t * 1000));

    // Daily peaks from a 10-minute scan (hourly samples can miss solar noon).
    d.daily.uv_index_max = []; d.daily.uv_index_clear_sky_max = []; d.daily.peak_time = [];
    d.daily.time.forEach((start, i) => {
      const end = d.daily.time[i + 1] ?? start + 86400;
      let mx = 0, mxT = null, cmx = 0;
      for (let t = start; t < end; t += 600) {
        const u = pointUVAt(d, t * 1000), c = L.clearSkyAt(lat, lon, t * 1000).uv * d.elevF;
        if (u > mx) { mx = u; mxT = t; }
        if (c > cmx) cmx = c;
      }
      d.daily.uv_index_max.push(mx); d.daily.uv_index_clear_sky_max.push(cmx); d.daily.peak_time.push(mxT);
    });
    return d;
  }

  /** UV at a selected place at any moment: exact sun position × interpolated cloud factor. */
  function pointUVAt(d, ms) {
    const clear = L.clearSkyAt(d.lat, d.lon, ms).uv * d.elevF;
    if (clear <= 0) return 0;
    return clear * (seriesAt(d.hourly.time, d.ratio, ms) ?? 1);
  }

  /* ---------- Geocoding ---------- */
  async function geocode(name) {
    const q = new URLSearchParams({ name, count: '7', language: 'en', format: 'json' });
    const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?${q}`);
    return (j.results || []).map(r => ({
      name: r.name, lat: r.latitude, lon: r.longitude,
      sub: [r.admin1, r.country].filter(Boolean).join(', '),
    }));
  }

  async function reverse(lat, lon) {
    try {
      const q = new URLSearchParams({ latitude: lat, longitude: lon, localityLanguage: 'en' });
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?${q}`);
      const name = j.city || j.locality || j.principalSubdivision || j.countryName;
      if (!name) return null;
      return { name, sub: [j.principalSubdivision !== name ? j.principalSubdivision : null, j.countryName].filter(Boolean).join(', ') };
    } catch (_) { return null; }
  }

  /* ---------- Global grid of CAMS cloud/aerosol factors for the map ---------- */
  const GRID = { lat0: -70, dLat: 10, nLat: 15, lon0: -180, dLon: 12, nLon: 30 };
  const GRID_KEY = 'lumin-grid-v3';
  const GRID_TTL = 60 * 60 * 1000;

  async function fetchGrid() {
    const cached = load(GRID_KEY);
    if (cached && Date.now() - cached.fetchedAt < GRID_TTL) return hydrate(cached);

    const pts = [];
    for (let i = 0; i < GRID.nLat; i++)
      for (let j = 0; j < GRID.nLon; j++)
        pts.push([GRID.lat0 + i * GRID.dLat, GRID.lon0 + j * GRID.dLon]);

    const chunks = [];
    for (let k = 0; k < pts.length; k += 150) chunks.push(pts.slice(k, k + 150));

    const parts = await Promise.all(chunks.map(c => {
      const q = new URLSearchParams({
        latitude: c.map(p => p[0]).join(','), longitude: c.map(p => p[1]).join(','),
        hourly: 'uv_index,uv_index_clear_sky', timezone: 'GMT', timeformat: 'unixtime',
        past_days: '1', forecast_days: '3',
      });
      return getJSON(`${CAMS}?${q}`).then(r => (Array.isArray(r) ? r : [r]));
    }));
    const locs = parts.flat();
    const times = locs[0].hourly.time;
    const nT = times.length, nCell = GRID.nLat * GRID.nLon;
    const data = new Array(nT * nCell);

    locs.forEach((loc, c) => {
      const f = fillGaps(times.map((_, t) => ratio(loc.hourly.uv_index[t], loc.hourly.uv_index_clear_sky[t])));
      for (let t = 0; t < nT; t++) data[t * nCell + c] = Math.round(f[t] * 100) / 100;
    });

    const out = { fetchedAt: Date.now(), t0: times[0], dt: times[1] - times[0], nT, data };
    store(GRID_KEY, out);
    return hydrate(out);
  }

  function hydrate(raw) {
    const nCell = GRID.nLat * GRID.nLon;
    const data = Float32Array.from(raw.data);
    const frame = new Float32Array(nCell);
    // Coarse grid is upsampled ×U with a cubic B-spline so the field looks smooth
    // (no diamond artefacts from bilinear interpolation of a 10°×12° grid).
    const U = 4, FY = (GRID.nLat - 1) * U + 1, FX = GRID.nLon * U;
    const fineF = new Float32Array(FY * FX);
    const out = { f: fineF };
    let frameMs = NaN;

    const W = new Float32Array(U * 4);
    for (let k = 0; k < U; k++) {
      const t = k / U, t2 = t * t, t3 = t2 * t;
      W[k * 4] = (1 - t) ** 3 / 6; W[k * 4 + 1] = (3 * t3 - 6 * t2 + 4) / 6;
      W[k * 4 + 2] = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6; W[k * 4 + 3] = t3 / 6;
    }
    function upsample(src, dst) {
      const nY = GRID.nLat, nX = GRID.nLon;
      for (let r = 0; r < FY; r++) {
        const iy = Math.floor(r / U), ky = r % U;
        for (let c = 0; c < FX; c++) {
          const ix = Math.floor(c / U), kx = c % U;
          let v = 0;
          for (let m = 0; m < 4; m++) {
            const yy = Math.max(0, Math.min(nY - 1, iy - 1 + m)), wy = W[ky * 4 + m];
            const row = yy * nX;
            for (let n = 0; n < 4; n++) v += wy * W[kx * 4 + n] * src[row + ((ix - 1 + n + nX) % nX)];
          }
          dst[r * FX + c] = v;
        }
      }
    }

    /** Cloud/aerosol factor field (f) for a moment in time (cached per ms). */
    function frameAt(ms) {
      if (ms === frameMs) return out;
      let ft = (ms / 1000 - raw.t0) / raw.dt;
      ft = Math.max(0, Math.min(raw.nT - 1.0001, ft));
      const i = Math.floor(ft), w = ft - i;
      const a = i * nCell, b = (i + 1) * nCell;
      for (let c = 0; c < nCell; c++) frame[c] = data[a + c] * (1 - w) + data[b + c] * w;
      upsample(frame, fineF);
      frameMs = ms;
      return out;
    }

    /** Bilinear sample of an upsampled field at lat/lon. */
    const fdLat = GRID.dLat / U, fdLon = GRID.dLon / U;
    function sample(fr, lat, lon) {
      let y = (lat - GRID.lat0) / fdLat;
      y = Math.max(0, Math.min(FY - 1.0001, y));
      const x = ((((lon - GRID.lon0) % 360) + 360) % 360) / fdLon;
      const y0 = Math.floor(y), xf = Math.floor(x), x0 = xf % FX, x1 = (x0 + 1) % FX;
      const wy = y - y0, wx = x - xf;
      const r0 = y0 * FX, r1 = r0 + FX;
      const top = fr[r0 + x0] * (1 - wx) + fr[r0 + x1] * wx;
      const bot = fr[r1 + x0] * (1 - wx) + fr[r1 + x1] * wx;
      return top * (1 - wy) + bot * wy;
    }

    return {
      frameAt, sample, fetchedAt: raw.fetchedAt,
      startMs: raw.t0 * 1000, endMs: (raw.t0 + raw.dt * (raw.nT - 1)) * 1000,
    };
  }

  /* ---------- Regional detail grid (when zoomed in): 7×7 CAMS factors over the view ---------- */
  const normLon = x => ((((x + 180) % 360) + 360) % 360) - 180;
  async function fetchDetail(s, w, n, e) {
    const N = 7, dLa = (n - s) / (N - 1), dLo = (e - w) / (N - 1);
    const lats = [], lons = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { lats.push((s + i * dLa).toFixed(3)); lons.push(normLon(w + j * dLo).toFixed(3)); }
    const q = new URLSearchParams({
      latitude: lats.join(','), longitude: lons.join(','), hourly: 'uv_index,uv_index_clear_sky',
      timezone: 'GMT', timeformat: 'unixtime', past_days: '1', forecast_days: '3',
    });
    const locs = await getJSON(`${CAMS}?${q}`);
    const times = locs[0].hourly.time, nT = times.length, nC = N * N;
    const data = new Float32Array(nT * nC);
    locs.forEach((loc, c) => {
      const f = fillGaps(times.map((_, t) => ratio(loc.hourly.uv_index[t], loc.hourly.uv_index_clear_sky[t])));
      for (let t = 0; t < nT; t++) data[t * nC + c] = f[t];
    });
    const frame = new Float32Array(nC);
    let frameMs = NaN;
    const t0 = times[0], dt = times[1] - times[0];
    const shift = lon => { while (lon < w) lon += 360; while (lon > e) lon -= 360; return lon; };
    const feather = 0.12;
    return {
      s, w, n, e,
      frameAt(ms) {
        if (ms === frameMs) return frame;
        let ft = Math.max(0, Math.min(nT - 1.0001, (ms / 1000 - t0) / dt));
        const i = Math.floor(ft), k = ft - i;
        for (let c = 0; c < nC; c++) frame[c] = data[i * nC + c] * (1 - k) + data[(i + 1) * nC + c] * k;
        frameMs = ms;
        return frame;
      },
      /** 0 outside the region, rising smoothly to 1 inside (feathered edges). */
      weight(lat, lon) {
        lon = shift(lon);
        const u = (lon - w) / (e - w), v = (lat - s) / (n - s);
        if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
        const edge = Math.min(u, 1 - u, v, 1 - v) / feather;
        return edge >= 1 ? 1 : edge * edge * (3 - 2 * edge);
      },
      sample(fr, lat, lon) {
        lon = shift(lon);
        const x = Math.max(0, Math.min(N - 1.0001, ((lon - w) / (e - w)) * (N - 1)));
        const y = Math.max(0, Math.min(N - 1.0001, ((lat - s) / (n - s)) * (N - 1)));
        const x0 = Math.floor(x), y0 = Math.floor(y);
        let wx = x - x0, wy = y - y0;
        wx = wx * wx * (3 - 2 * wx); wy = wy * wy * (3 - 2 * wy);
        const r0 = y0 * N, r1 = r0 + N;
        return (fr[r0 + x0] * (1 - wx) + fr[r0 + x0 + 1] * wx) * (1 - wy) + (fr[r1 + x0] * (1 - wx) + fr[r1 + x0 + 1] * wx) * wy;
      },
    };
  }

  /* ---------- Exact per-city factors for the hotspot list (one batched CAMS request) ---------- */
  async function fetchCities(cities) {
    const q = new URLSearchParams({
      latitude: cities.map(c => c[1]).join(','), longitude: cities.map(c => c[2]).join(','),
      hourly: 'uv_index,uv_index_clear_sky', timezone: 'GMT', timeformat: 'unixtime', past_days: '1', forecast_days: '3',
    });
    const locs = await getJSON(`${CAMS}?${q}`);
    return locs.map((loc, i) => ({
      lat: cities[i][1], lon: cities[i][2], elevF: L.elevationFactor(loc.elevation),
      hourly: { time: loc.hourly.time },
      ratio: fillGaps(loc.hourly.time.map((_, t) => ratio(loc.hourly.uv_index[t], loc.hourly.uv_index_clear_sky[t]))),
    }));
  }

  Object.assign(L, { fetchPoint, pointUVAt, seriesAt, geocode, reverse, fetchGrid, fetchDetail, fetchCities });
})();
