// The setups on a map: all of them at first; clicking one zooms to it and shows its page.
const setups = JSON.parse(document.getElementById("setups").textContent);
// a point's series: one file or a list of files (one chart each)
for (const s of setups) for (const p of s.points || []) if (p.series && !Array.isArray(p.series)) p.series = [p.series];
const key = p => p.series[0].replace(/\.json$/, "");
// zoom: mouse wheel (smooth), +/- buttons, double click, shift + drag a box; ⟲ resets the view
const map = L.map("map", { scrollWheelZoom: true, wheelPxPerZoomLevel: 90, zoomSnap: 0.25, zoomDelta: 0.5, boxZoom: true });
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);
const panel = document.getElementById("panel");
// reset button under the zoom buttons: back to the setup shown (or to all of Denmark)
const Reset = L.Control.extend({
  options: { position: "topleft" },
  onAdd() {
    const box = L.DomUtil.create("div", "leaflet-bar reset-view");
    const a = L.DomUtil.create("a", "", box);
    a.href = "#"; a.title = "Reset the view"; a.setAttribute("role", "button"); a.textContent = "⟲";
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.on(a, "click", e => { L.DomEvent.preventDefault(e); resetView(); });
    return box;
  },
});
new Reset().addTo(map);
function resetView() { shown ? map.flyToBounds(bounds(shown), { padding: [20, 20], duration: 0.8 }) : map.flyToBounds(all, { padding: [20, 20], duration: 0.8 }); }
const colours = { "being built": "#1d6e86", "built": "#0b1f4d", "planned": "#4f9fb3" };
const bounds = s => [[s.bbox[1], s.bbox[0]], [s.bbox[3], s.bbox[2]]];
const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const statusClass = s => s.status.split(" ")[0];
let pointLayer = L.layerGroup().addTo(map);
let riverLayer = L.layerGroup().addTo(map);   // the river network of the setup shown
let showRivers = true;
let shown = null;   // the setup the panel shows
// All of Denmark (Bornholm included), whatever the setups cover
const all = L.latLngBounds([[54.55, 8.05], [57.76, 15.20]]);

const outlines = new Map();   // setup -> its rectangle
for (const s of setups) {
  const r = L.rectangle(bounds(s), { color: colours[s.status] || "#4f9fb3", weight: 2, fillOpacity: 0.12 }).addTo(map);
  r.bindTooltip(s.title, { sticky: true });
  outlines.set(s, r);
  r.on("click", () => { if (shown !== s) show(s); });   // inside the setup shown, a click is for its map
}

// the setup shown: its outline without fill or tooltip (its map layers lie under it)
function outline(s) {
  for (const [t, r] of outlines) {
    r.setStyle({ fillOpacity: t === s ? 0 : 0.12 });
    if (t === s) r.closeTooltip().unbindTooltip(); else if (!r.getTooltip()) r.bindTooltip(t.title, { sticky: true });
  }
}
function overview() {
  shown = null;
  outline(null);
  clearModelMap();
  clearProfile();
  pointLayer.clearLayers();
  riverLayer.clearLayers();
  map.fitBounds(all, { padding: [20, 20] });
  panel.innerHTML = "<h2>Setups</h2>" + setups.map((s, i) =>
    `<div class="setup" data-i="${i}"><h3>${esc(s.title)}</h3><span class="status ${statusClass(s)}">${esc(s.status)}</span></div>`).join("");
  panel.querySelectorAll(".setup").forEach(el => el.addEventListener("click", () => show(setups[+el.dataset.i])));
  history.replaceState(null, "", location.pathname);
}

function show(s) {
  shown = s;
  outline(s);
  clearModelMap();
  clearProfile();
  map.flyToBounds(bounds(s), { padding: [20, 20], duration: 1.2 });
  pointLayer.clearLayers();
  riverLayer.clearLayers();
  if (s.rivers) loadRivers(s);
  for (const p of s.points || []) {
    L.circleMarker([p.lat, p.lon], { radius: 6, color: "#0b1f4d", fillColor: "#ffd95a", fillOpacity: 1, weight: 2, bubblingMouseEvents: false })
      .bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.kind || "")}${p.series ? "<br><i>time series in the panel</i>" : ""}`)
      .on("click", () => { if (p.series) plotSeries(s, p); })
      .addTo(pointLayer);
  }
  const figs = (s.figures || []).map(f => `<img src="setups/${esc(s.name)}/${esc(f)}" alt="${esc(f)}">`).join("");
  const pts = (s.points || []).map((p, i) => p.series
    ? `<li><a href="#" data-p="${i}">${esc(p.name)}</a></li>` : `<li>${esc(p.name)}</li>`).join("");
  panel.innerHTML = `<button class="back">← All setups</button><h2>${esc(s.title)}</h2>
    <span class="status ${statusClass(s)}">${esc(s.status)}</span><p>${esc(s.summary || "")}</p>
    ${s.maps ? '<div id="maps"></div>' : ""}
    ${s.rivers ? `<label class="rivers-toggle"><input type="checkbox" ${showRivers ? "checked" : ""}> River network (mbw-network: branches, nodes, weirs, lateral inflows)${s.profiles ? "; click a branch for the long profile of its river" : ""}</label>` : ""}
    ${s.profiles ? '<div id="profile"></div>' : ""}
    ${pts ? "<h3>Stations and places</h3><ul>" + pts + "</ul>" : ""}<div id="chart"></div>${figs}`;
  if (s.maps) initModelMaps(s, panel.querySelector("#maps"), wantMap);
  wantMap = null;
  if (wantProfile && s.profiles) openProfile(s, wantProfile[0], panel.querySelector("#profile"), wantProfile);
  wantProfile = null;
  const rt = panel.querySelector(".rivers-toggle input");
  if (rt) rt.addEventListener("change", () => {
    showRivers = rt.checked;
    showRivers ? riverLayer.addTo(map) : riverLayer.remove();
    if (!showRivers) clearProfile();
  });
  panel.querySelector(".back").addEventListener("click", overview);
  panel.querySelectorAll("a[data-p]").forEach(a => a.addEventListener("click", e => {
    e.preventDefault(); plotSeries(s, s.points[+a.dataset.p]); }));
  history.replaceState(null, "", "#" + s.name);
}

// The river network: branches as lines, nodes (flow = upstream discharge, head = fixed level
// at the mouth, junction), links (weirs) and lateral inflows as points; a popup for each.
const nodeStyle = {
  flow: { radius: 5, fillColor: "#3a9d5d" }, head: { radius: 5, fillColor: "#0b1f4d" },
  junction: { radius: 3, fillColor: "#ffffff" },
};
const fmt = (v, d = 2) => v === undefined || v === null ? "" : (+v).toFixed(d);
function riverPopup(p) {
  if (p.kind === "branch")
    return `<b>${esc(p.name)}</b> (branch)<br>${esc(p.from)} → ${esc(p.to)}<br>${fmt(p.length_km)} km, ${esc(p.cells)} cells`
      + (p.bed ? `<br>bed ${fmt(p.bed[0])} → ${fmt(p.bed[1])} m DVR90` : "");
  if (p.kind === "node")
    return `<b>${esc(p.name)}</b> (${esc(p.type)} node)`
      + (p.discharge !== undefined ? `<br>discharge ${fmt(p.discharge, 3)} m³/s (constant quick-look value; runs use the gauge series)` : "")
      + (p.level !== undefined ? `<br>level ${fmt(p.level)} m` : "");
  if (p.kind === "link")
    return `<b>${esc(p.name)}</b> (${esc(p.type)})` + (p.crest !== undefined ? `<br>crest ${fmt(p.crest)} m, width ${fmt(p.width, 1)} m` : "");
  return `<b>${esc(p.name)}</b> (lateral inflow into ${esc(p.branch)})<br>${fmt(p.discharge, 3)} m³/s`;
}
const riverCache = new Map();
function loadRivers(s) {
  const draw = gj => {
    if (shown !== s) return;   // another setup was opened meanwhile
    L.geoJSON(gj, {
      filter: f => f.properties.kind === "branch",
      style: { color: "#1f78b4", weight: 3, opacity: 0.9 },
      onEachFeature: (f, l) => {
        l.bindTooltip(f.properties.name + (s.profiles ? " (click: long profile)" : ""), { sticky: true });
        if (s.profiles) l.on("click", () => openProfile(s, f.properties.name, panel.querySelector("#profile")));
        else l.bindPopup(riverPopup(f.properties));
      },
    }).addTo(riverLayer);
    const order = { tributary: 0, node: 1, link: 2 };
    const pts = gj.features.filter(f => f.properties.kind !== "branch").sort((a, b) => order[a.properties.kind] - order[b.properties.kind]);
    for (const f of pts) {
      const p = f.properties, [lon, lat] = f.geometry.coordinates;
      const o = p.kind === "tributary" ? { radius: 2.5, fillColor: "#8ecae6", color: "#1f78b4", weight: 1 }
        : p.kind === "link" ? { radius: 6, fillColor: "#e07b39", color: "#0b1f4d", weight: 2 }
        : { color: "#0b1f4d", weight: 1.5, ...(nodeStyle[p.type] || nodeStyle.junction) };
      L.circleMarker([lat, lon], { fillOpacity: 1, bubblingMouseEvents: false, ...o })
        .bindPopup(riverPopup(p)).addTo(riverLayer);
    }
  };
  if (riverCache.has(s.name)) return draw(riverCache.get(s.name));
  fetch(`setups/${s.name}/rivers.geojson`).then(r => r.json()).then(gj => { riverCache.set(s.name, gj); draw(gj); })
    .catch(e => console.log("rivers", s.name, e));
}

// #name opens a setup, #name/series opens it with that station's time series (series file without .json)
const [startName, startSeries, startFilter] = location.hash.slice(1).split("/");
const start = setups.find(s => s.name === startName);
// #name/map:layer:time opens a setup with that map layer at that time (index of the field)
let wantMap = startSeries && startSeries.startsWith("map:") ? startSeries.slice(4).split(":") : null;
// #name/profile:branch:variable:time opens a setup with the long profile of that branch's river
let wantProfile = startSeries && startSeries.startsWith("profile:") ? startSeries.slice(8).split(":") : null;
// A time series as an SVG line chart in the panel (no library): observed and, once there, model.
const lineColours = ["#0b1f4d", "#e07b39", "#1d6e86", "#9b59b6", "#3a9d5d", "#c0392b"];
// Low-pass filter for hourly series: Godin's filter (running means over 24, 24 and 25 hours),
// which removes the tides and other short-period variations; a running mean needs 80 % of its
// values, else it gives a gap.
let lowPass = startFilter === "lp";   // #setup/series/lp opens with the low-pass filter on
let current = null;   // [setup, point] of the charts shown
function runningMean(v, n) {
  const out = new Array(v.length).fill(null), h = Math.floor(n / 2);
  for (let i = 0; i < v.length; i++) {
    let sum = 0, k = 0;
    for (let j = i - h; j < i - h + n; j++) if (j >= 0 && j < v.length && v[j] !== null) { sum += v[j]; k++; }
    if (k >= 0.8 * n) out[i] = sum / k;
  }
  return out;
}
const godin = v => runningMean(runningMean(runningMean(v, 24), 24), 25);

async function plotSeries(s, p) {
  current = [s, p];
  history.replaceState(null, "", "#" + s.name + "/" + key(p) + (lowPass ? "/lp" : ""));
  const box = document.getElementById("chart");
  if (!box) return;
  box.innerHTML = "<p>Loading…</p>";
  let html = `<div class="filter"><label><input type="checkbox" id="lowpass" ${lowPass ? "checked" : ""}>
    low-pass (Godin filter, removes the tides; hourly series)</label></div>`;
  for (const file of p.series) {
    try { html += charts(await (await fetch(`setups/${s.name}/series/${file}`)).json()); }
    catch (e) { html += "<p>The time series could not be loaded.</p>"; }
  }
  box.innerHTML = html;
  box.querySelector("#lowpass").addEventListener("change", e => { lowPass = e.target.checked; plotSeries(...current); });
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// The chart of a file's series and, when its first series is observed, the differences of the
// others to it (model minus observed) with their mean and RMS.
function charts(d) {
  const hourly = d.step_minutes <= 60;
  const filter = lowPass && hourly;
  const series = d.series.map(x => ({ label: x.label, values: filter ? godin(x.values) : x.values }));
  const tag = filter ? ", low-pass" : "";
  let html = chart(d, series, `${d.title} (${d.unit})${tag}`, series.map((x, j) => j));
  if (series.length > 1 && /^observed/i.test(series[0].label)) {
    const obs = series[0].values;
    const diffs = series.slice(1).map(x => ({
      label: x.label + " − observed",
      values: x.values.map((v, i) => (v === null || obs[i] === null) ? null : v - obs[i]) }));
    const stats = diffs.map(x => {
      const v = x.values.filter(y => y !== null);
      if (!v.length) return "";
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      const rms = Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length);
      return `<span>${esc(x.label)}: mean ${mean.toFixed(3)}, RMS ${rms.toFixed(3)} ${esc(d.unit)} (${v.length} values)</span>`;
    }).join("");
    html += chart(d, diffs, `Difference, model − observed (${d.unit})${tag}`, diffs.map((x, j) => j + 1), true)
      .replace('<p class="src">', `<div class="stats">${stats}</div><p class="src">`);
  }
  return html;
}

function chart(d, series, title, colours, zeroLine = false) {
  const W = 340, H = 210, L = 44, R = 8, T = 26, B = 34;
  const n = series[0].values.length, t0 = Date.parse(d.start + "Z"), dt = d.step_minutes * 60000;
  const all = series.flatMap(x => x.values).filter(v => v !== null);
  if (!all.length) return `<p>${esc(title)}: no values yet.</p>`;
  let lo = Math.min(...all), hi = Math.max(...all);
  if (zeroLine) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const pad = 0.05 * (hi - lo || 1); lo -= pad; hi += pad;
  const X = i => L + (W - L - R) * i / (n - 1), Y = v => T + (H - T - B) * (hi - v) / (hi - lo);
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="chart"><text x="${L}" y="14" class="ct">${esc(title)}</text>`;
  const step = (hi - lo) / 4;
  for (let k = 0; k <= 4; k++) { const v = lo + k * step, y = Y(v);
    svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="grid"/><text x="${L - 4}" y="${y + 3}" class="yl">${v.toFixed(Math.abs(hi - lo) < 5 ? 2 : 1)}</text>`; }
  if (zeroLine) svg += `<line x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}" class="zero"/>`;
  for (let i = 0; i < n; i++) { const t = new Date(t0 + i * dt);
    if (t.getUTCDate() === 1 && t.getUTCHours() === 0) { const x = X(i);
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" class="grid"/><text x="${x}" y="${H - B + 13}" class="xl">${t.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${t.getUTCFullYear()}</text>`; } }
  series.forEach((x, j) => {
    let path = "", pen = false;
    x.values.forEach((v, i) => { if (v === null) { pen = false; return; } path += (pen ? "L" : "M") + X(i).toFixed(1) + "," + Y(v).toFixed(1); pen = true; });
    svg += `<path d="${path}" fill="none" stroke="${lineColours[colours[j] % lineColours.length]}" stroke-width="1.2"/>`;
  });
  svg += "</svg>";
  const legend = series.map((x, j) =>
    `<span><i style="background:${lineColours[colours[j] % lineColours.length]}"></i>${esc(x.label)}</span>`).join("");
  return svg + `<div class="legend">${legend}</div><p class="src">${esc(d.source)}</p>`;
}

overview();
if (start) {
  show(start);
  const p = (start.points || []).find(p => p.series && key(p) === startSeries);
  if (p) plotSeries(start, p);
}
// SPDX-FileCopyrightText: 2026 Bolding & Bruggeman ApS
// SPDX-License-Identifier: EUPL-1.2
