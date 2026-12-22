// Draws a Bomberman match on the contribution graph.
// Uses the library directly: the ready-made action also reports the username
// and the score to its author's server, the library talks only to GitHub.
import { mkdir, writeFile } from "node:fs/promises";
import { BombermanRenderer } from "pacman-contribution-graph";

const [username, outDir] = process.argv.slice(2);
const MAX_ATTEMPTS = 12;
const TIME_LIMIT_MS = 90_000;
// Frames in a row when both players repeat the same steps.
const MAX_REPEATED_FRAMES = 20;

// Every match asks GitHub for the same graph, so ask once.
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

// The same seed gives the same match, for both the light and the dark picture.
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const longestRepeat = (history) => {
  const steps = history.map(({ players }) =>
    players.map((p) => `${p.x},${p.y}`).join("|"),
  );
  let longest = 0;
  for (let period = 1; period <= 30; period++) {
    let run = 0;
    for (let i = period; i < steps.length; i++) {
      run = steps[i] === steps[i - period] ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
  }
  return longest;
};

const play = async (gameTheme, seed) => {
  Math.random = seeded(seed);
  let svg = "";
  const match = new BombermanRenderer({
    platform: "github",
    username,
    gameTheme,
    githubSettings: { accessToken: process.env.GITHUB_TOKEN },
    svgCallback: (s) => (svg = s),
  });
  const { gameHistory, players, cellEvents } = await match.start();
  return {
    svg,
    seed,
    frames: gameHistory.length,
    cells: cellEvents.length,
    repeated: longestRepeat(gameHistory),
    finished: players.some((p) => !p.alive),
  };
};

// Play several matches and keep the finished one that blows up most cells.
const good = (m) => m.finished && m.repeated <= MAX_REPEATED_FRAMES;
const startedAt = Date.now();
let best;
for (let i = 0; i < MAX_ATTEMPTS; i++) {
  if (best && Date.now() - startedAt > TIME_LIMIT_MS) break;
  const { svg, ...match } = await play("github-dark", (startedAt + i) | 0);
  if (!svg.includes("<svg") || !good(match)) continue;
  if (!best || match.cells > best.cells) best = match;
}
if (!best) throw new Error("No good match was played");
console.log("Match:", JSON.stringify(best));

await mkdir(outDir, { recursive: true });
for (const [theme, file] of [
  ["github", "bomberman.svg"],
  ["github-dark", "bomberman-dark.svg"],
]) {
  const { svg, cells } = await play(theme, best.seed);
  if (cells !== best.cells) throw new Error(`Another match for ${theme}`);
  await writeFile(`${outDir}/${file}`, svg);
}
