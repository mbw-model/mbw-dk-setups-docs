// Model fields as map layers (written by mbw_setup_tools.webmap): one layer at a time, drawn
// cell by cell on a canvas over the map, a time slider, and a click on the map gives the value
// there and the cell's time series in the panel. Static files only (GitHub Pages).

// Colour maps (after cmocean: thermal, haline, balance, speed, amp), as colour stops
const colourMaps = {
  thermal: ["#042333", "#2c3395", "#744992", "#b15f82", "#eb7258", "#fbad5c", "#e8fa5b"],
  haline: ["#2a186c", "#14439c", "#206e8b", "#3c9387", "#5ab978", "#aad85c", "#fdef9a"],
  balance: ["#181c43", "#1d5fa6", "#83a6c4", "#f1ecec", "#cf8673", "#a42d24", "#3c0911"],
  speed: ["#fffdcd", "#cfd98d", "#8fb756", "#4f9136", "#1c6a2f", "#174429", "#0e2120"],
  delta: ["#fff7e6", "#f6d38a", "#e5a14d", "#c76a2b", "#9c3a1a", "#5e1a0c"],
};
const hex = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
// 255 colours (the uint8 scale 0..254) of a colour map
function lookup(name) {
  const stops = colourMaps[name].map(hex), n = stops.length - 1, out = [];
  for (let q = 0; q < 255; q++) {
    const f = q / 254 * n, k = Math.min(Math.floor(f), n - 1), w = f - k;
    out.push(`rgb(${stops[k].map((c, m) => Math.round(c + w * (stops[k + 1][m] - c))).join(",")})`);
  }
  return out;
}

const FieldLayer = L.Layer.extend({
  initialize(grid, ncell) { this.grid = grid; this.ncell = ncell; this.values = null; this.colours = null; this.opacity = 0.85; },
  onAdd(map) {
    this.map = map;
    this.canvas = L.DomUtil.create("canvas", "field-layer leaflet-zoom-animated");
    // below the setups' outlines and the stations (overlayPane, z-index 400), and not catching clicks
    const pane = map.getPane("fields") || map.createPane("fields");
    pane.style.zIndex = 350; pane.style.pointerEvents = "none";
    pane.appendChild(this.canvas);
    map.on("moveend zoomend resize viewreset", this.redraw, this);
    // during a zoom (mouse wheel, buttons, double click) the drawn field is scaled with the map
    // and redrawn sharp at the end
    if (map._zoomAnimated) map.on("zoomanim", this.animate, this); else map.on("zoomstart", this.hide, this);
    this.redraw();
  },
  onRemove(map) {
    map.off("moveend zoomend resize viewreset", this.redraw, this);
    map.off("zoomanim", this.animate, this);
    map.off("zoomstart", this.hide, this);
    this.canvas.remove();
  },
  hide() { this.canvas.style.display = "none"; },
  animate(e) {
    if (!this.topLeft) return;
    const scale = this.map.getZoomScale(e.zoom), offset = this.map._latLngToNewLayerPoint(this.topLeft, e.zoom, e.center);
    L.DomUtil.setTransform(this.canvas, offset, scale);
  },
  set(values, colours) { this.values = values; this.colours = colours; this.redraw(); },
  redraw() {
    if (!this.map) return;
    const map = this.map, size = map.getSize(), c = this.canvas, g = this.grid;
    c.style.display = "";
    c.width = size.x; c.height = size.y;
    L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
    this.topLeft = map.containerPointToLatLng([0, 0]);
    const ctx = c.getContext("2d");
    ctx.globalAlpha = this.opacity;
    ctx.lineWidth = 0.7;
    if (!this.values) return;
    for (let i = 0; i < this.ncell; i++) {
      const q = this.values[i];
      if (q === 255) continue;
      ctx.fillStyle = ctx.strokeStyle = this.colours[q];
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const p = map.latLngToContainerPoint([g[8 * i + 2 * k + 1], g[8 * i + 2 * k]]);
        k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  },
  // the cell that contains (lat, lon), or -1
  cellAt(lat, lon) {
    const g = this.grid;
    for (let i = 0; i < this.ncell; i++) {
      let inside = false;
      for (let k = 0, m = 3; k < 4; m = k++) {
        const xk = g[8 * i + 2 * k], yk = g[8 * i + 2 * k + 1], xm = g[8 * i + 2 * m], ym = g[8 * i + 2 * m + 1];
        if ((yk > lat) !== (ym > lat) && lon < (xm - xk) * (lat - yk) / (ym - yk) + xk) inside = !inside;
      }
      if (inside) return i;
    }
    return -1;
  },
});

// The panel's "Map layers" section for setup s and its handlers; returns a function that
// takes the layer off the map (when the panel shows something else).
const modelMaps = { layer: null, off: null };
function clearModelMap() { if (modelMaps.off) modelMaps.off(); modelMaps.off = null; }

async function initModelMaps(s, box, want = null) {   // want: [layer name, time index] from the link
  clearModelMap();
  const base = `setups/${s.name}/maps/`;
  let meta, grid;
  try {
    meta = await (await fetch(base + "index.json")).json();
    grid = new Float32Array(await (await fetch(base + meta.grid)).arrayBuffer());
  } catch (e) { box.innerHTML = "<p>The map layers could not be loaded.</p>"; return; }
  const layer = new FieldLayer(grid, meta.ncell);
  const files = {};
  let current = null, t = 0, timer = null;
  const t0 = Date.parse(meta.start + "Z"), dt = meta.step_minutes * 60000;
  const when = k => new Date(t0 + k * dt).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  box.innerHTML = `<h3>Map layers</h3>
    <p class="maprun">${esc(meta.run)}; ${esc(meta.note)}. Click the map for the value and its time series.</p>
    <select id="mlayer"><option value="">none</option>${meta.layers.map((l, i) =>
      `<option value="${i}">${esc(l.title)}</option>`).join("")}</select>
    <div class="mtime"><button id="mplay" title="play">▶</button>
      <input type="range" id="mt" min="0" max="${meta.nt - 1}" value="0"><span id="mwhen">${when(0)}</span></div>
    <div id="mbar"></div>
    <label class="mopacity">opacity <input type="range" id="mop" min="0.2" max="1" step="0.05" value="0.85"></label>`;
  const sel = box.querySelector("#mlayer"), slider = box.querySelector("#mt"), label = box.querySelector("#mwhen"),
    bar = box.querySelector("#mbar"), play = box.querySelector("#mplay");
  const value = (l, q) => q === 255 ? null : l.vmin + q / 254 * (l.vmax - l.vmin);
  async function data(l) {
    if (!files[l.name]) files[l.name] = new Uint8Array(await (await fetch(base + l.file)).arrayBuffer());
    return files[l.name];
  }
  const link = () => history.replaceState(null, "", "#" + s.name + (current ? `/map:${current.name}:${t}` : ""));
  async function draw() {
    label.textContent = when(t);
    link();
    if (!current) { layer.set(null, null); return; }
    const d = await data(current);
    layer.set(d.subarray(t * meta.ncell, (t + 1) * meta.ncell), current.colours);
  }
  sel.addEventListener("change", async () => {
    const i = sel.value;
    if (i === "") { current = null; map.removeLayer(layer); bar.innerHTML = ""; return; }
    current = meta.layers[+i];
    current.colours = current.colours || lookup(current.cmap);
    if (!map.hasLayer(layer)) layer.addTo(map);
    const stops = colourMaps[current.cmap].join(",");
    const digits = Math.abs(current.vmax - current.vmin) < 2 ? 2 : 1;
    bar.innerHTML = `<div class="mgrad" style="background:linear-gradient(to right,${stops})"></div>
      <div class="mlim"><span>${current.vmin.toFixed(digits)}</span><span>${esc(current.unit)}</span><span>${current.vmax.toFixed(digits)}</span></div>`;
    await draw();
  });
  slider.addEventListener("input", () => { t = +slider.value; draw(); });
  box.querySelector("#mop").addEventListener("input", e => { layer.opacity = +e.target.value; layer.redraw(); });
  play.addEventListener("click", () => {
    if (timer) { clearInterval(timer); timer = null; play.textContent = "▶"; return; }
    play.textContent = "❚❚";
    timer = setInterval(() => { t = (t + 1) % meta.nt; slider.value = t; draw(); }, 350);
  });
  async function clicked(e) {
    if (!current) return;
    const i = layer.cellAt(e.latlng.lat, e.latlng.lng);
    if (i < 0) return;
    const d = await data(current), series = [];
    for (let k = 0; k < meta.nt; k++) series.push(value(current, d[k * meta.ncell + i]));
    const v = series[t];
    L.popup().setLatLng(e.latlng).setContent(`<b>${esc(current.title)}</b><br>${v === null ? "no value" :
      v.toFixed(2) + " " + esc(current.unit)}<br>${when(t)}`).openOn(map);
    const chartBox = document.getElementById("chart");
    if (chartBox) {
      chartBox.innerHTML = charts({ title: `${current.title} at ${e.latlng.lat.toFixed(3)}° N, ${e.latlng.lng.toFixed(3)}° E`,
        unit: current.unit, start: meta.start, step_minutes: meta.step_minutes,
        source: `${meta.run}, ${meta.note}; the model cell's value (scale step ${((current.vmax - current.vmin) / 254).toPrecision(2)} ${current.unit})`,
        series: [{ label: meta.run, values: series }] });
      chartBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
  map.on("click", clicked);
  if (want) {
    const i = meta.layers.findIndex(l => l.name === want[0]);
    if (i >= 0) {
      t = Math.max(0, Math.min(meta.nt - 1, +want[1] || 0)); slider.value = t;
      sel.value = String(i); sel.dispatchEvent(new Event("change"));
    }
  }
  modelMaps.off = () => {
    if (timer) clearInterval(timer);
    map.off("click", clicked);
    if (map.hasLayer(layer)) map.removeLayer(layer);
  };
}

// SPDX-FileCopyrightText: 2026 Bolding & Bruggeman ApS
// SPDX-License-Identifier: EUPL-1.2
