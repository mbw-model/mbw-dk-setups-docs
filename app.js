// The setups on a map: all of them at first; clicking one zooms to it and shows its page.
const setups = JSON.parse(document.getElementById("setups").textContent);
// a point's series: one file or a list of files (one chart each)
for (const s of setups) for (const p of s.points || []) if (p.series && !Array.isArray(p.series)) p.series = [p.series];
const key = p => p.series[0].replace(/\.json$/, "");
const map = L.map("map");
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);
const panel = document.getElementById("panel");
const colours = { "being built": "#1d6e86", "built": "#0b1f4d", "planned": "#4f9fb3" };
const bounds = s => [[s.bbox[1], s.bbox[0]], [s.bbox[3], s.bbox[2]]];
const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const statusClass = s => s.status.split(" ")[0];
let pointLayer = L.layerGroup().addTo(map);
// All of Denmark (Bornholm included), whatever the setups cover
const all = L.latLngBounds([[54.55, 8.05], [57.76, 15.20]]);

for (const s of setups) {
  const r = L.rectangle(bounds(s), { color: colours[s.status] || "#4f9fb3", weight: 2, fillOpacity: 0.12 }).addTo(map);
  r.bindTooltip(s.title, { sticky: true });
  r.on("click", () => show(s));
}

function overview() {
  pointLayer.clearLayers();
  map.fitBounds(all, { padding: [20, 20] });
  panel.innerHTML = "<h2>Setups</h2>" + setups.map((s, i) =>
    `<div class="setup" data-i="${i}"><h3>${esc(s.title)}</h3><span class="status ${statusClass(s)}">${esc(s.status)}</span></div>`).join("");
  panel.querySelectorAll(".setup").forEach(el => el.addEventListener("click", () => show(setups[+el.dataset.i])));
  history.replaceState(null, "", location.pathname);
}

function show(s) {
  map.flyToBounds(bounds(s), { padding: [20, 20], duration: 1.2 });
  pointLayer.clearLayers();
  for (const p of s.points || []) {
    L.circleMarker([p.lat, p.lon], { radius: 6, color: "#0b1f4d", fillColor: "#ffd95a", fillOpacity: 1, weight: 2 })
      .bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.kind || "")}${p.series ? "<br><i>time series in the panel</i>" : ""}`)
      .on("click", () => { if (p.series) plotSeries(s, p); })
      .addTo(pointLayer);
  }
  const figs = (s.figures || []).map(f => `<img src="setups/${esc(s.name)}/${esc(f)}" alt="${esc(f)}">`).join("");
  const pts = (s.points || []).map((p, i) => p.series
    ? `<li><a href="#" data-p="${i}">${esc(p.name)}</a></li>` : `<li>${esc(p.name)}</li>`).join("");
  panel.innerHTML = `<button class="back">← All setups</button><h2>${esc(s.title)}</h2>
    <span class="status ${statusClass(s)}">${esc(s.status)}</span><p>${esc(s.summary || "")}</p>
    ${pts ? "<h3>Stations and places</h3><ul>" + pts + "</ul>" : ""}<div id="chart"></div>${figs}`;
  panel.querySelector(".back").addEventListener("click", overview);
  panel.querySelectorAll("a[data-p]").forEach(a => a.addEventListener("click", e => {
    e.preventDefault(); plotSeries(s, s.points[+a.dataset.p]); }));
  history.replaceState(null, "", "#" + s.name);
}

// #name opens a setup, #name/series opens it with that station's time series (series file without .json)
const [startName, startSeries] = location.hash.slice(1).split("/");
const start = setups.find(s => s.name === startName);
// A time series as an SVG line chart in the panel (no library): observed and, once there, model.
const lineColours = ["#0b1f4d", "#e07b39", "#1d6e86", "#9b59b6", "#3a9d5d", "#c0392b"];
async function plotSeries(s, p) {
  history.replaceState(null, "", "#" + s.name + "/" + key(p));
  const box = document.getElementById("chart");
  if (!box) return;
  box.innerHTML = "<p>Loading…</p>";
  let html = "";
  for (const file of p.series) {
    try { html += chart(await (await fetch(`setups/${s.name}/series/${file}`)).json()); }
    catch (e) { html += "<p>The time series could not be loaded.</p>"; }
  }
  box.innerHTML = html;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function chart(d) {
  const W = 340, H = 210, L = 44, R = 8, T = 26, B = 34;
  const n = d.series[0].values.length, t0 = Date.parse(d.start + "Z"), dt = d.step_minutes * 60000;
  const all = d.series.flatMap(x => x.values).filter(v => v !== null);
  let lo = Math.min(...all), hi = Math.max(...all); const pad = 0.05 * (hi - lo || 1); lo -= pad; hi += pad;
  const X = i => L + (W - L - R) * i / (n - 1), Y = v => T + (H - T - B) * (hi - v) / (hi - lo);
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="chart"><text x="${L}" y="14" class="ct">${esc(d.title)} (${esc(d.unit)})</text>`;
  const step = (hi - lo) / 4;
  for (let k = 0; k <= 4; k++) { const v = lo + k * step, y = Y(v);
    svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="grid"/><text x="${L - 4}" y="${y + 3}" class="yl">${v.toFixed(Math.abs(hi - lo) < 5 ? 2 : 1)}</text>`; }
  for (let i = 0; i < n; i++) { const t = new Date(t0 + i * dt);
    if (t.getUTCDate() === 1 && t.getUTCHours() === 0) { const x = X(i);
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" class="grid"/><text x="${x}" y="${H - B + 13}" class="xl">${t.toLocaleString("en", { month: "short", timeZone: "UTC" })} ${t.getUTCFullYear()}</text>`; } }
  d.series.forEach((x, j) => {
    let path = "", pen = false;
    x.values.forEach((v, i) => { if (v === null) { pen = false; return; } path += (pen ? "L" : "M") + X(i).toFixed(1) + "," + Y(v).toFixed(1); pen = true; });
    svg += `<path d="${path}" fill="none" stroke="${lineColours[j % lineColours.length]}" stroke-width="1.2"/>`;
  });
  svg += "</svg>";
  const legend = d.series.map((x, j) =>
    `<span><i style="background:${lineColours[j % lineColours.length]}"></i>${esc(x.label)}</span>`).join("");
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
