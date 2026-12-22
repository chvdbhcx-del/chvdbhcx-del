// Draws Pac-Man on the contribution graph.
// Uses the library directly: the ready-made action also reports the username
// and the score to its author's server, the library talks only to GitHub.
import { mkdir, writeFile } from "node:fs/promises";
import { ArcadeRenderer } from "pacman-contribution-graph";

const [username, outDir] = process.argv.slice(2);

const draw = (gameTheme) =>
  new Promise((resolve, reject) => {
    let svg = "";
    new ArcadeRenderer({
      game: "pacman",
      platform: "github",
      username,
      gameTheme,
      githubSettings: { accessToken: process.env.GITHUB_TOKEN },
      svgCallback: (s) => (svg = s),
      gameOverCallback: () => resolve(svg),
      pointsIncreasedCallback: () => {},
    })
      .start()
      .catch(reject);
  });

await mkdir(outDir, { recursive: true });
for (const [theme, file] of [
  ["github", "pacman.svg"],
  ["github-dark", "pacman-dark.svg"],
]) {
  const svg = await draw(theme);
  if (!svg.includes("<svg")) throw new Error(`No picture for ${theme}`);
  await writeFile(`${outDir}/${file}`, svg);
}
