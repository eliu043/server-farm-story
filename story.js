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
    load("data/loudoun.json"), load("data/loudoun_uses.geojson"), load("img/frames.json"), load("img/altoona.json"),
    load("data/altoona_infra.geojson"), load("data/grid_risk.geojson"), load("data/water_stress.geojson"),
    load("data/site_risk.json"), load("data/exposure.json"), load("data/ndvi.json"),
  ]).then(([story, dots, cells, campuses, regions, lou, louUses, frames, altoona, infra, gridRisk, waterStress, siteRisk, exposure, ndvi]) => {
    const D = { story, dots, cells, campuses, regions, lou, louUses, frames, altoona, infra, gridRisk, waterStress, siteRisk, exposure, ndvi };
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
  const FIELD_HA = 0.5351; // American football field incl. end zones, 360 × 160 ft
  const TINY = { dc: 2280, all: 4.45e6, ldr: 2.83e6 }; // ha; AFT Farms Under Threat (2020), 11 M and ~7 M acres
  const GROUP_NAME = ["Loudoun & Prince William, VA", "Omaha area, NE", "Altoona, IA", "Clarksville, TN", "Quincy, WA", "Everywhere else"];
  function initStory(D) {
    const { story } = D;
    document.getElementById("haPerDot").textContent = D.dots.ha_per_dot.toFixed(2);
    unitFigure(D.dots.ha_per_dot);

    // ranking list (top five 50 km cells)
    const top = D.regions.features.map(f => f.properties).sort((a, b) => b.conv - a.conv).slice(0, 5);
    document.getElementById("rank").innerHTML = top.map(r =>
      `<li>${REGION_NAME[r.id] || r.counties} <span>${fmt(r.conv)} ha</span></li>`).join("");

    const map = new maplibregl.Map({
      container: "storymap", style: STYLE, bounds: US, attributionControl: { compact: true },
      fitBoundsOptions: { padding: storyPadding() }, scrollZoom: false, dragRotate: false, pitchWithRotate: false,
    });
    map.touchZoomRotate.disableRotation();

    // regroup labels from the full cell record (not the dot sample)
    const fs = story.farm_split, gids = D.dots.groups;
    const rf = Object.fromEntries(D.regions.features.map(f => [f.properties.id, f.properties.farm]));
    const share = v => 100 * v.pasture / (v.pasture + v.crops);
    const restP = fs.all.pasture - gids.reduce((a, g) => a + fs.regions[g].pasture, 0);
    const restC = fs.all.crops - gids.reduce((a, g) => a + fs.regions[g].crops, 0);
    const farmAll = story.classes.find(c => c.key === "farm").ha;
    const groupStats = gids.map(g => ({ ha: rf[g], pasture: share(fs.regions[g]) }))
      .concat({ ha: farmAll - gids.reduce((a, g) => a + rf[g], 0), pasture: share({ pasture: restP, crops: restC }) });
    const dotsLayer = makeDots(map, D.dots, groupStats);
    const veil = document.getElementById("veil");
    const legend = document.getElementById("storylegend");
    const tl = document.getElementById("timeline");
    const yr = document.getElementById("year"), yrOut = document.getElementById("yearout");
    let ready = false, pending = null, current = null, cellMode = "prior";

    // hectares first developed per year (Loudoun card), highlighted up to the timeline year
    const drawBars = year => document.querySelectorAll("[data-bars]").forEach(fig => {
      const v = story.regions[fig.dataset.bars].converted_by_year, mx = Math.max(...v), w = 100 / v.length;
      fig.innerHTML = `<svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Hectares first classified as developed each year, 1985–2024">${
        v.map((h, i) => `<rect x="${i * w + 0.15}" width="${w - 0.3}" y="${38 - 36 * h / mx}" height="${Math.max(36 * h / mx, h > 0 ? 0.6 : 0)}" fill="${1985 + i <= year ? COL.dc : COL.open}"/>`).join("")
      }<line x1="0" x2="100" y1="38" y2="38" stroke="#aaa" stroke-width=".3"/></svg>
      <figcaption><span>1985</span><span>Hectares first developed each year · peak ${fmt(mx)} ha</span><span>2024</span></figcaption>`;
    });
    drawBars(2024);
    const cellColor = y => cellMode === "p" ? colorExprP(y) : colorExpr(y);
    const ndviChart = initNdviChart(D.ndvi);
    const setYear = y => {
      yr.value = y; yrOut.textContent = y;
      drawBars(y);
      ndviChart(y);
      if (!ready) return;
      // the greenness-loss layer builds up as the timeline runs (it compares 1995-99 with 2022-24)
      map.setPaintProperty("ndvi", "raster-opacity", 0.9 * Math.min(1, Math.max(0, (y - 1998) / 22)));
      map.setPaintProperty("cells", "fill-color", cellColor(y));
      map.setPaintProperty("cells3d", "fill-extrusion-height", ["case", ["all", [">", ["get", "y"], 0], ["<=", ["get", "y"], y]], 45, 0]);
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
    const single = initSingle(D.altoona);
    document.querySelectorAll("[data-ex]").forEach(el => {
      const v = el.dataset.ex.split(".").reduce((o, k) => o && o[k], D.exposure);
      if (typeof v === "number") el.textContent = fmt(v);
    });
    let scaleView = { show() {} };
    const louB = bbox2(D.louUses);
    const altoona = D.campuses.features.find(f => f.properties.id === D.altoona.id);
    const altB = bbox(altoona.geometry);
    const fields = tileFields(altoona.geometry);
    let fieldTimer = null;
    const showFields = on => {
      clearInterval(fieldTimer);
      const el = document.getElementById("fieldCount");
      if (!on) { map.setFilter("fields", ["<", ["get", "i"], 0]); el.textContent = "0"; return; }
      let n = 0; const N = fields.features.length, stepN = Math.max(1, Math.round(N / 70));
      fieldTimer = setInterval(() => {
        n = Math.min(N, n + stepN);
        map.setFilter("fields", ["<", ["get", "i"], n]); el.textContent = fmt(n);
        if (n >= N) clearInterval(fieldTimer);
      }, 35);
    };

    map.on("load", () => {
      addData(map, D);
      map.addSource("lou", { type: "geojson", data: D.louUses });
      map.addLayer({ id: "lou", type: "fill", source: "lou",
        paint: { "fill-color": ["match", ["get", "use"], "data_center", COL.dc, "warehouse", COL.wh, COL.sub], "fill-opacity": 0 } });
      map.addSource("fields", { type: "geojson", data: fields });
      map.addLayer({ id: "fields", type: "fill", source: "fields", filter: ["<", ["get", "i"], 0],
        paint: { "fill-color": "#ffffff", "fill-opacity": 0.28 } });
      map.addLayer({ id: "fields-line", type: "line", source: "fields", filter: ["<", ["get", "i"], 0],
        paint: { "line-color": "#ffffff", "line-width": 1, "line-opacity": 0.95 } });
      const [nx0, ny0, nx1, ny1] = D.ndvi.bounds;
      map.addSource("ndvi", { type: "image", url: "img/loudoun_ndvi_change.png", coordinates: [[nx0, ny1], [nx1, ny1], [nx1, ny0], [nx0, ny0]] });
      map.addLayer({ id: "ndvi", type: "raster", source: "ndvi", layout: { visibility: "none" },
        paint: { "raster-opacity": 0, "raster-opacity-transition": { duration: 250 }, "raster-resampling": "nearest" } });
      map.addLayer({ id: "cells3d", type: "fill-extrusion", source: "cells", filter: ["==", ["get", "r"], "31_38"],
        layout: { visibility: "none" },
        paint: { "fill-extrusion-color": COL.dc, "fill-extrusion-opacity": 0.85, "fill-extrusion-height": 0,
          "fill-extrusion-height-transition": { duration: 350 } } });
      addContext(map, D, "cells");
      map.addSource("sitepts", { type: "geojson", data: sitePoints(D) });
      map.addLayer({ id: "sitepts", type: "circle", source: "sitepts", layout: { visibility: "none" },
        paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.6, 6, 4], "circle-color": COL.dev,
          "circle-stroke-color": "#fff", "circle-stroke-width": 0.8 } });
      addInfra(map, D);
      scaleView = initScaleSquares(map, D.altoona.center, () => current === "tiny", on => {
        map.setLayoutProperty("sat", "visibility", on ? "visible" : "none"); labelsOnImagery(map, on); });
      ["cells", "campus-line", "regions"].forEach(id => setOpacity(map, id, 0));
      campusPopup(map);
      ready = true;
      if (pending) { const s = pending; pending = null; go(s); }
    });

    // camera: frame bounds, optionally tilted and turned; flat steps always reset pitch and bearing
    const fit = (b, pad = 60, dur = 2000, { pitch = 0, bearing = 0, dz = 0 } = {}) => {
      const c = map.cameraForBounds(b, { padding: storyPadding(pad), maxZoom: 15.5, bearing });
      if (!c) return; // map hidden (another tab is open)
      const opt = { center: c.center, zoom: Math.min(15.5, c.zoom + dz), bearing, pitch, essential: true };
      if (dur === 0) map.jumpTo(opt); else map.flyTo({ ...opt, duration: dur, curve: 1.3 });
    };
    const flat = (dur) => fit(US, 20, dur);

    function go(step) {
      if (!ready) { pending = step; return; }
      if (step === current) return;
      const prev = current; current = step;
      stopPlay();
      const onSat = ["altoona", "scale", "draw", "lou"].includes(step) || (step === "tiny" && (prev === "scale" || prev === "draw"));
      const isLou = step === "sealed";
      setOpacity(map, "lou", isLou ? 1 : 0);
      frameBox.hidden = step !== "sealed";
      if (step === "sealed") flipFrames(true);
      // zooming in from the national map: fly first, then lay the photo pair over the arrival point
      single.show(step === "altoona", prev === "where" ? 3400 : 300);
      tl.hidden = step !== "lou";
      legend.classList.toggle("lift", step === "lou");
      if (step !== "tiny") scaleView.show(false);
      map.setLayoutProperty("cells3d", "visibility", step === "lou" ? "visible" : "none");
      map.setLayoutProperty("ndvi", "visibility", step === "lou" ? "visible" : "none");
      map.setLayoutProperty("sat", "visibility", onSat ? "visible" : "none");
      map.setPaintProperty("sat", "raster-brightness-max", step === "draw" ? 0.45 : 1);
      labelsOnImagery(map, onSat);
      INFRA.forEach(id => map.setLayoutProperty(id, "visibility", step === "draw" ? "visible" : "none"));
      ["gridrisk", "gridrisk-line"].forEach(id => map.setLayoutProperty(id, "visibility", step === "gridrisk" ? "visible" : "none"));
      map.setLayoutProperty("waterrisk", "visibility", step === "waterrisk" ? "visible" : "none");
      map.setLayoutProperty("sitepts", "visibility", step === "gridrisk" || step === "waterrisk" ? "visible" : "none");
      setOpacity(map, "cells", step === "lou" ? 1 : 0);
      setOpacity(map, "campus-line", step === "scale" || step === "lou" ? 1 : 0);
      setOpacity(map, "regions", step === "where" ? 1 : 0);
      showFields(step === "scale");
      map.setLayoutProperty("fields", "visibility", step === "scale" ? "visible" : "none");
      map.setLayoutProperty("fields-line", "visibility", step === "scale" ? "visible" : "none");

      if (step === "altoona" || step === "scale") {
        veil.style.opacity = 0;
        dotsLayer.to({ mode: "map", show: [], alpha: 0 });
        if (step === "altoona") fit(altB, 40, prev === "where" ? 3200 : 0, { dz: -0.6 });
        else fit(altB, 40, 2200, { pitch: 50, bearing: -18, dz: 0.35 });
        legend.innerHTML = step === "scale" ? `<div><span class="sw" style="background:rgba(255,255,255,.5);border:1px solid #999;border-radius:1px"></span>One football field, 0.54 ha</div>` : "";
      } else if (step === "grid" || step === "farm") {
        veil.style.opacity = 1;
        flat(0);
        dotsLayer.to({ mode: "grid", show: step === "grid" ? CLS : ["farm", "wood"], alpha: 1, dim: step === "farm" ? { wood: 0.6 } : null });
        legend.innerHTML = legendHTML(CLS);
      } else if (step === "where") {
        veil.style.opacity = 0.15;
        flat(prev === "farm" ? 0 : 1200);
        dotsLayer.to({ mode: "map", show: ["farm", "wood"], alpha: 0.9 });
        legend.innerHTML = legendHTML(["farm", "wood"]) + `<div><span class="sw" style="background:${COL.farm};opacity:.7;border:1px solid ${COL.dev}"></span>Converted per 50 km cell</div>`;
      } else if (step === "draw") {
        veil.style.opacity = 0;
        dotsLayer.to({ mode: "map", show: [], alpha: 0 });
        fit([[-93.585, 41.632], [-93.44, 41.708]], 30, 2400, { pitch: 38, bearing: -12 });
        legend.innerHTML = INFRA_LEGEND;
      } else if (step === "gridrisk" || step === "waterrisk") {
        veil.style.opacity = 0;
        dotsLayer.to({ mode: "map", show: [], alpha: 0 });
        flat(prev === "tiny" ? 2600 : 1200);
        legend.innerHTML = CTX_LEGEND[step === "gridrisk" ? "grid" : "water"] + `<div><span class="sw" style="background:${COL.dev};border:1px solid #fff"></span>Mapped data-center site</div>`;
      } else if (step === "tiny") {
        // zoom out from the Altoona fields: first the 2,280 one-hectare tiles, then national farmland loss
        veil.style.opacity = 0;
        dotsLayer.to({ mode: "map", show: [], alpha: 0 });
        scaleView.show(true, prev === "scale" || prev === "draw");
        legend.innerHTML = `<div><span class="sw farm" style="border-radius:1px"></span>Farmland under mapped data centers, 1985–2024</div>
          <div><span class="sw" style="background:${COL.sub};border-radius:1px"></span>Converted to low-density housing, 2001–2016</div>
          <div><span class="sw" style="background:#e4e2da;border-radius:1px"></span>Converted to other development, 2001–2016</div>`;
      } else if (step === "split") {
        veil.style.opacity = 1;
        dotsLayer.to({ mode: "split", show: ["farm"], alpha: 1 });
        legend.innerHTML = `<div><span class="sw farm"></span>${LABEL.crops}</div><div><span class="sw pasture"></span>${LABEL.pasture}</div>`;
      } else if (step === "lou") {
        const r = story.regions["31_38"];
        veil.style.opacity = 0;
        dotsLayer.to({ mode: "split", show: [], alpha: 0 });
        cellMode = "p";
        fit([[-77.56, 38.95], [-77.43, 39.05]], 30, 2600, { pitch: 60, bearing: -28, dz: 0.6 });
        legend.innerHTML = `<div><span class="sw pasture" style="border-radius:1px"></span>Pasture/hay, mostly grass</div>
          <div><span class="sw farm" style="border-radius:1px"></span>Cultivated crops</div>` + legendHTML(["wood", "other", "dev85", "open"], false) + `<div><span class="sw" style="background:${COL.dc};border-radius:1px"></span>${LABEL.dev}</div>
          <div><span class="sw" style="background:linear-gradient(90deg,#fdd0a2,#e2492b,#5c0a30);width:28px;border-radius:1px"></span>Summer greenness lost, late 1990s to 2022–24</div>`;
        setYear(1985);
        map.once("moveend", () => { if (current !== step) return; play();
          map.easeTo({ bearing: 12, duration: 9000, easing: t => t, essential: true }); });
      } else if (isLou) {
        veil.style.opacity = 0.92;
        dotsLayer.to({ mode: "grid", show: [], alpha: 0 });
        fit(louB, 30, 1500);
        legend.innerHTML = "";
      } else if (step === "end") {
        veil.style.opacity = 0.2;
        flat(1800);
        dotsLayer.to({ mode: "map", show: CLS, alpha: 0.85 });
        legend.innerHTML = legendHTML(CLS);
      }
      if (step !== "lou") { cellMode = "prior"; map.setPaintProperty("cells", "fill-color", colorExpr(null)); }
    }

    // step activation: the last card whose top has passed 60% of the viewport
    const steps = [...document.querySelectorAll(".step")];
    const label = document.getElementById("stepLabel"), nav = document.getElementById("stepnav");
    let ticking = false, navTo = null, navTimer = null, activeIdx = -1;
    const pick = () => {
      ticking = false;
      const line = window.innerHeight * 0.6;
      let idx = -1;
      steps.forEach((s, i) => { if (s.getBoundingClientRect().top < line) idx = i; });
      if (navTo != null) idx = navTo;
      activeIdx = idx;
      const act = steps[Math.max(0, idx)];
      steps.forEach(s => s.classList.toggle("active", s === act));
      label.innerHTML = idx < 0 ? "<b>Start</b>" : `<b>${String(idx + 1).padStart(2, "0")} / ${steps.length}</b> ${act.dataset.title}`;
      nav.classList.toggle("on", document.querySelector(".scrolly").getBoundingClientRect().top < window.innerHeight * 0.5);
      go(act.dataset.step);
    };
    window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(pick); } }, { passive: true });
    const jump = i => {
      i = Math.max(0, Math.min(steps.length - 1, i));
      navTo = i; clearTimeout(navTimer);
      const r = steps[i].getBoundingClientRect();
      window.scrollTo({ top: window.scrollY + r.top - window.innerHeight * (desktop() ? 0.3 : 0.52), behavior: "smooth" });
      pick();
      navTimer = setTimeout(() => { navTo = null; pick(); }, 1100);
    };
    document.getElementById("prevStep").addEventListener("click", () => jump(activeIdx - 1));
    document.getElementById("nextStep").addEventListener("click", () => jump(activeIdx + 1));
    document.addEventListener("keydown", e => {
      if (document.getElementById("story").hidden || e.target.closest("input, textarea")) return;
      if (["ArrowRight", "PageDown"].includes(e.key)) { e.preventDefault(); jump(activeIdx + 1); }
      if (["ArrowLeft", "PageUp"].includes(e.key)) { e.preventDefault(); if (activeIdx <= 0) window.scrollTo({ top: 0, behavior: "smooth" }); else jump(activeIdx - 1); }
    });
    pick();

    window.addEventListener("resize", () => { dotsLayer.layout(); });
  }

  // colour by pasture/crops for farm cells (p), prior class otherwise; dark once developed
  function colorExprP(year) {
    const prior = ["match", ["get", "p"], 1, COL.pasture, 2, COL.farm,
      ["match", ["get", "c"], 0, COL.farm, 1, COL.wood, 2, COL.other, 3, COL.dev85, COL.open]];
    if (year == null) return prior;
    return ["case", ["all", [">", ["get", "y"], 0], ["<=", ["get", "y"], year]], COL.dc, prior];
  }

  // one dot = N football fields, drawn as small field tiles
  function unitFigure(haPerDot) {
    const n = Math.round(haPerDot / FIELD_HA), w = 9, h = 20, cols = 7;
    const rects = Array.from({ length: n }, (_, i) =>
      `<rect x="${44 + (i % cols) * (w + 3)}" y="${4 + Math.floor(i / cols) * (h + 4)}" width="${w}" height="${h}" rx="1" fill="none" stroke="currentColor" stroke-width="1"/>`).join("");
    document.getElementById("unitFig").innerHTML =
      `<svg viewBox="0 0 140 52" role="img"><circle cx="14" cy="26" r="9" fill="${COL.farm}" stroke="rgba(0,0,0,.45)"/><text x="30" y="30" font-size="12">=</text>${rects}</svg>
       <figcaption>One dot ≈ ${n} football fields (${haPerDot.toFixed(2)} ha)</figcaption>`;
  }

  // tile whole football fields (true scale, long side north–south) inside a campus outline
  function tileFields(geom) {
    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    const b = bbox(geom), lat0 = (b[0][1] + b[1][1]) / 2;
    const mx = 111320 * Math.cos(lat0 * Math.PI / 180), my = 110540;
    const W = 48.77 / mx, H = 109.73 / my, gx = 4 / mx, gy = 4 / my;
    const inRing = (x, y, ring) => {
      let ins = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
      }
      return ins;
    };
    const inside = (x, y) => polys.some(rings => rings.reduce((a, r) => a !== inRing(x, y, r), false));
    const feats = [];
    let row = 0;
    for (let y = b[1][1] - H; y >= b[0][1]; y -= H + gy, row++) {
      const xs = [];
      for (let x = b[0][0]; x + W <= b[1][0]; x += W + gx) xs.push(x);
      (row % 2 ? xs.reverse() : xs).forEach(x => {
        const c = [[x, y], [x + W, y], [x + W, y + H], [x, y + H]];
        if (c.every(([px, py]) => inside(px, py)))
          feats.push({ type: "Feature", properties: { i: feats.length }, geometry: { type: "Polygon", coordinates: [[...c, c[0]]] } });
      });
    }
    return { type: "FeatureCollection", features: feats };
  }

  // before/after wipe for the opening frame
  function initSingle(meta) {
    const box = document.getElementById("single"), after = document.getElementById("singleAfter");
    const wipe = document.getElementById("singleWipe"), range = document.getElementById("singleRange");
    document.getElementById("singleScale").style.width = (500 / meta.size_m * 100) + "%";
    const set = v => { after.style.clipPath = `inset(0 0 0 ${v}%)`; wipe.style.left = v + "%"; range.value = v; };
    let raf = null, timer = null;
    range.addEventListener("input", () => { cancelAnimationFrame(raf); clearTimeout(timer); set(+range.value); });
    const animate = () => {
      const t0 = performance.now(), d = 2600;
      const f = now => { const p = Math.min(1, (now - t0) / d), e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        set(100 - 100 * e); if (p < 1) raf = requestAnimationFrame(f); };
      raf = requestAnimationFrame(f);
    };
    let shown = false;
    return { show(on, delay = 300) {
      if (on === shown) return;
      shown = on;
      cancelAnimationFrame(raf); clearTimeout(timer);
      box.classList.remove("in");
      if (!on) { timer = setTimeout(() => { if (!shown) box.hidden = true; }, 500); return; }
      box.hidden = false; set(100);
      timer = setTimeout(() => { box.classList.add("in"); timer = setTimeout(animate, 1500); }, delay);
    } };
  }

  // true-scale squares centred on Altoona: all data-center farmland (tiled in hectares) inside U.S. farmland loss 2001–2016
  function initScaleSquares(map, [lon0, lat0], still, setSat) {
    const kmLat = 110.574, kmLon = km => km / (111.32 * Math.cos(lat0 * Math.PI / 180));
    const dcKm = Math.sqrt(TINY.dc / 100), bigKm = Math.sqrt(TINY.all / 100), ldrKm = bigKm * TINY.ldr / TINY.all;
    const x0 = lon0 - kmLon(dcKm) / 2, y0 = lat0 + dcKm / kmLat / 2; // shared top-left corner
    const rect = (wKm, hKm, dyKm = 0) => { const a = x0, b = x0 + kmLon(wKm), t = y0 - dyKm / kmLat, u = t - hKm / kmLat;
      return { type: "Polygon", coordinates: [[[a, t], [b, t], [b, u], [a, u], [a, t]]] }; };
    const n = Math.round(dcKm * 10), lines = [];
    for (let i = 0; i <= n; i++) {
      const x = x0 + kmLon(i / 10), y = y0 - i / 10 / kmLat;
      lines.push([[x, y0], [x, y0 - dcKm / kmLat]], [[x0, y], [x0 + kmLon(dcKm), y]]);
    }
    const fc = { type: "FeatureCollection", features: [
      { type: "Feature", properties: { k: "big" }, geometry: rect(bigKm, bigKm) },
      { type: "Feature", properties: { k: "ldr" }, geometry: rect(bigKm, ldrKm, bigKm - ldrKm) },
      { type: "Feature", properties: { k: "dc" }, geometry: rect(dcKm, dcKm) } ] };
    map.addSource("sq", { type: "geojson", data: fc });
    map.addSource("sqgrid", { type: "geojson", data: { type: "Feature", geometry: { type: "MultiLineString", coordinates: lines } } });
    const T = { duration: 900 };
    map.addLayer({ id: "sq-fill", type: "fill", source: "sq", layout: { visibility: "none" },
      paint: { "fill-color": ["match", ["get", "k"], "dc", COL.farm, "ldr", COL.sub, "#d9d6cc"], "fill-opacity": 0, "fill-opacity-transition": T } });
    map.addLayer({ id: "sq-line", type: "line", source: "sq", layout: { visibility: "none" },
      paint: { "line-color": COL.dev, "line-width": ["match", ["get", "k"], "dc", 1.5, 1], "line-opacity": 0, "line-opacity-transition": T } });
    map.addLayer({ id: "sq-grid", type: "line", source: "sqgrid", layout: { visibility: "none" },
      paint: { "line-color": COL.dev, "line-width": 0.5, "line-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0, 11, 0.45] } });
    const label = (html, lngLat, anchor) => { const el = document.createElement("div"); el.className = "sqlabel"; el.innerHTML = html;
      return new maplibregl.Marker({ element: el, anchor }).setLngLat(lngLat); };
    const L = {
      dc: label("<b>All farmland under mapped data centers</b>2,280 ha, 1985–2024 · each tile is 1 ha", [x0 + kmLon(dcKm), y0 - dcKm / kmLat / 2], "left"),
      big: label("<b>U.S. farm and ranch land developed, 2001–2016</b>≈4.5 million ha (American Farmland Trust)", [x0 + kmLon(bigKm / 2), y0 - bigKm * 0.28 / kmLat], "center"),
      ldr: label("<b>of which low-density housing</b>≈2.8 million ha", [x0 + kmLon(bigKm / 2), y0 - (bigKm - ldrKm / 2) / kmLat], "center"),
    };
    const vis = v => ["sq-fill", "sq-line", "sq-grid"].forEach(id => map.setLayoutProperty(id, "visibility", v ? "visible" : "none"));
    const stage = k => {
      map.setPaintProperty("sq-fill", "fill-opacity", ["match", ["get", "k"], "dc", 0.85, "ldr", k > 1 ? 0.6 : 0, k > 1 ? 0.55 : 0]);
      map.setPaintProperty("sq-line", "line-opacity", ["match", ["get", "k"], "dc", 1, k > 1 ? 0.8 : 0]);
      L.dc.addTo(map); if (k > 1) { L.big.addTo(map); L.ldr.addTo(map); } else { L.big.remove(); L.ldr.remove(); }
    };
    const bigBounds = [[x0, y0 - bigKm / kmLat], [x0 + kmLon(bigKm), y0]];
    let on = false;
    return { show(v, animate) {
      if (v === on) return; on = v;
      if (!v) { vis(false); Object.values(L).forEach(m => m.remove()); return; }
      vis(true); stage(1);
      const far = () => { const c = map.cameraForBounds(bigBounds, { padding: storyPadding(40) });
        return { center: c.center, zoom: c.zoom, pitch: 0, bearing: 0 }; };
      if (!animate) { setSat(false); stage(2); map.jumpTo(far()); return; }
      map.flyTo({ center: [lon0, lat0], zoom: 11.6, pitch: 0, bearing: 0, duration: 2600, essential: true });
      map.once("moveend", () => {
        if (!still()) return;
        setTimeout(() => {
          if (!still()) return;
          setSat(false); stage(2);
          map.flyTo({ ...far(), duration: 4200, curve: 1.2, essential: true });
        }, 900);
      });
    } };
  }

  function storyPadding(extra = 20) {
    return desktop()
      ? { top: extra, bottom: extra + 40, left: 460, right: extra }
      : { top: extra, bottom: Math.round(window.innerHeight * 0.48), left: 12, right: 12 };
  }
  const labelBase = new WeakMap();
  function labelsOnImagery(map, on) {
    if (!labelBase.has(map)) labelBase.set(map, map.getStyle().layers.filter(l => l.type === "symbol")
      .map(l => ({ id: l.id, c: map.getPaintProperty(l.id, "text-color"), h: map.getPaintProperty(l.id, "text-halo-color"),
        icon: !l.id.startsWith("infra") && !!map.getLayoutProperty(l.id, "icon-image") })));
    labelBase.get(map).forEach(l => {
      // basemap road shields and POI icons read as white blobs on imagery
      if (l.icon) map.setPaintProperty(l.id, "icon-opacity", on ? 0 : 1);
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

  /* ------------------------- dot matrix: grid ↔ map ↔ regrouped by place */
  function makeDots(map, data, groupStats) {
    const raw = data.dots;
    const cv = document.getElementById("dots"), ctx = cv.getContext("2d");
    const N = raw.length, COLS = 40;
    const dots = raw.map(([lon, lat, c, p, g], i) => ({ lon, lat, c: CLS[c], p, g, i, delay: Math.random() * 0.45, x: 0, y: 0, r: 0, sx: 0, sy: 0, sr: 0, col: null }));
    // on the map, dots sharing a place (~0.3°) are packed in a sunflower spiral so their number stays legible
    const groups = {};
    dots.forEach(d => (groups[Math.round(d.lon / 0.3) + ":" + Math.round(d.lat / 0.3)] ||= []).push(d));
    Object.values(groups).forEach(g => {
      const ax = g.reduce((a, d) => a + d.lon, 0) / g.length, ay = g.reduce((a, d) => a + d.lat, 0) / g.length;
      g.sort((a, b) => CLS.indexOf(a.c) - CLS.indexOf(b.c)).forEach((d, k) => { d.ax = ax; d.ay = ay; d.k = k; });
    });
    // split layout: farm dots in one row-block per place, pasture first
    const farm = dots.filter(d => d.c === "farm");
    const byG = GROUP_NAME.map((_, gi) => farm.filter(d => d.g === gi).sort((a, b) => (b.p === 1) - (a.p === 1)));
    let W = 0, H = 0, dpr = 1, cell = 10, gx0 = 0, gy0 = 0, area = null, split = null, tiny = null;
    const st = { box: 0, boxFrom: 0, boxTo: 0, mode: "grid", start: 0, dur: 2200, alpha: {}, alphaFrom: {}, alphaTo: {}, aStart: 0, labels: 0, labelsFrom: 0, labelsTo: 0 };
    CLS.forEach(k => st.alpha[k] = st.alphaFrom[k] = st.alphaTo[k] = 0);
    let raf = null;

    function layout() {
      dpr = window.devicePixelRatio || 1;
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      const rows = Math.ceil(N / COLS);
      area = desktop() ? { x: 460, y: 40, w: W - 460 - 40, h: H - 120 } : { x: 16, y: 16, w: W - 32, h: H * 0.42 };
      cell = Math.min(area.w / COLS, area.h / rows);
      gx0 = area.x + (area.w - cell * COLS) / 2;
      gy0 = area.y + (area.h - cell * rows) / 2;
      // split: label column + dot rows
      const lines = desktop() ? 5 : 5, labelW = desktop() ? 200 : 0;
      const maxCols = Math.max(...byG.map(g => Math.ceil(g.length / lines)));
      const blockGap = desktop() ? 18 : 22;
      const sc = Math.min((area.w - labelW) / maxCols, (area.h - blockGap * byG.length) / (lines * byG.length), 16);
      const totalH = byG.length * (lines * sc + blockGap);
      split = { lines, labelW, sc, blockGap, y0: area.y + (area.h - totalH) / 2, x0: area.x + (desktop() ? 0 : 0) };
      // tiny: national farmland conversion 2001–2016 as one square, data-center farmland to scale in its corner
      const L = Math.min(area.w * 0.82, area.h * 0.86);
      const sdc = Math.max(3, L * Math.sqrt(TINY.dc / TINY.all));
      tiny = { L, x0: area.x + (area.w - L) / 2, y0: area.y + (area.h - L) / 2, sdc };
      const fc = Math.ceil(Math.sqrt(farm.length));
      farm.forEach((d, k) => { d.tx = tiny.x0 + 8 + ((k % fc) + 0.5) * sdc / fc; d.ty = tiny.y0 + 8 + (Math.floor(k / fc) + 0.5) * sdc / fc; });
      byG.forEach((g, gi) => g.forEach((d, k) => {
        d.splx = split.x0 + split.labelW + (Math.floor(k / lines) + 0.5) * sc;
        d.sply = split.y0 + gi * (lines * sc + blockGap) + (desktop() ? 0 : 14) + (k % lines + 0.5) * sc;
      }));
      kick();
    }
    const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const rMap = () => desktop() ? 2.6 : 1.6;
    function target(d) {
      if (st.mode === "map") {
        const pt = map.project([d.ax, d.ay]), rr = rMap() * 2.15 * Math.sqrt(d.k), th = d.k * 2.39996;
        return [pt.x + rr * Math.cos(th), pt.y + rr * Math.sin(th), rMap()];
      }
      if (st.mode === "split" && d.c === "farm") return [d.splx, d.sply, split.sc * 0.38];
      if (st.mode === "tiny" && d.c === "farm") return [d.tx, d.ty, 0.5];
      return [gx0 + (d.i % COLS + 0.5) * cell, gy0 + (Math.floor(d.i / COLS) + 0.5) * cell, cell * 0.36];
    }
    const colour = d => st.mode === "split" && d.c === "farm" && d.p === 1 ? COL.pasture : COL[d.c];

    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const now = performance.now();
      const p = Math.min(1, (now - st.start) / st.dur);
      const ap = Math.min(1, (now - st.aStart) / 600);
      CLS.forEach(k => st.alpha[k] = st.alphaFrom[k] + (st.alphaTo[k] - st.alphaFrom[k]) * ap);
      st.labels = st.labelsFrom + (st.labelsTo - st.labelsFrom) * ap;
      const busy = p < 1 || ap < 1;
      st.box = st.boxFrom + (st.boxTo - st.boxFrom) * ap;
      if (st.box > 0.01) drawTiny(st.box);
      for (const d of dots) {
        const a = st.alpha[d.c] * (st.dim?.[d.c] ?? 1);
        const [tx, ty, tr] = target(d);
        const k = ease(Math.max(0, Math.min(1, (p - d.delay) / 0.55)));
        d.x = d.sx + (tx - d.sx) * k; d.y = d.sy + (ty - d.sy) * k; d.r = d.sr + (tr - d.sr) * k;
        if (a <= 0.01) continue;
        const col = k > 0.5 ? colour(d) : (d.col || colour(d));
        ctx.globalAlpha = a;
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 6.2832); ctx.fill();
        if (col === COL.farm || d.c === "open") { ctx.lineWidth = 0.7; ctx.strokeStyle = st.mode === "map" ? "rgba(0,0,0,.45)" : "rgba(0,0,0,.2)"; ctx.stroke(); }
      }
      if (st.labels > 0.01) {
        ctx.globalAlpha = st.labels; ctx.fillStyle = "#18201b";
        byG.forEach((g, gi) => {
          const yTop = split.y0 + gi * (split.lines * split.sc + split.blockGap);
          const gs = groupStats[gi], ha = gs.ha;
          const txt = `${GROUP_NAME[gi]} · ${fmt(ha)} ha · ${Math.round(gs.pasture)}% pasture`;
          ctx.font = `${desktop() ? 13 : 11}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
          if (desktop()) {
            ctx.textAlign = "right"; ctx.fillText(GROUP_NAME[gi], split.x0 + split.labelW - 12, yTop + split.sc * 1.2);
            ctx.fillStyle = "#5d665f"; ctx.font = "12px Helvetica, Arial, sans-serif";
            ctx.fillText(`${fmt(ha)} ha farmland · ${Math.round(gs.pasture)}% pasture`, split.x0 + split.labelW - 12, yTop + split.sc * 1.2 + 15);
            ctx.fillStyle = "#18201b";
          } else { ctx.textAlign = "left"; ctx.fillText(txt, split.x0, yTop + 9); }
        });
        ctx.textAlign = "left";
      }
      ctx.globalAlpha = 1;
      raf = busy || st.mode === "map" && mapMoving ? requestAnimationFrame(draw) : null;
    }
    let mapMoving = false;
    const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
    function drawTiny(a) {
      const { L, x0, y0, sdc } = tiny, hh = L * TINY.ldr / TINY.all;
      const f = desktop() ? 13 : 11;
      ctx.globalAlpha = a;
      ctx.fillStyle = "#e4e2da"; ctx.fillRect(x0, y0, L, L);
      ctx.fillStyle = COL.sub; ctx.globalAlpha = a * 0.75; ctx.fillRect(x0, y0 + L - hh, L, hh);
      ctx.globalAlpha = a;
      ctx.fillStyle = COL.farm; ctx.strokeStyle = COL.dev; ctx.lineWidth = 1;
      ctx.fillRect(x0 + 8, y0 + 8, sdc, sdc); ctx.strokeRect(x0 + 8, y0 + 8, sdc, sdc);
      ctx.fillStyle = "#18201b"; ctx.textAlign = "left";
      ctx.font = `600 ${f}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      ctx.fillText("← Farmland under every mapped data center", x0 + 16 + sdc, y0 + 8 + sdc / 2 + 4);
      ctx.font = `${f}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      ctx.fillText("2,280 ha, 1985–2024", x0 + 16 + sdc, y0 + 8 + sdc / 2 + 4 + f + 3);
      ctx.fillText("U.S. farm and ranch land developed, 2001–2016 · 4.5 million ha", x0 + 10, y0 + L - hh - 12);
      ctx.font = `600 ${f}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      ctx.fillText("Low-density housing · 2.8 million ha", x0 + 10, y0 + L - hh + f + 8);
    }

    function to({ mode, show, alpha, dim = null }) {
      const now = performance.now();
      if (mode !== st.mode) {
        dots.forEach(d => { d.sx = d.x; d.sy = d.y; d.sr = d.r; d.col = colour(d); });
        st.mode = mode; st.start = now;
      }
      st.dim = dim;
      CLS.forEach(k => { st.alphaFrom[k] = st.alpha[k]; st.alphaTo[k] = show.includes(k) ? alpha : (alpha > 0 && show.length ? 0.06 : 0); });
      if (mode === "split") CLS.forEach(k => { if (k !== "farm") st.alphaTo[k] = 0; });
      st.labelsFrom = st.labels; st.labelsTo = mode === "split" && show.length ? 1 : 0;
      st.boxFrom = st.box; st.boxTo = mode === "tiny" && show.length ? 1 : 0;
      if (mode === "tiny") CLS.forEach(k => { if (k !== "farm") st.alphaTo[k] = 0; });
      st.aStart = now;
      kick();
    }
    map.on("movestart", () => { mapMoving = true; kick(); });
    map.on("move", kick);
    map.on("moveend", () => { mapMoving = false; kick(); });
    layout();
    // start positions = grid, so the first transition has somewhere to come from
    dots.forEach(d => { const [x, y, r] = target(d); d.x = d.sx = x; d.y = d.sy = y; d.r = d.sr = r; });
    return { to, layout };
  }

  /* ---------------------------------------------- Loudoun three-way comparison */
  const USE_LABEL = { data_center: "Data centers", warehouse: "Warehouses", suburb: "Subdivisions" };
  const USE_COL = () => ({ data_center: COL.dc, warehouse: COL.wh, suburb: COL.sub });
  function initCompare(D) {
    const U = D.lou.uses, order = ["data_center", "warehouse", "suburb"];
    const parts = [["pasture", COL.pasture, "Pasture/hay"], ["crops", COL.farm, "Crops"], ["woodland", COL.wood, "Woodland"], ["other", COL.other, "Other"]];
    const cp = document.getElementById("cmpPrior");
    if (cp) cp.innerHTML = order.map(u => {
      const h = U[u].class_ha, t = parts.reduce((a, [k]) => a + h[k], 0);
      return `<div class="row"><span>${USE_LABEL[u]}</span><span class="bar">${parts.map(([k, c]) =>
        `<span title="${k} ${fmt(h[k])} ha" style="width:${100 * h[k] / t}%;background:${c}"></span>`).join("")}</span><b>${Math.round(U[u].farmland_share_of_converted)}%</b></div>`;
    }).join("") + `<div class="key">${parts.map(([, c, l]) => `<span><span class="sw" style="background:${c};border-radius:1px"></span>${l}</span>`).join("")}<span>· right: farmland share</span></div>`;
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

  // summer greenness by year, data-center parcels vs subdivisions (Landsat NDVI, 3-year running mean)
  function initNdviChart(N) {
    const el = document.getElementById("ndviChart"); if (!el) return () => {};
    const W = 320, H = 150, L = 30, R = 64, T = 12, B = 22, Y0 = 1990, Y1 = 2024, V0 = 0.35, V1 = 0.75;
    const X = y => L + (y - Y0) / (Y1 - Y0) * (W - L - R), Yv = v => T + (V1 - v) / (V1 - V0) * (H - T - B);
    const smooth = a => a.map((v, i) => { const w = a.slice(Math.max(0, i - 1), i + 2).filter(x => x != null); return w.reduce((s, x) => s + x, 0) / w.length; });
    const line = (k, col, lab, dy = 0) => { const v = smooth(N.series[k]);
      const d = N.years.map((y, i) => `${i ? "L" : "M"}${X(y).toFixed(1)},${Yv(v[i]).toFixed(1)}`).join("");
      const last = v[v.length - 1];
      return `<path d="${d}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linejoin="round"/>
        <text x="${X(Y1) + 5}" y="${Yv(last) + 4 + dy}" fill="${col}" font-size="11" font-weight="700">${lab}</text>`; };
    const grid = [0.4, 0.5, 0.6, 0.7].map(v => `<line x1="${L}" x2="${W - R}" y1="${Yv(v)}" y2="${Yv(v)}" stroke="var(--rule)"/><text x="${L - 5}" y="${Yv(v) + 3.5}" text-anchor="end" font-size="10" fill="var(--muted)">${v.toFixed(1)}</text>`).join("");
    const xt = [1990, 2000, 2010, 2020].map(y => `<text x="${X(y)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--muted)">${y}</text>`).join("");
    el.innerHTML = `<figcaption>Summer greenness (NDVI), Loudoun County parcels</figcaption>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Summer greenness on data-center parcels held near 0.65 until about 2016, then fell to 0.40 by 2024. On subdivisions it dipped during construction in the 2000s and recovered to about 0.64.">
      ${grid}${xt}${line("suburb", COL.sub, "Subdivisions")}${line("data_center", COL.dc, "Data centers")}
      <line id="ndviCur" x1="${X(Y0)}" x2="${X(Y0)}" y1="${T}" y2="${H - B}" stroke="var(--ink)" stroke-dasharray="2 2" opacity="0"/></svg>`;
    const cur = el.querySelector("#ndviCur");
    return y => { const v = y >= Y0; cur.setAttribute("opacity", v ? 0.6 : 0); if (v) { cur.setAttribute("x1", X(y)); cur.setAttribute("x2", X(y)); } };
  }

  /* ------------------------------------------- power, water and risk context */
  const PWR = "#ffd23f", H2O = "#4fc3f7";
  const RISK_HI = "#d7301f", RISK_EL = "#f39c4a";
  const WS = [[-1, "#d4cec2", "Arid, low water use"], [0, "#eaf2f8", "Low (under 10%)"], [1, "#bcd6ea", "Low to medium (10–20%)"],
    [2, "#78acd6", "Medium to high (20–40%)"], [3, "#3373b5", "High (40–80%)"], [4, "#0e3f7e", "Extremely high (over 80%)"]];
  const CTX_LEGEND = {
    grid: `<div><b>Risk of electricity shortfall, 2026–2030</b></div>
      <div><span class="sw" style="background:${RISK_HI};border-radius:1px"></span>High (NERC)</div>
      <div><span class="sw" style="background:${RISK_EL};border-radius:1px"></span>Elevated</div>
      <div><span class="sw" style="background:#e8e7e1;border:1px solid #ccc;border-radius:1px"></span>Normal</div>`,
    water: `<div><b>Baseline water stress (WRI Aqueduct)</b></div>` +
      WS.slice().reverse().map(([, c, l]) => `<div><span class="sw" style="background:${c};border-radius:1px"></span>${l}</div>`).join(""),
  };
  const INFRA = ["infra-water", "infra-ww", "infra-river", "infra-stream", "infra-line-glow", "infra-line", "infra-sub", "infra-plant", "infra-tower", "infra-dc", "infra-label"];
  const INFRA_LEGEND = `<div><span class="sw" style="background:${PWR};height:3px;border-radius:0"></span>Transmission line, 345 kV</div>
    <div><span class="sw" style="background:${PWR};height:2px;border-radius:0;opacity:.8"></span>161 kV and 69 kV</div>
    <div><span class="sw" style="background:${PWR};border-radius:1px"></span>Substation</div>
    <div><span class="sw" style="background:#ff7a1a;border-radius:1px"></span>Power plant</div>
    <div><span class="sw" style="background:${H2O};border-radius:1px"></span>Streams, ponds and water towers</div>
    <div><span class="sw" style="background:none;border:1.5px solid #fff;border-radius:1px"></span>Meta data halls</div>`;
  function addContext(map, D, before) {
    map.addSource("gridrisk", { type: "geojson", data: D.gridRisk });
    map.addLayer({ id: "gridrisk", type: "fill", source: "gridrisk", layout: { visibility: "none" },
      paint: { "fill-color": ["match", ["get", "risk"], "high", RISK_HI, "elevated", RISK_EL, "#e8e7e1"],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 7, ["match", ["get", "risk"], "normal", 0.35, 0.55], 11, 0.12] } }, before);
    map.addLayer({ id: "gridrisk-line", type: "line", source: "gridrisk", layout: { visibility: "none" },
      paint: { "line-color": "#ffffff", "line-width": 1.2 } }, before);
    map.addSource("waterrisk", { type: "geojson", data: D.waterStress });
    map.addLayer({ id: "waterrisk", type: "fill", source: "waterrisk", layout: { visibility: "none" },
      paint: { "fill-color": ["match", ["get", "c"], ...WS.flatMap(([k, c]) => [k, c]), "rgba(0,0,0,0)"], "fill-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0.8, 11, 0.15] } }, before);
  }
  function sitePoints(D) {
    return { type: "FeatureCollection", features: D.campuses.features.map(f => {
      const b = bbox(f.geometry), r = D.siteRisk[f.properties.id] || [];
      return { type: "Feature", properties: { id: f.properties.id, w: r[0], a: r[1] },
        geometry: { type: "Point", coordinates: [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2] } }; }) };
  }
  function addInfra(map, D) {
    map.addSource("infra", { type: "geojson", data: D.infra });
    const k = v => ["==", ["get", "k"], v], hide = { visibility: "none" };
    map.addLayer({ id: "infra-water", type: "fill", source: "infra", filter: k("water"), layout: hide, paint: { "fill-color": H2O, "fill-opacity": 0.55 } });
    map.addLayer({ id: "infra-ww", type: "fill", source: "infra", filter: k("wastewater"), layout: hide, paint: { "fill-color": H2O, "fill-opacity": 0.3, "fill-outline-color": H2O } });
    map.addLayer({ id: "infra-river", type: "line", source: "infra", filter: k("river"), layout: hide, paint: { "line-color": H2O, "line-width": 2.2, "line-opacity": 0.9 } });
    map.addLayer({ id: "infra-stream", type: "line", source: "infra", filter: k("stream"), layout: hide, paint: { "line-color": H2O, "line-width": 0.9, "line-opacity": 0.75 } });
    const lw = ["match", ["get", "kv"], 345, 3.4, 161, 2.1, 69, 1.2, 0.8];
    map.addLayer({ id: "infra-line-glow", type: "line", source: "infra", filter: k("line"), layout: { ...hide, "line-cap": "round" },
      paint: { "line-color": PWR, "line-width": ["*", lw, 3.5], "line-blur": 6, "line-opacity": 0.35 } });
    map.addLayer({ id: "infra-line", type: "line", source: "infra", filter: k("line"), layout: { ...hide, "line-cap": "round" },
      paint: { "line-color": PWR, "line-width": lw, "line-opacity": ["match", ["get", "kv"], 345, 1, 161, 0.9, 0.7] } });
    map.addLayer({ id: "infra-sub", type: "fill", source: "infra", filter: k("substation"), layout: hide, paint: { "fill-color": PWR, "fill-opacity": 0.9 } });
    map.addLayer({ id: "infra-plant", type: "fill", source: "infra", filter: k("plant"), layout: hide, paint: { "fill-color": "#ff7a1a", "fill-opacity": 0.85 } });
    map.addLayer({ id: "infra-dc", type: "line", source: "infra", filter: k("dc"), layout: hide, paint: { "line-color": "#ffffff", "line-width": 1.6 } });
    map.addLayer({ id: "infra-tower", type: "circle", source: "infra", filter: k("tower"), layout: hide,
      paint: { "circle-radius": 4, "circle-color": H2O, "circle-stroke-color": "#fff", "circle-stroke-width": 1 } });
    map.addLayer({ id: "infra-label", type: "symbol", source: "infra",
      filter: ["all", ["has", "n"], ["in", ["get", "k"], ["literal", ["substation", "plant"]]]],
      layout: { ...hide, "text-field": ["case", [">", ["get", "kv"], 0], ["concat", ["get", "n"], "\n", ["to-string", ["get", "kv"]], " kV"], ["get", "n"]],
        "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-max-width": 9 },
      paint: { "text-color": "#fff4c2", "text-halo-color": "rgba(0,0,0,.85)", "text-halo-width": 1.4 } });
  }

  /* -------------------------------------------------------------- explorer */
  // site bubbles: area -> radius (px), farmland share -> colour; merge into clusters when zoomed out
  const SITE_R = ha => ["+", 4, ["*", 1.5, ["sqrt", ha]]];
  const FARM_RAMP = share => ["interpolate", ["linear"], share, 0, "#e9e9e2", 0.5, "#dff07c", 1, COL.farm];
  function sitePopupHTML(p, extra = "") {
    const pf = p.ha ? Math.round(100 * p.farm / p.ha) : 0;
    return `<h3>${p.name}</h3><div>${p.place}${p.kind === "buildings" ? ` · ${p.buildings} building outline${p.buildings > 1 ? "s" : ""}` : " · campus outline"}</div>
      <div style="margin-top:6px">${p.ha} ha mapped · <b>${p.farm}</b> ha (${pf}%) farmland, <b>${p.wood}</b> ha woodland before development</div>
      ${p.year && p.year !== "null" ? `<div>Median first developed year: ${p.year}</div>` : ""}${extra}`;
  }
  function initExplorer(D) {
    const map = new maplibregl.Map({ container: "explore", style: STYLE, bounds: US,
      fitBoundsOptions: { padding: 30 }, dragRotate: false, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.touchZoomRotate.disableRotation();
    const sizeKey = [1, 25, 250].map(h => { const r = 4 + 1.5 * Math.sqrt(h);
      return `<span class="bub"><i style="width:${2 * r}px;height:${2 * r}px"></i>${h} ha</span>`; }).join("");
    const baseLegend = `<div class="bubkey">${sizeKey}</div>
      <div><span class="ramp"></span>Share of the site that was farmland, 0–100%</div>
      <div class="small" style="margin:2px 0 8px">Numbered circles group nearby sites; click to zoom in. Outlines and cells appear from city scale.</div>` +
      legendHTML(["farm", "wood", "other", "dev85", "open"], false);
    document.getElementById("maplegend").innerHTML = baseLegend;

    const items = D.campuses.features.map(f => ({ f, p: f.properties, b: bbox(f.geometry) })).sort((a, b) => b.p.conv - a.p.conv);
    const centre = b => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];
    const pts = { type: "FeatureCollection", features: items.map(({ p, b }) => ({ type: "Feature",
      properties: { id: p.id, name: p.name, ha: p.ha, farm: p.farm }, geometry: { type: "Point", coordinates: centre(b) } })) };
    const pop = new maplibregl.Popup({ closeButton: true, maxWidth: "270px", offset: 30, anchor: "bottom" });
    const hover = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "hovertip" });
    const pulse = document.createElement("div"); pulse.innerHTML = '<div class="pulse"></div>';
    const marker = new maplibregl.Marker({ element: pulse });
    let selected = null;

    map.on("load", () => {
      addData(map, D, { regionsMaxZoom: 0 });
      map.setLayoutProperty("regions", "visibility", "none");
      addContext(map, D);
      const ctxKey = document.getElementById("ctxKey");
      document.querySelectorAll('#ctx input[name="ctx"]').forEach(r => r.addEventListener("change", () => {
        const v = document.querySelector('#ctx input[name="ctx"]:checked').value;
        ["gridrisk", "gridrisk-line"].forEach(id => map.setLayoutProperty(id, "visibility", v === "grid" ? "visible" : "none"));
        map.setLayoutProperty("waterrisk", "visibility", v === "water" ? "visible" : "none");
        ctxKey.innerHTML = v ? CTX_LEGEND[v] + `<div class="small">${v === "grid" ? "NERC 2025 Long-Term Reliability Assessment; boundaries approximate." : "Withdrawals as a share of renewable supply, by watershed."}</div>` : "";
      }));
      map.addLayer({ id: "campus-sel", type: "line", source: "campuses", filter: ["==", ["get", "id"], ""],
        paint: { "line-color": "#ff4f9a", "line-width": 3 } });
      map.addSource("sites", { type: "geojson", data: pts, cluster: true, clusterMaxZoom: 10, clusterRadius: 26,
        clusterProperties: { ha: ["+", ["get", "ha"]], farm: ["+", ["get", "farm"]] } });
      const share = ["/", ["get", "farm"], ["max", ["get", "ha"], 0.01]];
      map.addLayer({ id: "clusters", type: "circle", source: "sites", filter: ["has", "point_count"],
        paint: { "circle-radius": ["min", 34, ["+", 9, ["*", 1.5, ["sqrt", ["get", "ha"]]]]], "circle-color": FARM_RAMP(share),
          "circle-stroke-color": COL.dev, "circle-stroke-width": 1, "circle-opacity": 0.92 } });
      map.addLayer({ id: "cluster-n", type: "symbol", source: "sites", filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 11, "text-font": ["Noto Sans Regular"], "text-allow-overlap": true },
        paint: { "text-color": COL.dev } });
      // single sites: bubbles fade out as the outlines take over at street scale
      map.addLayer({ id: "site-dot", type: "circle", source: "sites", filter: ["!", ["has", "point_count"]],
        paint: { "circle-radius": SITE_R(["get", "ha"]), "circle-color": FARM_RAMP(share),
          "circle-stroke-color": COL.dev, "circle-stroke-width": 1,
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.92, 15, 0],
          "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 13, 1, 15, 0] } });
      map.on("click", "clusters", async e => {
        const f = e.features[0];
        const z = await map.getSource("sites").getClusterExpansionZoom(f.properties.cluster_id);
        map.easeTo({ center: f.geometry.coordinates, zoom: Math.min(z + 1, 13), duration: 900 });
      });
      map.on("click", "site-dot", e => select(e.features[0].properties.id));
      map.on("click", "campus-hit", e => select(e.features[0].properties.id, false));
      ["clusters", "site-dot", "campus-hit"].forEach(l => {
        map.on("mouseenter", l, () => map.getCanvas().style.cursor = "pointer");
        map.on("mouseleave", l, () => { map.getCanvas().style.cursor = ""; hover.remove(); });
      });
      map.on("mousemove", "site-dot", e => { const p = e.features[0].properties;
        hover.setLngLat(e.features[0].geometry.coordinates).setHTML(`<b>${p.name}</b> · ${p.ha} ha`).addTo(map); });
    });

    // select a site: fly to a zoom where it is legible, mark it, outline it, open its card
    function select(id, move = true) {
      const it = items.find(x => x.p.id === id); if (!it) return;
      selected = id;
      hover.remove();
      const c = centre(it.b);
      map.setFilter("campus-sel", ["==", ["get", "id"], id]);
      marker.setLngLat(c).addTo(map);
      const rk = D.siteRisk[id] || [], ga = D.gridRisk.features.find(f => f.properties.area === rk[1]);
      const ws = WS.find(w => w[0] === rk[0]);
      const extra = `<div style="margin-top:6px">${ga ? `Grid: ${ga.properties.area}, <b>${ga.properties.risk}</b> risk${ga.properties.year ? " from " + ga.properties.year : ""}` : ""}${ws ? `<br>Water stress: <b>${ws[2].toLowerCase()}</b>` : ""}</div>`;
      pop.setLngLat(c).setHTML(sitePopupHTML(it.p, extra)).addTo(map);
      if (move) {
        const cam = map.cameraForBounds(it.b, { padding: 90 });
        map.flyTo({ center: c, zoom: Math.max(13.5, Math.min(17, cam.zoom)), duration: 1800, essential: true });
        if (!sat.checked) { sat.checked = true; map.setLayoutProperty("sat", "visibility", "visible"); labelsOnImagery(map, true); }
      }
      list.querySelectorAll("li").forEach(li => li.classList.toggle("sel", li.dataset.id === id));
    }
    pop.on("close", () => { if (selected) { marker.remove(); map.setFilter("campus-sel", ["==", ["get", "id"], ""]); selected = null;
      list.querySelectorAll("li.sel").forEach(li => li.classList.remove("sel")); } });

    const sat = document.getElementById("sat");
    sat.addEventListener("change", () => { map.setLayoutProperty("sat", "visibility", sat.checked ? "visible" : "none"); labelsOnImagery(map, sat.checked); });
    document.getElementById("resetView").addEventListener("click", () => { pop.remove(); map.fitBounds(US, { padding: 30, duration: 1400 }); });
    const on = document.getElementById("timelineOn"), box = document.getElementById("mtimeline");
    const yr = document.getElementById("myear"), out = document.getElementById("myearout"), pb = document.getElementById("mplay");
    const legend = document.getElementById("maplegend");
    const setY = y => { yr.value = y; out.textContent = y; map.setPaintProperty("cells", "fill-color", colorExpr(y)); };
    let timer = null;
    const stop = () => { clearInterval(timer); timer = null; pb.textContent = "▶"; };
    on.addEventListener("change", () => {
      box.hidden = !on.checked; stop();
      if (on.checked) { setY(+yr.value); legend.insertAdjacentHTML("beforeend", `<div id="devkey"><span class="sw dev" ></span>${LABEL.dev}</div>`); }
      else { map.setPaintProperty("cells", "fill-color", colorExpr(null)); document.getElementById("devkey")?.remove(); }
    });
    yr.addEventListener("input", () => { stop(); setY(+yr.value); });
    pb.addEventListener("click", () => {
      if (timer) return stop();
      let y = +yr.value >= 2024 ? 1985 : +yr.value; pb.textContent = "❚❚"; setY(y);
      timer = setInterval(() => { y++; setY(y); if (y >= 2024) stop(); }, 110);
    });

    // site list
    const list = document.getElementById("list"), q = document.getElementById("q"), count = document.getElementById("count");
    const render = () => {
      const s = q.value.trim().toLowerCase();
      const hits = items.filter(({ p }) => !s || (p.name + " " + p.place).toLowerCase().includes(s));
      count.textContent = `${hits.length} of ${items.length} sites, sorted by converted area`;
      list.innerHTML = hits.map(({ p }) => {
        const pf = 100 * p.farm / p.ha, pw = 100 * p.wood / p.ha;
        return `<li tabindex="0" data-id="${p.id}" class="${p.id === selected ? "sel" : ""}">${p.name}<span class="sub">${p.place} · ${p.ha} ha · ${fmt(pf)}% farmland</span>
          <span class="bar5"><span style="width:${pf}%;background:${COL.farm}"></span><span style="width:${pw}%;background:${COL.wood}"></span></span></li>`;
      }).join("");
    };
    q.addEventListener("input", render); render();
    list.addEventListener("click", e => { const li = e.target.closest("li"); if (li) select(li.dataset.id); });
    list.addEventListener("keydown", e => { if (e.key === "Enter") { const li = e.target.closest("li"); if (li) select(li.dataset.id); } });
    return map;
  }
  function bbox(g) {
    const pts = (g.type === "Polygon" ? [g.coordinates] : g.coordinates).flat(2);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
  }
})();
