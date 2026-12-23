// Long profiles of a river network run (setups/<name>/profiles/, written by
// mbw_setup_tools.webmap.network_profiles): click a branch on the map and the panel shows the
// water level (with the bed), the depth or the discharge along the river from its source to
// the mouth, at the time chosen with the slider; the dashed line is the maximum over the run.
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
  level: { title: "Water level", unit: "m DVR90" },
  depth: { title: "Water depth", unit: "m" },
  discharge: { title: "Discharge", unit: "m³/s" },
};

// the values along the path at time t: [{x, v, lat, lon}], and the bed (for the level)
function profileAt(st, t, variable) {
  const { ix, level, discharge } = st.data;
  const out = [];
  const val = (arr, n, i, q) => { const r = arr[t * n + i]; return r === 65535 ? null : q.offset + r * q.scale; };
  for (const p of st.path) {
    const b = p.b;
    if (variable === "discharge") {
      b.sf.forEach((s, j) => {
        const k = Math.min(j, b.s.length - 1);
        out.push({ x: p.offset + s, v: val(discharge, ix.nface, b.f0 + j, ix.discharge), lat: b.lat[k], lon: b.lon[k] });
      });
    } else {
      b.s.forEach((s, j) => {
        let v = val(level, ix.ncell, b.c0 + j, ix.level);
        if (variable === "depth" && v !== null) v = Math.max(v - b.bed[j], 0);
        out.push({ x: p.offset + s, v, bed: b.bed[j], lat: b.lat[j], lon: b.lon[j] });
      });
    }
  }
  return out;
}

function profileMax(st, variable) {
  const k = variable;
  st.max = st.max || {};
  if (st.max[k]) return st.max[k];
  const nt = st.data.ix.nt;
  let m = null;
  for (let t = 0; t < nt; t++) {
    const a = profileAt(st, t, variable);
    if (!m) m = a.map(p => p.v);
    else a.forEach((p, i) => { if (p.v !== null && (m[i] === null || p.v > m[i])) m[i] = p.v; });
  }
  return (st.max[k] = m);
}

function clearProfile() {
  if (profileState && profileState.timer) clearInterval(profileState.timer);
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
    // start at the highest discharge at the river's downstream end
    const last = path[path.length - 1].b, f = last.f0 + last.sf.length - 1, n = data.ix.nface;
    let tm = 0, qm = -Infinity;
    for (let t = 0; t < data.ix.nt; t++) { const r = data.discharge[t * n + f]; if (r !== 65535 && r > qm) { qm = r; tm = t; } }
    st.t = tm;
    if (want) { if (profileVars[want[1]]) st.variable = want[1]; if (want[2] !== undefined && +want[2] >= 0 && +want[2] < data.ix.nt) st.t = +want[2]; }
    profileLayer.addTo(map);
    const ll = path.flatMap(p => p.b.lat.map((la, j) => [la, p.b.lon[j]]));
    L.polyline(ll, { color: "#e07b39", weight: 7, opacity: 0.55, interactive: false }).addTo(profileLayer);
    st.marker = L.circleMarker(ll[0], { radius: 6, color: "#0b1f4d", fillColor: "#e07b39", fillOpacity: 1, weight: 2, interactive: false });
    const names = path.map(p => p.b.name).join(" → ");
    box.innerHTML = `<h3>Long profile</h3><p class="maprun">${esc(data.ix.run)}, hourly. River: ${esc(names)}. Click another branch for another river.</p>
      <select class="pvar">${Object.entries(profileVars).map(([k, v]) => `<option value="${k}" ${k === st.variable ? "selected" : ""}>${v.title}</option>`).join("")}</select>
      <div class="mtime"><button class="pplay" title="Play">▶</button><input type="range" class="pt" min="0" max="${data.ix.nt - 1}" value="${st.t}"><span class="pdate"></span></div>
      <div class="pchart"></div><p class="preadout">Move the mouse over the profile to see the place on the map.</p>`;
    const sel = box.querySelector(".pvar"), slider = box.querySelector(".pt"), play = box.querySelector(".pplay");
    sel.addEventListener("change", () => { st.variable = sel.value; drawProfile(box); });
    slider.addEventListener("input", () => { st.t = +slider.value; drawProfile(box); });
    play.addEventListener("click", () => {
      if (st.timer) { clearInterval(st.timer); st.timer = null; play.textContent = "▶"; return; }
      play.textContent = "❚❚";
      st.timer = setInterval(() => { st.t = (st.t + 3) % data.ix.nt; slider.value = st.t; drawProfile(box); }, 90);
    });
    drawProfile(box);
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }).catch(e => console.log("profiles", s.name, e));
}

function drawProfile(box) {
  const st = profileState;
  if (!st) return;
  const ix = st.data.ix, v = profileVars[st.variable];
  const date = new Date(Date.parse(ix.start + "Z") + st.t * ix.step_minutes * 60000);
  box.querySelector(".pdate").textContent = date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const pts = profileAt(st, st.t, st.variable), mx = profileMax(st, st.variable);
  const W = 340, H = 230, L = 44, R = 8, T = 26, B = 34;
  const xs = pts.map(p => p.x), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const vals = pts.map(p => p.v).concat(mx).filter(a => a !== null);
  if (st.variable === "level") vals.push(...pts.map(p => p.bed));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (st.variable !== "level") lo = Math.min(lo, 0);
  const pad = 0.05 * (hi - lo || 1); lo -= pad; hi += pad;
  const X = x => L + (W - L - R) * (x - x0) / (x1 - x0 || 1), Y = a => T + (H - T - B) * (hi - a) / (hi - lo);
  const line = arr => { let d = "", pen = false; arr.forEach((a, i) => { if (a === null) { pen = false; return; } d += (pen ? "L" : "M") + X(pts[i].x).toFixed(1) + "," + Y(a).toFixed(1); pen = true; }); return d; };
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="chart profile"><text x="${L}" y="14" class="ct">${esc(v.title)} (${esc(v.unit)}) along the river</text>`;
  for (let k = 0; k <= 4; k++) { const a = lo + k * (hi - lo) / 4, y = Y(a);
    svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="grid"/><text x="${L - 4}" y="${y + 3}" class="yl">${a.toFixed(Math.abs(hi - lo) < 5 ? 2 : 1)}</text>`; }
  const dk = [1, 2, 5, 10, 20, 50].find(d => (x1 - x0) / d <= 6) || 100;
  for (let k = Math.ceil(x0 / dk) * dk; k <= x1; k += dk) { const x = X(k);
    svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" class="grid"/><text x="${x}" y="${H - B + 13}" class="xl">${k}</text>`; }
  svg += `<text x="${(L + W - R) / 2}" y="${H - 6}" class="xl">km from ${esc(st.path[0].b.from)}</text>`;
  // where the branches meet (and weirs)
  let lastLabel = -1e9, row = 0;
  for (const p of st.path.slice(1)) { const x = X(p.offset);
    row = x - lastLabel < 45 ? row + 1 : 0;   // close junctions: labels one below the other
    if (row === 0) lastLabel = x;
    svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" class="pjoin"/><text x="${x + 2}" y="${T + 9 + 8 * row}" class="pjl">${esc(p.via || p.b.from)}</text>`; }
  if (st.variable === "level") {
    const bed = pts.map(p => p.bed);
    svg += `<path d="${line(bed)}L${X(pts[pts.length - 1].x).toFixed(1)},${H - B}L${X(pts[0].x).toFixed(1)},${H - B}Z" class="pbed"/>`;
  }
  svg += `<path d="${line(mx)}" fill="none" stroke="#1f78b4" stroke-width="1" stroke-dasharray="4 3"/>`;
  svg += `<path d="${line(pts.map(p => p.v))}" fill="none" stroke="#1f78b4" stroke-width="1.8"/>`;
  svg += `<line class="phair" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
  svg += `<rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" class="phit"/></svg>`;
  const c = box.querySelector(".pchart");
  c.innerHTML = svg + `<div class="legend"><span><i style="background:#1f78b4"></i>at the time shown</span><span><i class="dash"></i>maximum over the run</span>${st.variable === "level" ? '<span><i style="background:#c9b99a"></i>bed</span>' : ""}</div>`;
  const svgEl = c.querySelector("svg"), hair = c.querySelector(".phair"), readout = box.querySelector(".preadout");
  const hit = c.querySelector(".phit");
  hit.addEventListener("mousemove", e => {
    const r = svgEl.getBoundingClientRect(), sx = (e.clientX - r.left) * W / r.width;
    const x = x0 + (sx - L) / (W - L - R) * (x1 - x0);
    let i = 0; for (let j = 1; j < pts.length; j++) if (Math.abs(pts[j].x - x) < Math.abs(pts[i].x - x)) i = j;
    const p = pts[i];
    hair.setAttribute("x1", X(p.x)); hair.setAttribute("x2", X(p.x)); hair.setAttribute("visibility", "visible");
    if (isFinite(p.lat)) st.marker.setLatLng([p.lat, p.lon]).addTo(profileLayer);
    readout.textContent = `${p.x.toFixed(2)} km: ${p.v === null ? "no value" : p.v.toFixed(st.variable === "discharge" ? 2 : 3) + " " + v.unit}`
      + (mx[i] !== null ? `, maximum ${mx[i].toFixed(st.variable === "discharge" ? 2 : 3)}` : "")
      + (p.bed !== undefined ? `, bed ${p.bed.toFixed(2)} m` : "");
  });
  hit.addEventListener("mouseleave", () => { hair.setAttribute("visibility", "hidden"); st.marker.remove(); });
  history.replaceState(null, "", `#${st.s.name}/profile:${st.branch}:${st.variable}:${st.t}`);
}
// SPDX-FileCopyrightText: 2026 Bolding & Bruggeman ApS
// SPDX-License-Identifier: EUPL-1.2
