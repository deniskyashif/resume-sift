#!/usr/bin/env bun
// Usage: bun scripts/release.js [--dry-run] [--yes] [--major|--minor|--patch]
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const forced = ['major', 'minor', 'patch'].find((b) => args.has(`--${b}`));

const sh = (cmd) => {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  return execSync(cmd, options).trim();
};

const fail = (msg) => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};

// 1. Safety checks
if (sh('git status --porcelain')) {
  fail('Working tree is not clean. Commit or stash your changes first.');
}

const branch = sh('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main') {
  fail(`Releases must be made from "main" (current: ${branch}).`);
}

sh('git fetch origin --tags --quiet');
if (sh(`git rev-list --count HEAD..origin/${branch}`) !== '0') {
  fail(`Branch is behind origin/${branch}. Pull first.`);
}

// 2. Last release
let lastTag = null;
try {
  lastTag = sh('git describe --tags --abbrev=0 --match "v*"');
} catch {
  // No previous release tag
}
const [major, minor, patch] = (lastTag ?? 'v0.0.0').slice(1).split('.').map(Number);

// 3. Commits since last tag
const RECORD_SEP = '\x1e';
const FIELD_SEP = '\x1f';
const range = lastTag ? `${lastTag}..HEAD` : 'HEAD';

const parseCommit = (raw) => {
  const [subject, body = ''] = raw.split(FIELD_SEP);
  return { subject: subject.trim(), body: body.trim() };
};

const commits = sh(`git log ${range} --no-merges --format=%s%x1f%b%x1e`)
  .split(RECORD_SEP)
  .map((raw) => raw.trim())
  .filter(Boolean)
  .map(parseCommit);

if (!commits.length) {
  console.log(`Nothing to release since ${lastTag}.`);
  process.exit(0);
}

// 4. Classify
const classify = ({ subject, body }) => {
  const lower = subject.toLowerCase();

  const isBreaking =
    /breaking[ -]change/i.test(body) || /^\w+(\(.*\))?!:/.test(subject) || /^breaking\b|breaking[ -]change/.test(lower);
  if (isBreaking) {
    return 'major';
  }

  const isFeature = /^feat(\(.*\))?:/.test(lower) || /\b(add|adds|added|new|introduce[sd]?|support[s]?)\b/.test(lower);
  if (isFeature) {
    return 'minor';
  }

  return 'patch';
};

const groups = { major: [], minor: [], patch: [] };
for (const commit of commits) {
  groups[classify(commit)].push(commit.subject);
}

const detected = groups.major.length ? 'major' : groups.minor.length ? 'minor' : 'patch';
const bump = forced ?? detected;

const nextVersions = {
  major: `${major + 1}.0.0`,
  minor: `${major}.${minor + 1}.0`,
  patch: `${major}.${minor}.${patch + 1}`,
};
const next = nextVersions[bump];
const tag = `v${next}`;

// 5. Tag message
const section = (title, items) => {
  if (!items.length) {
    return '';
  }
  const lines = items.map((item) => `- ${item}`).join('\n');
  return `\n${title}\n${lines}\n`;
};

const message = [
  `${tag}\n`,
  section('Breaking', groups.major),
  section('Features', groups.minor),
  section('Fixes & other', groups.patch),
].join('');

// 6. Preview & confirm
const bumpInfo = forced ? `${bump}, forced` : `${bump}, ${commits.length} commit(s)`;
const divider = '─'.repeat(50);

console.log(`\n${lastTag ?? '(none)'} → ${tag}  [${bumpInfo}]\n`);
console.log(`${divider}\n${message.trim()}\n${divider}`);

if (dryRun) {
  console.log('\nDry run, nothing changed.');
  process.exit(0);
}

if (!args.has('--yes')) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('\nProceed? [y/N] ')).trim().toLowerCase();
  rl.close();

  if (answer !== 'y' && answer !== 'yes') {
    console.log('Aborted.');
    process.exit(0);
  }
}

// 7. Publish
const pkgPath = join(import.meta.dirname, '..', 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.version = next;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const msgFile = join(mkdtempSync(join(tmpdir(), 'release-')), 'msg.txt');
writeFileSync(msgFile, message);

sh('git add package.json');
// The version may already be committed if a previous release attempt failed after bumping it.
if (sh('git diff --cached --name-only')) {
  sh(`git commit -m "chore(release): ${tag}"`);
}
sh(`git tag -a ${tag} -F "${msgFile}"`);
execSync(`git push origin ${branch} --follow-tags`, { stdio: 'inherit' });

console.log(`\n✔ Released ${tag}`);
