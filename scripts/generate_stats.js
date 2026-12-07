const fs = require('fs');
const path = require('path');
const https = require('https');

const USERNAME = process.env.GITHUB_REPOSITORY_OWNER || 'shivampimple29';
const OUTPUT_DIR = path.join(__dirname, '..', 'assets', 'stats');

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(request(res.headers.location, options));
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function kFormatter(num) {
  return Math.abs(num) > 999
    ? Math.sign(num) * (Math.abs(num) / 1000).toFixed(1) + 'k'
    : String(Math.sign(num) * Math.abs(num));
}

function exponentialCdf(x) {
  return 1 - Math.pow(2, -x);
}

function logNormalCdf(x) {
  return x / (1 + x);
}

function calculateRankPercentile({ commits, prs, issues, stars, followers }) {
  const COMMITS_MEDIAN = 250;
  const COMMITS_WEIGHT = 2;
  const PRS_MEDIAN = 50;
  const PRS_WEIGHT = 3;
  const ISSUES_MEDIAN = 25;
  const ISSUES_WEIGHT = 1;
  const STARS_MEDIAN = 50;
  const STARS_WEIGHT = 4;
  const FOLLOWERS_MEDIAN = 10;
  const FOLLOWERS_WEIGHT = 1;

  const TOTAL_WEIGHT =
    COMMITS_WEIGHT + PRS_WEIGHT + ISSUES_WEIGHT + STARS_WEIGHT + FOLLOWERS_WEIGHT;

  const rank =
    1 -
    (COMMITS_WEIGHT * exponentialCdf(commits / COMMITS_MEDIAN) +
      PRS_WEIGHT * exponentialCdf(prs / PRS_MEDIAN) +
      ISSUES_WEIGHT * exponentialCdf(issues / ISSUES_MEDIAN) +
      STARS_WEIGHT * logNormalCdf(stars / STARS_MEDIAN) +
      FOLLOWERS_WEIGHT * logNormalCdf(followers / FOLLOWERS_MEDIAN)) /
      TOTAL_WEIGHT;

  return rank * 100;
}

async function fetchStatsFromGraphQL(token) {
  const query = `
    query userInfo($login: String!) {
      user(login: $login) {
        name
        login
        avatarUrl(size: 160)
        followers { totalCount }
        contributionsCollection {
          totalCommitContributions
          restrictedContributionsCount
        }
        repositoriesContributedTo(
          first: 1
          contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]
        ) {
          totalCount
        }
        pullRequests(first: 1) {
          totalCount
        }
        openIssues: issues(states: OPEN) {
          totalCount
        }
        closedIssues: issues(states: CLOSED) {
          totalCount
        }
        repositories(
          first: 100
          ownerAffiliations: OWNER
          orderBy: { direction: DESC, field: STARGAZERS }
        ) {
          nodes {
            stargazerCount
          }
        }
      }
    }
  `;

  const res = await request('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'github-profile-stats-generator',
    },
    body: JSON.stringify({ query, variables: { login: USERNAME } }),
  });

  const json = JSON.parse(res.body.toString('utf8'));
  if (json.errors || !json.data || !json.data.user) {
    throw new Error(`GraphQL error: ${JSON.stringify(json.errors || json)}`);
  }

  const user = json.data.user;
  const stars = user.repositories.nodes.reduce((sum, r) => sum + r.stargazerCount, 0);
  const commits =
    user.contributionsCollection.totalCommitContributions +
    user.contributionsCollection.restrictedContributionsCount;
  const prs = user.pullRequests.totalCount;
  const issues = user.openIssues.totalCount + user.closedIssues.totalCount;
  const contribs = user.repositoriesContributedTo.totalCount;
  const followers = user.followers.totalCount;

  const percentile = calculateRankPercentile({ commits, prs, issues, stars, followers });
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  const progress = 100 - percentile;
  const dashOffset = circumference * (1 - progress / 100);

  return {
    name: user.name || USERNAME,
    avatarUrl: user.avatarUrl,
    stars,
    commits,
    prs,
    issues,
    contribs,
    dashOffset,
  };
}

async function fetchStatsFallbackFromVercel() {
  const url = `https://github-readme-stats-shivam29s-projects.vercel.app/api?username=${USERNAME}&show_icons=true&cache_seconds=86400`;
  const res = await request(url, {
    method: 'GET',
    headers: { 'User-Agent': 'github-profile-stats-generator' },
  });
  const svg = res.body.toString('utf8');

  const extract = (testId) => {
    const m = svg.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]+)<`));
    return m ? m[1].trim() : '0';
  };

  const offsetMatch = svg.match(/to\s*\{\s*stroke-dashoffset:\s*([\d.]+)/);
  const dashOffset = offsetMatch ? parseFloat(offsetMatch[1]) : 160.26;

  return {
    name: 'Shivam S. Pimple',
    avatarUrl: `https://avatars.githubusercontent.com/${USERNAME}?s=160`,
    stars: extract('stars'),
    commits: extract('commits'),
    prs: extract('prs'),
    issues: extract('issues'),
    contribs: extract('contribs'),
    dashOffset,
    rawFormatted: true,
  };
}

async function fetchAvatarDataUri(avatarUrl) {
  const res = await request(avatarUrl, {
    method: 'GET',
    headers: { 'User-Agent': 'github-profile-stats-generator' },
  });
  if (res.statusCode !== 200) {
    throw new Error(`Failed to fetch avatar: HTTP ${res.statusCode}`);
  }
  const contentType = res.headers['content-type'] || 'image/png';
  return `data:${contentType};base64,${res.body.toString('base64')}`;
}

function buildSvg(stats, avatarDataUri, theme) {
  const isDark = theme === 'dark';
  const colors = isDark
    ? {
        bg: '#0d1117',
        border: '#30363d',
        title: '#58a6ff',
        text: '#c9d1d9',
        icon: '#3fb950',
        ring: '#58a6ff',
      }
    : {
        bg: '#ffffff',
        border: '#d0d7de',
        title: '#0969da',
        text: '#1f2328',
        icon: '#1a7f37',
        ring: '#0969da',
      };

  const fmt = (v) => (stats.rawFormatted ? String(v) : kFormatter(v));
  const stars = fmt(stats.stars);
  const commits = fmt(stats.commits);
  const prs = fmt(stats.prs);
  const issues = fmt(stats.issues);
  const contribs = fmt(stats.contribs);

  return `<svg width="467" height="195" viewBox="0 0 467 195" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="descId">
  <title id="titleId">${stats.name}'s GitHub Stats</title>
  <desc id="descId">Total Stars Earned: ${stars}, Total Commits (last year): ${commits}, Total PRs: ${prs}, Total Issues: ${issues}, Contributed to (last year): ${contribs}</desc>
  <defs>
    <clipPath id="avatar-clip-${theme}">
      <circle cx="-10" cy="8" r="34" />
    </clipPath>
  </defs>
  <style>
    .header {
      font: 600 18px 'Segoe UI', Ubuntu, Sans-Serif;
      fill: ${colors.title};
    }
    .stat {
      font: 600 14px 'Segoe UI', Ubuntu, "Helvetica Neue", Sans-Serif;
      fill: ${colors.text};
    }
    .bold { font-weight: 700; }
    .icon {
      fill: ${colors.icon};
      display: block;
    }
    .rank-circle-rim {
      stroke: ${colors.ring};
      fill: none;
      stroke-width: 6;
      opacity: 0.2;
    }
    .rank-circle {
      stroke: ${colors.ring};
      stroke-dasharray: 251.3274;
      stroke-dashoffset: ${stats.dashOffset.toFixed(2)};
      fill: none;
      stroke-width: 6;
      stroke-linecap: round;
      opacity: 0.85;
      transform-origin: -10px 8px;
      transform: rotate(-90deg);
    }
  </style>

  <rect x="0.5" y="0.5" rx="8" height="194" width="466" fill="${colors.bg}" stroke="${colors.border}" stroke-opacity="1" />

  <g transform="translate(25, 35)">
    <text x="0" y="0" class="header">${stats.name}'s GitHub Stats</text>
  </g>

  <g transform="translate(0, 55)">
    <g transform="translate(390.5, 47.5)">
      <circle class="rank-circle-rim" cx="-10" cy="8" r="40" />
      <circle class="rank-circle" cx="-10" cy="8" r="40" />
      <image href="${avatarDataUri}" x="-44" y="-26" width="68" height="68" clip-path="url(#avatar-clip-${theme})" preserveAspectRatio="xMidYMid slice" />
    </g>

    <svg x="0" y="0">
      <g transform="translate(25, 0)">
        <svg class="icon" viewBox="0 0 16 16" width="16" height="16">
          <path fill-rule="evenodd" d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25zm0 2.445L6.615 5.5a.75.75 0 01-.564.41l-3.097.45 2.24 2.184a.75.75 0 01.216.664l-.528 3.084 2.769-1.456a.75.75 0 01.698 0l2.77 1.456-.53-3.084a.75.75 0 01.216-.664l2.24-2.183-3.096-.45a.75.75 0 01-.564-.41L8 2.694v.001z"/>
        </svg>
        <text class="stat bold" x="25" y="12.5">Total Stars Earned:</text>
        <text class="stat bold" x="219.01" y="12.5">${stars}</text>
      </g>

      <g transform="translate(25, 25)">
        <svg class="icon" viewBox="0 0 16 16" width="16" height="16">
          <path fill-rule="evenodd" d="M1.643 3.143L.427 1.927A.25.25 0 000 2.104V5.75c0 .138.112.25.25.25h3.646a.25.25 0 00.177-.427L2.715 4.215a6.5 6.5 0 11-1.18 4.458.75.75 0 10-1.493.154 8.001 8.001 0 101.6-5.684zM7.75 4a.75.75 0 01.75.75v2.992l2.028.812a.75.75 0 01-.557 1.392l-2.5-1A.75.75 0 017 8.25v-3.5A.75.75 0 017.75 4z"/>
        </svg>
        <text class="stat bold" x="25" y="12.5">Total Commits (last year):</text>
        <text class="stat bold" x="219.01" y="12.5">${commits}</text>
      </g>

      <g transform="translate(25, 50)">
        <svg class="icon" viewBox="0 0 16 16" width="16" height="16">
          <path fill-rule="evenodd" d="M7.177 3.073L9.573.677A.25.25 0 0110 .854v4.792a.25.25 0 01-.427.177L7.177 3.427a.25.25 0 010-.354zM3.75 2.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.25.75a2.25 2.25 0 113 2.122v5.256a2.251 2.251 0 11-1.5 0V5.372A2.25 2.25 0 011.5 3.25zM11 2.5h-1V4h1a1 1 0 011 1v5.628a2.251 2.251 0 101.5 0V5A2.5 2.5 0 0011 2.5zm1 10.25a.75.75 0 111.5 0 .75.75 0 01-1.5 0zM3.75 12a.75.75 0 100 1.5.75.75 0 000-1.5z"/>
        </svg>
        <text class="stat bold" x="25" y="12.5">Total PRs:</text>
        <text class="stat bold" x="219.01" y="12.5">${prs}</text>
      </g>

      <g transform="translate(25, 75)">
        <svg class="icon" viewBox="0 0 16 16" width="16" height="16">
          <path fill-rule="evenodd" d="M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM0 8a8 8 0 1116 0A8 8 0 010 8zm9 3a1 1 0 11-2 0 1 1 0 012 0zm-.25-6.25a.75.75 0 00-1.5 0v3.5a.75.75 0 001.5 0v-3.5z"/>
        </svg>
        <text class="stat bold" x="25" y="12.5">Total Issues:</text>
        <text class="stat bold" x="219.01" y="12.5">${issues}</text>
      </g>

      <g transform="translate(25, 100)">
        <svg class="icon" viewBox="0 0 16 16" width="16" height="16">
          <path fill-rule="evenodd" d="M2 2.5A2.5 2.5 0 014.5 0h8.75a.75.75 0 01.75.75v12.5a.75.75 0 01-.75.75h-2.5a.75.75 0 110-1.5h1.75v-2h-8a1 1 0 00-.714 1.7.75.75 0 01-1.072 1.05A2.495 2.495 0 012 11.5v-9zm10.5-1V9h-8c-.356 0-.694.074-1 .208V2.5a1 1 0 011-1h8zM5 12.25v3.25a.25.25 0 00.4.2l1.45-1.087a.25.25 0 01.3 0L8.6 15.7a.25.25 0 00.4-.2v-3.25a.25.25 0 00-.25-.25h-3.5a.25.25 0 00-.25.25z"/>
        </svg>
        <text class="stat bold" x="25" y="12.5">Contributed to (last year):</text>
        <text class="stat bold" x="219.01" y="12.5">${contribs}</text>
      </g>
    </svg>
  </g>
</svg>
`;
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  const stats = token
    ? await fetchStatsFromGraphQL(token)
    : await fetchStatsFallbackFromVercel();

  const avatarDataUri = await fetchAvatarDataUri(stats.avatarUrl);

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'github-stats-dark.svg'), buildSvg(stats, avatarDataUri, 'dark'), 'utf8');
  fs.writeFileSync(path.join(OUTPUT_DIR, 'github-stats-light.svg'), buildSvg(stats, avatarDataUri, 'light'), 'utf8');

  console.log('Generated GitHub Stats SVGs in', OUTPUT_DIR);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
