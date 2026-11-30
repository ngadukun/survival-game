// Emberfall — survive the night.
//
// A deterministic, seeded browser survival game. By day you gather wood,
// stone and food and craft tools; you build a campfire and a shelter; at
// night creature waves attack and you must survive them. Health and hunger
// meters, a day/night cycle, and a score of nights survived plus resources
// gathered.
//
// The same simulation code in this file drives both the browser game
// (rendered on a canvas, played with the keyboard) and the headless
// autopilot that main.ts runs. Nothing here reads the clock, the network,
// or any file: every random choice comes from the seeded generator below,
// so two runs from the same seed produce the same world and the same log.

export const SEED = 20261130;
export const WORLD_W = 26;
export const WORLD_H = 16;
export const DAY_TICKS = 48;
export const NIGHT_TICKS = 32;
export const CYCLE_TICKS = DAY_TICKS + NIGHT_TICKS;
export const TILE = 32;

// ---------------------------------------------------------------------------
// Seeded randomness (mulberry32). The only source of randomness in the game.
// ---------------------------------------------------------------------------
export function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// World generation. Tiles: grass, tree, rock, bush, water, campfire, shelter.
// ---------------------------------------------------------------------------
const TILE_TYPES = ["grass", "tree", "rock", "bush", "water"];

function generateWorld(seed) {
  const rng = makeRng(seed);
  const tiles = [];
  for (let y = 0; y < WORLD_H; y++) {
    const row = [];
    for (let x = 0; x < WORLD_W; x++) row.push("grass");
    tiles.push(row);
  }
  // A pond in the north-west corner, a small lake south-east.
  const pond = (cx, cy, r) => {
    for (let y = 0; y < WORLD_H; y++) {
      for (let x = 0; x < WORLD_W; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r * r) tiles[y][x] = "water";
      }
    }
  };
  pond(4, 3, 2);
  pond(21, 12, 2);
  // Scatter trees, rocks and berry bushes, keeping the spawn clearing free.
  const scatter = (type, count) => {
    let placed = 0;
    let guard = 0;
    while (placed < count && guard < 4000) {
      guard++;
      const x = 1 + Math.floor(rng() * (WORLD_W - 2));
      const y = 1 + Math.floor(rng() * (WORLD_H - 2));
      if (tiles[y][x] !== "grass") continue;
      if (Math.abs(x - 13) <= 1 && Math.abs(y - 8) <= 1) continue;
      tiles[y][x] = type;
      placed++;
    }
  };
  scatter("tree", 46);
  scatter("rock", 26);
  scatter("bush", 18);
  return tiles;
}

// ---------------------------------------------------------------------------
// Game state.
// ---------------------------------------------------------------------------
export function createGame(seed = SEED) {
  const tiles = generateWorld(seed);
  return {
    seed,
    tiles,
    tick: 0,
    day: 1,
    phase: "day",
    player: { x: 13, y: 8, hp: 100, hunger: 100, wood: 0, stone: 0, food: 0, axe: false },
    campfire: null,
    shelter: null,
    creatures: [],
    gathered: { wood: 0, stone: 0, food: 0 },
    kills: 0,
    nightsSurvived: 0,
    over: false,
    causeOfDeath: null,
    log: [],
  };
}

export function phaseOf(tick) {
  return tick % CYCLE_TICKS < DAY_TICKS ? "day" : "night";
}

export function tileAt(state, x, y) {
  if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return "water";
  return state.tiles[y][x];
}

export function isWalkable(state, x, y) {
  const t = tileAt(state, x, y);
  return t !== "water";
}

function manhattan(ax, ay, bx, by) {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function nearCampfire(state, x, y) {
  if (!state.campfire) return false;
  return manhattan(x, y, state.campfire.x, state.campfire.y) <= 2;
}

function onShelter(state, x, y) {
  return !!state.shelter && state.shelter.x === x && state.shelter.y === y;
}

// Find the nearest tile of any of the given types (BFS, deterministic order).
export function nearestTile(state, types, fromX, fromY) {
  const seen = new Set([fromX + "," + fromY]);
  const queue = [[fromX, fromY, 0]];
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  while (queue.length > 0) {
    const [x, y, d] = queue.shift();
    if (d > 0 && types.includes(tileAt(state, x, y))) return { x, y, dist: d };
    for (const [dx, dy] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      const key = nx + "," + ny;
      if (nx < 0 || ny < 0 || nx >= WORLD_W || ny >= WORLD_H) continue;
      if (seen.has(key) || !isWalkable(state, nx, ny)) continue;
      seen.add(key);
      queue.push([nx, ny, d + 1]);
    }
  }
  return null;
}

// One greedy step toward a target tile, avoiding water. Deterministic:
// try the axis that closes the gap first, then the other, then any open side.
export function stepToward(state, tx, ty) {
  const p = state.player;
  const dx = Math.sign(tx - p.x);
  const dy = Math.sign(ty - p.y);
  const tries = [];
  if (dx !== 0) tries.push([dx, 0]);
  if (dy !== 0) tries.push([0, dy]);
  if (dx !== 0) tries.push([0, 1], [0, -1]);
  if (dy !== 0) tries.push([1, 0], [-1, 0]);
  tries.push([1, 0], [0, 1], [-1, 0], [0, -1]);
  for (const [sx, sy] of tries) {
    if (isWalkable(state, p.x + sx, p.y + sy)) return { type: "move", dx: sx, dy: sy };
  }
  return { type: "wait" };
}

// ---------------------------------------------------------------------------
// Actions. step() applies one player action, then the creatures act, then
// hunger, healing and the day/night clock advance. Returns event strings.
// ---------------------------------------------------------------------------
export function step(state, action) {
  if (state.over) return ["game already over"];
  const events = [];
  const p = state.player;
  const here = tileAt(state, p.x, p.y);

  if (action.type === "move") {
    const nx = p.x + action.dx;
    const ny = p.y + action.dy;
    if (isWalkable(state, nx, ny)) {
      p.x = nx;
      p.y = ny;
      events.push(`move to (${nx},${ny})`);
    } else {
      events.push(`blocked at (${nx},${ny})`);
    }
  } else if (action.type === "gather") {
    if (here === "tree") {
      const n = p.axe ? 4 : 2;
      p.wood += n;
      state.gathered.wood += n;
      state.tiles[p.y][p.x] = "grass";
      events.push(`chopped tree +${n} wood`);
    } else if (here === "rock") {
      const n = p.axe ? 3 : 2;
      p.stone += n;
      state.gathered.stone += n;
      state.tiles[p.y][p.x] = "grass";
      events.push(`mined rock +${n} stone`);
    } else if (here === "bush") {
      p.food += 3;
      state.gathered.food += 3;
      state.tiles[p.y][p.x] = "grass";
      events.push(`picked berries +3 food`);
    } else {
      events.push(`nothing to gather here`);
    }
  } else if (action.type === "craft") {
    if (!p.axe && p.wood >= 3 && p.stone >= 2) {
      p.wood -= 3;
      p.stone -= 2;
      p.axe = true;
      events.push(`crafted a stone axe`);
    } else {
      events.push(`cannot craft axe (needs 3 wood + 2 stone)`);
    }
  } else if (action.type === "build") {
    if (action.what === "campfire") {
      if (!state.campfire && p.wood >= 5 && here === "grass") {
        p.wood -= 5;
        state.campfire = { x: p.x, y: p.y };
        state.tiles[p.y][p.x] = "campfire";
        events.push(`built a campfire at (${p.x},${p.y})`);
      } else {
        events.push(`cannot build campfire here`);
      }
    } else if (action.what === "shelter") {
      if (!state.shelter && state.campfire && p.wood >= 8 && p.stone >= 4 && here === "grass") {
        p.wood -= 8;
        p.stone -= 4;
        state.shelter = { x: p.x, y: p.y };
        state.tiles[p.y][p.x] = "shelter";
        events.push(`built a shelter at (${p.x},${p.y})`);
      } else {
        events.push(`cannot build shelter here (needs campfire first, 8 wood + 4 stone)`);
      }
    }
  } else if (action.type === "eat") {
    if (p.food > 0 && (p.hunger < 100 || p.hp < 100)) {
      p.food -= 1;
      p.hunger = Math.min(100, p.hunger + 30);
      p.hp = Math.min(100, p.hp + 4);
      events.push(`ate food (hunger ${p.hunger}, hp ${p.hp})`);
    } else {
      events.push(`nothing to eat`);
    }
  } else if (action.type === "attack") {
    const target = state.creatures.find(
      (c) => manhattan(c.x, c.y, p.x, p.y) === 1,
    );
    if (target) {
      const dmg = p.axe ? 18 : 10;
      target.hp -= dmg;
      events.push(`hit creature at (${target.x},${target.y}) for ${dmg}`);
      if (target.hp <= 0) {
        state.creatures = state.creatures.filter((c) => c !== target);
        state.kills += 1;
        events.push(`creature slain (${state.kills} total)`);
      }
    } else {
      events.push(`no creature in reach`);
    }
  }

  // Nightfall: spawn the wave when the phase flips to night.
  const prevPhase = state.phase;
  state.tick += 1;
  state.phase = phaseOf(state.tick);
  if (state.phase === "night" && prevPhase === "day") {
    const rng = makeRng(state.seed * 1000 + state.day * 77 + 5);
    const count = 1 + state.day;
    for (let i = 0; i < count; i++) {
      let x;
      let y;
      let guard = 0;
      do {
        const edge = Math.floor(rng() * 4);
        if (edge === 0) { x = Math.floor(rng() * WORLD_W); y = 0; }
        else if (edge === 1) { x = Math.floor(rng() * WORLD_W); y = WORLD_H - 1; }
        else if (edge === 2) { x = 0; y = Math.floor(rng() * WORLD_H); }
        else { x = WORLD_W - 1; y = Math.floor(rng() * WORLD_H); }
        guard++;
      } while (!isWalkable(state, x, y) && guard < 50);
      if (isWalkable(state, x, y)) {
        state.creatures.push({ x, y, hp: 20 });
      }
    }
    events.push(`night ${state.day} falls — ${state.creatures.length} creatures stir`);
  }
  if (state.phase === "day" && prevPhase === "night") {
    state.nightsSurvived += 1;
    state.day += 1;
    const fled = state.creatures.length;
    state.creatures = [];
    events.push(`dawn of day ${state.day} — survived night ${state.nightsSurvived} (${fled} creatures melt away in the daylight)`);
  }

  // Creatures hunt the player, one step each, then strike if adjacent.
  for (const c of [...state.creatures]) {
    if (state.over) break;
    const d = manhattan(c.x, c.y, p.x, p.y);
    if (d === 1) {
      let dmg = 8;
      if (nearCampfire(state, p.x, p.y)) dmg = 4;
      if (onShelter(state, p.x, p.y)) dmg = 4;
      p.hp -= dmg;
      events.push(`creature bites for ${dmg} (hp ${p.hp})`);
    } else {
      const dx = Math.sign(p.x - c.x);
      const dy = Math.sign(p.y - c.y);
      const options = [];
      if (dx !== 0) options.push([dx, 0]);
      if (dy !== 0) options.push([0, dy]);
      if (dx !== 0) options.push([0, 1], [0, -1]);
      if (dy !== 0) options.push([1, 0], [-1, 0]);
      for (const [sx, sy] of options) {
        if (isWalkable(state, c.x + sx, c.y + sy)) {
          c.x += sx;
          c.y += sy;
          break;
        }
      }
    }
  }

  // Hunger drains; starvation hurts. Campfire and shelter heal at night.
  p.hunger = Math.max(0, p.hunger - 1);
  if (p.hunger === 0) {
    p.hp -= 2;
    events.push(`starving (hp ${p.hp})`);
  }
  if (state.phase === "night") {
    if (onShelter(state, p.x, p.y)) {
      p.hp = Math.min(100, p.hp + 4);
    } else if (nearCampfire(state, p.x, p.y)) {
      p.hp = Math.min(100, p.hp + 2);
    }
  }

  if (p.hp <= 0) {
    p.hp = 0;
    state.over = true;
    state.causeOfDeath = p.hunger === 0 ? "starvation" : "slain by creatures";
    events.push(`you died on day ${state.day} — ${state.causeOfDeath}`);
  }
  return events;
}

export function score(state) {
  return (
    state.nightsSurvived * 100 +
    state.gathered.wood +
    state.gathered.stone +
    state.gathered.food +
    state.kills * 10
  );
}

// ---------------------------------------------------------------------------
// Autopilot: a deterministic day/night policy. Gather and build by day,
// hold the campfire and fight by night, eat when hurt or hungry.
// ---------------------------------------------------------------------------
export function autopilot(state) {
  const p = state.player;
  const here = tileAt(state, p.x, p.y);

  // At night a creature in reach is the emergency: strike before eating.
  if (state.phase === "night") {
    const adjacent = state.creatures.some(
      (c) => manhattan(c.x, c.y, p.x, p.y) === 1,
    );
    if (adjacent) return { type: "attack" };
  }

  if (p.hp <= 25 && p.food > 0) return { type: "eat" };

  if (state.phase === "night") {
    if (state.shelter && !onShelter(state, p.x, p.y)) {
      return stepToward(state, state.shelter.x, state.shelter.y);
    }
    if (state.campfire && !nearCampfire(state, p.x, p.y)) {
      return stepToward(state, state.campfire.x, state.campfire.y);
    }
    return { type: "wait" };
  }

  // Daytime.
  if (here === "tree" || here === "rock" || here === "bush") {
    return { type: "gather" };
  }
  if (!p.axe && p.wood >= 3 && p.stone >= 2) return { type: "craft" };
  if (!state.campfire && p.wood >= 5) return { type: "build", what: "campfire" };
  if (
    state.campfire &&
    !state.shelter &&
    p.wood >= 8 &&
    p.stone >= 4 &&
    here === "grass"
  ) {
    return { type: "build", what: "shelter" };
  }
  if (p.hunger < 40 && p.food > 0) return { type: "eat" };

  let target = null;
  if (p.wood < 8) target = nearestTile(state, ["tree"], p.x, p.y);
  if (!target && p.stone < 6) target = nearestTile(state, ["rock"], p.x, p.y);
  if (!target && p.food < 4) target = nearestTile(state, ["bush"], p.x, p.y);
  if (!target) target = nearestTile(state, ["tree", "rock", "bush"], p.x, p.y);
  if (!target) return { type: "wait" };
  if (target.x === p.x && target.y === p.y) return { type: "gather" };
  return stepToward(state, target.x, target.y);
}

export function runAutopilot(seed = SEED, maxTicks = CYCLE_TICKS * 8) {
  const state = createGame(seed);
  const log = [];
  while (!state.over && state.tick < maxTicks) {
    const action = autopilot(state);
    const events = step(state, action);
    const t = String(state.tick).padStart(3, "0");
    log.push(`t${t} D${state.day} ${state.phase} ${action.type} :: ${events.join("; ")}`);
  }
  return { state, log };
}

// ---------------------------------------------------------------------------
// Browser rendering + input. Only used by game/index.html; main.ts never
// calls these, so importing this module in Node touches no DOM.
// ---------------------------------------------------------------------------
const TILE_COLORS = {
  grass: "#3f7a37",
  tree: "#2c5c26",
  rock: "#5d5d5d",
  bush: "#4a7c2f",
  water: "#2b6cb0",
  campfire: "#6b4a1f",
  shelter: "#7a5a33",
};

export function drawGame(ctx, state) {
  ctx.clearRect(0, 0, WORLD_W * TILE, WORLD_H * TILE);
  for (let y = 0; y < WORLD_H; y++) {
    for (let x = 0; x < WORLD_W; x++) {
      const t = state.tiles[y][x];
      ctx.fillStyle = TILE_COLORS[t] || "#3f7a37";
      ctx.fillRect(x * TILE, y * TILE, TILE, TILE);
      ctx.strokeStyle = "rgba(0,0,0,0.15)";
      ctx.strokeRect(x * TILE + 0.5, y * TILE + 0.5, TILE - 1, TILE - 1);
      if (t === "tree") {
        ctx.fillStyle = "#1d3d18";
        ctx.beginPath();
        ctx.arc(x * TILE + 16, y * TILE + 14, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#8a5a2b";
        ctx.fillRect(x * TILE + 13, y * TILE + 20, 6, 10);
      } else if (t === "rock") {
        ctx.fillStyle = "#9a9a9a";
        ctx.beginPath();
        ctx.moveTo(x * TILE + 7, y * TILE + 24);
        ctx.lineTo(x * TILE + 12, y * TILE + 9);
        ctx.lineTo(x * TILE + 23, y * TILE + 12);
        ctx.lineTo(x * TILE + 26, y * TILE + 24);
        ctx.closePath();
        ctx.fill();
      } else if (t === "bush") {
        ctx.fillStyle = "#224d16";
        ctx.beginPath();
        ctx.arc(x * TILE + 11, y * TILE + 18, 7, 0, Math.PI * 2);
        ctx.arc(x * TILE + 21, y * TILE + 18, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#e5484d";
        ctx.beginPath();
        ctx.arc(x * TILE + 11, y * TILE + 16, 2.5, 0, Math.PI * 2);
        ctx.arc(x * TILE + 21, y * TILE + 20, 2.5, 0, Math.PI * 2);
        ctx.arc(x * TILE + 16, y * TILE + 12, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (t === "campfire") {
        ctx.fillStyle = "#ff9f1c";
        ctx.beginPath();
        ctx.moveTo(x * TILE + 16, y * TILE + 5);
        ctx.lineTo(x * TILE + 24, y * TILE + 20);
        ctx.lineTo(x * TILE + 8, y * TILE + 20);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#ffd60a";
        ctx.beginPath();
        ctx.moveTo(x * TILE + 16, y * TILE + 12);
        ctx.lineTo(x * TILE + 21, y * TILE + 22);
        ctx.lineTo(x * TILE + 11, y * TILE + 22);
        ctx.closePath();
        ctx.fill();
      } else if (t === "shelter") {
        ctx.fillStyle = "#a9804a";
        ctx.beginPath();
        ctx.moveTo(x * TILE + 4, y * TILE + 26);
        ctx.lineTo(x * TILE + 16, y * TILE + 6);
        ctx.lineTo(x * TILE + 28, y * TILE + 26);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#5b3a1a";
        ctx.fillRect(x * TILE + 13, y * TILE + 18, 6, 8);
      }
    }
  }
  // Campfire glow.
  if (state.campfire) {
    const g = ctx.createRadialGradient(
      state.campfire.x * TILE + 16, state.campfire.y * TILE + 16, 8,
      state.campfire.x * TILE + 16, state.campfire.y * TILE + 16, 90,
    );
    g.addColorStop(0, "rgba(255,160,30,0.35)");
    g.addColorStop(1, "rgba(255,160,30,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WORLD_W * TILE, WORLD_H * TILE);
  }
  // Creatures: dark shapes with glowing eyes.
  for (const c of state.creatures) {
    ctx.fillStyle = "#3b0a0a";
    ctx.beginPath();
    ctx.arc(c.x * TILE + 16, c.y * TILE + 16, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ff3b30";
    ctx.beginPath();
    ctx.arc(c.x * TILE + 11, c.y * TILE + 13, 2.5, 0, Math.PI * 2);
    ctx.arc(c.x * TILE + 21, c.y * TILE + 13, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // Player.
  const p = state.player;
  ctx.fillStyle = "#2f80ed";
  ctx.beginPath();
  ctx.arc(p.x * TILE + 16, p.y * TILE + 16, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffd60a";
  ctx.fillRect(p.x * TILE + 11, p.y * TILE + 2, 10, 4);
  if (p.axe) {
    ctx.strokeStyle = "#c0c0c0";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(p.x * TILE + 24, p.y * TILE + 10);
    ctx.lineTo(p.x * TILE + 28, p.y * TILE + 22);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  // Night falls over the world.
  if (state.phase === "night") {
    ctx.fillStyle = "rgba(8,10,40,0.45)";
    ctx.fillRect(0, 0, WORLD_W * TILE, WORLD_H * TILE);
  }
  if (state.over) {
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(0, 0, WORLD_W * TILE, WORLD_H * TILE);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 34px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("You did not survive the night", WORLD_W * TILE / 2, WORLD_H * TILE / 2 - 8);
    ctx.font = "20px sans-serif";
    ctx.fillText(
      `Score ${score(state)} — ${state.nightsSurvived} night(s) survived — ${state.causeOfDeath}`,
      WORLD_W * TILE / 2, WORLD_H * TILE / 2 + 26,
    );
    ctx.textAlign = "left";
  }
}

// Keyboard controls: arrows/WASD move, E gather, C craft axe,
// B build (campfire, then shelter), F eat, Space attack, Enter wait.
export function startBrowserGame(canvas, hudEl, statusEl, seed = SEED) {
  const ctx = canvas.getContext("2d");
  let state = createGame(seed);
  let lastEvents = ["Welcome to Emberfall. Gather by day — survive the night."];

  function render() {
    drawGame(ctx, state);
    const p = state.player;
    const cycle = state.tick % CYCLE_TICKS;
    const clock = state.phase === "day"
      ? `Day ${state.day} — ${cycle}/${DAY_TICKS} ticks to nightfall`
      : `Night ${state.day} — ${cycle - DAY_TICKS}/${NIGHT_TICKS} ticks to dawn`;
    hudEl.innerHTML =
      `<b>${clock}</b> &nbsp; HP ${p.hp} &nbsp; Hunger ${p.hunger} &nbsp; ` +
      `Wood ${p.wood} &nbsp; Stone ${p.stone} &nbsp; Food ${p.food} &nbsp; ` +
      `Axe ${p.axe ? "yes" : "no"} &nbsp; Campfire ${state.campfire ? "built" : "—"} &nbsp; ` +
      `Shelter ${state.shelter ? "built" : "—"} &nbsp; Nights ${state.nightsSurvived} &nbsp; ` +
      `Kills ${state.kills} &nbsp; Score ${score(state)}`;
    statusEl.textContent = lastEvents.join(" — ");
  }

  function act(action) {
    if (state.over) return;
    lastEvents = step(state, action);
    render();
  }

  const params = new URLSearchParams(window.location.search);
  const demoTicks = parseInt(params.get("demo") || "0", 10);
  if (demoTicks > 0) {
    for (let i = 0; i < demoTicks && !state.over; i++) {
      lastEvents = step(state, autopilot(state));
    }
    render();
    return { getState: () => state, act };
  }

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "arrowup" || k === "w") act({ type: "move", dx: 0, dy: -1 });
    else if (k === "arrowdown" || k === "s") act({ type: "move", dx: 0, dy: 1 });
    else if (k === "arrowleft" || k === "a") act({ type: "move", dx: -1, dy: 0 });
    else if (k === "arrowright" || k === "d") act({ type: "move", dx: 1, dy: 0 });
    else if (k === "e") act({ type: "gather" });
    else if (k === "c") act({ type: "craft" });
    else if (k === "b") {
      act({ type: "build", what: state.campfire ? "shelter" : "campfire" });
    } else if (k === "f") act({ type: "eat" });
    else if (k === " ") { e.preventDefault(); act({ type: "attack" }); }
    else if (k === "enter") act({ type: "wait" });
    else return;
    e.preventDefault();
  });

  render();
  return { getState: () => state, act };
}

export function summarize(state) {
  return {
    seed: state.seed,
    ticks: state.tick,
    daysReached: state.day,
    nightsSurvived: state.nightsSurvived,
    creaturesSlain: state.kills,
    gathered: { ...state.gathered },
    inventory: {
      wood: state.player.wood,
      stone: state.player.stone,
      food: state.player.food,
      axe: state.player.axe,
    },
    campfireBuilt: !!state.campfire,
    shelterBuilt: !!state.shelter,
    finalHp: state.player.hp,
    finalHunger: state.player.hunger,
    gameOver: state.over,
    causeOfDeath: state.causeOfDeath,
    score: score(state),
  };
}
