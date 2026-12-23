// Long profiles of a river network run (setups/<name>/profiles/, written by
// mbw_setup_tools.webmap.network_profiles): click a branch on the map and the panel shows the
// water level (with the bed), the level anomaly (level minus its mean over the run: a surge
// shows up), the depth or the discharge along the river from its source to the mouth, at the
// time chosen with the slider; dashed: the maximum over the run. Animation over a chosen period
// (preset: the highest level at the mouth), with a fading trail of the last hours and the river
// coloured on the map; it can be saved as a video (WebM/MP4, the profile only).
// The river followed: from the branch clicked upstream and downstream, at every junction the
// branch carrying most water (mean |Q| over the run), across weirs.
const profileCache = new Map();
let profileState = null;   // {s, data, path, variable, t, timer, marker, highlight}
const profileLayer = L.layerGroup();

function loadProfiles(s) {
  if (profileCache.has(s.name)) return profileCache.get(s.name);
  const base = `setups/${s.name}/profiles/`;
  const bin = f => fetch(base + f).then(r => r.arrayBuffer()).then(b => new Uint16Array(b));
  const p = fetch(base + "index.json").then(r => r.json()).then(ix =>
    Promise.all([bin(ix.level.file), bin(ix.discharge.file)]).then(([lv, q]) => {
      let c = 0, f = 0;
      for (const b of ix.branches) { b.c0 = c; b.f0 = f; c += b.s.length; f += b.sf.length; }
      ix.ncell = c; ix.nface = f;
      return { ix, level: lv, discharge: q };
    }));
  profileCache.set(s.name, p);
  return p;
}

// the river through branch `name`: a list of {branch, offset (km), via (node or weir before it)}
function riverPath(ix, name) {
  const by = Object.fromEntries(ix.branches.map(b => [b.name, b]));
  const best = list => list.sort((a, b) => b.qmean - a.qmean)[0];
  const seen = new Set([name]);
  const up = [], down = [];
  let b = by[name];
  for (;;) {   // upstream
    let node = b.from, via = null;
    let next = best(ix.branches.filter(x => x.to === node && !seen.has(x.name)));
    if (!next) {
      const k = ix.links.find(k => k.to === node);
      if (k) { via = k.name; next = best(ix.branches.filter(x => x.to === k.from && !seen.has(x.name))); }
    }
    if (!next) break;
    seen.add(next.name); up.unshift({ b: next, via: null, viaAfter: via }); b = next;
  }
  b = by[name];
  for (;;) {   // downstream
    let node = b.to, via = null;
    let next = best(ix.branches.filter(x => x.from === node && !seen.has(x.name)));
    if (!next) {
      const k = ix.links.find(k => k.from === node);
      if (k) { via = k.name; next = best(ix.branches.filter(x => x.from === k.to && !seen.has(x.name))); }
    }
    if (!next) break;
    seen.add(next.name); down.push({ b: next, via }); b = next;
  }
  const list = [...up.map(x => ({ b: x.b })), { b: by[name] }, ...down];
  // the weir between two branches belongs to the later one
  up.forEach((x, i) => { if (x.viaAfter) list[i + 1].via = x.viaAfter; });
  let off = 0;
  for (const p of list) { p.offset = off; off += p.b.sf[p.b.sf.length - 1]; }
  return list;
}

const profileVars = {
  level: { title: "Water level", unit: "m DVR90", base: "level", cmap: "haline" },
  anomaly: { title: "Level anomaly (level − its mean over the run)", unit: "m", base: "level", cmap: "balance" },
  depth: { title: "Water depth", unit: "m", base: "depth", cmap: "haline" },
  discharge: { title: "Discharge", unit: "m³/s", base: "discharge", cmap: "speed" },
};
const hours = t => new Date(Date.parse(profileState.data.ix.start + "Z") + t * profileState.data.ix.step_minutes * 60000);
const isoMin = d => d.toISOString().slice(0, 16);

// the places along the path: for level and depth the cells, for discharge the faces
function profileGeometry(st, base) {
  st.geo = st.geo || {};
  if (st.geo[base]) return st.geo[base];
  const g = { x: [], lat: [], lon: [], bed: [], index: [] };
  for (const p of st.path) {
    const b = p.b;
    if (base === "discharge") b.sf.forEach((s, j) => { const k = Math.min(j, b.s.length - 1);
      g.x.push(p.offset + s); g.lat.push(b.lat[k]); g.lon.push(b.lon[k]); g.bed.push(b.bed[k]); g.index.push(b.f0 + j); });
    else b.s.forEach((s, j) => {
      g.x.push(p.offset + s); g.lat.push(b.lat[j]); g.lon.push(b.lon[j]); g.bed.push(b.bed[j]); g.index.push(b.c0 + j); });
  }
  return (st.geo[base] = g);
}

// the base values (level, depth, discharge) along the path at time t (NaN: no value)
function baseAt(st, t, base) {
  const { ix, level, discharge } = st.data, g = profileGeometry(st, base);
  const arr = base === "discharge" ? discharge : level, n = base === "discharge" ? ix.nface : ix.ncell;
  const q = base === "discharge" ? ix.discharge : ix.level;
  const v = new Float64Array(g.x.length);
  g.index.forEach((k, i) => {
    const r = arr[t * n + k];
    v[i] = r === 65535 ? NaN : q.offset + r * q.scale;
    if (base === "depth" && !isNaN(v[i])) v[i] = Math.max(v[i] - g.bed[i], 0);
  });
  return v;
}

// mean, minimum and maximum over the run at every place along the path
function baseStats(st, base) {
  st.stats = st.stats || {};
  if (st.stats[base]) return st.stats[base];
  const n = profileGeometry(st, base).x.length, nt = st.data.ix.nt;
  const sum = new Float64Array(n), cnt = new Float64Array(n), lo = new Float64Array(n).fill(Infinity), hi = new Float64Array(n).fill(-Infinity);
  for (let t = 0; t < nt; t++) {
    const v = baseAt(st, t, base);
    for (let i = 0; i < n; i++) if (!isNaN(v[i])) { sum[i] += v[i]; cnt[i]++; if (v[i] < lo[i]) lo[i] = v[i]; if (v[i] > hi[i]) hi[i] = v[i]; }
  }
  const mean = sum.map((s, i) => cnt[i] ? s / cnt[i] : NaN);
  return (st.stats[base] = { mean, lo, hi });
}

function valuesAt(st, t, variable) {
  const v = baseAt(st, t, profileVars[variable].base);
  if (variable === "anomaly") { const m = baseStats(st, "level").mean; return v.map((a, i) => a - m[i]); }
  return v;
}
function maxOf(st, variable) {
  const s = baseStats(st, profileVars[variable].base);
  return variable === "anomaly" ? s.hi.map((a, i) => a - s.mean[i]) : s.hi;
}
// the axis range: fixed over the run, so an animation does not jump
function visible(st, g) {   // the places inside the km range shown (drag on the profile to zoom)
  const [a, b] = st.xr || [-Infinity, Infinity];
  let i0 = g.x.findIndex(x => x >= a), i1 = g.x.length - 1;
  while (i1 > 0 && g.x[i1] > b) i1--;
  if (i0 < 0 || i1 - i0 < 1) { i0 = 0; i1 = g.x.length - 1; }
  return [i0, i1];
}
function rangeOf(st, variable) {
  const s = baseStats(st, profileVars[variable].base), g = profileGeometry(st, profileVars[variable].base);
  const [i0, i1] = visible(st, g);
  let lo = Infinity, hi = -Infinity;
  s.lo.forEach((a, i) => {
    if (i < i0 || i > i1) return;
    const l = variable === "anomaly" ? a - s.mean[i] : a, h = variable === "anomaly" ? s.hi[i] - s.mean[i] : s.hi[i];
    if (isFinite(l)) lo = Math.min(lo, l); if (isFinite(h)) hi = Math.max(hi, h);
  });
  const value = [lo, hi];   // the colours on the map
  if (variable === "level") g.bed.forEach((b, i) => { if (i >= i0 && i <= i1 && isFinite(b)) lo = Math.min(lo, b); });
  if (variable === "depth" || variable === "discharge") lo = Math.min(lo, 0);
  if (variable === "anomaly") { const m = Math.max(-lo, hi); lo = -m; hi = m; value[0] = -m; value[1] = m; }
  const pad = 0.05 * (hi - lo || 1);
  return { lo: lo - pad, hi: hi + pad, value, i0, i1 };
}

function clearProfile() {
  if (profileState) { stopAnimation(profileState); profileState.recording = false; }
  profileState = null;
  profileLayer.clearLayers();
  profileLayer.remove();
}

function openProfile(s, branch, box, want) {
  loadProfiles(s).then(data => {
    if (shown !== s) return;
    clearProfile();
    const path = riverPath(data.ix, branch);
    const st = profileState = { s, data, path, branch, variable: "level", t: 0, timer: null };
    const nt = data.ix.nt;
    // the highest level at the river's downstream end: the surge preset and the first time shown
    const lv = baseAt(st, 0, "level").length;
    let tm = 0, zm = -Infinity;
    for (let t = 0; t < nt; t++) { const z = baseAt(st, t, "level")[lv - 1]; if (z > zm) { zm = z; tm = t; } }
    st.surge = tm;
    st.t = tm;
    st.anim = { from: Math.max(tm - 48, 0), to: Math.min(tm + 24, nt - 1), step: 1, fps: 10, trail: 6 };
    if (want) { if (profileVars[want[1]]) st.variable = want[1]; if (want[2] !== undefined && +want[2] >= 0 && +want[2] < nt) st.t = +want[2];
      if (want[3]) { const r = want[3].split("-").map(Number); if (r.length === 2 && r.every(isFinite)) st.xr = r; } }
    profileLayer.addTo(map);
    // the river on the map, one piece per place, coloured by the value shown
    st.segs = {};
    st.marker = L.circleMarker([path[0].b.lat[0], path[0].b.lon[0]], { radius: 6, color: "#0b1f4d", fillColor: "#e07b39", fillOpacity: 1, weight: 2, interactive: false });
    const names = path.map(p => p.b.name).join(" → ");
    const opt = (list, cur) => list.map(([v, t]) => `<option value="${v}" ${v == cur ? "selected" : ""}>${t}</option>`).join("");
    box.innerHTML = `<h3>Long profile</h3><p class="maprun">${esc(data.ix.run)}, hourly. River: ${esc(names)}. Click another branch for another river.</p>
      <select class="pvar">${opt(Object.entries(profileVars).map(([k, v]) => [k, v.title]), st.variable)}</select>
      <div class="mtime"><button class="pplay" title="Play the period below">▶</button><input type="range" class="pt" min="0" max="${nt - 1}" value="${st.t}"><span class="pdate"></span></div>
      <div class="pchart"></div><div class="pbar"></div><p class="preadout">Move the mouse over the profile to see the place on the map; drag across it to zoom to that part of the river, double click for the whole river.</p>
      <details class="panim" open><summary>Animation</summary>
        <div class="prow"><label>from <input type="datetime-local" class="pfrom"></label><label>to <input type="datetime-local" class="pto"></label></div>
        <div class="prow"><button class="psurge" title="Two days before to one day after the highest level at the mouth (the level anomaly shows a surge best)">Surge at the mouth (${esc(isoMin(hours(tm)).replace("T", " "))})</button></div>
        <div class="prow"><label>step <select class="pstep">${opt([[1, "1 h"], [2, "2 h"], [3, "3 h"], [6, "6 h"]], 1)}</select></label>
          <label>speed <select class="pfps">${opt([[5, "5 frames/s"], [10, "10 frames/s"], [20, "20 frames/s"], [30, "30 frames/s"]], 10)}</select></label>
          <label>trail <select class="ptrail">${opt([[0, "none"], [3, "3 frames"], [6, "6 frames"], [12, "12 frames"]], 6)}</select></label></div>
        <div class="prow"><button class="prec">Save as video</button><span class="precinfo"></span></div>
      </details>`;
    const q = c => box.querySelector(c);
    const sel = q(".pvar"), slider = q(".pt"), play = q(".pplay"), from = q(".pfrom"), to = q(".pto");
    const minD = isoMin(hours(0)), maxD = isoMin(hours(nt - 1));
    for (const el of [from, to]) { el.min = minD; el.max = maxD; el.step = 3600; }
    const toIndex = v => Math.round((Date.parse(v + "Z") - Date.parse(data.ix.start + "Z")) / (data.ix.step_minutes * 60000));
    const showPeriod = () => { from.value = isoMin(hours(st.anim.from)); to.value = isoMin(hours(st.anim.to)); };
    showPeriod();
    const clampT = i => Math.min(Math.max(i, 0), nt - 1);
    from.addEventListener("change", () => { st.anim.from = clampT(toIndex(from.value)); if (st.anim.to <= st.anim.from) st.anim.to = clampT(st.anim.from + 24); showPeriod(); });
    to.addEventListener("change", () => { st.anim.to = clampT(toIndex(to.value)); if (st.anim.to <= st.anim.from) st.anim.from = clampT(st.anim.to - 24); showPeriod(); });
    q(".psurge").addEventListener("click", () => {
      st.anim.from = Math.max(tm - 48, 0); st.anim.to = Math.min(tm + 24, nt - 1); showPeriod();
      st.t = st.anim.from; slider.value = st.t; drawProfile(box);
    });
    q(".pstep").addEventListener("change", e => { st.anim.step = +e.target.value; });
    q(".pfps").addEventListener("change", e => { st.anim.fps = +e.target.value; if (st.timer) { stopAnimation(st); startAnimation(st, box); } });
    q(".ptrail").addEventListener("change", e => { st.anim.trail = +e.target.value; drawProfile(box); });
    sel.addEventListener("change", () => { st.variable = sel.value; drawProfile(box); });
    slider.addEventListener("input", () => { st.t = +slider.value; drawProfile(box); });
    play.addEventListener("click", () => st.timer ? stopAnimation(st) : startAnimation(st, box));
    q(".prec").addEventListener("click", () => recordVideo(st, box));
    drawProfile(box);
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }).catch(e => console.log("profiles", s.name, e));
}

function startAnimation(st, box) {
  const play = box.querySelector(".pplay"), slider = box.querySelector(".pt");
  play.textContent = "❚❚";
  if (st.t < st.anim.from || st.t >= st.anim.to) st.t = st.anim.from;
  st.box = box;
  st.timer = setInterval(() => {
    st.t = st.t + st.anim.step > st.anim.to ? st.anim.from : st.t + st.anim.step;
    slider.value = st.t; drawProfile(box);
  }, 1000 / st.anim.fps);
}
function stopAnimation(st) {
  if (st.timer) clearInterval(st.timer);
  st.timer = null;
  if (st.box) st.box.querySelector(".pplay").textContent = "▶";
}

// the profile as SVG text; standalone adds the styles (for the video)
const PROFILE_STYLE = `text{font:9px Inter,"Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums;fill:#0b1f4d}.ct{font-size:10px;font-weight:600}.yl{text-anchor:end}.xl{text-anchor:middle}
.grid{stroke:#dfeff4;stroke-width:1}.pjoin{stroke:#8a96a3;stroke-width:.8;stroke-dasharray:2 2}.pjl{font-size:7px;fill:#4a5a6a}
.pbed{fill:#c9b99a;stroke:#8b7355;stroke-width:.8}.pwater{fill:#7fb8e0;fill-opacity:.55;stroke:none}.phair{stroke:#e07b39;stroke-width:1}.pdt{text-anchor:end;font-weight:600}.zero{stroke:#7f8c99;stroke-width:1;stroke-dasharray:3 2}`;
const PW = 340, PH = 230, PL = 44, PR = 8, PT = 26, PB = 34;
function profileSVG(st, t, standalone = false) {
  const v = profileVars[st.variable], base = v.base, g = profileGeometry(st, base);
  const vals = valuesAt(st, t, st.variable), mx = maxOf(st, st.variable), rg = rangeOf(st, st.variable);
  const i0 = rg.i0, i1 = rg.i1, x0 = g.x[i0], x1 = g.x[i1], lo = rg.lo, hi = rg.hi;
  const X = x => PL + (PW - PL - PR) * (x - x0) / (x1 - x0 || 1), Y = a => PT + (PH - PT - PB) * (hi - a) / (hi - lo);
  const line = arr => { let d = "", pen = false; arr.forEach((a, i) => { if (i < i0 || i > i1 || !isFinite(a)) { pen = false; return; } d += (pen ? "L" : "M") + X(g.x[i]).toFixed(1) + "," + Y(a).toFixed(1); pen = true; }); return d; };
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PW} ${PH}" ${standalone ? `width="${PW * 3}" height="${PH * 3}"` : 'class="chart profile"'}>`;
  if (standalone) svg += `<style>${PROFILE_STYLE}</style><rect width="${PW}" height="${PH}" fill="white"/>`;
  svg += `<text x="${PL}" y="12" class="ct">${esc(v.title.replace(/ \(.*/, ""))} (${esc(v.unit)})</text>`;
  svg += `<text x="${PW - PR}" y="12" class="pdt">${isoMin(hours(t)).replace("T", " ")} UTC</text>`;
  if (standalone) svg += `<text x="${PL}" y="22" style="font-size:7px;fill:#4a5a6a">${esc(st.s.title)}: ${esc(st.path.map(p => p.b.name).join(" → "))}; ${esc(st.data.ix.run)}</text>`;
  for (let k = 0; k <= 4; k++) { const a = lo + k * (hi - lo) / 4, y = Y(a);
    svg += `<line x1="${PL}" x2="${PW - PR}" y1="${y}" y2="${y}" class="grid"/><text x="${PL - 4}" y="${y + 3}" class="yl">${a.toFixed(Math.abs(hi - lo) < 5 ? 2 : 1)}</text>`; }
  if (st.variable === "anomaly") svg += `<line x1="${PL}" x2="${PW - PR}" y1="${Y(0)}" y2="${Y(0)}" class="zero"/>`;
  const dk = [1, 2, 5, 10, 20, 50].find(d => (x1 - x0) / d <= 6) || 100;
  for (let k = Math.ceil(x0 / dk) * dk; k <= x1; k += dk) { const x = X(k);
    svg += `<line x1="${x}" x2="${x}" y1="${PT}" y2="${PH - PB}" class="grid"/><text x="${x}" y="${PH - PB + 13}" class="xl">${k}</text>`; }
  svg += `<text x="${(PL + PW - PR) / 2}" y="${PH - 6}" class="xl">km from ${esc(st.path[0].b.from)}</text>`;
  let lastLabel = -1e9, row = 0;
  for (const p of st.path.slice(1)) { if (p.offset < x0 || p.offset > x1) continue; const x = X(p.offset);
    row = x - lastLabel < 45 ? row + 1 : 0;   // close junctions: labels one below the other
    if (row === 0) lastLabel = x;
    svg += `<line x1="${x}" x2="${x}" y1="${PT}" y2="${PH - PB}" class="pjoin"/><text x="${x + 2}" y="${PT + 9 + 8 * row}" class="pjl">${esc(p.via || p.b.from)}</text>`; }
  if (st.variable === "level")
    svg += `<path d="${line(g.bed)}L${X(x1).toFixed(1)},${PH - PB}L${X(x0).toFixed(1)},${PH - PB}Z" class="pbed"/>`;
  if (!standalone) svg += `<rect class="pbrush" x="0" y="${PT}" width="0" height="${PH - PT - PB}" visibility="hidden"/>`;
  // the water: between the bed and the surface (level), down to zero (depth, discharge)
  const floor = st.variable === "level" ? g.bed : st.variable === "anomaly" ? null : g.x.map(() => 0);
  if (floor) {
    let k = i0;
    while (k <= i1) {   // one polygon per stretch with values
      while (k <= i1 && !isFinite(vals[k])) k++;
      const a = k;
      while (k <= i1 && isFinite(vals[k])) k++;
      if (k - a < 2) continue;
      let d = "";
      for (let i = a; i < k; i++) d += (i === a ? "M" : "L") + X(g.x[i]).toFixed(1) + "," + Y(Math.max(vals[i], floor[i])).toFixed(1);
      for (let i = k - 1; i >= a; i--) d += "L" + X(g.x[i]).toFixed(1) + "," + Y(Math.max(floor[i], lo)).toFixed(1);
      svg += `<path d="${d}Z" class="pwater"/>`;
    }
  }
  svg += `<path d="${line(mx)}" fill="none" stroke="#1f78b4" stroke-width="1" stroke-dasharray="4 3"/>`;
  // the trail: the frames before, fading
  const n = st.anim.trail;
  for (let j = n; j >= 1; j--) {
    const tj = t - j * st.anim.step;
    if (tj < 0) continue;
    svg += `<path d="${line(valuesAt(st, tj, st.variable))}" fill="none" stroke="#e07b39" stroke-width="1" stroke-opacity="${(0.7 * (1 - (j - 1) / n)).toFixed(2)}"/>`;
  }
  svg += `<path d="${line(vals)}" fill="none" stroke="#1f78b4" stroke-width="1.8"/>`;
  if (!standalone) svg += `<line class="phair" x1="0" x2="0" y1="${PT}" y2="${PH - PB}" visibility="hidden"/>`
    + `<rect x="${PL}" y="${PT}" width="${PW - PL - PR}" height="${PH - PT - PB}" fill="transparent" class="phit"/>`;
  return { svg: svg + "</svg>", vals, mx, g, X, x0, x1, rg };
}

// the river on the map coloured by the values shown
function colourRiver(st, vals, g, rg) {
  const key = profileVars[st.variable].base;
  if (!st.segs[key]) {
    profileLayer.clearLayers();
    st.segs = {};
    const pieces = g.x.map((_, i) => {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, g.x.length - 1);
      const mid = (k, l) => [(g.lat[k] + g.lat[l]) / 2, (g.lon[k] + g.lon[l]) / 2];
      return L.polyline([mid(a, i), [g.lat[i], g.lon[i]], mid(i, b)], { weight: 7, opacity: 0.9, interactive: false, lineCap: "butt" }).addTo(profileLayer);
    });
    st.segs[key] = pieces;
  }
  const lut = lookup(profileVars[st.variable].cmap), [a, b] = rg.value;
  st.segs[key].forEach((pl, i) => {
    const v = i < rg.i0 || i > rg.i1 ? NaN : vals[i];
    pl.setStyle({ color: isFinite(v) ? lut[Math.max(0, Math.min(254, Math.round((v - a) / (b - a || 1) * 254)))] : "#9aa5b1", opacity: isFinite(v) ? 0.95 : 0.4 });
  });
}

function drawProfile(box) {
  const st = profileState;
  if (!st) return;
  const v = profileVars[st.variable];
  box.querySelector(".pdate").textContent = isoMin(hours(st.t)).replace("T", " ") + " UTC";
  const { svg, vals, mx, g, X, x0, x1, rg } = profileSVG(st, st.t);
  const c = box.querySelector(".pchart");
  c.innerHTML = svg + `<div class="legend"><span><i style="background:#1f78b4"></i>at the time shown</span>`
    + (st.anim.trail ? `<span><i style="background:#e07b39"></i>the ${st.anim.trail} frames before (fading)</span>` : "")
    + (st.variable !== "anomaly" ? `<span><i style="background:#7fb8e0"></i>water</span>` : "") + `<span><i class="dash"></i>maximum over the run</span>${st.variable === "level" ? '<span><i style="background:#c9b99a"></i>bed</span>' : ""}</div>`;
  colourRiver(st, vals, g, rg);
  const digits = Math.abs(rg.value[1] - rg.value[0]) < 5 ? 2 : 1;
  box.querySelector(".pbar").innerHTML = `<div class="mgrad" style="background:linear-gradient(to right,${colourMaps[v.cmap].join(",")})"></div>
    <div class="mlim"><span>${rg.value[0].toFixed(digits)}</span><span>river on the map, ${esc(v.unit)}</span><span>${rg.value[1].toFixed(digits)}</span></div>`;
  const svgEl = c.querySelector("svg"), hair = c.querySelector(".phair"), readout = box.querySelector(".preadout");
  const hit = c.querySelector(".phit"), d = st.variable === "discharge" ? 2 : 3, brush = c.querySelector(".pbrush");
  let drag = null, dragKm = null;
  hit.addEventListener("mousemove", e => {
    const r = svgEl.getBoundingClientRect(), sx = (e.clientX - r.left) * PW / r.width;
    const x = x0 + (sx - PL) / (PW - PL - PR) * (x1 - x0);
    let i = rg.i0; for (let j = rg.i0 + 1; j <= rg.i1; j++) if (Math.abs(g.x[j] - x) < Math.abs(g.x[i] - x)) i = j;
    if (drag) { const a = Math.min(drag, sx), w = Math.abs(sx - drag); brush.setAttribute("x", a); brush.setAttribute("width", w); brush.setAttribute("visibility", "visible"); }
    hair.setAttribute("x1", X(g.x[i])); hair.setAttribute("x2", X(g.x[i])); hair.setAttribute("visibility", "visible");
    if (isFinite(g.lat[i])) st.marker.setLatLng([g.lat[i], g.lon[i]]).addTo(profileLayer);
    readout.textContent = `${g.x[i].toFixed(2)} km: ${isFinite(vals[i]) ? vals[i].toFixed(d) + " " + v.unit : "no value"}`
      + (isFinite(mx[i]) ? `, maximum ${mx[i].toFixed(d)}` : "") + (v.base !== "discharge" ? `, bed ${g.bed[i].toFixed(2)} m` : "");
  });
  hit.addEventListener("mouseleave", () => { hair.setAttribute("visibility", "hidden"); st.marker.remove(); drag = null; brush.setAttribute("visibility", "hidden"); });
  // drag: zoom to that part of the river; double click: the whole river
  const kmAt = e => { const r = svgEl.getBoundingClientRect(), sx = (e.clientX - r.left) * PW / r.width; return [sx, x0 + (sx - PL) / (PW - PL - PR) * (x1 - x0)]; };
  hit.addEventListener("mousedown", e => { e.preventDefault(); drag = kmAt(e)[0]; dragKm = kmAt(e)[1]; });
  hit.addEventListener("mouseup", e => {
    const [sx, km] = kmAt(e);
    if (drag !== null && Math.abs(sx - drag) > 6) { st.xr = [Math.min(km, dragKm), Math.max(km, dragKm)]; drawProfile(box); }
    drag = null; brush.setAttribute("visibility", "hidden");
  });
  hit.addEventListener("dblclick", () => { st.xr = null; drawProfile(box); });
  if (!st.timer) history.replaceState(null, "", `#${st.s.name}/profile:${st.branch}:${st.variable}:${st.t}` + (st.xr ? `:${st.xr[0].toFixed(2)}-${st.xr[1].toFixed(2)}` : ""));
}

// the animation as a video: every frame of the period drawn on a canvas, recorded in real time
function recordVideo(st, box) {
  const info = box.querySelector(".precinfo"), btn = box.querySelector(".prec");
  if (st.recording) { st.recording = false; return; }
  const type = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!type) { info.textContent = "this browser cannot record video"; return; }
  stopAnimation(st);
  const canvas = document.createElement("canvas");
  canvas.width = PW * 3; canvas.height = PH * 3;
  const ctx = canvas.getContext("2d");
  const rec = new MediaRecorder(canvas.captureStream(st.anim.fps), { mimeType: type, videoBitsPerSecond: 4e6 });
  const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const frames = [];
  for (let t = st.anim.from; t <= st.anim.to; t += st.anim.step) frames.push(t);
  const name = `${st.s.name}_${st.branch}_${st.variable}_${isoMin(hours(st.anim.from)).replace(/[-:]/g, "")}`;
  rec.onstop = () => {
    const blob = new Blob(chunks, { type: type.split(";")[0] });
    const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${name}.${ext}`; a.textContent = `download ${name}.${ext} (${(blob.size / 1e6).toFixed(1)} MB)`;
    info.innerHTML = ""; info.appendChild(a); a.click();
    btn.textContent = "Save as video"; st.recording = false;
  };
  const draw = t => new Promise(res => {
    const img = new Image();
    img.onload = () => { ctx.drawImage(img, 0, 0); URL.revokeObjectURL(img.src); res(); };
    img.onerror = () => res();
    img.src = URL.createObjectURL(new Blob([profileSVG(st, t, true).svg], { type: "image/svg+xml" }));
  });
  st.recording = true; btn.textContent = "Stop recording";
  (async () => {
    await draw(frames[0]);
    rec.start();
    const dt = 1000 / st.anim.fps;
    let next = performance.now();
    for (let k = 0; k < frames.length && st.recording && profileState === st; k++) {
      await draw(frames[k]);
      st.t = frames[k]; box.querySelector(".pt").value = st.t; drawProfile(box);
      info.textContent = `recording ${k + 1}/${frames.length}`;
      next += dt;
      await new Promise(r => setTimeout(r, Math.max(0, next - performance.now())));
    }
    rec.stop();
  })();
}
// SPDX-FileCopyrightText: 2026 Bolding & Bruggeman ApS
// SPDX-License-Identifier: EUPL-1.2
