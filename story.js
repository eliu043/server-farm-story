/* Land before the server farm — scrolling narrative + explorer map */
(() => {
  const CLS = ["farm", "wood", "other", "dev85", "open"];
  const css = getComputedStyle(document.documentElement);
  const COL = Object.fromEntries(CLS.concat("dev", "pasture", "dc", "wh", "sub").map(k => [k, css.getPropertyValue("--" + k).trim()]));
  const LABEL = {
    farm: "Farmland before development", wood: "Woodland before development",
    other: "Other cover before development", dev85: "Already developed by 1985",
    open: "Not yet developed or unresolved", dev: "Developed by the selected year",
    pasture: "Pasture or hay before development", crops: "Cultivated crops before development",
    rest: "Other mapped land",
  };
  const REGION_NAME = {
    "31_38": "Loudoun & Prince William, VA", "-1_40": "Omaha area, NE", "4_41": "Altoona, IA",
    "15_30": "Clarksville, TN", "-36_58": "Grant County, WA",
  };
  const US = [[-124.8, 24.5], [-66.9, 49.4]];
  const STYLE = "https://tiles.openfreemap.org/styles/positron";
  const SAT = {
    type: "raster", tileSize: 256, maxzoom: 19,
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
  };
  const desktop = () => window.innerWidth > 760;
  const fmt = n => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

  // fill colour: prior cover, or dark once the cell's development year has passed
  const colorExpr = year => {
    const prior = ["match", ["get", "c"], 0, COL.farm, 1, COL.wood, 2, COL.other, 3, COL.dev85, COL.open];
    if (year == null) return prior;
    return ["case", ["all", [">", ["get", "y"], 0], ["<=", ["get", "y"], year]], COL.dev, prior];
  };
  const opacityExpr = ["match", ["get", "c"], 4, 0.4, 0.8];

  const legendHTML = (keys, dot = true) => keys.map(k =>
    `<div><span class="sw ${k}" style="${dot ? "" : "border-radius:1px"}"></span>${LABEL[k]}</div>`).join("");

  const load = p => fetch(p).then(r => { if (!r.ok) throw new Error(p); return r.json(); });

  Promise.all([
    load("data/story.json"), load("data/dots.json"), load("data/cells.geojson"),
    load("data/campuses.geojson"), load("data/regions.geojson"),
    load("data/loudoun.json"), load("data/loudoun_uses.geojson"), load("img/frames.json"),
  ]).then(([story, dots, cells, campuses, regions, lou, louUses, frames]) => {
    const D = { story, dots, cells, campuses, regions, lou, louUses, frames };
    initTabs(D);
    initStory(D);
  }).catch(err => {
    document.getElementById("stage").insertAdjacentHTML("beforeend",
      `<p style="position:absolute;top:40%;left:0;right:0;text-align:center">Could not load data (${err.message}). Serve this folder over HTTP.</p>`);
  });

  /* ------------------------------------------------------------------ tabs */
  let explorer = null;
  function initTabs(D) {
    const show = tab => {
      if (!["story", "map", "methods"].includes(tab)) tab = "story";
      document.querySelectorAll(".panel").forEach(p => p.hidden = p.id !== tab);
      document.querySelectorAll(".tabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === tab));
      if (tab === "map") { if (!explorer) explorer = initExplorer(D); else explorer.resize(); }
      if (tab !== "story") window.scrollTo(0, 0);
    };
    document.addEventListener("click", e => {
      const t = e.target.closest("[data-tab]");
      if (!t) return;
      e.preventDefault();
      history.replaceState(null, "", "#" + t.dataset.tab);
      show(t.dataset.tab);
    });
    show(location.hash.slice(1));
  }

  /* ----------------------------------------------------------- base layers */
  function addData(map, D, { regionsMaxZoom = 24 } = {}) {
    const firstSymbol = map.getStyle().layers.find(l => l.type === "symbol")?.id;
    map.addSource("sat", SAT);
    map.addLayer({ id: "sat", type: "raster", source: "sat", layout: { visibility: "none" },
      paint: { "raster-opacity": 1, "raster-opacity-transition": { duration: 600 } } }, firstSymbol);
    map.addSource("cells", { type: "geojson", data: D.cells });
    map.addLayer({ id: "cells", type: "fill", source: "cells",
      paint: { "fill-color": colorExpr(null), "fill-opacity": opacityExpr, "fill-antialias": false } }, firstSymbol);
    map.addSource("campuses", { type: "geojson", data: D.campuses });
    map.addLayer({ id: "campus-line", type: "line", source: "campuses", minzoom: 9,
      paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 15, 2], "line-opacity": 0.9 } });
    map.addLayer({ id: "campus-hit", type: "fill", source: "campuses", minzoom: 9, paint: { "fill-opacity": 0 } });
    map.addSource("regions", { type: "geojson", data: D.regions });
    map.addLayer({ id: "regions", type: "circle", source: "regions", maxzoom: regionsMaxZoom,
      filter: [">", ["get", "conv"], 0],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"],
          3, ["*", ["sqrt", ["get", "conv"]], 1.6], 6, ["*", ["sqrt", ["get", "conv"]], 3]],
        "circle-color": COL.farm, "circle-opacity": 0.55,
        "circle-stroke-color": COL.dev, "circle-stroke-width": 1,
      } });
  }

  function campusPopup(map) {
    const pop = new maplibregl.Popup({ closeButton: true, maxWidth: "260px" });
    map.on("click", "campus-hit", e => {
      const p = e.features[0].properties;
      pop.setLngLat(e.lngLat).setHTML(
        `<h3>${p.name}</h3><div>${p.place}${p.kind === "buildings" ? ` · ${p.buildings} building outline${p.buildings > 1 ? "s" : ""}` : " · campus outline"}</div>
         <div style="margin-top:6px">${p.ha} ha mapped · <b>${p.farm}</b> ha farmland, <b>${p.wood}</b> ha woodland before development</div>
         ${p.year && p.year !== "null" ? `<div>Median first developed year: ${p.year}</div>` : ""}`).addTo(map);
    });
    map.on("mouseenter", "campus-hit", () => map.getCanvas().style.cursor = "pointer");
    map.on("mouseleave", "campus-hit", () => map.getCanvas().style.cursor = "");
  }

  /* ----------------------------------------------------------------- story */
  function initStory(D) {
    const { story } = D;
    document.getElementById("haPerDot").textContent = D.dots.ha_per_dot.toFixed(2);

    // ranking list (top five 50 km cells)
    const top = D.regions.features.map(f => f.properties).sort((a, b) => b.conv - a.conv).slice(0, 5);
    document.getElementById("rank").innerHTML = top.map(r =>
      `<li>${REGION_NAME[r.id] || r.counties} <span>${fmt(r.conv)} ha</span></li>`).join("");

    // region text + bar charts
    Object.entries(story.regions).forEach(([id, r]) => {
      const el = document.querySelector(`[data-fill="${id}"]`);
      if (el) el.innerHTML = `${r.campuses} mapped site${r.campuses > 1 ? "s" : ""}, ${fmt(r.sampled_ha)} ha sampled. Before development, <span class="sw farm"></span><b>${fmt(r.classes.farm)} ha</b> was farmland and <span class="sw wood"></span><b>${fmt(r.classes.wood)} ha</b> woodland. The median converted cell was first classified as developed in <b>${r.median_year}</b>.`;
    });
    const drawBars = year => document.querySelectorAll("[data-bars]").forEach(fig => {
      const v = story.regions[fig.dataset.bars].converted_by_year, mx = Math.max(...v), w = 100 / v.length;
      fig.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Hectares first classified as developed each year, 1985–2024">${
        v.map((h, i) => `<rect x="${i * w + 0.15}" width="${w - 0.3}" y="${38 - 36 * h / mx}" height="${Math.max(36 * h / mx, h > 0 ? 0.6 : 0)}" fill="${1985 + i <= year ? COL.dev : COL.farm}"/>`).join("")
      }<line x1="0" x2="100" y1="38" y2="38" stroke="#aaa" stroke-width=".3"/></svg>
      <figcaption>Hectares first developed per year · 1985 – 2024 · peak ${fmt(mx)} ha</figcaption>`;
    });
    drawBars(2024);

    // pasture vs crops split
    const fs = story.farm_split;
    document.getElementById("allPasture").textContent = fmt(fs.all.pasture) + " ha";
    document.getElementById("allCrops").textContent = fmt(fs.all.crops) + " ha";
    document.getElementById("split").innerHTML = Object.entries(fs.regions).map(([id, v]) => {
      const t = v.pasture + v.crops, pp = 100 * v.pasture / t;
      return `<div class="row"><span>${REGION_NAME[id] || id}</span><span class="bar"><span style="width:${pp}%;background:${COL.pasture}"></span><span style="width:${100 - pp}%;background:${COL.farm}"></span></span><b>${Math.round(pp)}%</b></div>`;
    }).join("") + `<figcaption class="small">Pasture/hay share of converted farmland, five largest regions</figcaption>`;

    const map = new maplibregl.Map({
      container: "storymap", style: STYLE, bounds: US, attributionControl: { compact: true },
      fitBoundsOptions: { padding: storyPadding() }, scrollZoom: false, dragRotate: false, pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();

    const dotsLayer = makeDots(map, D.dots.dots);
    const veil = document.getElementById("veil");
    const legend = document.getElementById("storylegend");
    const tl = document.getElementById("timeline");
    const yr = document.getElementById("year"), yrOut = document.getElementById("yearout");
    let ready = false, pending = null, current = null;

    const setYear = y => {
      yr.value = y; yrOut.textContent = y; drawBars(y);
      if (ready) map.setPaintProperty("cells", "fill-color", colorExpr(y));
    };
    yr.addEventListener("input", () => { stopPlay(); setYear(+yr.value); });
    let playTimer = null;
    const stopPlay = () => { clearInterval(playTimer); playTimer = null; document.getElementById("play").textContent = "▶"; };
    const play = () => {
      stopPlay(); let y = +yr.value >= 2024 ? 1985 : +yr.value;
      document.getElementById("play").textContent = "❚❚"; setYear(y);
      playTimer = setInterval(() => { y += 1; setYear(y); if (y >= 2024) stopPlay(); }, 110);
    };
    document.getElementById("play").addEventListener("click", () => playTimer ? stopPlay() : play());

    initCompare(D);
    const frameBox = document.getElementById("frames");
    const louB = bbox2(D.louUses);

    map.on("load", () => {
      addData(map, D);
      map.addSource("lou", { type: "geojson", data: D.louUses });
      map.addLayer({ id: "lou", type: "fill", source: "lou",
        paint: { "fill-color": ["match", ["get", "use"], "data_center", COL.dc, "warehouse", COL.wh, COL.sub], "fill-opacity": 0 } });
      ["cells", "campus-line", "regions"].forEach(id => setOpacity(map, id, 0));
      campusPopup(map);
      ready = true;
      if (pending) { const s = pending; pending = null; go(s); }
    });

    function go(step) {
      if (!ready) { pending = step; return; }
      if (step === current) return;
      current = step;
      stopPlay();
      const isRegion = step.startsWith("r:");
      const isPasture = step === "pasture";
      const isLou = step === "sprawl" || step === "sealed" || step === "yield";
      setOpacity(map, "lou", isLou ? 1 : 0);
      frameBox.hidden = step !== "sealed";
      if (step === "sealed") flipFrames(true);
      tl.hidden = !isRegion;
      map.setLayoutProperty("sat", "visibility", isRegion || isPasture ? "visible" : "none");
      labelsOnImagery(map, isRegion || isPasture);
      setOpacity(map, "cells", isRegion || isPasture ? 1 : 0);
      setOpacity(map, "campus-line", isRegion || isPasture ? 1 : 0);
      setOpacity(map, "regions", step === "where" ? 1 : 0);

      if (["grid", "farm", "wood"].includes(step)) {
        veil.style.opacity = 1;
        map.fitBounds(US, { padding: storyPadding(), duration: 0 });
        dotsLayer.to({ t: 0, show: step === "grid" ? CLS : step === "farm" ? ["farm"] : ["farm", "wood"], alpha: 1 });
        legend.innerHTML = legendHTML(CLS);
      } else if (step === "fly") {
        veil.style.opacity = 0.12;
        map.fitBounds(US, { padding: storyPadding(), duration: 0 });
        dotsLayer.to({ t: 1, show: CLS, alpha: 1 });
        legend.innerHTML = legendHTML(CLS);
      } else if (step === "where") {
        veil.style.opacity = 0.2;
        map.fitBounds(US, { padding: storyPadding(), duration: 1200 });
        dotsLayer.to({ t: 1, show: ["farm", "wood"], alpha: 0.35 });
        legend.innerHTML = `<div><span class="sw" style="background:${COL.farm};opacity:.7;border:1px solid ${COL.dev}"></span>Farmland + woodland converted, per 50 km cell</div>`;
      } else if (isRegion) {
        const r = story.regions[step.slice(2)];
        veil.style.opacity = 0;
        dotsLayer.to({ t: 1, show: [], alpha: 0 });
        map.fitBounds([[r.bounds[0], r.bounds[1]], [r.bounds[2], r.bounds[3]]],
          { padding: storyPadding(80), maxZoom: 14.5, duration: 2200, essential: true });
        legend.innerHTML = legendHTML(["farm", "wood", "other", "dev85", "open", "dev"], false);
        setYear(1985);
        map.once("moveend", () => { if (current === step) play(); });
      } else if (isPasture) {
        const r = story.regions["31_38"];
        veil.style.opacity = 0;
        dotsLayer.to({ t: 1, show: [], alpha: 0 });
        map.fitBounds([[r.bounds[0], r.bounds[1]], [r.bounds[2], r.bounds[3]]],
          { padding: storyPadding(80), maxZoom: 14.5, duration: 2200, essential: true });
        map.setPaintProperty("cells", "fill-color", ["match", ["get", "p"], 1, COL.pasture, 2, COL.farm, "#ffffff"]);
        map.setPaintProperty("cells", "fill-opacity", ["match", ["get", "p"], 0, 0.25, 0.85]);
        legend.innerHTML = `<div><span class="sw pasture" style="border-radius:1px"></span>${LABEL.pasture}</div>
          <div><span class="sw farm" style="border-radius:1px"></span>${LABEL.crops}</div>
          <div><span class="sw" style="background:#fff;border:1px solid #bbb;border-radius:1px"></span>${LABEL.rest}</div>`;
      } else if (isLou) {
        veil.style.opacity = step === "sealed" ? 0.92 : step === "yield" ? 0.55 : 0;
        dotsLayer.to({ t: 1, show: [], alpha: 0 });
        map.fitBounds(louB, { padding: storyPadding(30), duration: 2000, essential: true });
        legend.innerHTML = step === "sealed" ? "" : `<div><span class="sw" style="background:${COL.dc};border-radius:1px"></span>Data-center parcels</div>
          <div><span class="sw" style="background:${COL.wh};border-radius:1px"></span>Light industrial / flex (warehouses)</div>
          <div><span class="sw" style="background:${COL.sub};border-radius:1px"></span>Subdivisions, ≥ 1 home per acre</div>`;
      } else if (step === "end") {
        veil.style.opacity = 0.2;
        map.fitBounds(US, { padding: storyPadding(), duration: 1500 });
        dotsLayer.to({ t: 1, show: CLS, alpha: 0.8 });
        legend.innerHTML = legendHTML(CLS);
      }
    }

    // step activation: card crossing the middle of the viewport
    const steps = [...document.querySelectorAll(".step")];
    // the active step is the last card whose top has passed 60% of the viewport
    let ticking = false;
    const pick = () => {
      ticking = false;
      const line = window.innerHeight * 0.6;
      let act = steps[0];
      for (const s of steps) if (s.getBoundingClientRect().top < line) act = s;
      steps.forEach(s => s.classList.toggle("active", s === act));
      go(act.dataset.step);
    };
    window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(pick); } }, { passive: true });
    pick();

    window.addEventListener("resize", () => { dotsLayer.layout(); });
  }

  function storyPadding(extra = 20) {
    return desktop()
      ? { top: extra, bottom: extra + 40, left: 460, right: extra }
      : { top: extra, bottom: Math.round(window.innerHeight * 0.48), left: 12, right: 12 };
  }
  const labelBase = new WeakMap();
  function labelsOnImagery(map, on) {
    if (!labelBase.has(map)) labelBase.set(map, map.getStyle().layers.filter(l => l.type === "symbol")
      .map(l => ({ id: l.id, c: map.getPaintProperty(l.id, "text-color"), h: map.getPaintProperty(l.id, "text-halo-color") })));
    labelBase.get(map).forEach(l => {
      map.setPaintProperty(l.id, "text-color", on ? "#ffffff" : l.c);
      map.setPaintProperty(l.id, "text-halo-color", on ? "rgba(0,0,0,0.7)" : l.h);
    });
  }
  function setOpacity(map, id, v) {
    const type = map.getLayer(id).type;
    const prop = { fill: "fill-opacity", line: "line-opacity", circle: "circle-opacity", raster: "raster-opacity" }[type];
    const base = id === "cells" ? opacityExpr : id === "regions" ? 0.55 : id === "campus-line" ? 0.9 : id === "lou" ? 0.8 : 1;
    map.setPaintProperty(id, prop, v ? base : 0);
    if (type === "circle") map.setPaintProperty(id, "circle-stroke-opacity", v ? 1 : 0);
  }

  /* ---------------------------------------- dot grid ↔ map canvas layer */
  function makeDots(map, raw) {
    const cv = document.getElementById("dots"), ctx = cv.getContext("2d");
    const N = raw.length, COLS = 40;
    const dots = raw.map(([lon, lat, c], i) => ({ lon, lat, c: CLS[c], i, delay: Math.random() * 0.45 }));
    // on the map, dots sharing a place (~0.3°) are packed in a sunflower spiral so their number stays legible
    const groups = {};
    dots.forEach(d => (groups[Math.round(d.lon / 0.3) + ":" + Math.round(d.lat / 0.3)] ||= []).push(d));
    Object.values(groups).forEach(g => {
      const ax = g.reduce((a, d) => a + d.lon, 0) / g.length, ay = g.reduce((a, d) => a + d.lat, 0) / g.length;
      g.sort((a, b) => CLS.indexOf(a.c) - CLS.indexOf(b.c))
        .forEach((d, k) => { d.ax = ax; d.ay = ay; d.k = k; });
    });
    let W = 0, H = 0, dpr = 1, cell = 10, gx0 = 0, gy0 = 0;
    const st = { from: 0, to: 0, start: 0, dur: 2200, alpha: {}, alphaFrom: {}, alphaTo: {}, aStart: 0 };
    CLS.forEach(k => st.alpha[k] = st.alphaFrom[k] = st.alphaTo[k] = 1);
    let raf = null;

    function layout() {
      dpr = window.devicePixelRatio || 1;
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      const rows = Math.ceil(N / COLS);
      const area = desktop()
        ? { x: 460, y: 40, w: W - 460 - 40, h: H - 120 }
        : { x: 16, y: 16, w: W - 32, h: H * 0.42 };
      cell = Math.min(area.w / COLS, area.h / rows);
      gx0 = area.x + (area.w - cell * COLS) / 2;
      gy0 = area.y + (area.h - cell * rows) / 2;
      draw();
    }
    const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const now = performance.now();
      const p = Math.min(1, (now - st.start) / st.dur);
      const ap = Math.min(1, (now - st.aStart) / 600);
      CLS.forEach(k => st.alpha[k] = st.alphaFrom[k] + (st.alphaTo[k] - st.alphaFrom[k]) * ap);
      let busy = p < 1 || ap < 1;
      const rGrid = cell * 0.36, rMap = desktop() ? 2.6 : 1.6;
      for (const d of dots) {
        const a = st.alpha[d.c];
        if (a <= 0.01) continue;
        const local = st.from === st.to ? st.to
          : st.from + (st.to - st.from) * ease(Math.max(0, Math.min(1, (p - d.delay) / 0.55)));
        const gx = gx0 + (d.i % COLS + 0.5) * cell, gy = gy0 + (Math.floor(d.i / COLS) + 0.5) * cell;
        let mx = gx, my = gy;
        if (local > 0) {
          const pt = map.project([d.ax, d.ay]), rr = rMap * 2.15 * Math.sqrt(d.k), th = d.k * 2.39996;
          mx = pt.x + rr * Math.cos(th); my = pt.y + rr * Math.sin(th);
        }
        const x = gx + (mx - gx) * local, y = gy + (my - gy) * local;
        const r = rGrid + (rMap - rGrid) * local;
        ctx.globalAlpha = a;
        ctx.fillStyle = COL[d.c];
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
        if (d.c === "farm" || d.c === "open") { ctx.lineWidth = local > 0.5 ? 0.8 : 0.6; ctx.strokeStyle = local > 0.5 ? "rgba(0,0,0,.45)" : "rgba(0,0,0,.18)"; ctx.stroke(); }
      }
      ctx.globalAlpha = 1;
      if (p >= 1) st.from = st.to;
      raf = busy ? requestAnimationFrame(draw) : null;
    }
    const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };

    function to({ t, show, alpha }) {
      const now = performance.now();
      if (t !== st.to) { st.from = st.to; st.to = t; st.start = now; }
      CLS.forEach(k => { st.alphaFrom[k] = st.alpha[k]; st.alphaTo[k] = show.includes(k) ? alpha : 0.06 * (alpha > 0 && show.length ? 1 : 0); });
      st.aStart = now;
      kick();
    }
    map.on("move", () => { if (st.to > 0 || st.from > 0) kick(); });
    layout();
    return { to, layout };
  }

  /* ---------------------------------------------- Loudoun three-way comparison */
  const USE_LABEL = { data_center: "Data centers", warehouse: "Warehouses", suburb: "Subdivisions" };
  const USE_COL = () => ({ data_center: COL.dc, warehouse: COL.wh, suburb: COL.sub });
  function initCompare(D) {
    const U = D.lou.uses, order = ["data_center", "warehouse", "suburb"];
    const parts = [["pasture", COL.pasture, "Pasture/hay"], ["crops", COL.farm, "Crops"], ["woodland", COL.wood, "Woodland"], ["other", COL.other, "Other"]];
    document.getElementById("cmpPrior").innerHTML = order.map(u => {
      const h = U[u].class_ha, t = parts.reduce((a, [k]) => a + h[k], 0);
      return `<div class="row"><span>${USE_LABEL[u]}</span><span class="bar">${parts.map(([k, c]) =>
        `<span title="${k} ${fmt(h[k])} ha" style="width:${100 * h[k] / t}%;background:${c}"></span>`).join("")}</span><b>${Math.round(U[u].farmland_share_of_converted)}%</b></div>`;
    }).join("") + `<div class="key">${parts.map(([, c, l]) => `<span><span class="sw" style="background:${c};border-radius:1px"></span>${l}</span>`).join("")}<span>· right: farmland share</span></div>`;
    initYield(D);
    document.getElementById("cmpImp").innerHTML = order.map(u => {
      const v = U[u].impervious_2024_mean_converted;
      return `<div class="row"><span>${USE_LABEL[u]}</span><span class="bar"><span style="width:${v}%;background:${USE_COL()[u]}"></span></span><b>${Math.round(v)}%</b></div>`;
    }).join("") + `<div class="key"><span>Mean impervious cover of converted land, 2024 (0–100%)</span></div>`;
    const grid = document.getElementById("framesGrid");
    const byUse = Object.fromEntries(D.frames.map(f => [f.use, f]));
    grid.innerHTML = order.filter(u => byUse[u]).map(u => {
      const f = byUse[u], ys = Object.keys(f.images).sort();
      const bar = 500 / f.size_m * 100;
      return `<figure><div class="pic">${ys.map((y, i) => `<img src="img/${f.images[y]}" alt="${USE_LABEL[u]} site, ${y}" data-y="${i}" style="opacity:${i ? 1 : 0}">`).join("")}
        <span class="yr" data-y0="${ys[0]}" data-y1="${ys[1]}">${ys[1]}</span><span class="scale" style="width:${bar}%"><i></i>500 m</span></div>
        <figcaption><span class="sw" style="background:${USE_COL()[u]};border-radius:1px"></span>${USE_LABEL[u].replace(/s$/, "")}${f.note ? `<span class="note">${f.note}</span>` : ""}</figcaption></figure>`;
    }).join("");
    document.getElementById("flip").addEventListener("click", () => flipFrames());
  }
  function initYield(D) {
    const Y = D.lou.yields, el = document.getElementById("cmpYield");
    if (!Y || !el) return;
    const order = ["data_center", "warehouse", "suburb"], k$ = v => "$" + Math.round(v / 1000) + "k";
    const max = Y.data_center.total_property_tax_per_ha;
    const taxRows = order.map(u => {
      const re = Y[u].real_property_tax_per_ha, tot = Y[u].total_property_tax_per_ha || re;
      return `<div class="row"><span>${USE_LABEL[u]}</span><span class="bar">
        <span style="width:${100 * re / max}%;background:${USE_COL()[u]}" title="Real property"></span>${tot > re ? `<span style="width:${100 * (tot - re) / max}%;background:${USE_COL()[u]};opacity:.4" title="Computer equipment"></span>` : ""}
        </span><b>${k$(tot)}</b></div>`;
    }).join("");
    const covRows = order.map(u => `<div class="row"><span>${USE_LABEL[u]}</span><span class="bar"><span style="width:${Y[u].bldg_coverage_pct}%;background:${USE_COL()[u]}"></span></span><b>${Math.round(Y[u].bldg_coverage_pct)}%</b></div>`).join("");
    el.innerHTML = `<div class="key"><span>Property tax per hectare per year</span></div>${taxRows}
      <div class="key"><span><span class="sw" style="background:var(--dc);border-radius:1px"></span>real property</span><span><span class="sw" style="background:var(--dc);opacity:.4;border-radius:1px"></span>data-center computer equipment</span></div>
      <div class="key" style="margin-top:8px"><span>Share of land under a roof (county building outlines)</span></div>${covRows}`;
  }
  let showLater = true, flipTimer = null;
  function flipFrames(auto) {
    clearTimeout(flipTimer);
    if (auto) { showLater = true; setFrames(); flipTimer = setTimeout(() => { showLater = false; setFrames();
      flipTimer = setTimeout(() => { showLater = true; setFrames(); }, 2200); }, 900); return; }
    showLater = !showLater; setFrames();
  }
  function setFrames() {
    document.querySelectorAll("#framesGrid img").forEach(img => img.style.opacity = (img.dataset.y === "1") === showLater ? 1 : 0);
    document.querySelectorAll("#framesGrid .yr").forEach(el => el.textContent = showLater ? el.dataset.y1 : el.dataset.y0);
    const b = document.querySelector("#framesGrid .yr");
    document.getElementById("flip").textContent = "Show " + (showLater ? b?.dataset.y0 : b?.dataset.y1);
  }
  function bbox2(fc) {
    let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
    const walk = c => typeof c[0] === "number" ? (x0 = Math.min(x0, c[0]), y0 = Math.min(y0, c[1]), x1 = Math.max(x1, c[0]), y1 = Math.max(y1, c[1])) : c.forEach(walk);
    fc.features.forEach(f => walk(f.geometry.coordinates));
    return [[x0, y0], [x1, y1]];
  }

  /* -------------------------------------------------------------- explorer */
  function initExplorer(D) {
    const map = new maplibregl.Map({ container: "explore", style: STYLE, bounds: US,
      fitBoundsOptions: { padding: 30 }, dragRotate: false, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.touchZoomRotate.disableRotation();
    document.getElementById("maplegend").innerHTML =
      legendHTML(["farm", "wood", "other", "dev85", "open"], false) +
      `<div><span class="sw" style="background:${COL.farm};opacity:.7;border:1px solid ${COL.dev}"></span>Converted per 50 km cell (zoomed out)</div>`;

    map.on("load", () => {
      addData(map, D, { regionsMaxZoom: 8 });
      campusPopup(map);
      map.on("click", "regions", e => map.flyTo({ center: e.features[0].geometry.coordinates, zoom: 10 }));
    });

    const sat = document.getElementById("sat");
    sat.addEventListener("change", () => { map.setLayoutProperty("sat", "visibility", sat.checked ? "visible" : "none"); labelsOnImagery(map, sat.checked); });
    const on = document.getElementById("timelineOn"), box = document.getElementById("mtimeline");
    const yr = document.getElementById("myear"), out = document.getElementById("myearout"), pb = document.getElementById("mplay");
    const legend = document.getElementById("maplegend");
    const setY = y => { yr.value = y; out.textContent = y; map.setPaintProperty("cells", "fill-color", colorExpr(y)); };
    let timer = null;
    const stop = () => { clearInterval(timer); timer = null; pb.textContent = "▶"; };
    on.addEventListener("change", () => {
      box.hidden = !on.checked; stop();
      if (on.checked) { setY(+yr.value); legend.insertAdjacentHTML("afterbegin", `<div id="devkey"><span class="sw dev" ></span>${LABEL.dev}</div>`); }
      else { map.setPaintProperty("cells", "fill-color", colorExpr(null)); document.getElementById("devkey")?.remove(); }
    });
    yr.addEventListener("input", () => { stop(); setY(+yr.value); });
    pb.addEventListener("click", () => {
      if (timer) return stop();
      let y = +yr.value >= 2024 ? 1985 : +yr.value; pb.textContent = "❚❚"; setY(y);
      timer = setInterval(() => { y++; setY(y); if (y >= 2024) stop(); }, 110);
    });

    // site list
    const items = D.campuses.features.map(f => ({ f, p: f.properties })).sort((a, b) => b.p.conv - a.p.conv);
    const list = document.getElementById("list"), q = document.getElementById("q"), count = document.getElementById("count");
    const render = () => {
      const s = q.value.trim().toLowerCase();
      const hits = items.filter(({ p }) => !s || (p.name + " " + p.place).toLowerCase().includes(s));
      count.textContent = `${hits.length} of ${items.length} sites, sorted by converted area`;
      list.innerHTML = hits.map(({ p }, i) => {
        const pf = 100 * p.farm / p.ha, pw = 100 * p.wood / p.ha;
        return `<li tabindex="0" data-id="${p.id}">${p.name}<span class="sub">${p.place} · ${p.ha} ha · ${fmt(pf)}% farmland</span>
          <span class="bar5"><span style="width:${pf}%;background:${COL.farm}"></span><span style="width:${pw}%;background:${COL.wood}"></span></span></li>`;
      }).join("");
    };
    q.addEventListener("input", render); render();
    const fly = id => {
      const it = items.find(x => x.p.id === id); if (!it) return;
      const b = bbox(it.f.geometry);
      map.fitBounds(b, { padding: 80, maxZoom: 16, duration: 1600 });
      if (!sat.checked) { sat.checked = true; map.setLayoutProperty("sat", "visibility", "visible"); labelsOnImagery(map, true); }
    };
    list.addEventListener("click", e => { const li = e.target.closest("li"); if (li) fly(li.dataset.id); });
    list.addEventListener("keydown", e => { if (e.key === "Enter") { const li = e.target.closest("li"); if (li) fly(li.dataset.id); } });
    return map;
  }
  function bbox(g) {
    const pts = (g.type === "Polygon" ? [g.coordinates] : g.coordinates).flat(2);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
  }
})();
