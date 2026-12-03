// Daily snapshot of your followers, run by .github/workflows/snapshot.yml.
// Writes data/history.json, which the web page reads to show who unfollowed you and when.
// Read-only: this script never follows or unfollows anyone.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const USER = process.env.GH_USER || process.env.GITHUB_REPOSITORY_OWNER;
const TOKEN = process.env.GH_TOKEN;
const FILE = 'data/history.json';
const MAX_EVENTS = 2000;

if (!USER) throw new Error('Set GH_USER (defaults to the repository owner in GitHub Actions).');

async function listAll(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com${path}?per_page=100&page=${page}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      },
    });
    if (!res.ok) throw new Error(`${path}: GitHub answered ${res.status} ${await res.text()}`);
    const items = await res.json();
    out.push(...items.map((u) => u.login));
    if (items.length < 100) break;
  }
  return out.sort((a, b) => a.localeCompare(b));
}

const followers = await listAll(`/users/${USER}/followers`);
const following = await listAll(`/users/${USER}/following`);

let prev = null;
try {
  prev = JSON.parse(await readFile(FILE, 'utf8'));
  if (prev.user?.toLowerCase() !== USER.toLowerCase()) prev = null; // template copied with someone else's data
} catch { /* first run */ }

const now = new Date().toISOString();
const events = prev?.events ?? [];
if (prev) {
  const before = new Set(prev.followers);
  const after = new Set(followers);
  for (const login of before) if (!after.has(login)) events.push({ at: now, type: 'unfollowed', login });
  for (const login of after) if (!before.has(login)) events.push({ at: now, type: 'followed', login });
}

const history = {
  user: USER,
  updatedAt: now,
  followers,
  following,
  events: events.slice(-MAX_EVENTS),
};

await mkdir('data', { recursive: true });
await writeFile(FILE, JSON.stringify(history, null, 2) + '\n');

const added = events.length - (prev?.events?.length ?? 0);
console.log(`@${USER}: ${followers.length} followers, ${following.length} following, ${added} new event(s).`);
