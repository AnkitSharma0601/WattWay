/* ============================================================
 * VOLT.nav — EV Charging Navigator
 * Pure HTML/CSS/JS implementation with battery-aware Dijkstra.
 * ============================================================ */

/* ------------------------------------------------------------
 * 1. CITY NETWORK DATA
 * Coordinates are in SVG viewBox coordinates (1200 x 760).
 * They roughly mirror real geography of NCR + nearby states.
 * ------------------------------------------------------------ */
const CITIES = [
  { id: "delhi",     name: "Delhi",      x: 540, y: 340, station: true  },
  { id: "noida",     name: "Noida",      x: 612, y: 372, station: true  },
  { id: "gurugram",  name: "Gurugram",   x: 488, y: 392, station: true  },
  { id: "faridabad", name: "Faridabad",  x: 568, y: 420, station: false },
  { id: "ghaziabad", name: "Ghaziabad",  x: 600, y: 312, station: true  },
  { id: "meerut",    name: "Meerut",     x: 666, y: 240, station: true  },
  { id: "panipat",   name: "Panipat",    x: 504, y: 220, station: true  },
  { id: "karnal",    name: "Karnal",     x: 462, y: 156, station: false },
  { id: "rohtak",    name: "Rohtak",     x: 392, y: 312, station: false },
  { id: "sonipat",   name: "Sonipat",    x: 504, y: 280, station: true  },
  { id: "aligarh",   name: "Aligarh",    x: 760, y: 396, station: true  },
  { id: "mathura",   name: "Mathura",    x: 632, y: 488, station: false },
  { id: "agra",      name: "Agra",       x: 696, y: 552, station: true  },
  { id: "bharatpur", name: "Bharatpur",  x: 540, y: 540, station: false },
  { id: "jaipur",    name: "Jaipur",     x: 320, y: 540, station: true  },
  { id: "ajmer",     name: "Ajmer",      x: 168, y: 580, station: true  },
  { id: "kota",      name: "Kota",       x: 332, y: 656, station: false },
  { id: "gwalior",   name: "Gwalior",    x: 832, y: 644, station: true  },
];

/* Roads as adjacency edges (a, b, distance in km). */
const ROADS = [
  ["delhi", "noida", 25],
  ["delhi", "gurugram", 32],
  ["delhi", "faridabad", 40],
  ["delhi", "ghaziabad", 28],
  ["delhi", "sonipat", 50],
  ["delhi", "rohtak", 70],
  ["noida", "ghaziabad", 22],
  ["noida", "faridabad", 35],
  ["noida", "aligarh", 130],
  ["gurugram", "faridabad", 45],
  ["gurugram", "rohtak", 75],
  ["gurugram", "jaipur", 240],
  ["faridabad", "mathura", 110],
  ["ghaziabad", "meerut", 70],
  ["meerut", "panipat", 100],
  ["meerut", "aligarh", 145],
  ["sonipat", "panipat", 50],
  ["panipat", "karnal", 35],
  ["panipat", "rohtak", 70],
  ["karnal", "sonipat", 80],
  ["rohtak", "sonipat", 55],
  ["aligarh", "mathura", 95],
  ["aligarh", "agra", 80],
  ["mathura", "agra", 55],
  ["mathura", "bharatpur", 45],
  ["bharatpur", "agra", 60],
  ["bharatpur", "jaipur", 185],
  ["jaipur", "ajmer", 135],
  ["jaipur", "kota", 240],
  ["ajmer", "kota", 200],
  ["agra", "gwalior", 120],
  ["kota", "gwalior", 280],
  ["agra", "kota", 300],
];

/* ------------------------------------------------------------
 * 2. DERIVED STRUCTURES
 * ------------------------------------------------------------ */
const cityById = Object.fromEntries(CITIES.map((c) => [c.id, c]));

/** adjacency: id -> [{ to, dist }] */
const adjacency = Object.fromEntries(CITIES.map((c) => [c.id, []]));
for (const [a, b, dist] of ROADS) {
  adjacency[a].push({ to: b, dist });
  adjacency[b].push({ to: a, dist });
}

/* ------------------------------------------------------------
 * 3. MIN-HEAP / PRIORITY QUEUE
 * Ordered by `priority` ascending. Generic, holds any payload.
 * ------------------------------------------------------------ */
class MinHeap {
  constructor() { this.data = []; }
  size() { return this.data.length; }
  push(item) {
    this.data.push(item);
    this._bubbleUp(this.data.length - 1);
  }
  pop() {
    if (this.data.length === 0) return null;
    const top = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0) {
      this.data[0] = last;
      this._sinkDown(0);
    }
    return top;
  }
  _bubbleUp(i) {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.data[parent].priority > this.data[i].priority) {
        [this.data[parent], this.data[i]] = [this.data[i], this.data[parent]];
        i = parent;
      } else break;
    }
  }
  _sinkDown(i) {
    const n = this.data.length;
    while (true) {
      const l = 2 * i + 1;
      const r = 2 * i + 2;
      let smallest = i;
      if (l < n && this.data[l].priority < this.data[smallest].priority) smallest = l;
      if (r < n && this.data[r].priority < this.data[smallest].priority) smallest = r;
      if (smallest !== i) {
        [this.data[i], this.data[smallest]] = [this.data[smallest], this.data[i]];
        i = smallest;
      } else break;
    }
  }
}

/* ------------------------------------------------------------
 * 4. CORE LOGIC: Modified Dijkstra over (city, batteryKm).
 * ------------------------------------------------------------ */

/**
 * Convert battery percent to km of range available.
 */
function calculateBatteryRange(batteryPct, maxRangeKm) {
  return (batteryPct / 100) * maxRangeKm;
}

/**
 * Battery is discretized to the nearest 5km bucket so that the
 * state space stays bounded and revisit-pruning works.
 */
function batteryBucket(km) {
  return Math.round(km / 5) * 5;
}

/**
 * Find optimal route minimizing total time (driving + charging).
 *
 * Each state is (city, batteryKmBucketed). On arrival at a charging
 * station we may "charge" up to full battery (one event); the cost is
 * `chargingTimeMin` minutes. Travel along an edge costs distance/avgSpeed
 * hours and reduces battery by distance.
 *
 * If `preferStops` is true, we add a soft penalty for each charging stop
 * so the algorithm trades a little time to make fewer stops.
 *
 * Returns:
 *   { success: true, steps: [...], totalDistance, totalTime, charging,
 *     finalBatteryPct, decisions }
 *   or { success: false, decisions }
 */
function dijkstraEV(opts) {
  const {
    sourceId,
    destId,
    initBatteryPct,
    maxRangeKm,
    chargingTimeMin,
    avgSpeedKmh,
    preferStops,
  } = opts;

  const initBatteryKm = calculateBatteryRange(initBatteryPct, maxRangeKm);
  const stopPenaltyMin = preferStops ? 25 : 0; // extra "cost" per recharge
  const decisions = []; // log of algorithm choices

  // Best time found per (city, batteryBucket)
  const best = new Map();
  // Predecessor map for path reconstruction
  // value: { fromKey, action: "travel" | "charge" | "start", edgeDist, edgeTime, charged }
  const prev = new Map();

  const startKey = `${sourceId}|${batteryBucket(initBatteryKm)}`;
  best.set(startKey, 0);
  prev.set(startKey, { fromKey: null, action: "start" });

  const heap = new MinHeap();
  heap.push({
    priority: 0,
    city: sourceId,
    batteryKm: initBatteryKm,
    key: startKey,
  });

  decisions.push({
    type: "travel",
    text: `Start at ${cityById[sourceId].name} with ${initBatteryPct}% (${initBatteryKm.toFixed(0)} km range)`,
  });

  let goalState = null;

  while (heap.size() > 0) {
    const cur = heap.pop();

    // Stale heap entry?
    if (best.get(cur.key) !== cur.priority) continue;

    if (cur.city === destId) {
      goalState = cur;
      decisions.push({
        type: "success",
        text: `Reached ${cityById[destId].name} in ${formatTime(cur.priority)}`,
      });
      break;
    }

    const city = cityById[cur.city];

    // Option A: charge to full at this city (if station and not already full)
    if (city.station && cur.batteryKm < maxRangeKm - 1) {
      const newTime = cur.priority + chargingTimeMin + stopPenaltyMin;
      const newBat = maxRangeKm;
      const newKey = `${cur.city}|${batteryBucket(newBat)}`;
      const prevBest = best.get(newKey);
      if (prevBest === undefined || newTime < prevBest) {
        best.set(newKey, newTime);
        prev.set(newKey, {
          fromKey: cur.key,
          action: "charge",
          chargingMin: chargingTimeMin,
        });
        heap.push({
          priority: newTime,
          city: cur.city,
          batteryKm: newBat,
          key: newKey,
        });
        decisions.push({
          type: "charge",
          text: `Charge at ${city.name}: +${chargingTimeMin} min → 100%`,
        });
      }
    }

    // Option B: travel to each neighbor that is reachable on current battery
    for (const edge of adjacency[cur.city]) {
      if (edge.dist > cur.batteryKm + 0.01) {
        decisions.push({
          type: "skip",
          text: `Skip ${cityById[cur.city].name}→${cityById[edge.to].name} (${edge.dist}km > ${cur.batteryKm.toFixed(0)}km left)`,
        });
        continue;
      }
      const travelMin = (edge.dist / avgSpeedKmh) * 60;
      const newTime = cur.priority + travelMin;
      const newBat = cur.batteryKm - edge.dist;
      const newKey = `${edge.to}|${batteryBucket(newBat)}`;
      const prevBest = best.get(newKey);
      if (prevBest === undefined || newTime < prevBest) {
        best.set(newKey, newTime);
        prev.set(newKey, {
          fromKey: cur.key,
          action: "travel",
          edgeDist: edge.dist,
          edgeTime: travelMin,
        });
        heap.push({
          priority: newTime,
          city: edge.to,
          batteryKm: newBat,
          key: newKey,
        });
        decisions.push({
          type: "travel",
          text: `Travel ${cityById[cur.city].name}→${cityById[edge.to].name}: ${edge.dist}km, ${formatTime(travelMin)}`,
        });
      }
    }
  }

  if (!goalState) {
    decisions.push({
      type: "fail",
      text: `No reachable route from ${cityById[sourceId].name} to ${cityById[destId].name}`,
    });
    return { success: false, decisions };
  }

  const reconstruction = reconstructPath(goalState.key, prev, maxRangeKm);

  // Backout the stop-penalty so reported times are real-world
  const stops = reconstruction.steps.filter((s) => s.action === "charge").length;
  const realTotalTime = goalState.priority - stops * stopPenaltyMin;

  return {
    success: true,
    steps: reconstruction.steps,
    totalDistance: reconstruction.totalDistance,
    totalTime: realTotalTime,
    drivingMin: reconstruction.drivingMin,
    chargingMin: reconstruction.chargingMin,
    charging: stops,
    finalBatteryPct: (goalState.batteryKm / maxRangeKm) * 100,
    decisions,
  };
}

/**
 * Walk back through `prev` to build a human-friendly step list.
 */
function reconstructPath(endKey, prev, maxRangeKm) {
  const events = [];
  let key = endKey;
  while (key !== null) {
    const p = prev.get(key);
    if (!p) break;
    const cityId = key.split("|")[0];
    events.unshift({ key, cityId, ...p });
    key = p.fromKey;
  }
  // events[0] is the start (action: "start").
  // Convert events into a clean step-by-step list, collapsing
  // consecutive (charge then travel from same city) into single visits.
  const steps = [];
  let totalDistance = 0;
  let drivingMin = 0;
  let chargingMin = 0;

  // Always include the source as first step
  steps.push({
    cityId: events[0].cityId,
    name: cityById[events[0].cityId].name,
    action: "start",
  });

  for (let i = 1; i < events.length; i++) {
    const e = events[i];
    if (e.action === "charge") {
      // mark previous step as a charge stop
      const last = steps[steps.length - 1];
      last.charged = true;
      last.chargingMin = (last.chargingMin || 0) + e.chargingMin;
      chargingMin += e.chargingMin;
    } else if (e.action === "travel") {
      totalDistance += e.edgeDist;
      drivingMin += e.edgeTime;
      steps.push({
        cityId: e.cityId,
        name: cityById[e.cityId].name,
        action: "travel",
        edgeDist: e.edgeDist,
        edgeTime: e.edgeTime,
      });
    }
  }
  // Mark last step as end
  steps[steps.length - 1].isEnd = true;
  steps[0].isStart = true;

  return { steps, totalDistance, drivingMin, chargingMin };
}

/* ------------------------------------------------------------
 * 5. UI RENDERING
 * ------------------------------------------------------------ */
const $ = (sel) => document.querySelector(sel);
const svgNS = "http://www.w3.org/2000/svg";

/** Populate dropdowns and headline counters */
function populateSelectors() {
  const sourceSel = $("#source");
  const destSel = $("#destination");
  for (const c of CITIES) {
    const o1 = document.createElement("option");
    o1.value = c.id;
    o1.textContent = c.name + (c.station ? " ⚡" : "");
    sourceSel.appendChild(o1);
    destSel.appendChild(o1.cloneNode(true));
  }
  sourceSel.value = "delhi";
  destSel.value = "jaipur";
  $("#header-cities").textContent = CITIES.length;
  $("#header-stations").textContent = CITIES.filter((c) => c.station).length;
}

/** Build the SVG network map */
function renderGraph() {
  const svg = $("#map");
  svg.innerHTML = "";

  // Defs: gradients
  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML = `
    <linearGradient id="routeGradient" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7ff04a"/>
      <stop offset="50%" stop-color="#5dd62c"/>
      <stop offset="100%" stop-color="#337418"/>
    </linearGradient>`;
  svg.appendChild(defs);

  // Edges layer (subtle straight road network)
  const edgeLayer = document.createElementNS(svgNS, "g");
  edgeLayer.setAttribute("id", "edges");
  svg.appendChild(edgeLayer);

  // Edge labels layer
  const labelLayer = document.createElementNS(svgNS, "g");
  labelLayer.setAttribute("id", "edge-labels");
  svg.appendChild(labelLayer);

  // Route overlay layer (zigzag highlighted path drawn above edges)
  const routeLayer = document.createElementNS(svgNS, "g");
  routeLayer.setAttribute("id", "route-layer");
  svg.appendChild(routeLayer);

  // Node layer (cities + push pins)
  const nodeLayer = document.createElementNS(svgNS, "g");
  nodeLayer.setAttribute("id", "nodes");
  svg.appendChild(nodeLayer);

  // Draw edges
  for (const [a, b, dist] of ROADS) {
    const A = cityById[a];
    const B = cityById[b];
    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", A.x);
    line.setAttribute("y1", A.y);
    line.setAttribute("x2", B.x);
    line.setAttribute("y2", B.y);
    line.setAttribute("class", "edge");
    line.dataset.from = a;
    line.dataset.to = b;
    line.dataset.dist = dist;
    edgeLayer.appendChild(line);

    // Label (hidden by default)
    const text = document.createElementNS(svgNS, "text");
    text.setAttribute("x", (A.x + B.x) / 2);
    text.setAttribute("y", (A.y + B.y) / 2 - 4);
    text.setAttribute("class", "edge-label");
    text.dataset.from = a;
    text.dataset.to = b;
    text.textContent = `${dist}km`;
    labelLayer.appendChild(text);
  }

  // Draw nodes
  for (const c of CITIES) {
    const g = document.createElementNS(svgNS, "g");
    g.setAttribute("class", `node-group ${c.station ? "station" : ""}`);
    g.setAttribute("transform", `translate(${c.x}, ${c.y})`);
    g.dataset.id = c.id;

    if (c.station) {
      // Soft ground shadow under the pin tip
      const shadow = document.createElementNS(svgNS, "ellipse");
      shadow.setAttribute("class", "pin-shadow");
      shadow.setAttribute("cx", 0);
      shadow.setAttribute("cy", 2);
      shadow.setAttribute("rx", 6);
      shadow.setAttribute("ry", 2);
      g.appendChild(shadow);

      // Push-pin teardrop body — tip at (0,0), bulb above
      const pin = document.createElementNS(svgNS, "path");
      pin.setAttribute("class", "pin-body");
      pin.setAttribute(
        "d",
        "M 0 0 C -7 -7 -14 -13 -14 -20 C -14 -28 -7 -34 0 -34 C 7 -34 14 -28 14 -20 C 14 -13 7 -7 0 0 Z",
      );
      g.appendChild(pin);

      // Inner white circle (the head of the pin)
      const head = document.createElementNS(svgNS, "circle");
      head.setAttribute("class", "pin-head");
      head.setAttribute("cx", 0);
      head.setAttribute("cy", -22);
      head.setAttribute("r", 7.5);
      g.appendChild(head);

      // Lightning bolt icon centered in the head
      const bolt = document.createElementNS(svgNS, "path");
      bolt.setAttribute("class", "pin-icon");
      bolt.setAttribute(
        "d",
        "M 1.2 -27 L -3.2 -21.4 L -0.6 -21.4 L -1.6 -17 L 2.8 -22.6 L 0.2 -22.6 L 1.2 -27 Z",
      );
      g.appendChild(bolt);
    } else {
      // Plain city dot
      const circle = document.createElementNS(svgNS, "circle");
      circle.setAttribute("class", "node-circle");
      circle.setAttribute("r", 6);
      g.appendChild(circle);
    }

    const label = document.createElementNS(svgNS, "text");
    label.setAttribute("class", "node-label");
    label.setAttribute("y", c.station ? 18 : 22);
    label.textContent = c.name;
    g.appendChild(label);

    // Tooltip handlers
    g.addEventListener("mouseenter", (e) => showTooltip(c, e));
    g.addEventListener("mousemove", (e) => moveTooltip(e));
    g.addEventListener("mouseleave", hideTooltip);
    g.addEventListener("click", (ev) => {
      // Click on a node to set as source (default) or destination (Shift+click)
      const sourceSel = $("#source");
      const destSel = $("#destination");
      if (sourceSel.value === c.id || destSel.value === c.id) return;
      if (ev.shiftKey) {
        destSel.value = c.id;
      } else {
        sourceSel.value = c.id;
      }
      sourceSel.dispatchEvent(new Event("change"));
    });

    nodeLayer.appendChild(g);
  }
}

function showTooltip(c, e) {
  const tt = $("#map-tooltip");
  const neighbors = adjacency[c.id]
    .map((n) => `${cityById[n.to].name} ${n.dist}km`)
    .slice(0, 4)
    .join(" · ");
  tt.innerHTML = `
    <h4>${c.name}</h4>
    ${c.station ? `<span class="tt-tag">⚡ Charging station</span>` : ""}
    <div class="tt-meta">${adjacency[c.id].length} connections</div>
    <div class="tt-meta" style="color: var(--text-dim); margin-top:6px">${neighbors}</div>
  `;
  tt.hidden = false;
  moveTooltip(e);

  // Fade nearby edge labels in
  document.querySelectorAll(`.edge-label[data-from="${c.id}"], .edge-label[data-to="${c.id}"]`).forEach((el) => {
    el.classList.add("visible");
  });
}

function moveTooltip(e) {
  const tt = $("#map-tooltip");
  const wrap = $("#map-wrap").getBoundingClientRect();
  tt.style.left = e.clientX - wrap.left + "px";
  tt.style.top = e.clientY - wrap.top + "px";
}

function hideTooltip() {
  $("#map-tooltip").hidden = true;
  document.querySelectorAll(".edge-label.visible").forEach((el) => el.classList.remove("visible"));
}

/* ------------------------------------------------------------
 * 7. UI UPDATE FROM RESULT
 * ------------------------------------------------------------ */
/**
 * Build a winding (zigzag) SVG path between two points.
 * Adds a few perpendicular wiggles so the route looks like a real road
 * instead of a perfectly straight line.
 */
function zigzagPath(ax, ay, bx, by, seed) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 8) return `M ${ax} ${ay} L ${bx} ${by}`;
  const nx = -dy / len; // perpendicular unit vector
  const ny = dx / len;
  const segs = Math.max(5, Math.round(len / 28));
  const amp = Math.min(16, Math.max(5, len * 0.06));
  let d = `M ${ax} ${ay}`;
  for (let i = 1; i < segs; i++) {
    const t = i / segs;
    const baseX = ax + dx * t;
    const baseY = ay + dy * t;
    // smoothly fade wiggle near the endpoints, mix two sin frequencies
    const taper = Math.sin(t * Math.PI);
    const wave =
      (Math.sin(t * Math.PI * 3 + (seed % 7)) * 0.7 +
        Math.sin(t * Math.PI * 6 + (seed % 5)) * 0.3) *
      amp *
      taper;
    const px = baseX + nx * wave;
    const py = baseY + ny * wave;
    d += ` L ${px.toFixed(1)} ${py.toFixed(1)}`;
  }
  d += ` L ${bx} ${by}`;
  return d;
}

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

let lastTrip = null;
let cancelActiveTrip = null;

function updateUI(opts, result) {
  const statusPill = $("#status-pill");
  const empty = $("#result-empty");
  const content = $("#result-content");
  const tripBtn = $("#start-trip-btn");

  // Cancel any running trip animation and remove its marker
  if (cancelActiveTrip) { cancelActiveTrip(); cancelActiveTrip = null; }
  document.getElementById("trip-marker")?.remove();
  if (tripBtn) {
    tripBtn.classList.remove("running");
    const lbl = tripBtn.querySelector(".trip-btn-label");
    if (lbl) lbl.textContent = "Start trip simulation";
  }

  // Reset map
  document.querySelectorAll(".edge").forEach((el) => {
    el.classList.remove("dim");
  });
  document.querySelectorAll(".node-group").forEach((el) => {
    el.classList.remove("in-route", "start", "end");
  });
  const routeLayer = document.getElementById("route-layer");
  if (routeLayer) routeLayer.innerHTML = "";

  if (!result.success) {
    statusPill.textContent = "Not possible";
    statusPill.className = "status-pill fail";
    empty.hidden = false;
    content.hidden = true;
    if (tripBtn) tripBtn.disabled = true;
    lastTrip = null;
    empty.innerHTML = `
      <div class="empty-icon" style="color: var(--red); opacity:.8">
        <svg viewBox="0 0 24 24" width="32" height="32"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2" fill="none"/><line x1="8" y1="8" x2="16" y2="16" stroke="currentColor" stroke-width="2"/><line x1="16" y1="8" x2="8" y2="16" stroke="currentColor" stroke-width="2"/></svg>
      </div>
      <p><strong style="color: var(--red)">No route possible.</strong><br/>Try increasing battery, range, or pick another destination.</p>
    `;
    return;
  }

  // Success
  statusPill.textContent = "Success";
  statusPill.className = "status-pill success";
  empty.hidden = true;
  content.hidden = false;

  // Metrics
  $("#m-distance").textContent = Math.round(result.totalDistance);
  $("#m-time").textContent = (result.totalTime / 60).toFixed(1);
  $("#m-stops").textContent = result.charging;
  $("#m-battery").textContent = Math.round(result.finalBatteryPct);

  // Time breakdown bar
  const total = result.drivingMin + result.chargingMin || 1;
  const drivePct = (result.drivingMin / total) * 100;
  const chargePct = (result.chargingMin / total) * 100;
  $("#bar-drive").style.width = drivePct + "%";
  $("#bar-charge").style.width = chargePct + "%";
  $("#t-drive").textContent = formatTime(result.drivingMin);
  $("#t-charge").textContent = formatTime(result.chargingMin);

  // Path step list
  const ol = $("#path-steps");
  ol.innerHTML = "";
  result.steps.forEach((step, i) => {
    const li = document.createElement("li");
    let cls = "path-step";
    if (step.isStart) cls += " start";
    if (step.isEnd) cls += " end";
    if (step.charged && !step.isStart && !step.isEnd) cls += " charge";
    li.className = cls;
    li.style.animationDelay = i * 60 + "ms";
    const tag = step.charged && !step.isEnd
      ? '<span class="step-tag">⚡ charge</span>'
      : "";
    const meta = step.edgeDist
      ? `<span class="step-meta">${step.edgeDist}km · ${formatTime(step.edgeTime)}</span>`
      : step.isStart
      ? '<span class="step-meta">start</span>'
      : '<span class="step-meta">arrive</span>';
    li.innerHTML = `<span class="step-name">${step.name}${tag}</span>${meta}`;
    ol.appendChild(li);
  });

  // Highlight route on map
  const routeIds = result.steps.map((s) => s.cityId);
  // Dim every underlying road so the zigzag route stands out
  document.querySelectorAll(".edge").forEach((el) => el.classList.add("dim"));

  // Build zigzag overlay paths between consecutive route cities
  const routeLayerEl = document.getElementById("route-layer");
  routeLayerEl.innerHTML = "";
  let cumDelay = 0;
  for (let i = 0; i < routeIds.length - 1; i++) {
    const A = cityById[routeIds[i]];
    const B = cityById[routeIds[i + 1]];
    if (!A || !B) continue;
    const seed = hashStr(`${A.id}-${B.id}`);
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("class", "route-path");
    path.setAttribute("d", zigzagPath(A.x, A.y, B.x, B.y, seed));
    path.setAttribute("pathLength", "1");
    path.style.animationDelay = cumDelay + "ms";
    routeLayerEl.appendChild(path);
    cumDelay += 220;
  }

  // Mark route nodes
  routeIds.forEach((id, i) => {
    const node = document.querySelector(`.node-group[data-id="${id}"]`);
    if (!node) return;
    node.classList.add("in-route");
    if (i === 0) node.classList.add("start");
    if (i === routeIds.length - 1) node.classList.add("end");
  });

  // Enable trip simulator button
  lastTrip = { opts, result };
  if (tripBtn) tripBtn.disabled = false;
}

/* ------------------------------------------------------------
 * 7b. TRIP SIMULATION
 * ------------------------------------------------------------ */
function runTripSimulation() {
  if (!lastTrip) return;
  if (cancelActiveTrip) { cancelActiveTrip(); cancelActiveTrip = null; }

  const { opts, result } = lastTrip;
  const svg = $("#map");
  const paths = Array.from(document.querySelectorAll("#route-layer .route-path"));
  if (paths.length === 0) return;

  // Make sure each route path is fully drawn so getTotalLength is reliable
  paths.forEach((p) => { p.style.strokeDasharray = "none"; p.style.opacity = "1"; });

  // Remove any prior marker
  document.getElementById("trip-marker")?.remove();

  // Build marker (ring + dot + lightning bolt)
  const marker = document.createElementNS(svgNS, "g");
  marker.setAttribute("id", "trip-marker");
  marker.setAttribute("class", "trip-marker");

  const ring = document.createElementNS(svgNS, "circle");
  ring.setAttribute("class", "trip-marker-ring");
  ring.setAttribute("r", "14");
  marker.appendChild(ring);

  const dot = document.createElementNS(svgNS, "circle");
  dot.setAttribute("class", "trip-marker-dot");
  dot.setAttribute("r", "9");
  marker.appendChild(dot);

  const bolt = document.createElementNS(svgNS, "path");
  bolt.setAttribute("class", "trip-marker-bolt");
  bolt.setAttribute("d", "M 0.8 -5 L -2.2 0.4 L 0 0.4 L -1 4.5 L 2.4 -1 L 0.4 -1 Z");
  marker.appendChild(bolt);

  // Place at start
  const startPt = paths[0].getPointAtLength(0);
  marker.setAttribute("transform", `translate(${startPt.x}, ${startPt.y})`);
  svg.appendChild(marker);

  // UI references
  const tripBtn = $("#start-trip-btn");
  const lbl = tripBtn.querySelector(".trip-btn-label");
  const batteryVal = $("#battery-val");
  let curBattery = opts.initBatteryPct;

  tripBtn.classList.add("running");
  lbl.textContent = "Driving…";

  let cancelled = false;
  cancelActiveTrip = () => {
    cancelled = true;
    document.getElementById("trip-marker")?.remove();
    document.querySelectorAll(".path-step").forEach((el) => el.classList.remove("current"));
  };

  function setBattery(p) {
    p = Math.max(0, Math.min(100, p));
    curBattery = p;
    batteryVal.textContent = Math.round(p) + "%";
    setBatteryIndicator(p);
  }
  setBattery(opts.initBatteryPct);

  function highlightStep(idx) {
    document.querySelectorAll(".path-step").forEach((el, i) => {
      el.classList.toggle("current", i === idx);
    });
  }

  function tween(duration, onFrame) {
    return new Promise((resolve) => {
      const start = performance.now();
      function frame(now) {
        if (cancelled) { resolve(); return; }
        const t = Math.min(1, (now - start) / duration);
        onFrame(t);
        if (t < 1) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  async function chargeAt(stationName) {
    marker.classList.add("charging");
    lbl.textContent = `Charging at ${stationName}…`;
    const startBat = curBattery;
    await tween(1100, (t) => setBattery(startBat + (100 - startBat) * t));
    marker.classList.remove("charging");
    if (!cancelled) lbl.textContent = "Driving…";
  }

  (async () => {
    const steps = result.steps;
    highlightStep(0);
    for (let i = 0; i < steps.length - 1; i++) {
      if (cancelled) return;
      const from = steps[i];
      const to = steps[i + 1];
      const path = paths[i];
      if (!path) continue;

      // Charge at this stop before continuing (only mid-route stations marked charged)
      if (from.charged && !from.isStart && !from.isEnd) {
        await chargeAt(from.name);
        if (cancelled) return;
      }

      highlightStep(i + 1);
      const len = path.getTotalLength();
      const segKm = to.edgeDist || 0;
      const drainTotal = (segKm / opts.maxRangeKm) * 100;
      const startBat = curBattery;
      // Pace: ~12ms per km, clamped for tiny/long hops
      const duration = Math.max(700, Math.min(2400, segKm * 12));

      await tween(duration, (t) => {
        const pt = path.getPointAtLength(len * t);
        marker.setAttribute("transform", `translate(${pt.x}, ${pt.y})`);
        setBattery(startBat - drainTotal * t);
      });
    }
    if (cancelled) return;
    document.querySelectorAll(".path-step").forEach((el) => el.classList.remove("current"));
    tripBtn.classList.remove("running");
    lbl.textContent = "Replay trip simulation";
    cancelActiveTrip = null;
  })();
}

/* ------------------------------------------------------------
 * 8. UTILITIES
 * ------------------------------------------------------------ */
function formatTime(min) {
  if (min < 60) return Math.round(min) + " min";
  const h = Math.floor(min / 60);
  const m = Math.round(min - h * 60);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function setBatteryIndicator(pct) {
  const fill = $("#battery-fill");
  fill.style.width = pct + "%";
  fill.classList.remove("low", "mid");
  if (pct < 25) fill.classList.add("low");
  else if (pct < 60) fill.classList.add("mid");
}

/* ------------------------------------------------------------
 * 9. EVENT WIRING
 * ------------------------------------------------------------ */
function wireUp() {
  const battery = $("#battery");
  const batteryVal = $("#battery-val");
  battery.addEventListener("input", () => {
    batteryVal.textContent = battery.value + "%";
    setBatteryIndicator(Number(battery.value));
  });
  setBatteryIndicator(Number(battery.value));

  $("#swap-btn").addEventListener("click", () => {
    const s = $("#source");
    const d = $("#destination");
    [s.value, d.value] = [d.value, s.value];
  });

  const sw = $("#prefer-stops");
  sw.addEventListener("click", () => {
    const next = sw.getAttribute("aria-pressed") !== "true";
    sw.setAttribute("aria-pressed", String(next));
  });

  $("#find-btn").addEventListener("click", onFindRoute);

  const tripBtn = $("#start-trip-btn");
  if (tripBtn) {
    tripBtn.disabled = true;
    tripBtn.addEventListener("click", () => {
      if (!lastTrip) return;
      runTripSimulation();
    });
  }
}

function onFindRoute() {
  const source = $("#source").value;
  const dest = $("#destination").value;
  const initBatteryPct = Number($("#battery").value);
  const maxRangeKm = Number($("#range").value);
  const chargingTimeMin = Number($("#charge-time").value);
  const avgSpeedKmh = Number($("#avg-speed").value);
  const preferStops = $("#prefer-stops").getAttribute("aria-pressed") === "true";

  if (source === dest) {
    flashError("Source and destination must differ.");
    return;
  }
  if (!Number.isFinite(maxRangeKm) || maxRangeKm < 50) {
    flashError("Max range must be at least 50 km.");
    return;
  }
  if (!Number.isFinite(avgSpeedKmh) || avgSpeedKmh < 30) {
    flashError("Average speed must be at least 30 km/h.");
    return;
  }

  const loader = $("#map-loader");
  loader.hidden = false;
  $("#status-pill").textContent = "Computing…";
  $("#status-pill").className = "status-pill computing";
  $("#find-btn").disabled = true;

  // Brief delay to let the loader appear (purely cosmetic)
  setTimeout(() => {
    const result = dijkstraEV({
      sourceId: source,
      destId: dest,
      initBatteryPct,
      maxRangeKm,
      chargingTimeMin,
      avgSpeedKmh,
      preferStops,
    });
    updateUI(
      { source, dest, initBatteryPct, maxRangeKm, chargingTimeMin, avgSpeedKmh, preferStops },
      result
    );
    loader.hidden = true;
    $("#find-btn").disabled = false;
    // Smooth scroll to result on small viewports
    if (window.innerWidth < 1080) {
      $("#result-panel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, 220);
}

function flashError(text) {
  const pill = $("#status-pill");
  pill.textContent = text;
  pill.className = "status-pill fail";
  setTimeout(() => {
    pill.textContent = "Idle";
    pill.className = "status-pill";
  }, 2400);
}

/* ------------------------------------------------------------
 * 10. BOOT
 * ------------------------------------------------------------ */
document.addEventListener("DOMContentLoaded", () => {
  populateSelectors();
  renderGraph();
  wireUp();
});
