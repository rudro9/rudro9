// Reads public data from the GitHub GraphQL API and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a message and exits cleanly (render.mjs then uses sample data).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await fs.readFile(path.join(here, 'config.json'), 'utf8'));
const login = config.username;
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('GITHUB_TOKEN is not set, skipping fetch. render.mjs will use sample data.');
  process.exit(0);
}

async function gql(query, variables = {}) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': `${login}-profile-cards`,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status} ${res.statusText}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors.map((e) => e.message).join('; '));
  return json.data;
}

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

try {
  // 1. profile + the last year of the contribution calendar
  const base = await gql(
    `query($login:String!){
      user(login:$login){
        createdAt
        followers{ totalCount }
        contributionsCollection{
          contributionCalendar{
            totalContributions
            weeks{ contributionDays{ date contributionCount contributionLevel weekday } }
          }
        }
      }
    }`,
    { login },
  );
  const user = base.user;
  if (!user) throw new Error(`User "${login}" was not found`);

  // 2. lifetime totals, one aliased block per calendar year
  const firstYear = new Date(user.createdAt).getUTCFullYear();
  const thisYear = new Date().getUTCFullYear();
  const blocks = [];
  for (let y = firstYear; y <= thisYear; y++) {
    const from = `${y}-01-01T00:00:00Z`;
    const to = y === thisYear ? new Date().toISOString() : `${y}-12-31T23:59:59Z`;
    blocks.push(
      `y${y}: contributionsCollection(from:"${from}", to:"${to}"){
        totalCommitContributions totalPullRequestContributions
        totalIssueContributions totalPullRequestReviewContributions
      }`,
    );
  }
  const years = await gql(`query($login:String!){ user(login:$login){ ${blocks.join('\n')} } }`, { login });
  const totals = { commits: 0, pullRequests: 0, issues: 0, reviews: 0, stars: 0, repos: 0, followers: user.followers.totalCount };
  for (const c of Object.values(years.user)) {
    totals.commits += c.totalCommitContributions;
    totals.pullRequests += c.totalPullRequestContributions;
    totals.issues += c.totalIssueContributions;
    totals.reviews += c.totalPullRequestReviewContributions;
  }

  // 3. repositories: stars, count and language sizes
  const repos = [];
  const langBytes = new Map();
  let after = null;
  for (;;) {
    const page = await gql(
      `query($login:String!,$after:String){
        user(login:$login){
          repositories(first:100, after:$after, ownerAffiliations:OWNER, privacy:PUBLIC, orderBy:{field:STARGAZERS, direction:DESC}){
            totalCount
            pageInfo{ hasNextPage endCursor }
            nodes{
              name description stargazerCount forkCount isFork isArchived
              primaryLanguage{ name }
              languages(first:10, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name color } } }
            }
          }
        }
      }`,
      { login, after },
    );
    const r = page.user.repositories;
    totals.repos = r.totalCount;
    for (const n of r.nodes) {
      repos.push({
        name: n.name,
        description: n.description,
        stars: n.stargazerCount,
        forks: n.forkCount,
        language: n.primaryLanguage?.name ?? null,
      });
      if (n.isFork) continue;
      totals.stars += n.stargazerCount;
      for (const e of n.languages.edges) {
        const cur = langBytes.get(e.node.name) ?? { size: 0, color: e.node.color };
        cur.size += e.size;
        langBytes.set(e.node.name, cur);
      }
    }
    if (!r.pageInfo.hasNextPage) break;
    after = r.pageInfo.endCursor;
  }

  const cal = user.contributionsCollection.contributionCalendar;
  const out = {
    generatedAt: new Date().toISOString(),
    login,
    createdAt: user.createdAt,
    totals,
    calendar: {
      total: cal.totalContributions,
      weeks: cal.weeks.map((w) =>
        w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] ?? 0, weekday: d.weekday })),
      ),
    },
    languages: [...langBytes].map(([name, v]) => ({ name, color: v.color, size: v.size })).sort((a, b) => b.size - a.size),
    repos,
  };

  await fs.mkdir(path.join(here, 'data'), { recursive: true });
  await fs.writeFile(path.join(here, 'data', 'github.json'), JSON.stringify(out, null, 2));
  console.log(`Saved profile/data/github.json (${totals.commits} commits, ${totals.repos} repos, ${cal.totalContributions} contributions in the last year).`);
} catch (err) {
  console.error(`fetch failed: ${err.message}`);
  process.exitCode = 1;
}
