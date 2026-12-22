import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const $ = (selector) => document.querySelector(selector);
const canvas = $("#scene");
const tip = $("#tip");
const light = matchMedia("(prefers-color-scheme: light)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(pointer: coarse)").matches;

const COLORS = {
  dark: ["#21262d", "#7a470d", "#b56a11", "#ec9320", "#ffcf70"],
  light: ["#e4e8ec", "#ffdf9e", "#ffc04d", "#e0861a", "#a4500a"],
};
// Day numbers on top of the bars, one colour for each bar colour.
const INK = {
  dark: ["#8b949e", "#ffffff", "#ffffff", "#2b1703", "#2b1703"],
  light: ["#59636e", "#2b1703", "#2b1703", "#2b1703", "#ffffff"],
};
const MAX_HEIGHT = 9;
const BASE_HEIGHT = 0.18;
// Lower bars in the calendar, so that they do not hide the numbers behind.
const MONTH_HEIGHT = 1.8;
// Changing the period: the old bars sink, then the new ones grow in a wave.
const SINK_TIME = 550;
const GROW_TIME = 2800;
const FLIGHT_TIME = 1500;
const ease = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const GAP = 1.16;

const number = (n) => n.toLocaleString("en");
const count = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
const utc = (options) => new Intl.DateTimeFormat("en", { timeZone: "UTC", ...options });
const longDate = utc({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDate = utc({ day: "numeric", month: "long" });
const monthName = utc({ month: "short" });
const fullMonth = utc({ month: "long", year: "numeric" });
const DAY = 864e5;
// Weeks start on Monday in the calendar, unlike in the GitHub graph.
const mondayFirst = (d) => (d.weekday + 6) % 7;
const mondayOf = (d) => d.date.getTime() - mondayFirst(d) * DAY;
const monthKey = (d) => d.iso.slice(0, 7);

const fail = (text) => {
  $("#message").textContent = text;
  $("#message").hidden = false;
  $(".zoom").hidden = $("#hint").hidden = true;
};

const load = async () => {
  const reply = await fetch("data.json", { cache: "no-cache" });
  if (!reply.ok) throw new Error(`data.json: ${reply.status}`);
  const data = await reply.json();
  const first = new Date(`${data.days[0][0]}T00:00Z`);
  const offset = first.getUTCDay();
  const days = data.days.map(([iso, value, level], i) => ({
    iso,
    value,
    level,
    date: new Date(`${iso}T00:00Z`),
    week: Math.floor((i + offset) / 7),
    weekday: (i + offset) % 7,
    repos: data.repos[iso] ?? [],
  }));
  return { ...data, days };
};

const showStats = (days) => {
  const total = days.reduce((sum, d) => sum + d.value, 0);
  const best = days.reduce((a, b) => (b.value > a.value ? b : a));
  let run = 0;
  let longest = 0;
  for (const d of days) {
    run = d.value ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const rows = [
    ["contributions", number(total)],
    ["active days", `${days.filter((d) => d.value).length} of ${days.length}`],
    [
      best.value ? `best day, ${shortDate.format(best.date)}` : "best day",
      number(best.value),
    ],
    ["longest streak", count(longest, "day")],
  ];
  $("#stats").replaceChildren(
    ...rows.map(([name, value]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = name;
      dd.textContent = value;
      row.append(dt, dd);
      return row;
    }),
  );
};

const start = (data) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  // At least two samples per pixel: on an ordinary monitor the slanted edges
  // and the labels look blurred without it.
  const sharpen = () => renderer.setPixelRatio(Math.min(3, Math.max(2, devicePixelRatio)));
  sharpen();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 600);
  scene.add(new THREE.HemisphereLight("#ffffff", "#6b5d4c", 1.7));
  const sun = new THREE.DirectionalLight("#fff3dd", 2.6);
  sun.position.set(-14, 30, 22);
  scene.add(sun);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !calm.matches;
  controls.maxPolarAngle = Math.PI / 2 - 0.06;
  controls.minDistance = 7;
  // Zoom is done below: the built-in one jumps and has no inertia.
  controls.enableZoom = false;

  const lastWeek = data.days.at(-1).week;
  const maxValue = Math.max(1, ...data.days.map((d) => d.value));
  const active = data.days.map((d) => d.value).filter(Boolean).sort((a, b) => a - b);
  // Quiet days stay visible next to the busiest ones.
  const heightOf = (d) =>
    BASE_HEIGHT +
    (month ? MONTH_HEIGHT * (d.value / monthMax) : MAX_HEIGHT * (d.value / maxValue) ** 0.6);

  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.7 });
  const bars = new THREE.InstancedMesh(geometry, material, data.days.length + 31);
  bars.frustumCulled = false;
  scene.add(bars);
  const labels = new THREE.Group();
  scene.add(labels);

  // Whole months only: the first one in the data usually starts in the middle.
  const months = [
    ...new Set(data.days.filter((d) => d.date.getUTCDate() === 1).map(monthKey)),
  ];
  if (!months.length) months.push(monthKey(data.days.at(-1)));
  let month = null; // "2026-12" while the calendar is open
  let monthMax = 1;
  let rows = 1;
  let shown = [];
  let selected = -1;
  let grownAt = 0;
  let growing = true;
  let sinkingSince = 0;
  let goal = null; // the period that was asked for, while the old one sinks
  let changed = () => true; // days that are not in both periods
  const raised = []; // how far each bar has grown, 0 to 1
  const spreadOut = []; // the same for the size of its tile
  // How much zoom is still to be played, as a logarithm of the distance.
  let zoomLeft = 0;
  let dirty = true;
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const palette = () => COLORS[light.matches ? "light" : "dark"];
  const rowOf = (d) => Math.round((mondayOf(d) - mondayOf(shown[0])) / (7 * DAY));
  const place = (d) =>
    month
      ? { x: (mondayFirst(d) - 3) * GAP, z: (rowOf(d) - (rows - 1) / 2) * GAP }
      : { x: (d.week - (shown[0].week + lastWeek) / 2) * GAP, z: (d.weekday - 3) * GAP };

  const paint = () => {
    shown.forEach((d, i) => {
      color.set(palette()[d.level]);
      if (i === selected) color.lerp(new THREE.Color(light.matches ? "#1f2328" : "#ffffff"), 0.55);
      bars.setColorAt(i, color);
    });
    bars.instanceColor.needsUpdate = true;
    dirty = true;
  };

  const stand = (i, up, tile) => {
    const d = shown[i];
    const { x, z } = place(d);
    const height = Math.max(0.001, BASE_HEIGHT * tile + (heightOf(d) - BASE_HEIGHT) * up);
    const side = Math.max(0.001, tile);
    matrix.makeScale(side, height, side).setPosition(x, 0, z);
    bars.setMatrixAt(i, matrix);
    if (numbers[i]) numbers[i].position.y = height + 0.01;
  };
  const stood = (visible) => {
    for (const plate of labels.children) {
      plate.material.opacity = visible * (plate.userData.opacity ?? 1);
    }
    bars.instanceMatrix.needsUpdate = true;
    bars.computeBoundingSphere();
    dirty = true;
  };
  const grow = (progress) => {
    const weeks = lastWeek - shown[0].week + 1;
    shown.forEach((d, i) => {
      const delay = month ? rowOf(d) * 0.08 : ((d.week - shown[0].week) / weeks) * 0.5;
      const t = Math.min(1, Math.max(0, (progress - delay) / 0.5));
      raised[i] = ease(t);
      spreadOut[i] = changed(d) ? ease(Math.min(1, t * 2.5)) : 1;
      stand(i, raised[i], spreadOut[i]);
    });
    stood(ease(Math.min(1, progress * 2.5)));
  };
  const sink = (progress) => {
    const left = 1 - ease(progress);
    shown.forEach((d, i) => stand(i, raised[i] * left, spreadOut[i] * (changed(d) ? left : 1)));
    stood(left);
  };

  const label = (text, x, z, align, ink) => {
    const centred = align === "center";
    const picture = document.createElement("canvas");
    picture.width = centred ? 256 : 512;
    picture.height = 256;
    const pen = picture.getContext("2d");
    pen.scale(2, 2);
    pen.font = `800 ${centred ? 62 : 69}px Nunito, sans-serif`;
    pen.fillStyle = ink ?? getComputedStyle(document.body).getPropertyValue("--muted");
    pen.textBaseline = "middle";
    pen.textAlign = align;
    pen.fillText(text, { left: 4, center: 64, right: 252 }[align], 66);
    const texture = new THREE.CanvasTexture(picture);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const plate = new THREE.Mesh(
      centred ? new THREE.PlaneGeometry(1, 1) : new THREE.PlaneGeometry(3.2, 1.6),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    plate.rotation.x = -Math.PI / 2;
    plate.position.set(x + { left: 1.6, center: 0, right: -1.6 }[align], 0.02, z);
    labels.add(plate);
    return plate;
  };

  let numbers = [];
  const drawLabels = () => {
    for (const plate of labels.children) {
      plate.geometry.dispose();
      plate.material.map.dispose();
      plate.material.dispose();
    }
    labels.clear();
    numbers = [];
    dirty = true;
    if (month) {
      const inks = INK[light.matches ? "light" : "dark"];
      ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach((name, i) =>
        label(name, (i - 3) * GAP, (rows / 2 + 0.35) * GAP, "center"),
      );
      numbers = shown.map((d) => {
        const { x, z } = place(d);
        const plate = label(String(d.date.getUTCDate()), x, z, "center", inks[d.level]);
        plate.position.y = heightOf(d) + 0.01;
        if (d.future) plate.userData.opacity = 0.5;
        return plate;
      });
      return;
    }
    let current = -1;
    let lastLabel = -9;
    for (const d of shown) {
      if (d.date.getUTCMonth() === current) continue;
      current = d.date.getUTCMonth();
      if (d.week - lastLabel < 3) continue;
      lastLabel = d.week;
      label(monthName.format(d.date), place(d).x - 0.5, 4.7 * GAP, "left");
    }
    const left = place(shown[0]).x - 0.8;
    for (const [name, weekday] of [["Mon", 1], ["Wed", 3], ["Fri", 5]]) {
      label(name, left, (weekday - 3) * GAP, "right");
    }
  };

  // Half the size of the graph on the ground.
  const halfSize = () =>
    month
      ? { x: 3.5 * GAP, z: (rows / 2) * GAP }
      : { x: ((lastWeek - shown[0].week + 1) * GAP) / 2, z: 3.5 * GAP };

  // Centres the whole period and fits it into a window of any shape.
  let flight = null;
  const resetView = (smooth = false) => {
    const from = { position: camera.position.clone(), target: controls.target.clone() };
    zoomLeft = 0;
    const half = halfSize();
    const [xs0, zs0] = month
      ? [[-half.x, half.x], [-half.z, half.z + 0.9 * GAP]]
      : [[-half.x - 3, half.x], [-4 * GAP, 5.4 * GAP]];
    const top = Math.max(...shown.map(heightOf));
    const corners = xs0.flatMap((x) =>
      [0, top].flatMap((y) => zs0.map((z) => new THREE.Vector3(x, y, z))),
    );
    // The calendar is seen from the front and higher, to read it like a page.
    const direction = (
      month ? new THREE.Vector3(-0.05, 1, 0.42) : new THREE.Vector3(-0.42, 0.62, 0.86)
    ).normalize();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const spot = new THREE.Vector3();
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    let distance = 60;
    controls.target.set(0, 0, 0);
    for (let i = 0; i < 12; i++) {
      camera.position.copy(direction).multiplyScalar(distance).add(controls.target);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld();
      const xs = [];
      const ys = [];
      for (const corner of corners) {
        spot.copy(corner).project(camera);
        xs.push(spot.x);
        ys.push(spot.y);
      }
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      controls.target
        .addScaledVector(right, ((x0 + x1) / 2) * distance * tan * camera.aspect)
        .addScaledVector(up, ((y0 + y1) / 2) * distance * tan);
      distance *= Math.max((x1 - x0) / 1.86, (y1 - y0) / 1.6);
    }
    camera.position.copy(direction).multiplyScalar(distance).add(controls.target);
    controls.maxDistance = distance * 2;
    flight = null;
    if (smooth && !calm.matches) {
      const to = { position: camera.position.clone(), target: controls.target.clone() };
      flight = { from, to, startedAt: performance.now() };
      camera.position.copy(from.position);
      controls.target.copy(from.target);
    }
    controls.update();
    dirty = true;
  };
  const fly = (now) => {
    if (!flight) return;
    const t = Math.min(1, (now - flight.startedAt) / FLIGHT_TIME);
    const eased = ease(t);
    camera.position.lerpVectors(flight.from.position, flight.to.position, eased);
    controls.target.lerpVectors(flight.from.target, flight.to.target, eased);
    if (t === 1) flight = null;
    dirty = true;
  };

  const showTip = () => {
    const d = shown[selected];
    if (!d) return (tip.hidden = true);
    const lines = [];
    const add = (tag, text, parent = lines) => {
      const el = document.createElement(tag);
      el.textContent = text;
      parent.push?.(el) ?? parent.append(el);
      return el;
    };
    add("b", d.value ? count(d.value, "contribution") : "No contributions");
    add("span", longDate.format(d.date));
    if (d.value) {
      const lower = active.filter((v) => v < d.value).length;
      const share = Math.round((lower / active.length) * 100);
      add(
        "span",
        d.value === maxValue
          ? "The most active day of the year"
          : `More than on ${share}% of active days`,
      );
    }
    const week = data.days.filter((x) =>
      month ? mondayOf(x) === mondayOf(d) : x.week === d.week,
    );
    add("span", `Week total: ${number(week.reduce((sum, x) => sum + x.value, 0))}`);
    const known = d.repos.reduce((sum, [, n]) => sum + n, 0);
    if (known && known <= d.value) {
      const list = document.createElement("ul");
      const item = (name, n) => {
        const li = document.createElement("li");
        const value = document.createElement("i");
        value.textContent = number(n);
        li.append(name, value);
        list.append(li);
      };
      d.repos.slice(0, 4).forEach(([name, n]) => item(name, n));
      const rest = d.value - d.repos.slice(0, 4).reduce((sum, [, n]) => sum + n, 0);
      if (rest) item("other", rest);
      lines.push(list);
    }
    tip.replaceChildren(...lines);
    tip.hidden = false;
    moveTip();
  };

  const point = new THREE.Vector3();
  const moveTip = () => {
    const d = shown[selected];
    if (!d || tip.hidden) return;
    const { x, z } = place(d);
    point.set(x, heightOf(d), z).project(camera);
    const { clientWidth: w, clientHeight: h } = canvas;
    const px = ((point.x + 1) / 2) * w;
    const py = ((1 - point.y) / 2) * h;
    const left = Math.min(w - tip.offsetWidth - 8, Math.max(8, px - tip.offsetWidth / 2));
    const above = py - tip.offsetHeight - 14;
    const top = above >= 8 ? above : Math.min(h - tip.offsetHeight - 8, py + 18);
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(8, top))}px)`;
  };

  const select = (index) => {
    if (shown[index]?.future) index = -1;
    if (index === selected) return;
    selected = index;
    paint();
    showTip();
  };

  const monthDays = (key) => {
    const days = data.days.filter((d) => monthKey(d) === key);
    // The rest of the current month is drawn as empty tiles.
    for (let last = days.at(-1); ; last = days.at(-1)) {
      const date = new Date(last.date.getTime() + DAY);
      const iso = date.toISOString().slice(0, 10);
      if (!iso.startsWith(key)) return days;
      days.push({ iso, date, weekday: date.getUTCDay(), value: 0, level: 0, repos: [], future: true });
    }
  };

  // Takes "53", "26" or "13" weeks, or a month such as "2026-12".
  const setRange = (range) => {
    const key = range.includes("-") ? range : null;
    const days = key
      ? monthDays(key)
      : data.days.filter((d) => d.week > lastWeek - Number(range));
    selected = -1;
    tip.hidden = true;
    showStats(days.filter((d) => !d.future));
    $("#month").hidden = !key;
    if (key) {
      $("#month-name").textContent = fullMonth.format(days[0].date);
      $("#earlier").disabled = key === months[0];
      $("#later").disabled = key === months.at(-1);
    }
    for (const button of document.querySelectorAll("[data-range]")) {
      button.setAttribute("aria-pressed", String(button.dataset.range === (key ? "month" : range)));
    }
    const again = Boolean(goal);
    goal = { key, days };
    const both = new Set(key || month ? [] : days.map((d) => d.iso));
    const before = new Set(shown.map((d) => d.iso));
    changed = (d) => !both.has(d.iso) || !before.has(d.iso);
    if (!shown.length || calm.matches) {
      arrive();
    } else if (!again) {
      growing = false;
      sinkingSince = performance.now();
    }
    paint();
  };
  const arrive = () => {
    const first = !shown.length;
    const layout = month;
    const oldX = first ? 0 : place(data.days.at(-1)).x;
    sinkingSince = 0;
    month = goal.key;
    shown = goal.days;
    goal = null;
    if (month) {
      monthMax = Math.max(1, ...shown.map((d) => d.value));
      rows = rowOf(shown.at(-1)) + 1;
    }
    bars.count = shown.length;
    if (!first && !month && !layout) {
      // The graph is centred anew. Moving the camera along keeps it still.
      const shift = place(data.days.at(-1)).x - oldX;
      camera.position.x += shift;
      controls.target.x += shift;
    }
    paint();
    drawLabels();
    resetView(!first);
    grownAt = performance.now();
    growing = !calm.matches;
    grow(growing ? 0 : 1);
  };
  const turnMonth = (step) => {
    const next = months[months.indexOf(goal ? goal.key : month) + step];
    if (next) setRange(next);
  };

  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pick = (event) => {
    const box = canvas.getBoundingClientRect();
    pointer.set(
      ((event.clientX - box.left) / box.width) * 2 - 1,
      1 - ((event.clientY - box.top) / box.height) * 2,
    );
    ray.setFromCamera(pointer, camera);
    return ray.intersectObject(bars)[0]?.instanceId ?? -1;
  };
  let down = null;
  canvas.addEventListener("pointerdown", (e) => (down = e.isPrimary ? [e.clientX, e.clientY] : null));
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || e.buttons) return;
    const index = pick(e);
    canvas.classList.toggle("over", index >= 0);
    select(index);
  });
  canvas.addEventListener("pointerleave", (e) => e.pointerType !== "touch" && select(-1));
  canvas.addEventListener("pointerup", (e) => {
    const moved = !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8;
    down = null;
    if (e.pointerType === "touch" && !moved) select(pick(e));
  });

  // Zoom is added to a reserve and played back with a slowdown, so a wheel,
  // a button and a pinch all glide to a stop.
  const ZOOM_GLIDE = 5.5;
  const anchor = new THREE.Vector3();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const aim = (x, y) => {
    const box = canvas.getBoundingClientRect();
    pointer.set(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2);
    ray.setFromCamera(pointer, camera);
    const reach = camera.position.distanceTo(controls.target) * 1.6;
    const hit = ray.ray.intersectPlane(ground, anchor);
    if (!hit || hit.distanceTo(camera.position) > reach) anchor.copy(controls.target);
  };
  const zoom = (amount) => {
    flight = null;
    const now = Math.log(camera.position.distanceTo(controls.target));
    zoomLeft = THREE.MathUtils.clamp(
      zoomLeft + amount,
      Math.log(controls.minDistance) - now,
      Math.log(controls.maxDistance) - now,
    );
  };
  const playZoom = (seconds) => {
    if (!zoomLeft) return;
    let step = zoomLeft * (calm.matches ? 1 : 1 - Math.exp(-ZOOM_GLIDE * seconds));
    if (Math.abs(zoomLeft - step) < 0.0005) step = zoomLeft;
    zoomLeft -= step;
    // Scaling around the anchor keeps the point under the cursor in place.
    const scale = Math.exp(step);
    const before = controls.target.clone();
    controls.target.sub(anchor).multiplyScalar(scale).add(anchor);
    camera.position.sub(anchor).multiplyScalar(scale).add(anchor);
    // Do not let the graph drift out of the window.
    const edge = halfSize();
    const free = controls.target.clone();
    const inside = (v, limit, old) => {
      const most = Math.max(limit, Math.abs(old));
      return THREE.MathUtils.clamp(v, -most, most);
    };
    controls.target.x = inside(free.x, edge.x, before.x);
    controls.target.z = inside(free.z, edge.z + 1.5 * GAP, before.z);
    camera.position.add(controls.target).sub(free);
    dirty = true;
  };
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const pixels = e.deltaY * [1, 33, 400][e.deltaMode];
      // A trackpad pinch comes as a wheel with Ctrl and small steps.
      const amount = e.ctrlKey ? pixels * 0.012 : pixels * 0.0022;
      aim(e.clientX, e.clientY);
      zoom(THREE.MathUtils.clamp(amount, -0.45, 0.45));
    },
    { passive: false },
  );

  const fingers = new Map();
  let pinch = null;
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { size: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  canvas.addEventListener("pointerdown", (e) => {
    flight = null;
    zoomLeft = 0;
    if (e.pointerType !== "touch") return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pinch = fingers.size === 2 ? { size: spread().size, speed: 0, at: e.timeStamp } : null;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch) return;
    const { size, x, y } = spread();
    if (size < 10 || pinch.size < 10) return;
    const change = Math.log(pinch.size / size);
    const seconds = Math.max(0.004, (e.timeStamp - pinch.at) / 1000);
    aim(x, y);
    zoom(change);
    pinch = { size, speed: pinch.speed * 0.7 + (change / seconds) * 0.3, at: e.timeStamp };
  });
  const lift = (e) => {
    if (!fingers.delete(e.pointerId) || !pinch) return;
    // A quick pinch keeps going for a moment after the fingers leave.
    if (e.timeStamp - pinch.at < 80) zoom(THREE.MathUtils.clamp(pinch.speed * 0.16, -0.7, 0.7));
    pinch = null;
  };
  canvas.addEventListener("pointerup", lift);
  canvas.addEventListener("pointercancel", lift);

  const zoomCentre = (amount) => {
    anchor.copy(controls.target);
    zoom(amount);
  };
  $("#in").onclick = () => zoomCentre(-0.42);
  $("#out").onclick = () => zoomCentre(0.42);
  $("#reset").onclick = () => resetView(true);
  $("#earlier").onclick = () => turnMonth(-1);
  $("#later").onclick = () => turnMonth(1);
  for (const button of document.querySelectorAll("[data-range]")) {
    const { range } = button.dataset;
    button.onclick = () => setRange(range === "month" ? months.at(-1) : range);
  }
  canvas.addEventListener("keydown", (e) => {
    const step = (
      month
        ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
        : { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
    )[e.key];
    if (step) {
      const latest = shown.findLastIndex((d) => !d.future);
      const next = selected < 0 ? latest : Math.min(latest, selected + step);
      if (shown[next]) select(next);
    } else if (e.key === "+" || e.key === "=") zoomCentre(-0.42);
    else if (e.key === "-") zoomCentre(0.42);
    else if (e.key === "Escape") select(-1);
    else return;
    e.preventDefault();
  });

  controls.addEventListener("change", () => (dirty = true));
  light.addEventListener("change", () => {
    paint();
    drawLabels();
  });
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const before = camera.aspect;
    sharpen();
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (Math.abs(before - camera.aspect) > 0.05) resetView();
    dirty = true;
  }).observe(canvas);

  setRange("26");
  let lastFrame = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const seconds = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    fly(now);
    playZoom(seconds);
    if (sinkingSince) {
      const progress = Math.min(1, (now - sinkingSince) / SINK_TIME);
      sink(progress);
      if (progress === 1) arrive();
    } else if (growing) {
      const progress = (now - grownAt) / GROW_TIME;
      grow(Math.min(1, Math.max(0, progress)));
      growing = progress < 1;
    }
    // The calendar never turns far enough for its numbers to lie sideways.
    const turn = month && !flight && !sinkingSince ? 0.7 : Infinity;
    controls.minAzimuthAngle = -turn;
    controls.maxAzimuthAngle = turn;
    controls.update();
    if (!dirty) return;
    dirty = false;
    renderer.render(scene, camera);
    moveTip();
  });
};

$("#hint").textContent = touch
  ? "One finger rotates, two zoom. Tap a bar to see the day."
  : "Drag to rotate, scroll to zoom, right-drag to move.";

try {
  const [data] = await Promise.all([
    load(),
    document.fonts.load("800 20px Nunito", "Mon").catch(() => {}),
  ]);
  try {
    start(data);
  } catch (error) {
    console.error(error);
    fail("This browser could not show 3D. A still picture is in the GitHub profile.");
  }
} catch (error) {
  console.error(error);
  fail("Could not load the data. Please refresh the page.");
}
