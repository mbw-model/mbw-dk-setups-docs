// The setups on a map: all of them at first; clicking one zooms to it and shows its page.
const setups = JSON.parse(document.getElementById("setups").textContent);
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
      .bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.kind || "")}`).addTo(pointLayer);
  }
  const figs = (s.figures || []).map(f => `<img src="setups/${esc(s.name)}/${esc(f)}" alt="${esc(f)}">`).join("");
  const pts = (s.points || []).map(p => `<li>${esc(p.name)}</li>`).join("");
  panel.innerHTML = `<button class="back">← All setups</button><h2>${esc(s.title)}</h2>
    <span class="status ${statusClass(s)}">${esc(s.status)}</span><p>${esc(s.summary || "")}</p>
    ${pts ? "<h3>Stations and places</h3><ul>" + pts + "</ul>" : ""}${figs}`;
  panel.querySelector(".back").addEventListener("click", overview);
  history.replaceState(null, "", "#" + s.name);
}

const start = setups.find(s => "#" + s.name === location.hash);
overview();
if (start) show(start);
// SPDX-FileCopyrightText: 2026 Bolding & Bruggeman ApS
// SPDX-License-Identifier: EUPL-1.2
