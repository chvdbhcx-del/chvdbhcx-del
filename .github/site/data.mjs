// Saves the contribution days for the interactive graph.
// Only what the public profile shows: counts per day, and commits per day in
// public repositories. Private repositories are never named.
import { writeFile } from "node:fs/promises";

const [login, outFile] = process.argv.slice(2);
const LEVELS = [
  "NONE",
  "FIRST_QUARTILE",
  "SECOND_QUARTILE",
  "THIRD_QUARTILE",
  "FOURTH_QUARTILE",
];

const reply = await fetch("https://api.github.com/graphql", {
  method: "POST",
  headers: {
    Authorization: `bearer ${process.env.GITHUB_TOKEN}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    variables: { login },
    query: `query ($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays { date contributionCount contributionLevel }
            }
          }
          commitContributionsByRepository(maxRepositories: 100) {
            repository { name isPrivate }
            contributions(first: 100, orderBy: { field: OCCURRED_AT, direction: DESC }) {
              nodes { occurredAt commitCount }
            }
          }
        }
      }
    }`,
  }),
});
if (!reply.ok) throw new Error(`GitHub answered ${reply.status}`);
const { data, errors } = await reply.json();
if (errors?.length) throw new Error(errors.map((e) => e.message).join("; "));

const { contributionCalendar, commitContributionsByRepository } =
  data.user.contributionsCollection;

const repos = {};
for (const { repository, contributions } of commitContributionsByRepository) {
  if (repository.isPrivate !== false) continue;
  for (const { occurredAt, commitCount } of contributions.nodes) {
    (repos[occurredAt.slice(0, 10)] ??= []).push([repository.name, commitCount]);
  }
}
for (const list of Object.values(repos)) list.sort((a, b) => b[1] - a[1]);

const days = contributionCalendar.weeks
  .flatMap((w) => w.contributionDays)
  .map((d) => [d.date, d.contributionCount, LEVELS.indexOf(d.contributionLevel)]);
if (!days.length) throw new Error("No contribution days");

await writeFile(
  outFile,
  JSON.stringify({
    login,
    updatedAt: new Date().toISOString(),
    total: contributionCalendar.totalContributions,
    days,
    repos,
  }),
);
console.log(`Days: ${days.length}, total: ${contributionCalendar.totalContributions}`);
