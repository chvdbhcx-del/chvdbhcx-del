// Draws Pac-Man on the contribution graph.
// Uses the library directly: the ready-made action also reports the username
// and the score to its author's server, the library talks only to GitHub.
import { mkdir, writeFile } from "node:fs/promises";
import { PacmanRenderer } from "pacman-contribution-graph";

const [username, outDir] = process.argv.slice(2);
const ATTEMPTS = 30;
const SAFE_DISTANCE = 8;

// Every game asks GitHub for the same graph, so ask once.
const realFetch = globalThis.fetch;
const replies = new Map();
globalThis.fetch = async (url, options) => {
  const key = `${url} ${options?.body ?? ""}`;
  if (!replies.has(key)) {
    const reply = await realFetch(url, options);
    if (!reply.ok) return reply;
    replies.set(key, await reply.text());
  }
  return new Response(replies.get(key));
};

// The same seed gives the same game, for both the light and the dark picture.
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// The library always revives Pac-Man at one point, with the ghosts on their
// starting places, so he can die the same way many times in a row. Revive him
// on a random uneaten cell away from the ghosts instead.
const reviveElsewhere = (store) => {
  let ghosts = store.ghosts;
  let placed = 0;
  Object.defineProperty(store, "ghosts", {
    get: () => ghosts,
    // The library assigns new ghosts at the start and right after each revival.
    set(value) {
      ghosts = value;
      if (placed++ === 0) return;
      const cells = store.grid.flatMap((column, x) =>
        column.flatMap((cell, y) => {
          const far = ghosts.every(
            (g) => Math.abs(g.x - x) + Math.abs(g.y - y) >= SAFE_DISTANCE,
          );
          return far && cell.level !== "NONE" ? [[x, y]] : [];
        }),
      );
      if (!cells.length) cells.push([0, 0], [0, 6], [52, 0], [52, 6]);
      const [x, y] = cells[Math.floor(Math.random() * cells.length)];
      Object.assign(store.pacman, { x, y });
    },
  });
};

const play = async (gameTheme, seed) => {
  Math.random = seeded(seed);
  let svg = "";
  const game = new PacmanRenderer({
    platform: "github",
    username,
    gameTheme,
    githubSettings: { accessToken: process.env.GITHUB_TOKEN },
    svgCallback: (s) => (svg = s),
  });
  const finished = game.start();
  reviveElsewhere(game.store);
  const { gameHistory } = await finished;
  const deaths = gameHistory.filter(
    ({ pacman }, i) =>
      pacman.deadRemainingDuration > 0 &&
      !gameHistory[i - 1]?.pacman.deadRemainingDuration,
  );
  return { svg, seed, frames: gameHistory.length, deaths: deaths.length };
};

// Play several games and keep the one where Pac-Man dies least.
const firstSeed = Date.now() | 0;
let best;
for (let i = 0; i < ATTEMPTS; i++) {
  const { svg, ...game } = await play("github-dark", firstSeed + i);
  if (!svg.includes("<svg")) continue;
  if (!best || game.deaths < best.deaths) best = game;
}
if (!best) throw new Error("No game was drawn");
console.log(`Deaths: ${best.deaths}, frames: ${best.frames}`);

await mkdir(outDir, { recursive: true });
for (const [theme, file] of [
  ["github", "pacman.svg"],
  ["github-dark", "pacman-dark.svg"],
]) {
  const { svg, deaths } = await play(theme, best.seed);
  if (deaths !== best.deaths) throw new Error(`Another game for ${theme}`);
  await writeFile(`${outDir}/${file}`, svg);
}
