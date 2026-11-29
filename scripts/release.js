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

const sh = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };

// 1. Safety checks
if (sh('git status --porcelain')) fail('Working tree is not clean. Commit or stash your changes first.');
const branch = sh('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main') fail(`Releases must be made from "main" (current: ${branch}).`);
sh('git fetch origin --tags --quiet');
if (sh(`git rev-list --count HEAD..origin/${branch}`) !== '0') fail(`Branch is behind origin/${branch}. Pull first.`);

// 2. Last release
let lastTag = null;
try { lastTag = sh('git describe --tags --abbrev=0 --match "v*"'); } catch {}
const [maj, min, pat] = (lastTag ?? 'v0.0.0').slice(1).split('.').map(Number);

// 3. Commits since last tag
const range = lastTag ? `${lastTag}..HEAD` : 'HEAD';
const SEP = '\x1e';
const commits = sh(`git log ${range} --no-merges --format=%s%x1f%b%x1e`)
  .split(SEP).map((c) => c.trim()).filter(Boolean)
  .map((c) => { const [subject, body = ''] = c.split('\x1f'); return { subject: subject.trim(), body: body.trim() }; });
if (!commits.length) { console.log(`Nothing to release since ${lastTag}.`); process.exit(0); }

// 4. Classify
const classify = ({ subject, body }) => {
  const s = subject.toLowerCase();
  if (/breaking[ -]change/i.test(body) || /^\w+(\(.*\))?!:/.test(subject) || /^breaking\b|breaking[ -]change/.test(s)) return 'major';
  if (/^feat(\(.*\))?:/.test(s) || /\b(add|adds|added|new|introduce[sd]?|support[s]?)\b/.test(s)) return 'minor';
  return 'patch';
};
const groups = { major: [], minor: [], patch: [] };
for (const c of commits) groups[classify(c)].push(c.subject);
const detected = groups.major.length ? 'major' : groups.minor.length ? 'minor' : 'patch';
const bump = forced ?? detected;
const next = bump === 'major' ? `${maj + 1}.0.0` : bump === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
const tag = `v${next}`;

// 5. Tag message
const section = (title, items) => (items.length ? `\n${title}\n${items.map((i) => `- ${i}`).join('\n')}\n` : '');
const message = `${tag}\n${section('Breaking', groups.major)}${section('Features', groups.minor)}${section('Fixes & other', groups.patch)}`;

// 6. Preview & confirm
console.log(`\n${lastTag ?? '(none)'} → ${tag}  [${bump}${forced ? ', forced' : `, ${commits.length} commit(s)`}]\n`);
console.log('─'.repeat(50) + '\n' + message.trim() + '\n' + '─'.repeat(50));
if (dryRun) { console.log('\nDry run, nothing changed.'); process.exit(0); }
if (!args.has('--yes')) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('\nProceed? [y/N] ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'y' && answer !== 'yes') { console.log('Aborted.'); process.exit(0); }
}

// 7. Publish
const pkgPath = join(import.meta.dirname, '..', 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.version = next;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
const msgFile = join(mkdtempSync(join(tmpdir(), 'release-')), 'msg.txt');
writeFileSync(msgFile, message);
sh(`git add package.json`);
sh(`git commit -m "chore(release): ${tag}"`);
sh(`git tag -a ${tag} -F "${msgFile}"`);
execSync(`git push origin ${branch} --follow-tags`, { stdio: 'inherit' });
console.log(`\n✔ Released ${tag}`);
