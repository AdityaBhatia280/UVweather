/* Lumin UV — app controller: timeline, search, location panel, hotspots. */
(function () {
  const Lu = window.Lumin;
  const $ = id => document.getElementById(id);
  const HOUR = 3600 * 1000;

  const app = {
    nowMs: Date.now(),
    offsetMin: 0,
    sel: null,          // { lat, lon, name, sub, data }
    skin: Number(readLS('lumin-skin') || 3),
    playing: false,
  };

  function readLS(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function writeLS(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }

  const mapApi = Lu.initMap({ onPick: (lat, lon) => pick(lat, lon) });
  const viewMs = () => app.nowMs + app.offsetMin * 60000;

  /* ---------------- formatting ---------------- */
  // Times at the selected place use its UTC offset; times for the viewer use the device clock.
  function fmtAt(ms, offsetSec, opts) {
    if (offsetSec == null) return new Intl.DateTimeFormat(undefined, opts).format(ms);
    return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }).format(ms + offsetSec * 1000);
  }
  const fmtHM = (ms, off) => fmtAt(ms, off, { hour: 'numeric', minute: '2-digit' });
  const fmtH = (ms, off) => fmtAt(ms, off, { hour: 'numeric' });
  const fmtDay = (ms, off) => fmtAt(ms, off, { weekday: 'short' });
  const fmtDur = min => {
    if (!isFinite(min)) return 'No risk';
    if (min > 300) return '5 hr+';
    if (min >= 90) return `${Math.floor(min / 60)} hr ${Math.round(min % 60)} min`;
    return `${Math.max(1, Math.round(min))} min`;
  };

  const fmtSpan = msd => { const m = Math.round(msd / 60000); return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`; };

  function toast(msg, ms = 4200) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
  }

  /* ---------------- timeline ---------------- */
  const slider = $('slider');
  const RANGE = { min: Number(slider.min), max: Number(slider.max) };

  function buildTicks() {
    const box = $('tl-ticks'); box.innerHTML = '';
    const start = app.nowMs + RANGE.min * 60000, end = app.nowMs + RANGE.max * 60000;
    const d = new Date(start); d.setMinutes(0, 0, 0);
    while (d.getHours() % 6) d.setHours(d.getHours() + 1);
    for (let t = d.getTime(); t <= end; t += 6 * HOUR) {
      const pct = ((t - start) / (end - start)) * 100;
      const h = new Date(t).getHours();
      const el = document.createElement('span');
      el.className = 'tick' + (h === 0 ? ' day' : '');
      el.style.left = pct + '%';
      el.textContent = h === 0 ? fmtDay(t) : (window.innerWidth < 760 && h !== 12 ? '' : fmtH(t));
      box.appendChild(el);
    }
    const now = document.createElement('span');
    now.className = 'tick now';
    now.style.left = ((app.nowMs - start) / (end - start)) * 100 + '%';
    box.appendChild(now);
  }

  function updateSliderFill() {
    const pct = ((app.offsetMin - RANGE.min) / (RANGE.max - RANGE.min)) * 100;
    slider.style.setProperty('--pct', pct + '%');
  }

  function setOffset(min, { fromSlider } = {}) {
    app.offsetMin = Math.max(RANGE.min, Math.min(RANGE.max, Math.round(min)));
    if (!fromSlider) slider.value = app.offsetMin;
    updateSliderFill();
    Lu.mapState.ms = viewMs();
    mapApi.redraw();
    renderTimeLabel();
    renderHot();
    if (app.sel && app.sel.data) renderDetails();
  }

  function renderTimeLabel() {
    const ms = viewMs();
    const isNow = Math.abs(app.offsetMin) < 8;
    $('tl-time').textContent = isNow ? 'Now' : `${fmtDay(ms)} ${fmtHM(ms)}`;
    let sub = isNow ? fmtHM(ms) + ' your time' : 'your time';
    if (app.sel && app.sel.data) sub += ` · ${fmtHM(ms, app.sel.data.utc_offset_seconds)} in ${app.sel.name}`;
    $('tl-sub').textContent = sub;
    $('tl-now').hidden = isNow;
  }

  slider.addEventListener('input', () => { stopPlay(); setOffset(Number(slider.value), { fromSlider: true }); });
  $('tl-now').addEventListener('click', () => { stopPlay(); setOffset(0); });

  let playTimer = 0;
  function stopPlay() { app.playing = false; clearInterval(playTimer); $('play').classList.remove('playing'); }
  $('play').addEventListener('click', () => {
    if (app.playing) return stopPlay();
    app.playing = true; $('play').classList.add('playing');
    if (app.offsetMin >= RANGE.max - 15) setOffset(RANGE.min);
    playTimer = setInterval(() => {
      const next = app.offsetMin + 15;
      setOffset(next > RANGE.max ? RANGE.min : next);
    }, 110);
  });

  // keep "now" fresh
  setInterval(() => {
    const drift = Date.now() - app.nowMs;
    app.nowMs = Date.now();
    if (app.offsetMin !== 0 && !app.playing) app.offsetMin = Math.max(RANGE.min, app.offsetMin - drift / 60000);
    buildTicks();
    setOffset(app.offsetMin);
  }, 60000);

  /* ---------------- search ---------------- */
  const input = $('search'), results = $('results');
  let searchT = 0, lastResults = [];
  input.addEventListener('input', () => {
    clearTimeout(searchT);
    const q = input.value.trim();
    if (q.length < 2) { results.hidden = true; return; }
    searchT = setTimeout(async () => {
      try {
        lastResults = await Lu.geocode(q);
        results.innerHTML = lastResults.length
          ? lastResults.map((r, i) => `<li data-i="${i}" tabindex="0"><b>${esc(r.name)}</b><span>${esc(r.sub)}</span></li>`).join('')
          : '<li class="none">No places found</li>';
        results.hidden = false;
      } catch (_) { toast('Search is unavailable right now.'); }
    }, 250);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && lastResults[0]) choose(lastResults[0]);
    if (e.key === 'Escape') { results.hidden = true; input.blur(); }
  });
  results.addEventListener('click', e => {
    const li = e.target.closest('li[data-i]'); if (li) choose(lastResults[li.dataset.i]);
  });
  results.addEventListener('keydown', e => {
    const li = e.target.closest('li[data-i]'); if (li && e.key === 'Enter') choose(lastResults[li.dataset.i]);
  });
  document.addEventListener('click', e => { if (!e.target.closest('.search')) results.hidden = true; });
  function choose(r) {
    results.hidden = true; input.value = ''; input.blur();
    pick(r.lat, r.lon, { name: r.name, sub: r.sub, fly: true });
  }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ---------------- geolocation ---------------- */
  function locate() {
    if (!navigator.geolocation) return toast('Location is not available in this browser.');
    navigator.geolocation.getCurrentPosition(
      p => pick(p.coords.latitude, p.coords.longitude, { fly: true, zoom: 7 }),
      () => toast('Could not get your location — try searching instead.'),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 }
    );
  }
  $('locate').addEventListener('click', locate);
  $('locate2').addEventListener('click', locate);

  /* ---------------- pick a location ---------------- */
  let pickSeq = 0;
  async function pick(lat, lon, opts = {}) {
    const seq = ++pickSeq;
    mapApi.setMarker(lat, lon);
    if (opts.fly) mapApi.flyTo(lat, lon, opts.zoom);
    history.replaceState(null, '', `#${lat.toFixed(3)},${lon.toFixed(3)}`);

    app.sel = { lat, lon, name: opts.name || `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`, sub: opts.sub || '', data: null };
    $('empty').hidden = true; $('details').hidden = false;
    $('panel').classList.add('loading', 'open');
    $('loc-name').textContent = opts.name || 'Finding place…';
    $('loc-sub').textContent = opts.sub || '';

    const [data, place] = await Promise.all([
      Lu.fetchPoint(lat, lon).catch(() => null),
      opts.name ? null : Lu.reverse(lat, lon),
    ]);
    if (seq !== pickSeq) return;
    $('panel').classList.remove('loading');
    if (place) { app.sel.name = place.name; app.sel.sub = place.sub; }
    else if (!opts.name) { app.sel.name = 'Open water'; app.sel.sub = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`; }
    $('loc-name').textContent = app.sel.name;
    $('loc-sub').textContent = app.sel.sub;
    $('details').classList.toggle('nodata', !data);
    $('err').hidden = !!data;
    $('loc-time').hidden = !data;
    if (!data) { renderTimeLabel(); return; }
    app.sel.data = data;
    renderDetails();
    renderTimeLabel();
  }

  $('retry').addEventListener('click', () => {
    if (app.sel) pick(app.sel.lat, app.sel.lon, { name: app.sel.data ? app.sel.name : undefined });
  });

  /* ---------------- details panel ---------------- */
  const pointUV = ms => Lu.pointUVAt(app.sel.data, ms);

  function dayIndex(ms) {
    const dt = app.sel.data.daily.time, t = ms / 1000;
    for (let i = 0; i < dt.length; i++) if (t >= dt[i] && t < (dt[i + 1] ?? dt[i] + 86400)) return i;
    return -1;
  }

  /** Times today when UV crosses 3 (start and end of the protection window). */
  function protectionWindow(i) {
    const d = app.sel.data;
    const start = d.daily.time[i], end = d.daily.time[i + 1] ?? start + 86400;
    const T = 2.5; // rounds to UV 3 (Moderate)
    let first = null, last = null;
    for (let t = start; t < end; t += 300) {
      if (pointUV(t * 1000) >= T) { if (first == null) first = t; last = t + 300; }
    }
    return first == null ? null : { from: first * 1000, to: Math.min(last, end) * 1000 };
  }

  function renderDetails() {
    const d = app.sel.data, off = d.utc_offset_seconds, h = d.hourly;
    const ms = viewMs();
    const isNow = Math.abs(app.offsetMin) < 8;

    $('loc-name').textContent = app.sel.name;
    $('loc-sub').textContent = app.sel.sub;
    $('loc-time').textContent = `${fmtDay(ms, off)} ${fmtHM(ms, off)}`;

    // hero
    const uv = pointUV(ms);
    const cat = Lu.category(uv);
    const { mu } = Lu.clearSkyAt(app.sel.lat, app.sel.lon, ms);
    const r = Math.round(uv * 10) / 10;
    $('uv-value').textContent = Math.floor(r);
    $('uv-dec').textContent = '.' + Math.round((r % 1) * 10);
    $('uv-when').textContent = isNow ? 'now' : `${fmtDay(ms, off)} ${fmtH(ms, off)}`;
    const f = Math.min(uv, 14) / 14;
    const arc = $('gauge-arc'), L = 282.74;
    arc.style.strokeDasharray = `${L * f} ${L}`;
    const th = Math.PI * f;
    const dot = $('gauge-dot');
    dot.setAttribute('cx', 110 - 90 * Math.cos(th));
    dot.setAttribute('cy', 115 - 90 * Math.sin(th));
    dot.style.fill = mu <= 0 ? "#6b7cb8" : cat.color;
    const pill = $('uv-cat');
    pill.textContent = mu <= 0 ? 'Sun is down' : cat.name;
    pill.style.setProperty('--c', mu <= 0 ? '#6b7cb8' : cat.color);
    document.documentElement.style.setProperty('--accent-uv', mu <= 0 ? '#6b7cb8' : cat.color);

    const di = dayIndex(ms);
    const win = di >= 0 ? protectionWindow(di) : null;
    let advice = cat.advice;
    if (mu <= 0) {
      const tomorrow = di >= 0 && di + 1 < d.daily.time.length ? protectionWindow(di + 1) : null;
      const ahead = win && win.from > ms ? win : tomorrow;
      advice = ahead
        ? `The sun is down, so UV is zero. Protection needed again from ${fmtHM(ahead.from, off)}${ahead === tomorrow ? ' tomorrow' : ''}.`
        : 'The sun is down, so UV is zero. Rest up for tomorrow!';
    } else if (uv < 3 && win && win.from > ms) {
      advice = `UV is low for now, but protection will be needed from ${fmtHM(win.from, off)}.`;
    } else if (uv < 3 && win && win.to < ms) {
      advice = 'The strongest UV is over for today. Enjoy the evening light!';
    }
    $('uv-advice').textContent = advice;

    // protection window bar
    if (di >= 0) {
      const start = d.daily.time[di];
      let html = '';
      for (let k = 0; k < 24; k++) {
        const v = pointUV((start + k * 3600 + 1800) * 1000);
        const c = Lu.category(v);
        html += `<i style="--c:${v < 0.5 ? 'rgba(255,255,255,.06)' : c.color};--o:${v < 0.5 ? 1 : 0.35 + Math.min(v, 11) / 17}" title="${fmtH((start + k * 3600) * 1000, off)} · UV ${v.toFixed(1)}"></i>`;
      }
      const pos = ((ms / 1000 - start) / 86400) * 100;
      html += `<b class="nowmark" style="left:${Math.max(0, Math.min(100, pos))}%"></b>`;
      $('daybar').innerHTML = html;
      $('window-text').textContent = win
        ? `Protect ${fmtHM(win.from, off)} – ${fmtHM(win.to, off)}`
        : 'No protection needed today';
    }

    // tiles
    $('burn').textContent = mu <= 0 ? 'No risk' : fmtDur(Lu.burnMinutes(uv, app.skin));
    if (di >= 0) {
      const start = d.daily.time[di];
      const peak = d.daily.uv_index_max[di], bestT = d.daily.peak_time[di], best = peak;
      $('peak').innerHTML = `${peak.toFixed(1)} <small style="color:${Lu.category(peak).color}">${Lu.category(peak).name}</small>`;
      $('peak-time').textContent = bestT && best > 0.5 ? `around ${fmtHM(Math.round(bestT / 900) * 900 * 1000, off)}` : 'UV stays low';
      const sr = d.daily.sunrise[di], ss = d.daily.sunset[di];
      $('sun-times').textContent = sr && ss ? `${fmtHM(sr * 1000, off)} · ${fmtHM(ss * 1000, off)}` : 'Polar day/night';
      if (sr && ss) {
        const left = ss * 1000 - ms;
        $('daylight').textContent = ms < sr * 1000 ? `sunrise in ${fmtSpan(sr * 1000 - ms)}`
          : left > 0 ? `${fmtSpan(left)} of daylight left` : 'sun has set';
      } else $('daylight').textContent = '';
    }
    const cc = Lu.seriesAt(h.time, h.cloud_cover, ms), tc = Lu.seriesAt(h.time, h.temperature_2m, ms);
    $('clouds').textContent = `${Math.round(cc ?? 0)}% · ${Math.round(tc ?? 0)}°C`;
    $('cloud-note').textContent = (cc ?? 0) < 25 ? 'Clear skies — full strength sun'
      : (cc ?? 0) < 70 ? 'Up to 80% of UV still gets through' : 'Heavy cloud cuts UV, but not to zero';

    renderHourly(ms, off);
    renderDaily(off);
    renderKit(mu <= 0 ? 0 : uv);
  }

  function renderHourly(ms, off) {
    const h = app.sel.data.hourly;
    const startT = Math.floor(ms / HOUR) * 3600;
    let html = '';
    for (let k = 0; k < 24; k++) {
      const t = startT + k * 3600;
      const idx = h.time.indexOf(t);
      if (idx < 0) continue;
      const v = Math.max(0, h.uv_index[idx] ?? 0);
      const c = Lu.category(v);
      const ht = Math.max(4, (Math.min(v, 13) / 13) * 100);
      html += `<button class="hr${k === 0 ? ' cur' : ''}" data-t="${t}" title="UV ${v.toFixed(1)} · ${c.name}">
        <span class="hv">${v >= 0.5 ? Math.round(v) : ''}</span>
        <span class="hb"><i style="height:${ht}%;--c:${v < 0.5 ? 'rgba(255,255,255,.15)' : c.color}"></i></span>
        <span class="hl">${k === 0 ? 'Now' : fmtH(t * 1000, off)}</span></button>`;
    }
    $('hourly').innerHTML = html;
  }
  $('hourly').addEventListener('click', e => {
    const b = e.target.closest('.hr'); if (!b) return;
    stopPlay();
    setOffset((Number(b.dataset.t) * 1000 + 30 * 60000 - app.nowMs) / 60000);
  });

  function renderDaily(off) {
    const d = app.sel.data.daily;
    const today = dayIndex(app.nowMs);
    const max = Math.max(11, ...d.uv_index_max.filter(v => v != null));
    let html = '';
    for (let i = Math.max(0, today); i < d.time.length; i++) {
      const v = d.uv_index_max[i] ?? 0, cs = d.uv_index_clear_sky_max ? d.uv_index_clear_sky_max[i] : null;
      const c = Lu.category(v);
      const name = i === today ? 'Today' : fmtDay((d.time[i] + 43200) * 1000, off);
      html += `<li><span class="dn">${name}</span>
        <span class="db"><i style="width:${(v / max) * 100}%;--c:${c.color}"></i>${cs ? `<s style="left:${(cs / max) * 100}%" title="If fully sunny: ${cs.toFixed(1)}"></s>` : ''}</span>
        <b>${v.toFixed(0)}</b><span class="dc" style="color:${c.color}">${c.name}</span></li>`;
    }
    $('daily').innerHTML = html;
  }

  const KIT = [
    { e: '🕶️', n: 'Sunglasses', at: 1 },
    { e: '🧴', n: 'SPF 30+', at: 3 },
    { e: '👒', n: 'Wide hat', at: 3 },
    { e: '⛱️', n: 'Seek shade', at: 6 },
    { e: '👕', n: 'Cover up', at: 8 },
    { e: '🏠', n: 'Skip midday', at: 11 },
  ];
  function renderKit(uv) {
    const r = Math.round(uv);
    $('kit').innerHTML = KIT.map(k => `<li class="${r >= k.at ? 'on' : ''}"><span>${k.e}</span>${k.n}</li>`).join('');
    const n = KIT.filter(k => r >= k.at).length;
    $('kit-note').textContent = n ? `${n} of ${KIT.length} recommended` : 'nothing needed right now';
  }

  $('skin').value = String(app.skin);
  $('skin').addEventListener('change', e => {
    app.skin = Number(e.target.value); writeLS('lumin-skin', app.skin);
    if (app.sel && app.sel.data) renderDetails();
  });

  /* ---------------- sunscreen reminder ---------------- */
  function reminderTick() {
    const end = Number(readLS('lumin-reapply') || 0);
    const btn = $('reapply'), st = $('reapply-status');
    if (!end) { btn.textContent = 'Start 2-hr sunscreen reminder'; st.textContent = ''; return; }
    const left = end - Date.now();
    if (left <= 0) {
      writeLS('lumin-reapply', '');
      btn.textContent = 'Start 2-hr sunscreen reminder';
      st.textContent = 'Time to reapply! 🧴';
      try { if (Notification.permission === 'granted') new Notification('Project Lumin', { body: 'Time to reapply your sunscreen! 🧴', icon: 'assets/apple-touch-icon.png' }); } catch (_) {}
      toast('🧴 Time to reapply your sunscreen!', 8000);
      return;
    }
    btn.textContent = 'Cancel reminder';
    st.textContent = `Reapply in ${fmtDur(left / 60000)}`;
  }
  $('reapply').addEventListener('click', () => {
    if (Number(readLS('lumin-reapply') || 0)) { writeLS('lumin-reapply', ''); return reminderTick(); }
    writeLS('lumin-reapply', String(Date.now() + 2 * HOUR));
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (_) {}
    reminderTick();
  });
  setInterval(reminderTick, 30000);
  reminderTick();

  /* ---------------- hotspots ---------------- */
  const CITIES = [
    ['Lima', -12.05, -77.04], ['La Paz', -16.5, -68.15], ['Quito', -0.18, -78.47], ['Bogotá', 4.71, -74.07],
    ['Mexico City', 19.43, -99.13], ['Los Angeles', 34.05, -118.24], ['Phoenix', 33.45, -112.07], ['Miami', 25.76, -80.19],
    ['Honolulu', 21.31, -157.86], ['New York', 40.71, -74.0], ['Rio de Janeiro', -22.91, -43.17], ['São Paulo', -23.55, -46.63],
    ['Buenos Aires', -34.6, -58.38], ['Santiago', -33.45, -70.67], ['London', 51.51, -0.13], ['Madrid', 40.42, -3.7],
    ['Cairo', 30.04, 31.24], ['Lagos', 6.52, 3.38], ['Nairobi', -1.29, 36.82], ['Johannesburg', -26.2, 28.05],
    ['Cape Town', -33.92, 18.42], ['Dubai', 25.2, 55.27], ['Riyadh', 24.71, 46.68], ['Mumbai', 19.08, 72.88],
    ['Delhi', 28.61, 77.21], ['Bangkok', 13.76, 100.5], ['Singapore', 1.35, 103.82], ['Jakarta', -6.2, 106.85],
    ['Manila', 14.6, 120.98], ['Hong Kong', 22.32, 114.17], ['Tokyo', 35.68, 139.69], ['Darwin', -12.46, 130.84],
    ['Brisbane', -27.47, 153.03], ['Sydney', -33.87, 151.21], ['Perth', -31.95, 115.86], ['Auckland', -36.85, 174.76],
    ['Fiji', -18.14, 178.44], ['Lhasa', 29.65, 91.1], ['Addis Ababa', 9.03, 38.74], ['Antananarivo', -18.88, 47.51],
  ];
  let cityData = null;
  function renderHot() {
    const ms = viewMs();
    const rows = CITIES.map(([n, lat, lon], i) => ({ n, lat, lon, uv: cityData ? Lu.pointUVAt(cityData[i], ms) : Lu.mapUV(lat, lon, ms).uv }))
      .sort((a, b) => b.uv - a.uv).slice(0, 5);
    $('hot').innerHTML = rows.map(r => {
      const c = Lu.category(r.uv);
      return `<li data-lat="${r.lat}" data-lon="${r.lon}" data-n="${esc(r.n)}" tabindex="0">
        <span class="hn">${esc(r.n)}</span><span class="hc" style="color:${c.color}">${c.name}</span>
        <b style="--c:${c.color}">${r.uv.toFixed(0)}</b></li>`;
    }).join('');
    $('hot-when').textContent = Math.abs(app.offsetMin) < 8 ? 'right now' : `at ${fmtDay(ms)} ${fmtH(ms)} your time`;
  }
  $('hot').addEventListener('click', e => {
    const li = e.target.closest('li'); if (!li) return;
    pick(Number(li.dataset.lat), Number(li.dataset.lon), { name: li.dataset.n, fly: true, zoom: 6 });
  });

  /* ---------------- mobile sheet ---------------- */
  document.querySelector('.sheet-handle').addEventListener('click', () => $('panel').classList.toggle('open'));

  /* ---------------- boot ---------------- */
  buildTicks();
  setOffset(0);
  window.addEventListener('resize', buildTicks);

  // The map starts on the clear-sky model; the cloud-aware grid loads after the
  // selected place's forecast so the two requests don't compete for rate limit.
  function loadGrid(attempt = 0) {
    Lu.fetchGrid()
      .then(g => {
        Lu.mapState.grid = g; mapApi.redraw(); renderHot();
        Lu.fetchCities(CITIES).then(c => { cityData = c; renderHot(); }).catch(() => {});
      })
      .catch(() => {
        if (attempt === 0) toast('Live forecast is busy — the map shows sunny-sky UV until it loads.');
        if (attempt < 3) setTimeout(() => loadGrid(attempt + 1), 65000);
      });
  }

  const m = location.hash.match(/^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  const first = m ? pick(Number(m[1]), Number(m[2]), { fly: true, zoom: 6 }) : Promise.resolve();
  first.finally(() => setTimeout(loadGrid, 400));
  if (!m && navigator.permissions) {
    navigator.permissions.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') locate(); }).catch(() => {});
  }
})();
