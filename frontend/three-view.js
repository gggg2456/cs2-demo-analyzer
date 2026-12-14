// 3D tactical sandbox (Three.js, fully local).
// Renders the same replay frames as the 2D radar: ground from the radar texture,
// extruded blocks, players with facing cones, ground trails, smoke/fire volumes.
import * as THREE from "three";
import { OrbitControls } from "/assets/vendor/OrbitControls.js";

const Y_GROUND = 0;
const WORLD = 1024;

let renderer = null, scene = null, camera = null, controls = null, raf = 0;
let canvas = null, container = null;
let groundGroup = null, blocksGroup = null;
let playerLayer = null, trailLayer = null, nadeLayer = null, killLine = null;
let players = new Map();   // key -> { group, body, cone, ring, sprite }
let trails = new Map();    // key -> { line, geo }
let nades = new Map();     // key -> { group, kind, born }
let lastPayload = null;
let focusKey = null;
let cameraAnim = null;

function key(p) { return String(p.key); }

function makeNameTexture(name, color) {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 64;
  const g = c.getContext("2d");
  g.font = "700 28px Segoe UI, Microsoft YaHei";
  g.textAlign = "center"; g.textBaseline = "middle";
  g.lineWidth = 6; g.strokeStyle = "rgba(0,0,0,0.85)";
  g.strokeText(name, 128, 34);
  g.fillStyle = color || "#ffffff";
  g.fillText(name, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makePlayer(p) {
  const group = new THREE.Group();
  const color = new THREE.Color(p.color || "#9fb3c8");

  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(9, 9, 26, 16),
    new THREE.MeshStandardMaterial({ color, emissive: color.clone().multiplyScalar(0.35), roughness: 0.55 })
  );
  body.position.y = 13;
  group.add(body);

  // facing cone
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(7, 18, 4),
    new THREE.MeshStandardMaterial({ color, emissive: color.clone().multiplyScalar(0.5) })
  );
  cone.position.y = 13;
  cone.rotation.x = Math.PI / 2;
  group.add(cone);

  // ground ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(10, 13, 24),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.6;
  group.add(ring);

  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeNameTexture(p.name || "", "#ffffff"), transparent: true, depthTest: false,
  }));
  sprite.scale.set(90, 22, 1);
  sprite.position.y = 46;
  group.add(sprite);

  return { group, body, cone, ring, sprite, color };
}

function ensurePlayer(p) {
  const k = key(p);
  if (players.has(k)) return players.get(k);
  const rec = makePlayer(p);
  rec.group.position.set(p.x - WORLD / 2, Y_GROUND, p.y - WORLD / 2);
  playerLayer.add(rec.group);
  players.set(k, rec);
  return rec;
}

function ensureTrail(k, color) {
  if (trails.has(k)) return trails.get(k);
  const geo = new THREE.BufferGeometry();
  const mat = new THREE.LineBasicMaterial({ color: new THREE.Color(color || "#7ee787"), transparent: true, opacity: 0.9 });
  const line = new THREE.Line(geo, mat);
  line.position.y = 2.2;
  trailLayer.add(line);
  const rec = { line, geo };
  trails.set(k, rec);
  return rec;
}

function makeSmoke(color) {
  const group = new THREE.Group();
  const tint = new THREE.Color(color);
  // soft grey-white clouds; the faction colour only survives as a faint halo
  for (let i = 0; i < 7; i++) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xd8dee6, transparent: true, opacity: 0.17,
      roughness: 1, metalness: 0, depthWrite: false,
    });
    mat.emissive = tint.clone().multiplyScalar(0.12);
    const s = new THREE.Mesh(new THREE.SphereGeometry(24 + (i % 3) * 6, 14, 12), mat);
    s.position.set((i - 3) * 11, 20 + (i % 3) * 7, ((i * 2) % 5 - 2) * 9);
    group.add(s);
  }
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(46, 56, 30),
    new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.28, side: THREE.DoubleSide })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 1.6;
  group.add(halo);
  return group;
}

function makeFire() {
  const group = new THREE.Group();
  const light = new THREE.PointLight(0xff6a00, 3.2, 260, 2);
  light.position.y = 18;
  group.add(light);
  const glow = new THREE.Mesh(
    new THREE.CircleGeometry(60, 28),
    new THREE.MeshBasicMaterial({ color: 0xff5a00, transparent: true, opacity: 0.42, side: THREE.DoubleSide })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 1.2;
  group.add(glow);
  for (let i = 0; i < 6; i++) {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(12 + (i % 3) * 5, 30 + (i % 4) * 10, 8),
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0xffb020 : 0xff7a00, transparent: true, opacity: 0.75 })
    );
    const a = (i / 6) * Math.PI * 2;
    cone.position.set(Math.cos(a) * 22, 20, Math.sin(a) * 22);
    group.add(cone);
  }
  return group;
}

function makeFlash(color) {
  const group = new THREE.Group();
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(18, 24, 28),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 3;
  group.add(ring);
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(12, 12, 10),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.75 })
  );
  ball.position.y = 14;
  group.add(ball);
  return group;
}

function ensureNade(n) {
  if (nades.has(n.key)) return nades.get(n.key);
  let obj;
  if (n.type === "smoke") obj = makeSmoke(n.color);
  else if (n.type === "fire") obj = makeFire();
  else obj = makeFlash(n.color);
  obj.position.set(n.x - WORLD / 2, 0, n.y - WORLD / 2);
  nadeLayer.add(obj);
  const rec = { group: obj, kind: n.type };
  nades.set(n.key, rec);
  return rec;
}

function buildScene(radarUrl) {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070b11);
  scene.fog = new THREE.Fog(0x070b11, 1400, 2600);

  camera = new THREE.PerspectiveCamera(46, container.clientWidth / container.clientHeight, 1, 6000);
  camera.position.set(300, 600, 700);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(container.clientWidth, container.clientHeight, false);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 200;
  controls.maxDistance = 2200;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = 1.32;   // never dive under the ground
  controls.target.set(0, 0, 0);

  scene.add(new THREE.AmbientLight(0x9fb3c8, 0.85));
  const dir = new THREE.DirectionalLight(0xffffff, 1.15);
  dir.position.set(420, 900, 380);
  scene.add(dir);

  // ground: radar texture mapped to the X/Z plane
  const tex = new THREE.TextureLoader().load(radarUrl);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD, WORLD),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = 0;
  groundGroup = new THREE.Group();
  groundGroup.add(ground);
  scene.add(groundGroup);

  // sandbox base slab + border walls (procedural, no VPK)
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(WORLD + 60, 26, WORLD + 60),
    new THREE.MeshStandardMaterial({ color: 0x0e1721, roughness: 0.9 })
  );
  base.position.y = -14;
  blocksGroup = new THREE.Group();
  blocksGroup.add(base);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x1b2532, transparent: true, opacity: 0.85, roughness: 0.8 });
  [[0, -WORLD / 2, WORLD + 40, 24, 26], [0, WORLD / 2, WORLD + 40, 24, 26],
   [-WORLD / 2, 0, 24, WORLD, 26], [WORLD / 2, 0, 24, WORLD, 26]].forEach(([x, z, w, d, h]) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
    wall.position.set(x, h / 2, z);
    blocksGroup.add(wall);
  });
  scene.add(blocksGroup);

  playerLayer = new THREE.Group();
  trailLayer = new THREE.Group();
  nadeLayer = new THREE.Group();
  scene.add(playerLayer, trailLayer, nadeLayer);

  killLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 14, gapSize: 10, transparent: true, opacity: 0.9 })
  );
  killLine.visible = false;
  scene.add(killLine);

  window.addEventListener("resize", onResize);
}

function addSiteBlocks(landmarks) {
  if (!blocksGroup || !landmarks) return;
  const mat = new THREE.MeshStandardMaterial({ color: 0x37e0a0, transparent: true, opacity: 0.22, roughness: 0.7 });
  const label = new THREE.MeshStandardMaterial({ color: 0xf5c542, transparent: true, opacity: 0.35, roughness: 0.7 });
  ["bombA", "bombB"].forEach((k) => {
    const pos = landmarks[k];
    if (!pos) return;
    const box = new THREE.Mesh(new THREE.BoxGeometry(150, 34, 150), k === "bombA" ? mat : label);
    box.position.set(pos[0] - WORLD / 2, 17, pos[1] - WORLD / 2);
    blocksGroup.add(box);
  });
}

function onResize() {
  if (!renderer || !container) return;
  const w = container.clientWidth, h = container.clientHeight;
  if (!w || !h) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

function applyPayload(payload) {
  if (!scene) return;
  const seen = new Set();

  payload.players.forEach((p) => {
    const rec = ensurePlayer(p);
    seen.add(key(p));
    rec.group.position.set(p.x - WORLD / 2, p.alive ? 0 : 0, p.y - WORLD / 2);
    rec.group.visible = true;
    const yaw = ((p.yaw || 0) * Math.PI) / 180;
    rec.cone.rotation.y = -yaw;
    rec.cone.visible = p.alive;
    rec.ring.material.opacity = p.alive ? 0.75 : 0.2;
    rec.body.material.color.set(p.alive ? rec.color : new THREE.Color(0x55606e));
    rec.body.material.emissive.copy(rec.body.material.color).multiplyScalar(p.alive ? 0.35 : 0.05);
    rec.body.scale.y = p.alive ? Math.max(0.35, (p.hp ?? 100) / 100) : 0.25;
    rec.sprite.material.opacity = p.alive ? 1 : 0.45;
  });
  players.forEach((rec, k) => { if (!seen.has(k)) rec.group.visible = false; });

  // trails
  const trailSeen = new Set();
  Object.entries(payload.trails || {}).forEach(([k, pts]) => {
    if (!pts || pts.length < 2) return;
    const rec = ensureTrail(k, payload.trailColors?.[k]);
    const v = pts.map(([x, y]) => new THREE.Vector3(x - WORLD / 2, 2.2, y - WORLD / 2));
    rec.geo.setFromPoints(v);
    rec.geo.computeBoundingSphere();
    rec.line.visible = true;
    trailSeen.add(k);
  });
  trails.forEach((rec, k) => { if (!trailSeen.has(k)) rec.line.visible = false; });

  // nades
  const nadeSeen = new Set();
  (payload.nades || []).forEach((n) => {
    const rec = ensureNade(n);
    nadeSeen.add(n.key);
    rec.group.visible = true;
    if (n.type === "flash") {
      const s = 1 + (n.phase || 0) * 2.4;
      rec.group.scale.setScalar(s);
      rec.group.children.forEach((ch) => { if (ch.material) ch.material.opacity = Math.max(0, 0.85 * (1 - (n.phase || 0))); });
    } else if (n.type === "fire") {
      rec.group.children.forEach((ch) => {
        if (ch.isPointLight) ch.intensity = 2.4 + Math.sin(Date.now() / 180) * 0.5;
      });
    }
  });
  nades.forEach((rec, k) => { if (!nadeSeen.has(k)) { rec.group.visible = false; } });

  // kill line
  if (payload.killLine) {
    const [ax, ay, bx, by] = payload.killLine;
    const pts = [new THREE.Vector3(ax - WORLD / 2, 6, ay - WORLD / 2),
                 new THREE.Vector3(bx - WORLD / 2, 6, by - WORLD / 2)];
    killLine.geometry.setFromPoints(pts);
    killLine.computeLineDistances();
    killLine.visible = true;
  } else {
    killLine.visible = false;
  }

  // camera follow
  if (payload.focusKey) {
    const rec = players.get(String(payload.focusKey));
    if (rec && rec.group.visible) {
      const t = rec.group.position;
      controls.target.lerp(new THREE.Vector3(t.x, 10, t.z), 0.12);
    }
  }
  lastPayload = payload;
}

function loop() {
  raf = requestAnimationFrame(loop);
  if (!renderer) return;
  controls.update();
  if (cameraAnim) {
    cameraAnim.t += 0.04;
    const k = Math.min(1, cameraAnim.t);
    camera.position.lerpVectors(cameraAnim.from, cameraAnim.to, k);
    controls.target.lerpVectors(cameraAnim.fromT, cameraAnim.toT, k);
    if (k >= 1) cameraAnim = null;
  }
  renderer.render(scene, camera);
}

const RL3D = {
  ready: false,
  init(opts) {
    canvas = opts.canvas;
    container = opts.container;
    try {
      buildScene(opts.radarUrl);
      addSiteBlocks(opts.landmarks);
      this.ready = true;
      loop();
      return true;
    } catch (e) {
      console.warn("[3D] init failed", e);
      return false;
    }
  },
  update(payload) {
    if (!this.ready) return;
    try { applyPayload(payload); } catch (e) { console.warn("[3D] update failed", e); }
  },
  resetCamera() {
    if (!camera || !controls) return;
    cameraAnim = {
      t: 0,
      from: camera.position.clone(), to: new THREE.Vector3(300, 600, 700),
      fromT: controls.target.clone(), toT: new THREE.Vector3(0, 0, 0),
    };
  },
  focusOn(x, y) {
    if (!camera || !controls) return;
    cameraAnim = {
      t: 0,
      from: camera.position.clone(),
      to: new THREE.Vector3(x - WORLD / 2 + 260, 520, y - WORLD / 2 + 340),
      fromT: controls.target.clone(),
      toT: new THREE.Vector3(x - WORLD / 2, 0, y - WORLD / 2),
    };
  },
  resize: onResize,
  dispose() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (renderer) renderer.dispose();
    this.ready = false;
  },
};

window.RL3D = RL3D;
