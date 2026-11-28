/* =============================================================================
   Make Minecraft — Isle of the Turning Sky

   A small voxel survival game. This file is "plain JS-compatible TypeScript":
   it contains no type annotations and can be served to the browser directly
   (see serve.mjs, which maps .ts to text/javascript).

   Imported by index.html as a module.
   ========================================================================== */

import * as THREE from 'three';

/* ---------------------------------------------------------------- constants */

const SX = 72;          // world width  (x)
const SY = 44;          // world height (y)
const SZ = 72;          // world depth  (z)
const CHUNK = 12;       // chunk size in x/z, for mesh rebuilding
const REACH = 6;        // how far the player can mine / build

const AIR = 0;
const GRASS = 1;
const DIRT = 2;
const STONE = 3;
const WOOD = 4;
const SAND = 5;
const LEAVES = 6;
const BEACON = 7;

const BLOCKS = {
  [GRASS]: { name: 'Grass', top: 0x7cc44f, side: 0x7a6136, bottom: 0x8a5b32, mine: 0.16 },
  [DIRT]: { name: 'Dirt', top: 0x8a5b32, side: 0x875a31, bottom: 0x7d522c, mine: 0.16 },
  [STONE]: { name: 'Stone', top: 0x9aa0a8, side: 0x8a9098, bottom: 0x7d838b, mine: 0.32 },
  [WOOD]: { name: 'Wood', top: 0xc39255, side: 0x7d5530, bottom: 0xc39255, mine: 0.26 },
  [SAND]: { name: 'Sand', top: 0xecd79a, side: 0xe3cc8b, bottom: 0xd9c07f, mine: 0.14 },
  [LEAVES]: { name: 'Leaves', top: 0x5fae42, side: 0x549c3a, bottom: 0x4a8c33, mine: 0.12 },
  [BEACON]: { name: 'Beacon', top: 0xffe9a8, side: 0xf0c766, bottom: 0xd8a94a, mine: 0 },
};

// Which blocks feed the beacon offering.
const RESOURCE_OF = { [STONE]: 'stone', [WOOD]: 'wood', [SAND]: 'sand' };
const RESOURCE_LABEL = { stone: 'Stone', wood: 'Wood', sand: 'Sand' };
const COST = { stone: 12, wood: 6, sand: 4 };

// Slots 1-6 are building blocks, slot 7 is the beacon.
const HOTBAR = [GRASS, DIRT, STONE, WOOD, SAND, LEAVES, BEACON];

const DAY = 60;         // seconds of daylight per cycle
const NIGHT = 60;       // seconds of nightfall per cycle

const GRAVITY = 26;
const JUMP_SPEED = 8.6;
const WALK_SPEED = 4.6;
const SPRINT_SPEED = 7.2;

const STORAGE_KEY = 'make-minecraft.best';

/* -------------------------------------------------------------------- state */

const world = new Uint8Array(SX * SY * SZ);

const game = {
  running: false,
  paused: true,
  ended: false,
  time: 0,              // seconds of play
  health: 100,
  placed: 0,
  wraithsFelled: 0,
  sinceDamage: 99,
  night: false,
  winning: 0,           // countdown after the beacon is lit
  beaconsLit: 0,
  best: Number(localStorage.getItem(STORAGE_KEY) || 0) || 0,
};

const inventory = {};
for (const id of HOTBAR) inventory[id] = 0;

const mined = { stone: 0, wood: 0, sand: 0 };
const minedTotal = { stone: 0, wood: 0, sand: 0 };

const player = {
  pos: new THREE.Vector3(),
  vel: new THREE.Vector3(),
  onGround: false,
  yaw: 0,
  pitch: 0,
  height: 1.8,
  radius: 0.3,
  eye: 1.62,
  bob: 0,
};

let spawnPoint = new THREE.Vector3();
let summit = { x: SX >> 1, z: SZ >> 1, y: 0 };
let selected = 0;      // hotbar index 0..6
let mineCooldown = 0;
let hoverHit = null;

/* ------------------------------------------------------------------- utils */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise(seed) {
  const rnd = mulberry32(seed);
  const table = new Float32Array(512);
  for (let i = 0; i < 512; i++) table[i] = rnd();

  const at = (x, y) => {
    const h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0;
    return table[h & 511];
  };
  const smooth = (t) => t * t * (3 - 2 * t);

  function noise2(x, y) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const a = at(x0, y0);
    const b = at(x0 + 1, y0);
    const c = at(x0, y0 + 1);
    const d = at(x0 + 1, y0 + 1);
    const top = a + (b - a) * fx;
    const bottom = c + (d - c) * fx;
    return top + (bottom - top) * fy;
  }

  function fbm(x, y, octaves) {
    let value = 0;
    let amp = 0.5;
    let freq = 1;
    let sum = 0;
    for (let i = 0; i < octaves; i++) {
      value += noise2(x * freq, y * freq) * amp;
      sum += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return value / sum;
  }

  return { noise2, fbm };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function formatClock(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/* ------------------------------------------------------------------- world */

function idx(x, y, z) {
  return (y * SZ + z) * SX + x;
}

function inWorld(x, y, z) {
  return x >= 0 && y >= 0 && z >= 0 && x < SX && y < SY && z < SZ;
}

function getBlock(x, y, z) {
  if (!inWorld(x, y, z)) return AIR;
  return world[idx(x, y, z)];
}

function setBlock(x, y, z, type) {
  if (!inWorld(x, y, z)) return;
  world[idx(x, y, z)] = type;
}

function isSolid(x, y, z) {
  return getBlock(x, y, z) !== AIR;
}

function topSolidY(x, z) {
  for (let y = SY - 1; y >= 0; y--) {
    if (isSolid(x, y, z)) return y;
  }
  return -1;
}

/* -------------------------------------------------------- world generation */

function generateWorld(seed) {
  world.fill(AIR);
  const noise = makeNoise(seed);
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const cx = SX / 2;
  const cz = SZ / 2;
  const radius = 30;
  let peak = { x: Math.floor(cx), z: Math.floor(cz), y: 0 };

  for (let x = 0; x < SX; x++) {
    for (let z = 0; z < SZ; z++) {
      const nx = (x - cx) / radius;
      const nz = (z - cz) / radius;
      const d = Math.sqrt(nx * nx + nz * nz);
      if (d > 1.02) continue;

      const base = noise.fbm(x * 0.052, z * 0.052, 4);
      const detail = noise.fbm(x * 0.13 + 37, z * 0.13 + 19, 3);
      const falloff = Math.pow(1 - clamp(d, 0, 1), 1.7);

      let h = 3 + falloff * 18 * (0.55 + 0.8 * base) + detail * 2.5 * (1 - d);
      h += Math.pow(Math.max(0, 1 - d * 2.1), 2) * 4;
      h = clamp(Math.floor(h), 2, SY - 8);

      const thickness = 3 + Math.pow(1 - clamp(d, 0, 1), 0.85) * 15;
      const bottom = Math.max(1, Math.floor(h - thickness));

      for (let y = bottom; y <= h; y++) {
        let type = STONE;
        if (y === h) {
          type = h <= 6 ? SAND : GRASS;
        } else if (y >= h - 3) {
          type = h <= 6 ? SAND : DIRT;
        }
        setBlock(x, y, z, type);
      }

      if (h > peak.y) peak = { x, z, y: h };
    }
  }

  // A stone platform marks the summit where the beacon must be raised.
  summit = { x: peak.x, z: peak.z, y: peak.y };
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const x = peak.x + dx;
      const z = peak.z + dz;
      if (!inWorld(x, peak.y, z)) continue;
      for (let y = topSolidY(x, z) + 1; y <= peak.y; y++) setBlock(x, y, z, STONE);
      setBlock(x, peak.y, z, STONE);
      for (let y = peak.y + 1; y <= peak.y + 6; y++) setBlock(x, y, z, AIR);
    }
  }

  // Trees.
  const trees = 9 + Math.floor(rand() * 5);
  let planted = 0;
  let tries = 0;
  while (planted < trees && tries < 400) {
    tries++;
    const x = 2 + Math.floor(rand() * (SX - 4));
    const z = 2 + Math.floor(rand() * (SZ - 4));
    const y = topSolidY(x, z);
    if (y < 8) continue;
    if (getBlock(x, y, z) !== GRASS) continue;
    if (Math.abs(x - summit.x) < 5 && Math.abs(z - summit.z) < 5) continue;

    const trunk = 4 + Math.floor(rand() * 3);
    for (let i = 1; i <= trunk; i++) setBlock(x, y + i, z, WOOD);

    const crownY = y + trunk;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        for (let dy = -1; dy <= 2; dy++) {
          if (Math.abs(dx) + Math.abs(dz) + Math.abs(dy) > 3) continue;
          const bx = x + dx;
          const by = crownY + dy;
          const bz = z + dz;
          if (getBlock(bx, by, bz) === AIR) setBlock(bx, by, bz, LEAVES);
        }
      }
    }
    planted++;
  }

  // Spawn on the shore, looking up at the whole island instead of into a cliff.
  let spawn = null;
  for (let ring = 21; ring >= 15 && !spawn; ring--) {
    for (let a = 0; a < 24 && !spawn; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const x = Math.floor(summit.x + Math.cos(ang) * ring);
      const z = Math.floor(summit.z + Math.sin(ang) * ring);
      const y = topSolidY(x, z);
      if (y < 4 || y > 9) continue;
      const ground = getBlock(x, y, z);
      if (ground !== GRASS && ground !== SAND) continue;
      if (getBlock(x, y + 1, z) !== AIR || getBlock(x, y + 2, z) !== AIR) continue;
      // Prefer a spot with some elbow room rather than a notch in a cliff.
      let walls = 0;
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (topSolidY(x + ox, z + oz) > y + 1) walls++;
      }
      if (walls > 1) continue;
      spawn = new THREE.Vector3(x + 0.5, y + 1.05, z + 0.5);
    }
  }
  if (!spawn) spawn = new THREE.Vector3(summit.x + 0.5, summit.y + 2.05, summit.z + 0.5);

  spawnPoint = spawn;
  player.pos.copy(spawn);
  player.vel.set(0, 0, 0);
  player.yaw = Math.atan2(summit.x + 0.5 - spawn.x, summit.z + 0.5 - spawn.z) + Math.PI;
  player.pitch = 0.12;
}

/* ----------------------------------------------------------------- meshing */

const blockMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });

const FACES = [
  { dir: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], shade: 0.93, kind: 'side' },
  { dir: [-1, 0, 0], corners: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], shade: 0.93, kind: 'side' },
  { dir: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], shade: 1.0, kind: 'top' },
  { dir: [0, -1, 0], corners: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]], shade: 0.66, kind: 'bottom' },
  { dir: [0, 0, 1], corners: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], shade: 0.86, kind: 'side' },
  { dir: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], shade: 0.86, kind: 'side' },
];

const colorScratch = new THREE.Color();
const jitterCache = new Map();

function cellJitter(x, y, z) {
  const key = x + ':' + y + ':' + z;
  let j = jitterCache.get(key);
  if (j === undefined) {
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    j = 0.94 + ((h % 1000) / 1000) * 0.12;
    if (jitterCache.size > 20000) jitterCache.clear();
    jitterCache.set(key, j);
  }
  return j;
}

function buildChunkGeometry(cx, cz) {
  const positions = [];
  const colors = [];
  const normals = [];
  const indices = [];
  const startX = cx * CHUNK;
  const startZ = cz * CHUNK;

  for (let x = startX; x < startX + CHUNK; x++) {
    for (let z = startZ; z < startZ + CHUNK; z++) {
      for (let y = 0; y < SY; y++) {
        const type = getBlock(x, y, z);
        if (type === AIR) continue;
        const def = BLOCKS[type];
        if (!def) continue;
        const jitter = cellJitter(x, y, z);

        for (const face of FACES) {
          const nx = x + face.dir[0];
          const ny = y + face.dir[1];
          const nz = z + face.dir[2];
          if (isSolid(nx, ny, nz)) continue;

          const hex = face.kind === 'top' ? def.top : face.kind === 'bottom' ? def.bottom : def.side;
          colorScratch.setHex(hex);
          const world_ = idx(x, y, z);

          for (const corner of face.corners) {
            positions.push(x + corner[0], y + corner[1], z + corner[2]);
            normals.push(face.dir[0], face.dir[1], face.dir[2]);
            const shade = face.shade * jitter;
            // A whisper of hue variation so large flat walls do not look painted on.
            const grain = 1 + (((world_ * 13 + corner[0] * 7 + corner[1] * 3 + corner[2] * 5) % 11) - 5) * 0.006;
            colors.push(
              clamp(colorScratch.r * shade * grain, 0, 1),
              clamp(colorScratch.g * shade * grain, 0, 1),
              clamp(colorScratch.b * shade * grain, 0, 1)
            );
          }

          const base = positions.length / 3 - 4;
          indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  }

  if (indices.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/* ------------------------------------------------------------- three setup */

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const skyColor = new THREE.Color(0x8fd3e8);
scene.background = skyColor.clone();
scene.fog = new THREE.Fog(skyColor.clone(), 80, 220);

const camera = new THREE.PerspectiveCamera(76, window.innerWidth / window.innerHeight, 0.1, 500);
camera.rotation.order = 'YXZ';

const worldGroup = new THREE.Group();
scene.add(worldGroup);
const chunkMeshes = new Map();

const hemi = new THREE.HemisphereLight(0xdfefff, 0x6a5540, 1.35);
scene.add(hemi);

const ambient = new THREE.AmbientLight(0xffffff, 0.35);
scene.add(ambient);

const sunLight = new THREE.DirectionalLight(0xffeecc, 1.15);
sunLight.position.set(60, 120, 40);
scene.add(sunLight);

const sunMesh = new THREE.Mesh(
  new THREE.SphereGeometry(7, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xfff2c4 })
);
scene.add(sunMesh);

const moonMesh = new THREE.Mesh(
  new THREE.SphereGeometry(5, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xdfe6ff, transparent: true, opacity: 0 })
);
scene.add(moonMesh);

// Stars
const starCount = 480;
const starPositions = new Float32Array(starCount * 3);
const starRand = mulberry32(4242);
for (let i = 0; i < starCount; i++) {
  const u = starRand() * 2 - 1;
  const theta = starRand() * Math.PI * 2;
  const r = 250;
  const s = Math.sqrt(1 - u * u);
  starPositions[i * 3] = Math.cos(theta) * s * r;
  starPositions[i * 3 + 1] = Math.abs(u) * r * 0.9 + 10;
  starPositions[i * 3 + 2] = Math.sin(theta) * s * r;
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
const starMat = new THREE.PointsMaterial({
  color: 0xffffff,
  size: 2.4,
  sizeAttenuation: false,
  transparent: true,
  opacity: 0,
  depthWrite: false,
});
const stars = new THREE.Points(starGeo, starMat);
scene.add(stars);

// Summit marker
const summitMarker = new THREE.Mesh(
  new THREE.OctahedronGeometry(0.62, 0),
  new THREE.MeshBasicMaterial({ color: 0xffd977, transparent: true, opacity: 0.9 })
);
scene.add(summitMarker);

const markerGlow = new THREE.Mesh(
  new THREE.TorusGeometry(1.1, 0.06, 8, 32),
  new THREE.MeshBasicMaterial({ color: 0xffca5e, transparent: true, opacity: 0.75 })
);
markerGlow.rotation.x = -Math.PI / 2;
scene.add(markerGlow);

/* ---------------------------------------------------------------- particles */

const particleGroup = new THREE.Group();
scene.add(particleGroup);
const particles = [];

for (let i = 0; i < 72; i++) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.16, 0.16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })
  );
  mesh.visible = false;
  particleGroup.add(mesh);
  particles.push({ mesh, vel: new THREE.Vector3(), life: 0, max: 1 });
}

function burst(x, y, z, color, count, power) {
  let spawned = 0;
  for (const p of particles) {
    if (spawned >= count) break;
    if (p.life > 0) continue;
    p.mesh.position.set(x + (Math.random() - 0.5) * 0.8, y + (Math.random() - 0.5) * 0.8, z + (Math.random() - 0.5) * 0.8);
    p.mesh.material.color.setHex(color);
    p.mesh.material.opacity = 1;
    p.mesh.scale.setScalar(0.7 + Math.random() * 0.7);
    p.mesh.visible = true;
    p.vel.set((Math.random() - 0.5) * power, Math.random() * power * 0.9 + 0.6, (Math.random() - 0.5) * power);
    p.life = 0.5 + Math.random() * 0.5;
    p.max = p.life;
    spawned++;
  }
}

function updateParticles(dt) {
  for (const p of particles) {
    if (p.life <= 0) continue;
    p.life -= dt;
    if (p.life <= 0) {
      p.mesh.visible = false;
      continue;
    }
    p.vel.y -= 18 * dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    p.mesh.material.opacity = clamp(p.life / p.max, 0, 1);
    p.mesh.rotation.x += dt * 6;
    p.mesh.rotation.y += dt * 4;
  }
}

/* ------------------------------------------------------------------ wraiths */

const wraiths = [];
const wraithBodyGeo = new THREE.BoxGeometry(0.72, 0.9, 0.72);
const wraithEyeGeo = new THREE.BoxGeometry(0.13, 0.13, 0.08);

function spawnWraith() {
  if (wraiths.length >= 4) return;
  for (let attempt = 0; attempt < 30; attempt++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 12 + Math.random() * 12;
    const x = Math.floor(player.pos.x + Math.cos(ang) * dist);
    const z = Math.floor(player.pos.z + Math.sin(ang) * dist);
    if (x < 2 || z < 2 || x >= SX - 2 || z >= SZ - 2) continue;
    const y = topSolidY(x, z);
    if (y < 4) continue;

    const group = new THREE.Group();
    const body = new THREE.Mesh(
      wraithBodyGeo,
      new THREE.MeshLambertMaterial({ color: 0x3a2a55, emissive: 0x160d2c, emissiveIntensity: 0.8 })
    );
    group.add(body);

    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff6a3d });
    const eyeL = new THREE.Mesh(wraithEyeGeo, eyeMat);
    eyeL.position.set(-0.16, 0.16, 0.37);
    group.add(eyeL);
    const eyeR = new THREE.Mesh(wraithEyeGeo, eyeMat);
    eyeR.position.set(0.16, 0.16, 0.37);
    group.add(eyeR);

    const aura = new THREE.Mesh(
      new THREE.TorusGeometry(0.62, 0.04, 6, 20),
      new THREE.MeshBasicMaterial({ color: 0x8f6dff, transparent: true, opacity: 0.55 })
    );
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = -0.5;
    group.add(aura);

    group.position.set(x + 0.5, y + 1.15, z + 0.5);
    scene.add(group);

    wraiths.push({
      group,
      hp: 3,
      speed: 1.7 + Math.random() * 0.7,
      phase: Math.random() * Math.PI * 2,
      hitCooldown: 0,
      dying: 0,
    });
    return;
  }
}

function updateWraiths(dt) {
  for (let i = wraiths.length - 1; i >= 0; i--) {
    const w = wraiths[i];
    const pos = w.group.position;

    if (w.dying > 0) {
      w.dying -= dt;
      pos.y += dt * 0.8;
      w.group.scale.multiplyScalar(1 - dt * 2.4);
      if (w.dying <= 0) {
        scene.remove(w.group);
        wraiths.splice(i, 1);
      }
      continue;
    }

    // Drift apart at dawn.
    if (!game.night) {
      w.dying = 1.2;
      burst(pos.x, pos.y, pos.z, 0x8f6dff, 6, 3);
      continue;
    }

    const dx = player.pos.x - pos.x;
    const dz = player.pos.z - pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const dirX = dist > 0.001 ? dx / dist : 0;
    const dirZ = dist > 0.001 ? dz / dist : 0;

    let curX = Math.floor(pos.x);
    let curZ = Math.floor(pos.z);
    const curGround = topSolidY(curX, curZ);

    const stepLen = w.speed * dt;
    if (dist > 1.1) {
      for (const [ax, az] of [[dirX, 0], [0, dirZ]]) {
        if (ax === 0 && az === 0) continue;
        const tx = Math.floor(pos.x + ax * stepLen);
        const tz = Math.floor(pos.z + az * stepLen);
        const ground = topSolidY(tx, tz);
        if (ground < 0) continue;                       // void: do not float off the island
        if (ground > curGround + 1) continue;           // a wall you built stops them
        pos.x += ax * stepLen;
        pos.z += az * stepLen;
      }
    }

    const ground = topSolidY(Math.floor(pos.x), Math.floor(pos.z));
    const targetY = (ground >= 0 ? ground + 1.15 : pos.y) + Math.sin(game.time * 3 + w.phase) * 0.12;
    pos.y += (targetY - pos.y) * Math.min(1, dt * 6);
    w.group.rotation.y = Math.atan2(dirX, dirZ) + Math.PI;

    w.hitCooldown = Math.max(0, w.hitCooldown - dt);
    const vertical = Math.abs(pos.y - (player.pos.y + 0.9));
    if (dist < 1.25 && vertical < 1.6 && w.hitCooldown <= 0) {
      w.hitCooldown = 1.4;
      damagePlayer(12);
      player.vel.x += dirX * 5.5;
      player.vel.z += dirZ * 5.5;
      player.vel.y = Math.max(player.vel.y, 3.2);
    }
  }
}

function hitWraiths(origin, dir, maxDist) {
  let best = null;
  let bestT = maxDist;
  for (const w of wraiths) {
    if (w.dying > 0) continue;
    const to = w.group.position.clone().sub(origin);
    const t = to.dot(dir);
    if (t <= 0 || t > bestT) continue;
    const closest = origin.clone().addScaledVector(dir, t);
    if (closest.distanceTo(w.group.position) < 0.85) {
      best = w;
      bestT = t;
    }
  }
  return best;
}

/* ------------------------------------------------------------ build / reset */

function rebuildChunk(cx, cz) {
  const key = cx + ',' + cz;
  const old = chunkMeshes.get(key);
  if (old) {
    worldGroup.remove(old);
    old.geometry.dispose();
    chunkMeshes.delete(key);
  }
  const geo = buildChunkGeometry(cx, cz);
  if (!geo) return;
  const mesh = new THREE.Mesh(geo, blockMaterial);
  worldGroup.add(mesh);
  chunkMeshes.set(key, mesh);
}

function rebuildAt(x, z) {
  const cx = Math.floor(x / CHUNK);
  const cz = Math.floor(z / CHUNK);
  rebuildChunk(cx, cz);
  if (x % CHUNK === 0 && cx > 0) rebuildChunk(cx - 1, cz);
  if (x % CHUNK === CHUNK - 1 && cx < SX / CHUNK - 1) rebuildChunk(cx + 1, cz);
  if (z % CHUNK === 0 && cz > 0) rebuildChunk(cx, cz - 1);
  if (z % CHUNK === CHUNK - 1 && cz < SZ / CHUNK - 1) rebuildChunk(cx, cz + 1);
}

function rebuildAll() {
  for (const [key, mesh] of chunkMeshes) {
    worldGroup.remove(mesh);
    mesh.geometry.dispose();
    chunkMeshes.delete(key);
  }
  const nx = SX / CHUNK;
  const nz = SZ / CHUNK;
  for (let cx = 0; cx < nx; cx++) {
    for (let cz = 0; cz < nz; cz++) rebuildChunk(cx, cz);
  }
}

function clearBeaconVisuals() {
  if (beaconGroup) {
    scene.remove(beaconGroup);
    beaconGroup.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    });
    beaconGroup = null;
    beaconLight = null;
    beaconBeam = null;
    beaconRing = null;
  }
}

let beaconGroup = null;
let beaconBeam = null;
let beaconRing = null;
let beaconLight = null;

function newGame(seed) {
  const s = seed === undefined ? (Math.random() * 1e9) | 0 : seed;
  clearBeaconVisuals();
  for (const w of wraiths) scene.remove(w.group);
  wraiths.length = 0;

  generateWorld(s);
  rebuildAll();

  game.running = true;
  game.paused = false;
  game.ended = false;
  game.time = 12;   // start mid-morning, sun already up
  game.health = 100;
  game.placed = 0;
  game.wraithsFelled = 0;
  game.sinceDamage = 99;
  game.winning = 0;
  game.beaconsLit = 0;

  for (const id of HOTBAR) inventory[id] = 0;
  mined.stone = 0;
  mined.wood = 0;
  mined.sand = 0;
  minedTotal.stone = 0;
  minedTotal.wood = 0;
  minedTotal.sand = 0;

  selected = 0;
  mineCooldown = 0;
  player.vel.set(0, 0, 0);
  player.onGround = false;

  summitMarker.visible = true;
  markerGlow.visible = true;
  summitMarker.position.set(summit.x + 0.5, summit.y + 2.6, summit.z + 0.5);
  markerGlow.position.set(summit.x + 0.5, summit.y + 1.55, summit.z + 0.5);

  document.getElementById('hud').classList.remove('hidden');
  hideScreens();

  updateHotbar();
  updateResourceHud();
  updateHealthHud();

  setTimeout(() => toast('Mine stone, wood and sand — then raise the beacon on the glowing summit.', 5200), 350);
}

/* ------------------------------------------------------------------ screens */

const screenStart = document.getElementById('screen-start');
const screenPause = document.getElementById('screen-pause');
const screenLose = document.getElementById('screen-lose');
const screenWin = document.getElementById('screen-win');

function hideScreens() {
  screenStart.classList.add('hidden');
  screenPause.classList.add('hidden');
  screenLose.classList.add('hidden');
  screenWin.classList.add('hidden');
}

function showPause() {
  screenPause.classList.remove('hidden');
}

function endGame(won) {
  if (game.ended) return;
  game.ended = true;
  game.running = false;
  game.paused = true;
  document.exitPointerLock?.();
  document.getElementById('vignette').classList.remove('night');

  const seconds = Math.floor(game.time);
  const timeText = formatClock(seconds);
  const stats = [
    ['Time on the isle', timeText],
    ['Blocks placed', String(game.placed)],
    ['Stone / Wood / Sand', minedTotal.stone + ' / ' + minedTotal.wood + ' / ' + minedTotal.sand],
  ];

  if (won) {
    stats.push(['Wraiths felled', String(game.wraithsFelled)]);
    let bestLine = '';
    if (!game.best || seconds < game.best) {
      game.best = seconds;
      localStorage.setItem(STORAGE_KEY, String(seconds));
      bestLine = 'A new best rescue time.';
    } else {
      bestLine = 'Your best rescue time: ' + formatClock(game.best) + '.';
    }
    const winText = document.getElementById('win-text');
    winText.textContent =
      'A pillar of light cuts through the turning sky. Somewhere beyond the fog, a ship changes course. ' + bestLine;
    document.getElementById('win-stats').innerHTML = stats
      .map((s) => '<div class="stat"><div class="v">' + s[1] + '</div><div class="k">' + s[0] + '</div></div>')
      .join('');
    screenWin.classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  } else {
    document.getElementById('lose-text').textContent =
      'Night took the island after ' + timeText + '. Your beacon was never lit.';
    document.getElementById('lose-stats').innerHTML = stats
      .map((s) => '<div class="stat"><div class="v">' + s[1] + '</div><div class="k">' + s[0] + '</div></div>')
      .join('');
    screenLose.classList.remove('hidden');
    document.getElementById('hud').classList.add('hidden');
  }
}

/* --------------------------------------------------------------------- HUD */

const phasePill = document.getElementById('phase-pill');
const phaseIcon = document.getElementById('phase-icon');
const phaseText = document.getElementById('phase-text');
const phaseClock = document.getElementById('phase-clock');
const phaseFill = document.getElementById('phase-fill');
const goalPill = document.getElementById('goal-pill');
const healthFill = document.getElementById('health-fill');
const healthText = document.getElementById('health-text');
const healthBlock = document.getElementById('health-block');
const damageFlash = document.getElementById('damage-flash');
const vignette = document.getElementById('vignette');
const hotbarEl = document.getElementById('hotbar');
const hintEl = document.getElementById('hint');
const toastEl = document.getElementById('toast');
const crosshair = document.getElementById('crosshair');
const resStone = document.getElementById('res-stone');
const resWood = document.getElementById('res-wood');
const resSand = document.getElementById('res-sand');
const resPlaced = document.getElementById('res-placed');
const beaconRecipe = document.getElementById('beacon-recipe');
const costStone = document.getElementById('cost-stone');
const costWood = document.getElementById('cost-wood');
const costSand = document.getElementById('cost-sand');

let toastTimer = 0;

function toast(message, ms) {
  toastEl.textContent = message;
  toastEl.className = 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.className = '';
  }, ms || 2400);
}

function buildHotbar() {
  hotbarEl.innerHTML = '';
  HOTBAR.forEach((type, i) => {
    const def = BLOCKS[type];
    const slot = document.createElement('div');
    slot.className = 'slot' + (type === BEACON ? ' beacon' : '');
    slot.dataset.index = String(i);

    const cube = document.createElement('div');
    cube.className = 'cube';
    cube.style.background = 'linear-gradient(180deg, #' + def.top.toString(16).padStart(6, '0') +
      ' 0 32%, #' + def.side.toString(16).padStart(6, '0') + ' 32% 100%)';
    slot.appendChild(cube);

    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(i + 1);
    slot.appendChild(num);

    const name = document.createElement('span');
    name.className = 'key-hint';
    name.textContent = def.name;
    slot.appendChild(name);

    const count = document.createElement('span');
    count.className = 'count';
    count.dataset.count = String(type);
    slot.appendChild(count);

    slot.addEventListener('click', () => {
      selected = i;
      updateHotbar();
    });

    hotbarEl.appendChild(slot);
  });
}

function updateHotbar() {
  const slots = hotbarEl.children;
  HOTBAR.forEach((type, i) => {
    const slot = slots[i];
    if (!slot) return;
    slot.classList.toggle('selected', i === selected);
    const count = slot.querySelector('.count');
    if (count) {
      if (type === BEACON) {
        count.textContent = beaconReady() ? 'ready' : '';
      } else {
        count.textContent = String(inventory[type] || 0);
      }
    }
    if (type === BEACON) {
      slot.classList.toggle('locked', !beaconReady());
      slot.classList.toggle('ready', beaconReady());
    } else {
      slot.classList.toggle('locked', (inventory[type] || 0) === 0);
    }
  });
  hintEl.textContent =
    HOTBAR[selected] === BEACON
      ? 'Slot 7 · stand on the summit platform and press RMB to raise the beacon'
      : 'LMB break · RMB place · 1–7 select · Shift sprint · Esc pause';
}

function updateResourceHud() {
  resStone.textContent = String(mined.stone);
  resWood.textContent = String(mined.wood);
  resSand.textContent = String(mined.sand);
  resPlaced.textContent = String(game.placed);

  const ready = beaconReady();
  beaconRecipe.classList.toggle('ready', ready);
  costStone.textContent = ready ? '✓' : String(Math.max(0, COST.stone - mined.stone));
  costWood.textContent = ready ? '✓' : String(Math.max(0, COST.wood - mined.wood));
  costSand.textContent = ready ? '✓' : String(Math.max(0, COST.sand - mined.sand));

  goalPill.classList.toggle('beacon-ready', ready);
  if (ready) {
    goalPill.innerHTML = 'Beacon ready. <b>Select slot 7</b> and build it on the glowing summit platform.';
  } else {
    goalPill.innerHTML =
      'Raise a <b>beacon</b> on the summit. Stone <b>' + mined.stone + '/' + COST.stone +
      '</b> · Wood <b>' + mined.wood + '/' + COST.wood +
      '</b> · Sand <b>' + mined.sand + '/' + COST.sand + '</b>';
  }
}

function updateHealthHud() {
  const hp = Math.max(0, Math.round(game.health));
  healthFill.style.width = hp + '%';
  healthFill.classList.toggle('low', hp <= 35);
  healthText.textContent = hp + ' / 100';
  healthBlock.classList.toggle('hurt', hp <= 35);
}

function beaconReady() {
  return mined.stone >= COST.stone && mined.wood >= COST.wood && mined.sand >= COST.sand;
}

function damagePlayer(amount) {
  if (game.ended || !game.running) return;
  game.health -= amount;
  game.sinceDamage = 0;
  healthBlock.classList.remove('hurt');
  void healthBlock.offsetWidth;
  healthBlock.classList.add('hurt');
  damageFlash.classList.add('hit');
  setTimeout(() => damageFlash.classList.remove('hit'), 130);
  updateHealthHud();
  if (game.health <= 0) {
    game.health = 0;
    updateHealthHud();
    endGame(false);
  }
}

/* ------------------------------------------------------------ block actions */

function raycastVoxel(origin, dir, maxDist) {
  let x = Math.floor(origin.x);
  let y = Math.floor(origin.y);
  let z = Math.floor(origin.z);

  if (isSolid(x, y, z)) return { x, y, z, nx: 0, ny: 0, nz: 0, type: getBlock(x, y, z) };

  const stepX = dir.x > 0 ? 1 : -1;
  const stepY = dir.y > 0 ? 1 : -1;
  const stepZ = dir.z > 0 ? 1 : -1;

  const tDeltaX = dir.x === 0 ? Infinity : Math.abs(1 / dir.x);
  const tDeltaY = dir.y === 0 ? Infinity : Math.abs(1 / dir.y);
  const tDeltaZ = dir.z === 0 ? Infinity : Math.abs(1 / dir.z);

  let tMaxX = dir.x === 0 ? Infinity : ((stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX);
  let tMaxY = dir.y === 0 ? Infinity : ((stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY);
  let tMaxZ = dir.z === 0 ? Infinity : ((stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ);

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let travelled = 0;

  while (travelled <= maxDist) {
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX;
      travelled = tMaxX;
      tMaxX += tDeltaX;
      nx = -stepX;
      ny = 0;
      nz = 0;
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      travelled = tMaxY;
      tMaxY += tDeltaY;
      nx = 0;
      ny = -stepY;
      nz = 0;
    } else {
      z += stepZ;
      travelled = tMaxZ;
      tMaxZ += tDeltaZ;
      nx = 0;
      ny = 0;
      nz = -stepZ;
    }
    if (travelled > maxDist) break;
    if (isSolid(x, y, z)) {
      return { x, y, z, nx, ny, nz, type: getBlock(x, y, z) };
    }
  }
  return null;
}

function breakBlock(hit) {
  if (!hit) return;
  if (hit.type === BEACON) {
    toast('The beacon cannot be unmade.', 1800);
    return;
  }
  const def = BLOCKS[hit.type];
  setBlock(hit.x, hit.y, hit.z, AIR);
  rebuildAt(hit.x, hit.z);

  inventory[hit.type] = (inventory[hit.type] || 0) + 1;
  const res = RESOURCE_OF[hit.type];
  if (res) {
    mined[res] += 1;
    minedTotal[res] += 1;
    updateResourceHud();
  }

  burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, def.side, 8, 4.5);
  updateHotbar();
}

function placeBlock(hit) {
  if (!hit) return;
  const type = HOTBAR[selected];

  if (type === BEACON) {
    placeBeacon(hit);
    return;
  }

  if ((inventory[type] || 0) <= 0) {
    toast('No ' + BLOCKS[type].name.toLowerCase() + ' in your satchel — mine some first.', 2000);
    return;
  }

  const tx = hit.x + hit.nx;
  const ty = hit.y + hit.ny;
  const tz = hit.z + hit.nz;
  if (!inWorld(tx, ty, tz) || getBlock(tx, ty, tz) !== AIR) return;

  // Do not build inside yourself.
  const r = player.radius;
  const px0 = player.pos.x - r;
  const px1 = player.pos.x + r;
  const pz0 = player.pos.z - r;
  const pz1 = player.pos.z + r;
  const py0 = player.pos.y;
  const py1 = player.pos.y + player.height;
  if (tx + 1 > px0 && tx < px1 && ty + 1 > py0 && ty < py1 && tz + 1 > pz0 && tz < pz1) {
    toast('You are standing there.', 1400);
    return;
  }

  setBlock(tx, ty, tz, type);
  rebuildAt(tx, tz);
  inventory[type] -= 1;
  game.placed += 1;
  updateHotbar();
  updateResourceHud();
}

function placeBeacon(hit) {
  if (game.beaconsLit > 0) return;

  if (!beaconReady()) {
    const missing = [];
    for (const key of ['stone', 'wood', 'sand']) {
      const need = COST[key] - mined[key];
      if (need > 0) missing.push(need + ' ' + RESOURCE_LABEL[key].toLowerCase());
    }
    toast('The beacon needs ' + missing.join(', ') + '.', 2600);
    return;
  }

  const onSummit = Math.abs(hit.x - summit.x) <= 1 && Math.abs(hit.z - summit.z) <= 1 && hit.y === summit.y;
  if (!onSummit) {
    const dx = summit.x - player.pos.x;
    const dz = summit.z - player.pos.z;
    const away = Math.round(Math.sqrt(dx * dx + dz * dz));
    toast('The beacon needs the glowing summit platform — ' + away + ' blocks away.', 2800);
    return;
  }

  const ty = hit.y + hit.ny;
  if (ty !== summit.y + 1) return;
  setBlock(hit.x, ty, hit.z, BEACON);
  rebuildAt(hit.x, hit.z);

  game.placed += 1;
  game.beaconsLit += 1;
  game.winning = 2.4;
  summitMarker.visible = false;
  markerGlow.visible = false;

  lightBeacon(hit.x, ty, hit.z);
  toast('The beacon catches. Light pours upward.', 3000);
  updateHotbar();
  updateResourceHud();
}

function lightBeacon(bx, by, bz) {
  beaconGroup = new THREE.Group();
  beaconGroup.position.set(bx, by, bz);
  scene.add(beaconGroup);

  const core = new THREE.Mesh(
    new THREE.BoxGeometry(0.86, 0.86, 0.86),
    new THREE.MeshBasicMaterial({ color: 0xfff6d8 })
  );
  core.position.set(0.5, 0.5, 0.5);
  beaconGroup.add(core);

  beaconBeam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.72, 90, 14, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xffdf8a,
      transparent: true,
      opacity: 0.4,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  beaconBeam.position.set(0.5, 45.5, 0.5);
  beaconGroup.add(beaconBeam);

  beaconRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.3, 0.08, 8, 36),
    new THREE.MeshBasicMaterial({ color: 0xffeaa8, transparent: true, opacity: 0.9 })
  );
  beaconRing.rotation.x = -Math.PI / 2;
  beaconRing.position.set(0.5, 1.2, 0.5);
  beaconGroup.add(beaconRing);

  beaconLight = new THREE.PointLight(0xffe6a0, 3, 24);
  beaconLight.position.set(0.5, 2, 0.5);
  beaconGroup.add(beaconLight);
}

/* ---------------------------------------------------------------- physics */

function boxCollides(px, py, pz) {
  const r = player.radius - 0.001;
  const h = player.height - 0.001;
  const x0 = Math.floor(px - r);
  const x1 = Math.floor(px + r);
  const y0 = Math.floor(py);
  const y1 = Math.floor(py + h);
  const z0 = Math.floor(pz - r);
  const z1 = Math.floor(pz + r);
  for (let y = y0; y <= y1; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (isSolid(x, y, z)) return true;
      }
    }
  }
  return false;
}

function sweepAxis(axis, amount, allowStep) {
  if (amount === 0) return false;
  let remaining = amount;
  const step = 0.08;
  while (Math.abs(remaining) > 1e-5) {
    const delta = Math.abs(remaining) > step ? Math.sign(remaining) * step : remaining;
    const test = { x: player.pos.x, y: player.pos.y, z: player.pos.z };
    test[axis] += delta;
    if (boxCollides(test.x, test.y, test.z)) {
      if (axis === 'y' && delta < 0) player.onGround = true;

      // Walk up a single-block terrace instead of stopping dead against it.
      if (allowStep && player.onGround && axis !== 'y') {
        const raised = { x: player.pos.x, y: player.pos.y + 1.02, z: player.pos.z };
        const stepped = { x: raised.x, y: raised.y, z: raised.z };
        stepped[axis] += delta;
        if (!boxCollides(raised.x, raised.y, raised.z) && !boxCollides(stepped.x, stepped.y, stepped.z)) {
          player.pos.set(stepped.x, stepped.y, stepped.z);
          remaining -= delta;
          continue;
        }
      }
      return true;
    }
    player.pos.set(test.x, test.y, test.z);
    remaining -= delta;
  }
  return false;
}

const keys = Object.create(null);
const mouse = [false, false];

function updatePlayer(dt) {
  const forward = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const right = new THREE.Vector3(Math.cos(player.yaw), 0, -Math.sin(player.yaw));

  let wishX = 0;
  let wishZ = 0;
  if (keys['KeyW'] || keys['ArrowUp']) { wishX += forward.x; wishZ += forward.z; }
  if (keys['KeyS'] || keys['ArrowDown']) { wishX -= forward.x; wishZ -= forward.z; }
  if (keys['KeyD'] || keys['ArrowRight']) { wishX += right.x; wishZ += right.z; }
  if (keys['KeyA'] || keys['ArrowLeft']) { wishX -= right.x; wishZ -= right.z; }

  const len = Math.hypot(wishX, wishZ);
  if (len > 0) {
    wishX /= len;
    wishZ /= len;
  }

  const speed = (keys['ShiftLeft'] || keys['ShiftRight']) ? SPRINT_SPEED : WALK_SPEED;
  const control = player.onGround ? 14 : 6;
  player.vel.x += (wishX * speed - player.vel.x) * Math.min(1, control * dt);
  player.vel.z += (wishZ * speed - player.vel.z) * Math.min(1, control * dt);

  if (player.onGround) {
    player.vel.x *= 0.86;
    player.vel.z *= 0.86;
  }

  if (keys['Space'] && player.onGround) {
    player.vel.y = JUMP_SPEED;
    player.onGround = false;
  }

  player.vel.y -= GRAVITY * dt;
  player.vel.y = Math.max(player.vel.y, -42);

  player.onGround = false;
  sweepAxis('y', player.vel.y * dt);
  if (player.onGround) player.vel.y = 0;

  const beforeX = player.pos.x;
  const beforeZ = player.pos.z;
  if (sweepAxis('x', player.vel.x * dt, true)) player.vel.x = 0;
  if (sweepAxis('z', player.vel.z * dt, true)) player.vel.z = 0;

  const moved = Math.hypot(player.pos.x - beforeX, player.pos.z - beforeZ);
  player.bob += moved * 2.4;

  // Falling off the island.
  if (player.pos.y < -14) {
    damagePlayer(30);
    player.pos.copy(spawnPoint);
    player.vel.set(0, 0, 0);
    toast('The void spits you back onto the isle.', 2200);
  }

  camera.position.set(player.pos.x, player.pos.y + player.eye + Math.sin(player.bob) * 0.045, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
}

/* ------------------------------------------------------------------- input */

function requestLock() {
  try {
    const result = canvas.requestPointerLock();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (err) {
    // Pointer lock is unavailable; the player can still use the keyboard.
  }
}

canvas.addEventListener('mousedown', (e) => {
  if (!game.running || game.ended) return;
  if (document.pointerLockElement !== canvas) {
    requestLock();
    return;
  }
  e.preventDefault();
  if (e.button === 0) {
    mouse[0] = true;
    mineCooldown = 0;
    actionPrimary();
  } else if (e.button === 2) {
    mouse[1] = true;
    actionSecondary();
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0) mouse[0] = false;
  if (e.button === 2) mouse[1] = false;
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function actionPrimary() {
  if (game.winning > 0) return;
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const wraith = hitWraiths(camera.position, dir, 4.6);
  if (wraith) {
    wraith.hp -= 1;
    burst(wraith.group.position.x, wraith.group.position.y, wraith.group.position.z, 0x9d7bff, 7, 2.6);
    if (wraith.hp <= 0) {
      wraith.dying = 0.9;
      game.wraithsFelled += 1;
      toast('Wraith unmade.', 1500);
    }
    return;
  }
  const hit = raycastVoxel(camera.position, dir, REACH);
  if (hit) {
    breakBlock(hit);
    const def = BLOCKS[hit.type];
    mineCooldown = def ? def.mine : 0.2;
  }
}

function actionSecondary() {
  if (game.winning > 0) return;
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const hit = raycastVoxel(camera.position, dir, REACH);
  if (hit) placeBlock(hit);
}

document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  if (!game.running || game.paused) return;
  const sens = 0.0021;
  player.yaw -= e.movementX * sens;
  player.pitch -= e.movementY * sens;
  player.pitch = clamp(player.pitch, -1.53, 1.53);
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  if (locked) {
    if (game.running && !game.ended) {
      game.paused = false;
      hideScreens();
    }
  } else if (game.running && !game.ended) {
    game.paused = true;
    showPause();
  }
});

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;

  if (e.code === 'Space' && game.running) e.preventDefault();

  if (e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    if (n >= 1 && n <= HOTBAR.length) {
      selected = n - 1;
      updateHotbar();
    }
  }
  if (e.code === 'Tab') {
    e.preventDefault();
  }
});

window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
});

window.addEventListener('blur', () => {
  for (const k of Object.keys(keys)) keys[k] = false;
  mouse[0] = false;
  mouse[1] = false;
});

/* ------------------------------------------------------------------- sky */

const dayColor = new THREE.Color(0x8fd3e8);
const dawnColor = new THREE.Color(0xffab74);
const duskColor = new THREE.Color(0xff8f63);
const nightColor = new THREE.Color(0x0b1130);
const moonLightColor = new THREE.Color(0x9db4ff);
const sunLightColor = new THREE.Color(0xffeecc);

const tmpColor = new THREE.Color();

function updateSky() {
  const cycle = DAY + NIGHT;
  const t = game.time % cycle;
  const isNight = t >= DAY;
  const p = isNight ? (t - DAY) / NIGHT : t / DAY;

  game.night = isNight;

  if (isNight) {
    skyColor.copy(nightColor).lerp(new THREE.Color(0x241a3f), Math.sin(p * Math.PI) * 0.35);
    const glow = Math.max(0, 1 - Math.min(p, 1 - p) * 6);
    tmpColor.copy(skyColor).lerp(new THREE.Color(0xff9a66), glow * 0.35);
    skyColor.copy(tmpColor);

    const elev = Math.sin(Math.PI * p);
    moonMesh.position.set(Math.cos(Math.PI * p) * 170, elev * 150 + 6, 60);
    moonMesh.material.opacity = clamp(elev * 2.2, 0, 1);
    sunMesh.position.set(0, -400, 0);

    sunLight.position.copy(moonMesh.position);
    sunLight.color.copy(moonLightColor);
    sunLight.intensity = 0.22 + elev * 0.3;
    hemi.intensity = 0.3 + elev * 0.12;
    hemi.color.setHex(0x7d8bd8);
    hemi.groundColor.setHex(0x241a2e);
    starMat.opacity = clamp(elev * 1.6, 0, 0.85);
  } else {
    const elev = Math.sin(Math.PI * p);
    const edge = Math.min(p, 1 - p);
    if (edge < 0.22) {
      const blend = 1 - edge / 0.22;
      tmpColor.copy(p < 0.5 ? dawnColor : duskColor);
      skyColor.copy(dayColor).lerp(tmpColor, blend * 0.75);
    } else {
      skyColor.copy(dayColor);
    }

    sunMesh.position.set(Math.cos(Math.PI * p) * 170, elev * 150 + 6, 40);
    sunMesh.material.opacity = 1;
    moonMesh.material.opacity = 0;
    moonMesh.position.set(0, -400, 0);

    sunLight.position.copy(sunMesh.position);
    sunLight.color.copy(sunLightColor);
    sunLight.intensity = 0.35 + elev * 0.95;
    hemi.intensity = 0.45 + elev * 0.45;
    hemi.color.setHex(0xdfefff);
    hemi.groundColor.setHex(0x4a3a2a);
    starMat.opacity = Math.max(0, starMat.opacity - 0.05);

    sunMesh.material.color.setHex(0xfff2c4);
  }

  scene.background.copy(skyColor);
  scene.fog.color.copy(skyColor);

  const nightStyle = isNight;
  phasePill.classList.toggle('night', nightStyle);
  vignette.classList.toggle('night', nightStyle);
  ambient.intensity = isNight ? 0.16 : 0.34;
  phaseIcon.textContent = isNight ? '☾' : '☀';
  phaseText.textContent = isNight ? 'Nightfall' : 'Daylight';

  const remaining = isNight ? (DAY + NIGHT - t) : (DAY - t);
  phaseClock.textContent = formatClock(remaining);
  phaseFill.style.width = clamp((isNight ? p : p) * 100, 0, 100) + '%';

  // Stars drift slowly with the turning sky.
  stars.rotation.y += 0.0004;
  stars.position.copy(camera.position);
}

/* -------------------------------------------------------------------- loop */

let lastNightState = false;
let spawnTimer = 0;
let lastFrame = performance.now();

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  if (game.running && !game.paused) {
    game.time += dt;
    updatePlayer(dt);
    updateSky();

    // Mining repeats while the mouse is held.
    mineCooldown -= dt;
    if (mouse[0] && mineCooldown <= 0) actionPrimary();

    // Hover target feedback.
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    hoverHit = game.winning > 0 ? null : raycastVoxel(camera.position, dir, REACH);
    crosshair.classList.toggle('target', !!hoverHit);

    // Health regeneration in daylight.
    game.sinceDamage += dt;
    if (!game.night && game.sinceDamage > 5 && game.health < 100) {
      game.health = Math.min(100, game.health + 3.2 * dt);
      updateHealthHud();
    }

    // Day/night transitions.
    if (game.night !== lastNightState) {
      lastNightState = game.night;
      if (game.night) {
        toast('Night falls. The wraiths are waking.', 3000);
        spawnTimer = 1.5;
      } else {
        toast('Dawn. The wraiths are burning away.', 2600);
      }
    }

    // Wraith spawning during the night.
    if (game.night) {
      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnWraith();
        spawnTimer = 8 + Math.random() * 4;
      }
    }
    updateWraiths(dt);

    // Summit marker bob.
    if (summitMarker.visible) {
      summitMarker.position.y = summit.y + 2.6 + Math.sin(game.time * 2) * 0.16;
      summitMarker.rotation.y += dt * 1.3;
      markerGlow.rotation.z += dt * 0.6;
      const pulse = 1 + Math.sin(game.time * 3) * 0.06;
      markerGlow.scale.setScalar(pulse);
    }

    // Beacon animation and win countdown.
    if (beaconGroup) {
      const hum = 1 + Math.sin(game.time * 5) * 0.06;
      if (beaconBeam) {
        beaconBeam.material.opacity = 0.3 + Math.sin(game.time * 2.4) * 0.08;
        beaconBeam.scale.x = beaconBeam.scale.z = hum;
      }
      if (beaconRing) {
        beaconRing.scale.setScalar(1 + Math.sin(game.time * 2) * 0.08);
        beaconRing.rotation.z += dt;
      }
      if (beaconLight) beaconLight.intensity = 2.6 + Math.sin(game.time * 4) * 0.4;
    }

    if (game.winning > 0) {
      game.winning -= dt;
      if (game.winning <= 0) endGame(true);
    }

    updateHotbarSelectionStyle();
  }

  updateParticles(dt);
  renderer.render(scene, camera);
}

function updateHotbarSelectionStyle() {
  // Cheap: only touch the DOM when the selected slot changes.
  if (hotbarEl.dataset.selected === String(selected)) return;
  hotbarEl.dataset.selected = String(selected);
  updateHotbar();
}

/* ------------------------------------------------------------------ resize */

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ------------------------------------------------------------------- boot */

buildHotbar();
updateResourceHud();
updateHealthHud();
newGame();          // build an island so the start screen has something behind it
game.running = false;
game.paused = true;
hideScreens();
screenStart.classList.remove('hidden');
document.getElementById('hud').classList.add('hidden');
updateSky();

const loadingNote = document.getElementById('loading-note');
if (loadingNote) loadingNote.classList.add('hidden');

document.getElementById('btn-start').addEventListener('click', () => {
  newGame();
  requestLock();
});

document.getElementById('btn-resume').addEventListener('click', () => {
  screenPause.classList.add('hidden');
  game.paused = false;
  requestLock();
});

document.getElementById('btn-pause-restart').addEventListener('click', () => {
  newGame();
  requestLock();
});

document.getElementById('btn-retry').addEventListener('click', () => {
  newGame();
  requestLock();
});

document.getElementById('btn-again').addEventListener('click', () => {
  newGame();
  requestLock();
});

// Small handle for debugging in the browser console.
window.__isle = {
  game,
  player,
  inventory,
  mined,
  camera,
  getBlock,
  topSolidY,
  get summit() {
    return summit;
  },
};

requestAnimationFrame(tick);
