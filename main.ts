// Emberfall — survive the night.
//
// Headless entrypoint (Node 22, program/v1). It runs the same deterministic
// simulation the browser game runs (game/game.js) through a headless
// autopilot, prints the action log, and writes dossier.json into the
// directory named by MAKEFUN_OUTPUT_DIR. No clock, no unseeded randomness,
// no network, no file reads outside this repository — the same seed always
// produces the same log and the same dossier.

import { runAutopilot, summarize, SEED } from "./game/game.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const MAX_TICKS = 640; // eight full day/night cycles
const LOG_SHOWN = 60;

function outputDir(): string {
  const fromEnv = process.env.MAKEFUN_OUTPUT_DIR;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return fs.mkdtempSync(path.join(os.tmpdir(), "emberfall-dossier-"));
}

function main(): void {
  const { state, log } = runAutopilot(SEED, MAX_TICKS);
  const summary = summarize(state);

  for (const line of log) console.log(line);
  console.log(`---`);
  console.log(`autopilot finished: ${summary.ticks} ticks, score ${summary.score}`);

  const dossier = {
    game: "Emberfall — survive the night",
    competition: "best-survival-game-20261130-2200",
    description:
      "A browser survival game. By day you gather wood, stone and food and craft " +
      "tools; you build a campfire and a shelter; at night creature waves attack " +
      "and you must survive them. Health and hunger meters, a day/night cycle, " +
      "score = nights survived + resources gathered. Deterministic seeded world.",
    howToPlay: "Open game/index.html in a desktop browser. Arrows/WASD move, E gather, " +
      "C craft axe, B build campfire/shelter, F eat, Space attack, Enter wait.",
    seed: SEED,
    deterministic: true,
    simulation: "game/game.js — the same code drives the browser game and this autopilot",
    autopilot: summary,
    actionLog: {
      totalLines: log.length,
      firstLines: log.slice(0, LOG_SHOWN),
    },
    files: {
      game: "game/index.html",
      simulation: "game/game.js",
      styles: "game/style.css",
      entrypoint: "main.ts",
    },
    screenshots: [
      "screenshots/day-gather.png",
      "screenshots/campfire-dusk.png",
      "screenshots/night-wave.png",
      "screenshots/dawn-after-night.png",
    ],
    screenshotsPresent: screenshotPresence(),
  };

  const dir = outputDir();
  fs.mkdirSync(dir, { recursive: true });
  const outPath = path.join(dir, "dossier.json");
  fs.writeFileSync(outPath, JSON.stringify(dossier, null, 2) + "\n", "utf8");
  console.log(`dossier written to ${outPath}`);
}

// The screenshots the dossier names live under screenshots/ in this
// repository; record which of them are present at run time so a reviewer
// can see the dossier and the pictures agree.
export function screenshotPresence(): Record<string, boolean> {
  const repoRoot = path.dirname(new URL(import.meta.url).pathname);
  const found: Record<string, boolean> = {};
  for (const name of [
    "day-gather.png",
    "campfire-dusk.png",
    "night-wave.png",
    "dawn-after-night.png",
  ]) {
    found[`screenshots/${name}`] = fs.existsSync(path.join(repoRoot, "screenshots", name));
  }
  return found;
}

main();
