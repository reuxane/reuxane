import { writeFile } from 'node:fs/promises';

const login = process.env.PROFILE_LOGIN || 'reuxane';
const token = process.env.GITHUB_TOKEN;
const githubApi = 'https://api.github.com';
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'profile-statistics',
  'X-GitHub-Api-Version': '2022-11-28',
};
if (token) headers.Authorization = `Bearer ${token}`;

async function request(path, { allowEmptyRepository = false } = {}) {
  const response = await fetch(new URL(path, githubApi), {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (allowEmptyRepository && response.status === 409) return { data: [] };
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status} for ${path}`);
  }
  return { data: await response.json(), links: response.headers.get('link') };
}

async function* pages(path, options) {
  let next = path;
  while (next) {
    const { data, links } = await request(next, options);
    yield* data;
    next = links?.match(/<([^>]+)>; rel="next"/)?.[1];
  }
}

function xml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  })[character]);
}

function renderCard(repoCount, commitCount, languageBytes) {
  const ranked = [...languageBytes].sort(([firstName, firstBytes], [secondName, secondBytes]) =>
    secondBytes - firstBytes || firstName.localeCompare(secondName, 'en'),
  );
  const totalBytes = ranked.reduce((sum, [, bytes]) => sum + bytes, 0);
  const languages = ranked.length <= 4 ? ranked : ranked.slice(0, 3);
  if (ranked.length > languages.length) {
    const displayedBytes = languages.reduce((sum, [, bytes]) => sum + bytes, 0);
    languages.push(['Other', totalBytes - displayedBytes]);
  }

  const colors = ['#79AAFF', '#68D9CC', '#B2A1F7', '#5B6A85'];
  const measures = [
    ['Public repositories', repoCount],
    ['Commits in 12 months', commitCount],
    ['Languages', ranked.length],
  ];
  const metrics = measures.map(([label, count], index) => {
    const x = 32 + index * 240;
    return `    <text x="${x}" y="59" fill="#F2F7FF" font-size="34" font-weight="700">${count.toLocaleString('en-US')}</text>
    <text x="${x}" y="87" fill="#ADBDD0" font-size="19">${label}</text>`;
  });

  let offset = 32;
  const segments = languages.map(([, bytes], index) => {
    const width = (bytes / totalBytes) * 696;
    const segment = `    <rect x="${offset.toFixed(3)}" y="161" width="${width.toFixed(3)}" height="10" fill="${colors[index]}"/>`;
    offset += width;
    return segment;
  });
  const legend = languages.map(([name, bytes], index) => {
    const x = 32 + (index % 2) * 356;
    const y = 207 + Math.floor(index / 2) * 31;
    const percentage = (bytes / totalBytes) * 100;
    const share = percentage < 0.1 ? '&lt;0.1%' : `${Number(percentage.toFixed(1))}%`;
    return `    <circle cx="${x + 5}" cy="${y - 5}" r="5" fill="${colors[index]}"/>
    <text x="${x + 20}" y="${y}" fill="#DCE7F5" font-size="18">${xml(name)} <tspan fill="#ADBDD0">${share}</tspan></text>`;
  });

  const height = languages.length > 2 ? 264 : languages.length ? 233 : 187;
  const accessibilityText = `${repoCount} public repositories, ${commitCount} commits in the past 12 months, and ${ranked.length} languages by code size.`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${height}" viewBox="0 0 760 ${height}" role="img" aria-labelledby="title description">
  <title id="title">GitHub statistics</title>
  <desc id="description">${accessibilityText}</desc>
  <defs>
    <clipPath id="language-bar"><rect x="32" y="161" width="696" height="10" rx="5"/></clipPath>
  </defs>
  <rect x=".5" y=".5" width="759" height="${height - 1}" rx="17.5" fill="#101D2D" stroke="#2C465F"/>
  <g font-family="Arial, Helvetica, sans-serif">
${metrics.join('\n')}
    <path d="M32 110h696" stroke="#2C465F"/>
    <text x="32" y="142" fill="#E7F0FE" font-size="20" font-weight="700">Languages by code size</text>
${languages.length ? `    <g clip-path="url(#language-bar)">
${segments.join('\n')}
    </g>
${legend.join('\n')}` : '    <text x="32" y="169" fill="#ADBDD0" font-size="18">No language data yet</text>'}
  </g>
</svg>
`;
}

const publicRepos = [];
for await (const repo of pages(`/users/${encodeURIComponent(login)}/repos?type=owner&per_page=100`)) {
  if (!repo.private && !repo.fork && repo.name.toLowerCase() !== login.toLowerCase()) {
    publicRepos.push(repo);
  }
}
const since = new Date();
since.setUTCHours(0, 0, 0, 0);
since.setUTCDate(since.getUTCDate() - 365);
const commitQuery = new URLSearchParams({
  author: login,
  since: since.toISOString(),
  per_page: '100',
});
const commits = new Set();
const languageBytes = new Map();

for (const repo of publicRepos) {
  const repoPath = `/repos/${repo.full_name.split('/').map(encodeURIComponent).join('/')}`;
  const { data: languages } = await request(`${repoPath}/languages`);
  for (const [name, bytes] of Object.entries(languages)) {
    if (bytes > 0) languageBytes.set(name, (languageBytes.get(name) ?? 0) + bytes);
  }
  for await (const commit of pages(`${repoPath}/commits?${commitQuery}`, { allowEmptyRepository: true })) {
    commits.add(commit.sha);
  }
}

const card = renderCard(publicRepos.length, commits.size, languageBytes);
await writeFile(new URL('../assets/github-stats.svg', import.meta.url), card, 'utf8');
console.log(`Rendered statistics for ${login} from ${publicRepos.length} public repositories.`);
