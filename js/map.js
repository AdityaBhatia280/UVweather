/* Lumin UV — MapLibre vector map + GPU-composited UV field, UV contours, peak marker. */
(function () {
  const Lu = (window.Lumin = window.Lumin || {});
  const RAD = Math.PI / 180;

  /** Shared map state, set by app.js. */
  const state = { ms: Date.now(), grid: null, detail: null };

  /** UV at a point as shown on the map: calibrated clear-sky model × CAMS cloud/aerosol factor. */
  function mapUV(lat, lon, ms, sp) {
    sp = sp || Lu.sunParams(ms);
    const mu = Lu.cosZenith(sp, lat, lon);
    let uv = Lu.clearSkyUV(mu, lat, sp.dist);
    if (uv > 0) uv *= factorAt(lat, lon, ms);
    return { uv, mu };
  }

  /** Cloud/aerosol factor: regional detail grid where available, global grid elsewhere. */
  function factorAt(lat, lon, ms) {
    let f = state.grid ? state.grid.sample(state.grid.frameAt(ms).f, lat, lon) : 1;
    const d = state.detail;
    if (d) {
      const w = d.weight(lat, lon);
      if (w > 0) f = f * (1 - w) + d.sample(d.frameAt(ms), lat, lon) * w;
    }
    return f;
  }

  /* ---------------- basemap style: OpenFreeMap "dark", recoloured to Lumin navy ---------------- */
  const C = {
    bg: '#0a1531', water: '#050c22', land: 'rgba(40,64,128,0.22)', building: '#0f1c42',
    road: 'rgba(120,145,210,0.12)', roadMajor: 'rgba(140,165,230,0.2)', boundary: 'rgba(170,190,240,0.45)',
    text: '#d9e1f7', textDim: '#8d9bc6', halo: 'rgba(5,11,31,0.9)',
  };
  function recolor(style) {
    for (const l of style.layers) {
      const id = l.id, p = (l.paint = l.paint || {});
      if (l.type === 'background') p['background-color'] = C.bg;
      else if (l.type === 'fill') {
        if (id.startsWith('water')) p['fill-color'] = C.water;
        else if (id.startsWith('building')) { p['fill-color'] = C.building; p['fill-outline-color'] = '#18295a'; }
        else if (id.includes('aeroway') || id.includes('pier')) p['fill-color'] = 'rgba(40,64,128,0.18)';
        else p['fill-color'] = C.land;
      } else if (l.type === 'line') {
        if (id.includes('boundary')) p['line-color'] = id.includes('state') ? 'rgba(150,170,225,0.3)' : C.boundary;
        else if (id.includes('dashline') || id === 'road_pier') p['line-color'] = C.bg;
        else if (id.startsWith('water')) p['line-color'] = C.water;
        else if (id.includes('motorway') || id.includes('major')) p['line-color'] = C.roadMajor;
        else p['line-color'] = C.road;
      } else if (l.type === 'symbol') {
        const major = /place_(city|country|state)/.test(id);
        p['text-color'] = id === 'water_name' ? '#4f6fb0' : major ? C.text : C.textDim;
        p['text-halo-color'] = C.halo;
        p['text-halo-width'] = 1.3;
        p['text-halo-blur'] = 0.4;
        if (id.startsWith('place_city') || id.startsWith('place_country')) p['icon-opacity'] = 0;
      }
    }
    return style;
  }

  /* ---------------- GPU field layer ---------------- */
  // The UV field is computed on the CPU at 1/STEP screen resolution for the current
  // view, uploaded as a texture, and drawn under the labels with linear filtering — so it's
  // smooth, follows the camera every frame, and labels/roads stay crisp at every zoom.
  const STEP = 4;
  function makeFieldLayer(map) {
    let prog, buf, tex, aPos, aUV, uOp, key = '', tw = 0, th = 0, pixels = null;

    function compile(gl, type, src) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    }

    function compute() {
      const box = map.getContainer();
      const W = box.clientWidth, H = box.clientHeight;
      tw = Math.ceil(W / STEP) + 1; th = Math.ceil(H / STEP) + 1;
      if (!pixels || pixels.length !== tw * th * 4) pixels = new Uint8Array(tw * th * 4);
      const ms = state.ms, sp = Lu.sunParams(ms);
      const frame = state.grid ? state.grid.frameAt(ms) : null;
      const live = !!frame || !!state.detail;
      const zoom = map.getZoom();
      const fade = zoom < 6 ? 1 : Math.max(0.42, 1 - (zoom - 6) * 0.09);

      const lons = new Float64Array(tw), cosH = new Float64Array(tw);
      for (let i = 0; i < tw; i++) {
        const lon = map.unproject([i * STEP, 0]).lng;
        lons[i] = lon; cosH[i] = Math.cos((sp.H0 + lon) * RAD);
      }
      const LUT = Lu.LUT;
      for (let j = 0; j < th; j++) {
        const lat = map.unproject([0, j * STEP]).lat;
        const la = lat * RAD;
        const a = Math.sin(la) * sp.sinDec, b = Math.cos(la) * sp.cosDec;
        const k0 = Lu.UV_K * sp.dist * Math.pow(Lu.ozone(lat) / 300, -1.23);
        for (let i = 0; i < tw; i++) {
          const mu = a + b * cosH[i];
          let r, g, bl, al; // premultiplied 0..255 / alpha 0..1
          if (mu <= 0) {
            const n = Math.min(1, -mu / 0.12);
            al = (40 + 95 * n) / 255; r = 4 * al; g = 9 * al; bl = 28 * al;
          } else {
            let uv = k0 * Math.pow(mu, 2.42);
            if (live) uv *= factorAt(lat, lons[i], ms);
            const li = Lu.lutIndex(uv);
            al = LUT[li + 3] / 255; r = LUT[li] * al; g = LUT[li + 1] * al; bl = LUT[li + 2] * al;
            if (mu < 0.05) { // twilight blend into night veil
              const t = mu / 0.05, na = 40 / 255;
              r = r * t + 4 * na * (1 - t); g = g * t + 9 * na * (1 - t); bl = bl * t + 28 * na * (1 - t); al = al * t + na * (1 - t);
            }
          }
          const k = (j * tw + i) * 4;
          pixels[k] = r * fade; pixels[k + 1] = g * fade; pixels[k + 2] = bl * fade; pixels[k + 3] = al * 255 * fade;
        }
      }
      return { W, H };
    }

    return {
      id: 'uv-field', type: 'custom', renderingMode: '2d',
      onAdd(_m, gl) {
        const vs = 'attribute vec2 a_pos; attribute vec2 a_uv; varying vec2 v_uv; void main(){ v_uv = a_uv; gl_Position = vec4(a_pos, 0.0, 1.0); }';
        const fs = 'precision mediump float; uniform sampler2D u_tex; uniform float u_op; varying vec2 v_uv; void main(){ gl_FragColor = texture2D(u_tex, v_uv) * u_op; }';
        prog = gl.createProgram();
        gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vs));
        gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(prog);
        aPos = gl.getAttribLocation(prog, 'a_pos'); aUV = gl.getAttribLocation(prog, 'a_uv');
        uOp = gl.getUniformLocation(prog, 'u_op');
        buf = gl.createBuffer();
        tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      },
      render(gl) {
        const c = map.getCenter();
        const k = [c.lng.toFixed(5), c.lat.toFixed(5), map.getZoom().toFixed(4), map.getContainer().clientWidth,
          map.getContainer().clientHeight, state.ms, !!state.grid, state.detail ? state.detail.s + ',' + state.detail.w : ''].join('|');
        if (typeof gl.bindVertexArray === 'function') gl.bindVertexArray(null);
        if (k !== key) {
          const { W, H } = compute();
          key = k;
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          // texel (i, j) sits at screen (i*STEP, j*STEP): extend quad half a texel past each edge
          const x0 = -0.5 * STEP, y0 = -0.5 * STEP, x1 = (tw - 0.5) * STEP, y1 = (th - 0.5) * STEP;
          const cx = x => (x / W) * 2 - 1, cy = y => 1 - (y / H) * 2;
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
            cx(x0), cy(y0), 0, 0, cx(x1), cy(y0), 1, 0, cx(x0), cy(y1), 0, 1, cx(x1), cy(y1), 1, 1,
          ]), gl.DYNAMIC_DRAW);
        }
        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(aUV); gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 16, 8);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(gl.getUniformLocation(prog, 'u_tex'), 0);
        gl.uniform1f(uOp, 1);
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.disableVertexAttribArray(aPos); gl.disableVertexAttribArray(aUV);
      },
      invalidate() { key = ''; },
    };
  }

  /* ---------------- UV contour lines (marching squares on a global grid) ---------------- */
  const LEVELS = [3, 6, 8, 11, 13];
  const LEVEL_COLOR = { 3: '#fbe46a', 6: '#fba54a', 8: '#ff6b6b', 11: '#d8b4fe', 13: '#f3e8ff' };
  const RES = 2, NX = 360 / RES, LAT_MAX = 84, NY = (2 * LAT_MAX) / RES;

  function fieldGrid(ms) {
    const sp = Lu.sunParams(ms);
    const v = new Float32Array((NX + 1) * (NY + 1));
    let max = -1, maxLat = 0, maxLon = 0;
    for (let j = 0; j <= NY; j++) {
      const lat = LAT_MAX - j * RES;
      for (let i = 0; i <= NX; i++) {
        const lon = -180 + i * RES;
        const u = mapUV(lat, lon, ms, sp).uv;
        v[j * (NX + 1) + i] = u;
        if (u > max) { max = u; maxLat = lat; maxLon = lon; }
      }
    }
    return { v, max, maxLat, maxLon };
  }

  function contours(v) {
    const features = [];
    const at = (i, j) => v[j * (NX + 1) + i];
    for (const L of LEVELS) {
      const pts = new Map(), segs = [];
      const edge = (key, ax, ay, bx, by, va, vb) => {
        if (!pts.has(key)) {
          const t = (L - va) / (vb - va);
          pts.set(key, [-180 + (ax + (bx - ax) * t) * RES, LAT_MAX - (ay + (by - ay) * t) * RES]);
        }
        return key;
      };
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        const idx = (a >= L ? 8 : 0) | (b >= L ? 4 : 0) | (c >= L ? 2 : 0) | (d >= L ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const T = () => edge(`h${i},${j}`, i, j, i + 1, j, a, b);
        const B = () => edge(`h${i},${j + 1}`, i, j + 1, i + 1, j + 1, d, c);
        const Lf = () => edge(`v${i},${j}`, i, j, i, j + 1, a, d);
        const R = () => edge(`v${i + 1},${j}`, i + 1, j, i + 1, j + 1, b, c);
        const hi = (a + b + c + d) / 4 >= L;
        switch (idx) {
          case 1: case 14: segs.push([Lf(), B()]); break;
          case 2: case 13: segs.push([B(), R()]); break;
          case 3: case 12: segs.push([Lf(), R()]); break;
          case 4: case 11: segs.push([T(), R()]); break;
          case 6: case 9: segs.push([T(), B()]); break;
          case 7: case 8: segs.push([Lf(), T()]); break;
          case 5: if (hi) { segs.push([Lf(), T()]); segs.push([B(), R()]); } else { segs.push([T(), R()]); segs.push([Lf(), B()]); } break;
          case 10: if (hi) { segs.push([T(), R()]); segs.push([Lf(), B()]); } else { segs.push([Lf(), T()]); segs.push([B(), R()]); } break;
        }
      }
      // join segments into polylines
      const ends = new Map();
      segs.forEach((s, n) => { for (const k of s) { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(n); } });
      const used = new Uint8Array(segs.length);
      const walk = (start, from) => {
        const line = [];
        let k = from, cur = start;
        while (true) {
          used[cur] = 1;
          const s = segs[cur]; const next = s[0] === k ? s[1] : s[0];
          line.push(next);
          const cand = (ends.get(next) || []).find(n => !used[n]);
          if (cand == null) break;
          k = next; cur = cand;
        }
        return line;
      };
      for (let n = 0; n < segs.length; n++) {
        if (used[n]) continue;
        const fwd = walk(n, segs[n][0]);
        used[n] = 0;
        const back = walk(n, segs[n][1]);
        const keys = back.reverse().concat(fwd);
        if (keys.length < 4) continue;
        let coords = keys.map(k => pts.get(k));
        coords = chaikin(chaikin(coords));
        features.push({ type: 'Feature', properties: { level: L, label: `UV ${L}`, color: LEVEL_COLOR[L] }, geometry: { type: 'LineString', coordinates: coords } });
      }
    }
    return { type: 'FeatureCollection', features };
  }
  function chaikin(c) {
    if (c.length < 3) return c;
    const closed = c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
    const out = closed ? [] : [c[0]];
    for (let i = 0; i < c.length - 1; i++) {
      const [x0, y0] = c[i], [x1, y1] = c[i + 1];
      out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    if (closed) out.push(out[0]); else out.push(c[c.length - 1]);
    return out;
  }

  /* ---------------- map setup ---------------- */
  function initMap({ onPick }) {
    const mobile = window.innerWidth < 760;
    let map = null, field = null, ready = false;
    const pending = [];
    const whenReady = fn => (ready ? fn() : pending.push(fn));

    let selMarker = null, peakMarker = null, peakAt = null;

    fetch('https://tiles.openfreemap.org/styles/dark')
      .then(r => r.json())
      .then(style => {
        map = new maplibregl.Map({
          container: 'map', style: recolor(style), center: [10, 20], zoom: mobile ? 0.6 : 1.55,
          minZoom: 0.5, maxZoom: 18, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
          attributionControl: false, fadeDuration: 150,
          preserveDrawingBuffer: /[?&]shot/.test(location.search),
        });
        map.on('error', e => console.warn('map error', e.error && e.error.message));
        map.touchZoomRotate.disableRotation();
        map.keyboard.disableRotation();
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
        map.addControl(new maplibregl.AttributionControl({
          compact: true, customAttribution: 'UV: CAMS/ECMWF via <a href="https://open-meteo.com" target="_blank">Open-Meteo</a>, calibrated to ARPANSA',
        }), 'bottom-right');

        map.on('load', () => {
          field = makeFieldLayer(map);
          const before = map.getLayer('boundary_state') ? 'boundary_state' : undefined;
          map.addLayer(field, before);
          map.addSource('contours', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
          map.addLayer({ id: 'contour-casing', type: 'line', source: 'contours',
            paint: { 'line-color': 'rgba(5,11,31,0.55)', 'line-width': 3.2 }, layout: { 'line-join': 'round' } }, before);
          map.addLayer({ id: 'contour-line', type: 'line', source: 'contours',
            paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.1, 6, 1.8], 'line-opacity': 0.9 },
            layout: { 'line-join': 'round' } }, before);
          map.addLayer({ id: 'contour-label', type: 'symbol', source: 'contours',
            layout: { 'symbol-placement': 'line', 'symbol-spacing': 340, 'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-keep-upright': true },
            paint: { 'text-color': ['get', 'color'], 'text-halo-color': 'rgba(5,11,31,0.95)', 'text-halo-width': 1.6 } });

          map.on('click', e => onPick(e.lngLat.lat, e.lngLat.wrap().lng));
          map.on('moveend', scheduleDetail);
          ready = true;
          updateContours();
          pending.splice(0).forEach(fn => fn());
        });

        // hover probe (desktop)
        const probe = document.getElementById('probe');
        if (window.matchMedia('(pointer: fine)').matches) {
          map.on('mousemove', e => {
            const lat = e.lngLat.lat, lon = e.lngLat.wrap().lng;
            const { uv, mu } = mapUV(lat, lon, state.ms);
            const cat = Lu.category(uv);
            probe.innerHTML = (mu <= 0
              ? '<i style="background:#3b4a7a"></i><b>0</b> Night'
              : `<i style="background:${cat.color}"></i><b>${uv.toFixed(1)}</b> ${cat.name}`);
            probe.style.transform = `translate(${e.originalEvent.clientX + 16}px, ${e.originalEvent.clientY + 14}px)`;
            probe.hidden = false;
          });
          map.on('mouseout', () => { probe.hidden = true; });
          map.on('dragstart', () => { probe.hidden = true; });
        }
      })
      .catch(err => {
        console.error(err);
        document.getElementById('map').innerHTML = '<p class="map-error">The map could not load. Check your connection and refresh.</p>';
      });

    function updateContours() {
      if (!ready) return;
      const g = fieldGrid(state.ms);
      map.getSource('contours').setData(contours(g.v));
      // peak marker
      if (!peakMarker) {
        const el = document.createElement('button');
        el.className = 'peak';
        el.addEventListener('click', e => { e.stopPropagation(); if (peakAt) onPick(peakAt[0], peakAt[1]); });
        peakMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([0, 0]).addTo(map);
      }
      peakAt = [g.maxLat, g.maxLon];
      const cat = Lu.category(g.max);
      peakMarker.setLngLat([g.maxLon, g.maxLat]);
      const el = peakMarker.getElement();
      el.style.setProperty('--c', cat.color);
      el.innerHTML = `<span class="peak-tag"><small>Highest on Earth</small><b>UV ${g.max.toFixed(1)}</b></span><span class="peak-stem"></span><span class="peak-dot"></span>`;
      el.title = 'Highest UV on Earth at this time — click for details';
    }

    // Zoomed in: fetch a 7×7 CAMS grid over the view so local clouds are resolved.
    let dTimer = 0, lastDetail = 0, detailBusy = false;
    function scheduleDetail() {
      clearTimeout(dTimer);
      if (map.getZoom() < 5.5) return;
      const b = map.getBounds();
      const s = Math.max(-80, b.getSouth()), n = Math.min(80, b.getNorth()), w = b.getWest(), e = b.getEast();
      const d = state.detail;
      if (d && s >= d.s && n <= d.n && w >= d.w && e <= d.e && (d.n - d.s) < 3 * (n - s)) return; // still covered
      const wait = Math.max(800, 8000 - (Date.now() - lastDetail));
      dTimer = setTimeout(async () => {
        if (detailBusy) return;
        detailBusy = true; lastDetail = Date.now();
        const padLa = (n - s) * 0.25, padLo = (e - w) * 0.25;
        try {
          state.detail = await Lu.fetchDetail(Math.max(-85, s - padLa), w - padLo, Math.min(85, n + padLa), e + padLo);
          redraw();
        } catch (_) { /* keep the global grid */ }
        detailBusy = false;
      }, wait);
    }

    let cTimer = 0;
    function redraw() {
      whenReady(() => {
        field.invalidate();
        map.triggerRepaint();
        // contours are cheap but throttle them during playback/scrubbing
        if (!cTimer) cTimer = setTimeout(() => { cTimer = 0; updateContours(); }, 60);
      });
    }

    function setMarker(lat, lon) {
      whenReady(() => {
        if (!selMarker) {
          const el = document.createElement('div');
          el.className = 'pin';
          el.innerHTML = '<span class="pin-pulse"></span><span class="pin-dot"></span>';
          selMarker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
        } else selMarker.setLngLat([lon, lat]);
      });
    }

    function flyTo(lat, lon, z) {
      whenReady(() => map.flyTo({ center: [lon, lat], zoom: z ?? Math.max(map.getZoom(), 7), speed: 1.6, curve: 1.4, essential: true }));
    }

    return { redraw, setMarker, flyTo };
  }

  Object.assign(Lu, { initMap, mapUV, mapState: state });
})();
