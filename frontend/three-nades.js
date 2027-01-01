// 3D throw-point (爆点) viewer for the utility-teach page (Three.js, local only).
// Ground = radar texture, sandbox base, site blocks, and colored throw detonation spots
// derived from the parsed demos (smoke / fire / flash clusters per side).
import * as THREE from "three";
import { OrbitControls } from "/assets/vendor/OrbitControls.js";

const WORLD = 1024;
let renderer = null, scene = null, camera = null, controls = null, raf = 0;
let canvas = null, container = null;
let resiseBound = false;

const SIDE_COLOR = { T: 0xf4b828, CT: 0x3d8bff };

function build(opts) {
  const w = Math.max(200, container.clientWidth || 900);
  const h = Math.max(160, container.clientHeight || 420);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070b11);
  scene.fog = new THREE.Fog(0x070b11, 1400, 2600);

  camera = new THREE.PerspectiveCamera(44, w / h, 1, 6000);
  camera.position.set(360, 720, 840);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(w, h, false);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 200;
  controls.maxDistance = 2200;
  controls.minPolarAngle = 0.12;
  controls.maxPolarAngle = 1.32;
  controls.target.set(0, 0, 0);

  scene.add(new THREE.AmbientLight(0x9fb3c8, 0.85));
  const dir = new THREE.DirectionalLight(0xffffff, 1.15);
  dir.position.set(420, 900, 380);
  scene.add(dir);

  const tex = new THREE.TextureLoader().load(opts.radarUrl);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD, WORLD),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 })
  );
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(WORLD + 60, 26, WORLD + 60),
    new THREE.MeshStandardMaterial({ color: 0x0e1721, roughness: 0.9 })
  );
  base.position.y = -14;
  scene.add(base);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x1b2532, transparent: true, opacity: 0.85, roughness: 0.8 });
  [[0, -WORLD / 2, WORLD + 40, 24, 26], [0, WORLD / 2, WORLD + 40, 24, 26],
   [-WORLD / 2, 0, 24, WORLD, 26], [WORLD / 2, 0, 24, WORLD, 26]].forEach(([x, z, bw, bd, bh]) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), wallMat);
    wall.position.set(x, bh / 2, z);
    scene.add(wall);
  });

  // site blocks (A/B)
  const lm = opts.landmarks || {};
  Object.entries(lm).forEach(([k, pos]) => {
    if (!pos || pos.length < 2) return;
    const isA = k === "bombA";
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(120, 14, 120),
      new THREE.MeshStandardMaterial({ color: isA ? 0x37e0a0 : 0xf5c542, transparent: true, opacity: 0.25, roughness: 0.7 })
    );
    box.position.set(pos[0] - WORLD / 2, 7, pos[1] - WORLD / 2);
    scene.add(box);
  });

  // throw detonation spots
  const scale = floatVal(opts.scale, 5.0);
  const R_S = Math.max(20, 144 / scale);
  const R_F = Math.max(20, 150 / scale);
  (opts.spots || []).forEach((sp) => {
    const col = SIDE_COLOR[sp.side] || 0x9fb3c8;
    const gx = sp.x - WORLD / 2, gz = sp.y - WORLD / 2;
    const group = new THREE.Group();
    group.position.set(gx, 0, gz);
    if (sp.t === "smoke") {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(col), transparent: true, opacity: 0.34,
        roughness: 1, metalness: 0, depthWrite: false,
      });
      mat.emissive = new THREE.Color(col).multiplyScalar(0.25);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(R_S * 0.72, 14, 12), mat);
      ball.position.y = R_S * 0.55;
      group.add(ball);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(R_S * 0.93, R_S, 30),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: 0.8, side: THREE.DoubleSide })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 1.4;
      group.add(ring);
    } else if (sp.t === "fire") {
      const glow = new THREE.Mesh(
        new THREE.CircleGeometry(R_F, 26),
        new THREE.MeshBasicMaterial({ color: 0xff5a00, transparent: true, opacity: 0.42, side: THREE.DoubleSide })
      );
      glow.rotation.x = -Math.PI / 2;
      glow.position.y = 1.2;
      group.add(glow);
      for (let i = 0; i < 3; i++) {
        const cone = new THREE.Mesh(
          new THREE.ConeGeometry(10 + i * 3, 26 + i * 8, 8),
          new THREE.MeshBasicMaterial({ color: i === 1 ? 0xffb020 : 0xff7a00, transparent: true, opacity: 0.72 })
        );
        const a = (i / 3) * Math.PI * 2;
        cone.position.set(Math.cos(a) * 12, 14, Math.sin(a) * 12);
        group.add(cone);
      }
    } else {
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(7, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.9 })
      );
      dot.position.y = 8;
      group.add(dot);
    }
    scene.add(group);
  });
}

function floatVal(v, dflt) {
  const n = +v;
  return isNaN(n) ? dflt : n;
}

function loop() {
  raf = requestAnimationFrame(loop);
  if (!renderer) return;
  controls.update();
  renderer.render(scene, camera);
}

function onResize() {
  if (!renderer || !container) return;
  const w = container.clientWidth, h = container.clientHeight;
  if (!w || !h) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

const RLN3D = {
  ready: false,
  show(opts) {
    try {
      this.dispose();
      canvas = opts.canvas;
      container = opts.container;
      if (!canvas || !container) return false;
      build(opts);
      if (!resiseBound) {
        resiseBound = true;
        window.addEventListener("resize", onResize);
      }
      this.ready = true;
      loop();
      return true;
    } catch (e) {
      console.warn("[3D nade] failed", e);
      this.ready = false;
      return false;
    }
  },
  dispose() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (renderer) { try { renderer.dispose(); } catch (e) {} }
    renderer = null; scene = null; camera = null; controls = null;
    this.ready = false;
  },
  resize: onResize,
};

window.RLN3D = RLN3D;
