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
const MAX_HEIGHT = 9;
const BASE_HEIGHT = 0.18;
const GAP = 1.16;

const plural = new Intl.PluralRules("ru");
const count = (n, one, few, many) =>
  `${n.toLocaleString("ru")} ${{ one, few }[plural.select(n)] ?? many}`;
const contributions = (n) => count(n, "вклад", "вклада", "вкладов");
const utc = (options) => new Intl.DateTimeFormat("ru", { timeZone: "UTC", ...options });
const longDate = utc({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDate = utc({ day: "numeric", month: "long" });
const monthName = utc({ month: "short" });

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
    ["вкладов за период", total.toLocaleString("ru")],
    ["активных дней", `${days.filter((d) => d.value).length} из ${days.length}`],
    [
      best.value ? `лучший день, ${shortDate.format(best.date)}` : "лучший день",
      best.value.toLocaleString("ru"),
    ],
    ["самая длинная серия", count(longest, "день", "дня", "дней")],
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
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 600);
  scene.add(new THREE.HemisphereLight("#ffffff", "#8a7a66", 2.1));
  const sun = new THREE.DirectionalLight("#fff3dd", 2.2);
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
  const heightOf = (d) => BASE_HEIGHT + MAX_HEIGHT * (d.value / maxValue) ** 0.6;

  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.55 });
  const bars = new THREE.InstancedMesh(geometry, material, data.days.length);
  bars.frustumCulled = false;
  scene.add(bars);
  const labels = new THREE.Group();
  scene.add(labels);

  let shown = [];
  let selected = -1;
  let grownAt = 0;
  let growing = true;
  // How much zoom is still to be played, as a logarithm of the distance.
  let zoomLeft = 0;
  let dirty = true;
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const palette = () => COLORS[light.matches ? "light" : "dark"];
  const place = (d) => ({
    x: (d.week - (shown[0].week + lastWeek) / 2) * GAP,
    z: (d.weekday - 3) * GAP,
  });

  const paint = () => {
    shown.forEach((d, i) => {
      color.set(palette()[d.level]);
      if (i === selected) color.lerp(new THREE.Color(light.matches ? "#1f2328" : "#ffffff"), 0.55);
      bars.setColorAt(i, color);
    });
    bars.instanceColor.needsUpdate = true;
    dirty = true;
  };

  const build = (progress) => {
    shown.forEach((d, i) => {
      const { x, z } = place(d);
      const delay = ((d.week - shown[0].week) / 53) * 0.5;
      const t = Math.min(1, Math.max(0, (progress - delay) / 0.5));
      const height = BASE_HEIGHT + (heightOf(d) - BASE_HEIGHT) * (1 - (1 - t) ** 3);
      matrix.makeScale(1, height, 1).setPosition(x, 0, z);
      bars.setMatrixAt(i, matrix);
    });
    bars.instanceMatrix.needsUpdate = true;
    bars.computeBoundingSphere();
    dirty = true;
  };

  const label = (text, x, z, align) => {
    const size = 96;
    const picture = document.createElement("canvas");
    picture.width = 256;
    picture.height = 128;
    const pen = picture.getContext("2d");
    pen.font = `700 ${size * 0.72}px Nunito, sans-serif`;
    pen.fillStyle = getComputedStyle(document.body).getPropertyValue("--muted");
    pen.textBaseline = "middle";
    pen.textAlign = align;
    pen.fillText(text, align === "left" ? 4 : 252, 64);
    const texture = new THREE.CanvasTexture(picture);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 1.6),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    plate.rotation.x = -Math.PI / 2;
    plate.position.set(x + (align === "left" ? 1.6 : -1.6), 0.02, z);
    labels.add(plate);
  };

  const drawLabels = () => {
    for (const plate of labels.children) {
      plate.geometry.dispose();
      plate.material.map.dispose();
      plate.material.dispose();
    }
    labels.clear();
    let month = -1;
    let lastLabel = -9;
    for (const d of shown) {
      if (d.date.getUTCMonth() === month) continue;
      month = d.date.getUTCMonth();
      if (d.week - lastLabel < 3) continue;
      lastLabel = d.week;
      label(monthName.format(d.date).replace(".", ""), place(d).x - 0.5, 4.7 * GAP, "left");
    }
    const left = place(shown[0]).x - 0.8;
    for (const [name, weekday] of [["Пн", 1], ["Ср", 3], ["Пт", 5]]) {
      label(name, left, (weekday - 3) * GAP, "right");
    }
    dirty = true;
  };

  // Centres the whole period and fits it into a window of any shape.
  let flight = null;
  const resetView = (smooth = false) => {
    const from = { position: camera.position.clone(), target: controls.target.clone() };
    zoomLeft = 0;
    const width = ((lastWeek - shown[0].week + 1) * GAP) / 2;
    const top = Math.max(...shown.map(heightOf));
    const corners = [-width - 3, width].flatMap((x) =>
      [0, top].flatMap((y) => [-4, 5.4].map((z) => new THREE.Vector3(x, y, z * GAP))),
    );
    const direction = new THREE.Vector3(-0.42, 0.62, 0.86).normalize();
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
    const t = Math.min(1, (now - flight.startedAt) / 700);
    const eased = 1 - (1 - t) ** 4;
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
    add("b", d.value ? contributions(d.value) : "Нет вкладов");
    add("span", longDate.format(d.date));
    if (d.value) {
      const lower = active.filter((v) => v < d.value).length;
      const share = Math.round((lower / active.length) * 100);
      add(
        "span",
        d.value === maxValue
          ? "Самый активный день за год"
          : `Больше, чем в ${share}% активных дней`,
      );
    }
    const week = data.days.filter((x) => x.week === d.week);
    add("span", `За неделю: ${week.reduce((sum, x) => sum + x.value, 0).toLocaleString("ru")}`);
    const known = d.repos.reduce((sum, [, n]) => sum + n, 0);
    if (known && known <= d.value) {
      const list = document.createElement("ul");
      const item = (name, n) => {
        const li = document.createElement("li");
        const value = document.createElement("i");
        value.textContent = n.toLocaleString("ru");
        li.append(name, value);
        list.append(li);
      };
      d.repos.slice(0, 4).forEach(([name, n]) => item(name, n));
      const rest = d.value - d.repos.slice(0, 4).reduce((sum, [, n]) => sum + n, 0);
      if (rest) item("остальное", rest);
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
    if (index === selected) return;
    selected = index;
    paint();
    showTip();
  };

  const setRange = (weeks, smooth = true) => {
    selected = -1;
    tip.hidden = true;
    shown = data.days.filter((d) => d.week > lastWeek - weeks);
    bars.count = shown.length;
    showStats(shown);
    paint();
    drawLabels();
    resetView(smooth);
    grownAt = performance.now();
    growing = !calm.matches;
    build(growing ? 0 : 1);
    for (const button of document.querySelectorAll("[data-weeks]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.weeks) === weeks));
    }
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
    const edge = ((lastWeek - shown[0].week + 1) * GAP) / 2;
    const free = controls.target.clone();
    const inside = (v, limit, old) => {
      const most = Math.max(limit, Math.abs(old));
      return THREE.MathUtils.clamp(v, -most, most);
    };
    controls.target.x = inside(free.x, edge, before.x);
    controls.target.z = inside(free.z, 5 * GAP, before.z);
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
  for (const button of document.querySelectorAll("[data-weeks]")) {
    button.onclick = () => setRange(Number(button.dataset.weeks));
  }
  canvas.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (step) {
      const next = selected < 0 ? shown.length - 1 : selected + step;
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
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (Math.abs(before - camera.aspect) > 0.05) resetView();
    dirty = true;
  }).observe(canvas);

  setRange(26, false);
  let lastFrame = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const seconds = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    fly(now);
    playZoom(seconds);
    if (growing) {
      const progress = (performance.now() - grownAt) / 1100;
      build(Math.min(1, progress));
      growing = progress < 1;
    }
    controls.update();
    if (!dirty) return;
    dirty = false;
    renderer.render(scene, camera);
    moveTip();
  });
};

$("#hint").textContent = touch
  ? "Один палец вращает, два приближают. Нажмите на столбик, чтобы увидеть день."
  : "Тяните, чтобы вращать. Колесо приближает, правая кнопка двигает.";

try {
  const [data] = await Promise.all([
    load(),
    document.fonts.load("700 20px Nunito", "Пн").catch(() => {}),
  ]);
  try {
    start(data);
  } catch (error) {
    console.error(error);
    fail("Браузер не смог показать 3D. Обычная картинка есть в профиле на GitHub.");
  }
} catch (error) {
  console.error(error);
  fail("Не получилось загрузить данные. Обновите страницу.");
}
