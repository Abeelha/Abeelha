#!/usr/bin/env node
// Generates stats.svg, langs.svg and streak.svg from the GitHub GraphQL API.
// Only aggregate numbers and language names leave this script; repository
// queries are restricted to public, non-fork repos owned by LOGIN so a broad
// local token and the Actions token yield the same cards.
// Usage: GITHUB_TOKEN=... node scripts/gen-stats.mjs [outDir]

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const LOGIN = process.env.STATS_LOGIN || "Abeelha";
const OUT = process.argv[2] || "out";
const TOKEN = process.env.GITHUB_TOKEN;

const C = {
  bg: "#050807",
  amber: "#ffb300",
  green: "#39ff14",
  muted: "#5a7a5a",
  sep: "#1f6b1f",
};
const FONT = "'JetBrains Mono',Consolas,ui-monospace,monospace";
const H = 165;
// Conservative monospace advance per em (JetBrains Mono 0.6, Consolas 0.55).
const ADV = 0.62;

function die(msg) {
  console.error(`gen-stats: ${msg}`);
  process.exit(1);
}

async function gql(query, variables) {
  let res;
  try {
    res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        Authorization: `bearer ${TOKEN}`,
        "Content-Type": "application/json",
        "User-Agent": "gen-stats",
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (e) {
    die(`request failed: ${e.message}`);
  }
  if (res.status !== 200) die(`HTTP ${res.status} from GraphQL API`);
  const body = await res.json();
  if (body.errors && body.errors.length) {
    die(`GraphQL errors: ${body.errors.map((e) => e.message).join("; ")}`);
  }
  if (!body.data) die("GraphQL response has no data");
  return body.data;
}

const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const fmt = (n) => n.toLocaleString("en-US");

// Largest font size <= base at which text fits in maxWidth.
const fit = (text, maxWidth, base) =>
  Math.min(base, Math.floor((maxWidth / (String(text).length * ADV)) * 10) / 10);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(iso, withYear) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}${withYear ? `, ${y}` : ""}`;
}
function fmtRange(a, b, curYear) {
  const sameCur = a.slice(0, 4) === String(curYear) && b.slice(0, 4) === String(curYear);
  if (a === b) return fmtDate(a, !sameCur);
  return `${fmtDate(a, !sameCur)} - ${fmtDate(b, !sameCur)}`;
}
const addDays = (iso, n) => {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

// ---------- data ----------

const Q_USER = `
query($login: String!, $from: DateTime!, $to: DateTime!, $prq: String!, $isq: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    repositoriesContributedTo(first: 1, privacy: PUBLIC,
      contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]) { totalCount }
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      restrictedContributionsCount
      totalPullRequestReviewContributions
    }
  }
  prs: search(query: $prq, type: ISSUE, first: 1) { issueCount }
  issues: search(query: $isq, type: ISSUE, first: 1) { issueCount }
}`;

const Q_REPOS = `
query($login: String!, $after: String) {
  user(login: $login) {
    repositories(first: 100, after: $after, privacy: PUBLIC,
      ownerAffiliations: OWNER, isFork: false) {
      pageInfo { hasNextPage endCursor }
      nodes {
        stargazerCount
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

const Q_CAL = `
query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

async function collect() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const today = now.toISOString().slice(0, 10);
  const yearStart = `${year}-01-01T00:00:00Z`;

  const u = await gql(Q_USER, {
    login: LOGIN,
    from: yearStart,
    to: now.toISOString(),
    prq: `author:${LOGIN} is:pr is:public`,
    isq: `author:${LOGIN} is:issue is:public`,
  });
  if (!u.user) die(`user ${LOGIN} not found`);
  const user = u.user;

  let stars = 0;
  const langs = new Map();
  let after = null;
  for (;;) {
    const r = await gql(Q_REPOS, { login: LOGIN, after });
    const page = r.user.repositories;
    for (const repo of page.nodes) {
      stars += repo.stargazerCount;
      for (const e of repo.languages.edges) {
        const cur = langs.get(e.node.name) || { size: 0, color: e.node.color };
        cur.size += e.size;
        langs.set(e.node.name, cur);
      }
    }
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }

  const days = new Map();
  let totalContrib = 0;
  const created = new Date(user.createdAt);
  for (let y = created.getUTCFullYear(); y <= year; y++) {
    const from = y === created.getUTCFullYear() ? created.toISOString() : `${y}-01-01T00:00:00Z`;
    const to = y === year ? now.toISOString() : `${y}-12-31T23:59:59Z`;
    const r = await gql(Q_CAL, { login: LOGIN, from, to });
    const cal = r.user.contributionsCollection.contributionCalendar;
    totalContrib += cal.totalContributions;
    for (const w of cal.weeks) {
      for (const d of w.contributionDays) {
        if (d.date <= today) days.set(d.date, d.contributionCount);
      }
    }
  }

  const cc = user.contributionsCollection;
  return {
    year,
    today,
    stars,
    commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
    reviews: cc.totalPullRequestReviewContributions,
    prs: u.prs.issueCount,
    issues: u.issues.issueCount,
    contributedTo: user.repositoriesContributedTo.totalCount,
    followers: user.followers.totalCount,
    langs,
    days,
    totalContrib,
    createdDate: user.createdAt.slice(0, 10),
  };
}

// ---------- rank (github-readme-stats published formula) ----------

const expCdf = (x) => 1 - 2 ** -x;
const logNormCdf = (x) => x / (1 + x);

function rank({ commits, prs, issues, reviews, stars, followers }) {
  const parts = [
    [2, expCdf(commits / 250)],
    [3, expCdf(prs / 50)],
    [1, expCdf(issues / 25)],
    [1, expCdf(reviews / 2)],
    [4, logNormCdf(stars / 50)],
    [1, logNormCdf(followers / 10)],
  ];
  const tw = parts.reduce((a, [w]) => a + w, 0);
  const score = parts.reduce((a, [w, v]) => a + w * v, 0) / tw;
  const percentile = (1 - score) * 100;
  const thresholds = [1, 12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100];
  const levels = ["S", "A+", "A", "A-", "B+", "B", "B-", "C+", "C"];
  const i = thresholds.findIndex((t) => percentile <= t);
  return { level: levels[i === -1 ? levels.length - 1 : i], percentile };
}

// ---------- svg ----------

function frame(w, h, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${esc(FONT)}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="4.5" fill="${C.bg}"/>
${body}
</svg>
`;
}

function starPoints(cx, cy, R, r) {
  const pts = [];
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const rr = k % 2 === 0 ? R : r;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(2)},${(cy + rr * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(" ");
}

// Icons drawn in a 16x16 box at the origin.
const ICON = {
  star: `<polygon points="${starPoints(8, 8.6, 7.5, 3.1)}" fill="none" stroke-linejoin="round"/>`,
  commit: `<circle cx="8" cy="8" r="3"/><path d="M0.5 8H5M11 8H15.5"/>`,
  pr: `<circle cx="4" cy="3.5" r="2"/><circle cx="4" cy="12.5" r="2"/><circle cx="12" cy="12.5" r="2"/><path d="M4 5.5V10.5M12 10.5V6.5Q12 3.5 9 3.5H7M8.5 1.8L7 3.5L8.5 5.2"/>`,
  issue: `<circle cx="8" cy="8" r="6.5"/><circle cx="8" cy="8" r="1.2" fill="${C.amber}"/>`,
  repo: `<path d="M3 2.5Q3 1 4.5 1H13.5V12H4.5Q3 12 3 13.5ZM3 13.5Q3 15 4.5 15H13.5V12M6 4H10"/>`,
};

function statsSvg(d, rk) {
  const W = 450;
  const rows = [
    ["star", "Total Stars Earned:", d.stars],
    ["commit", `Total Commits (${d.year}):`, d.commits],
    ["pr", "Total PRs:", d.prs],
    ["issue", "Total Issues:", d.issues],
    ["repo", "Contributed to (last year):", d.contributedTo],
  ];
  // Label column: 27 chars max * 13px * 0.62 = 218px, starts at x=48 -> 266.
  // Values start at x=276, ring spans 335..425.
  const body = [];
  const title = `${LOGIN}'s GitHub Stats`;
  body.push(
    `<text x="25" y="33" font-size="${fit(title, 300, 17)}" font-weight="700" fill="${C.amber}">${esc(title)}</text>`,
  );
  rows.forEach(([icon, label, value], i) => {
    const y = 58 + i * 22;
    body.push(
      `<g transform="translate(25 ${y - 12})" fill="none" stroke="${C.amber}" stroke-width="1.4" stroke-linecap="round">${ICON[icon]}</g>`,
      `<text x="48" y="${y}" font-size="13" fill="${C.green}">${esc(label)}</text>`,
      `<text x="276" y="${y}" font-size="${fit(fmt(value), 52, 13)}" font-weight="700" fill="${C.green}">${esc(fmt(value))}</text>`,
    );
  });
  const cx = 380;
  const cy = 92;
  const r = 40;
  const circ = 2 * Math.PI * r;
  const progress = Math.max(0, Math.min(100, 100 - rk.percentile)) / 100;
  body.push(
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.amber}" stroke-opacity="0.2" stroke-width="6"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.amber}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${(circ * (1 - progress)).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`,
    `<text x="${cx}" y="${cy + 9}" text-anchor="middle" font-size="26" font-weight="700" fill="${C.green}">${esc(rk.level)}</text>`,
  );
  return frame(W, H, title, body.join("\n"));
}

function langsSvg(d) {
  const W = 350;
  const all = [...d.langs.entries()].sort((a, b) => b[1].size - a[1].size);
  const top = all.slice(0, 6);
  const sum = top.reduce((a, [, v]) => a + v.size, 0);
  const body = [];
  const title = "Most Used Languages";
  body.push(`<text x="25" y="33" font-size="17" font-weight="700" fill="${C.amber}">${esc(title)}</text>`);
  const bx = 25;
  const bw = 300;
  body.push(
    `<clipPath id="bar"><rect x="${bx}" y="50" width="${bw}" height="9" rx="4.5"/></clipPath>`,
    `<g clip-path="url(#bar)"><rect x="${bx}" y="50" width="${bw}" height="9" fill="${C.sep}"/>`,
  );
  let x = bx;
  const items = top.map(([name, v]) => ({
    name,
    color: /^#[0-9a-fA-F]{3,8}$/.test(v.color || "") ? v.color : C.muted,
    pct: sum ? (v.size / sum) * 100 : 0,
  }));
  for (const it of items) {
    const w = (it.pct / 100) * bw;
    body.push(`<rect x="${x.toFixed(2)}" y="50" width="${w.toFixed(2)}" height="9" fill="${it.color}"/>`);
    x += w;
  }
  body.push("</g>");
  // 2 columns x 3 rows, column-major. Column text width 140px at 11.5px.
  const colX = [25, 185];
  items.forEach((it, i) => {
    const cx = colX[Math.floor(i / 3)];
    const y = 88 + (i % 3) * 25;
    const pct = `${it.pct.toFixed(2)}%`;
    const maxChars = Math.floor(140 / (11.5 * ADV));
    let name = it.name;
    if (name.length + 1 + pct.length > maxChars) name = `${name.slice(0, maxChars - pct.length - 3)}..`;
    body.push(
      `<circle cx="${cx + 5}" cy="${y - 4}" r="5" fill="${it.color}"/>`,
      `<text x="${cx + 16}" y="${y}" font-size="11.5" fill="${C.green}">${esc(name)} <tspan fill="${C.muted}">${esc(pct)}</tspan></text>`,
    );
  });
  return { svg: frame(W, H, title, body.join("\n")), items };
}

function streaks(d) {
  const dates = [...d.days.keys()].sort();
  // Longest
  let best = { len: 0, start: null, end: null };
  let run = 0;
  let runStart = null;
  let prev = null;
  for (const date of dates) {
    const n = d.days.get(date);
    if (n > 0) {
      if (run > 0 && prev && addDays(prev, 1) === date) run++;
      else {
        run = 1;
        runStart = date;
      }
      if (run > best.len) best = { len: run, start: runStart, end: date };
    } else run = 0;
    prev = date;
  }
  // Current: from today, or yesterday if today has none.
  let cur = { len: 0, start: d.today, end: d.today };
  let day = d.today;
  if (!(d.days.get(day) > 0)) day = addDays(day, -1);
  if (d.days.get(day) > 0) {
    const end = day;
    let len = 0;
    while (d.days.get(day) > 0) {
      len++;
      day = addDays(day, -1);
    }
    cur = { len, start: addDays(day, 1), end };
  }
  const first = dates.find((x) => d.days.get(x) > 0) || d.createdDate;
  return { best, cur, first };
}

function flame(cx, cy) {
  return `<path d="M${cx} ${cy - 9}C${cx + 4} ${cy - 4} ${cx + 7} ${cy - 1} ${cx + 6} ${cy + 3}C${cx + 5} ${cy + 7} ${cx + 2} ${cy + 9} ${cx} ${cy + 9}C${cx - 3} ${cy + 9} ${cx - 6} ${cy + 7} ${cx - 6} ${cy + 3}C${cx - 6} ${cy} ${cx - 4} ${cy - 2} ${cx - 3} ${cy - 5}C${cx - 2} ${cy - 2} ${cx - 1} ${cy - 1} ${cx} ${cy - 1}C${cx + 1} ${cy - 4} ${cx} ${cy - 7} ${cx} ${cy - 9}Z" fill="${C.amber}"/>`;
}

function arcPoint(cx, cy, r, deg) {
  const a = (deg * Math.PI) / 180;
  return `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
}

function streakSvg(d, s) {
  const W = 495;
  const col = W / 3;
  const mid = [col / 2, col * 1.5, col * 2.5];
  const maxW = col - 14;
  const body = [];
  body.push(
    `<line x1="${col}" y1="28" x2="${col}" y2="137" stroke="${C.sep}" stroke-width="1"/>`,
    `<line x1="${col * 2}" y1="28" x2="${col * 2}" y2="137" stroke="${C.sep}" stroke-width="1"/>`,
  );
  const side = (x, value, label, sub) => {
    body.push(
      `<text x="${x}" y="84" text-anchor="middle" font-size="${fit(value, maxW, 28)}" font-weight="700" fill="${C.green}">${esc(value)}</text>`,
      `<text x="${x}" y="125" text-anchor="middle" font-size="${fit(label, maxW, 13)}" fill="${C.green}">${esc(label)}</text>`,
      `<text x="${x}" y="147" text-anchor="middle" font-size="${fit(sub, maxW, 11)}" fill="${C.muted}">${esc(sub)}</text>`,
    );
  };
  side(mid[0], fmt(d.totalContrib), "Total Contributions", `${fmtDate(s.first, true)} - Present`);

  const cx = mid[1];
  const cy = 63;
  const r = 37;
  const curSub =
    s.cur.len > 0 ? fmtRange(s.cur.start, s.cur.end, d.year) : fmtDate(d.today, false);
  body.push(
    `<path d="M${arcPoint(cx, cy, r, -68)}A${r} ${r} 0 1 1 ${arcPoint(cx, cy, r, -112)}" fill="none" stroke="${C.amber}" stroke-width="5" stroke-linecap="round"/>`,
    flame(cx, cy - r + 1),
    `<text x="${cx}" y="${cy + 10}" text-anchor="middle" font-size="${fit(fmt(s.cur.len), 2 * r - 12, 28)}" font-weight="700" fill="${C.green}">${esc(fmt(s.cur.len))}</text>`,
    `<text x="${cx}" y="125" text-anchor="middle" font-size="13" font-weight="700" fill="${C.amber}">Current Streak</text>`,
    `<text x="${cx}" y="147" text-anchor="middle" font-size="${fit(curSub, maxW, 11)}" fill="${C.muted}">${esc(curSub)}</text>`,
  );

  const bestSub = s.best.len > 0 ? fmtRange(s.best.start, s.best.end, d.year) : "-";
  side(mid[2], fmt(s.best.len), "Longest Streak", bestSub);
  return frame(W, H, `${LOGIN}'s contribution streak`, body.join("\n"));
}

// ---------- main ----------

if (!TOKEN) die("GITHUB_TOKEN is not set");

const data = await collect();
const rk = rank(data);
const st = streaks(data);
const langs = langsSvg(data);
const files = {
  "stats.svg": statsSvg(data, rk),
  "langs.svg": langs.svg,
  "streak.svg": streakSvg(data, st),
};

// Everything is rendered before the first write, so a failed run writes nothing.
await mkdir(OUT, { recursive: true });
for (const [name, svg] of Object.entries(files)) await writeFile(join(OUT, name), svg);

console.log(
  [
    `stars=${data.stars} commits(${data.year})=${data.commits} prs=${data.prs} issues=${data.issues}`,
    `contributedTo=${data.contributedTo} followers=${data.followers} reviews=${data.reviews}`,
    `rank=${rk.level} percentile=${rk.percentile.toFixed(2)}`,
    `langs=${langs.items.map((i) => `${i.name} ${i.pct.toFixed(2)}%`).join(", ")}`,
    `totalContributions=${data.totalContrib} since ${st.first}`,
    `currentStreak=${st.cur.len} (${st.cur.start}..${st.cur.end})`,
    `longestStreak=${st.best.len} (${st.best.start}..${st.best.end})`,
  ].join("\n"),
);
