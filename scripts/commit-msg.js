// Validates the commit subject follows: type(scope)?!?: subject
// Usage (git hook): node scripts/commit-msg.js <commit-msg-file>
import { readFileSync } from 'node:fs';

const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];
const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/commit-msg.js <commit-msg-file>');
  process.exit(1);
}

const subject =
  readFileSync(file, 'utf8')
    .split('\n')
    .find((l) => l.trim() && !l.startsWith('#'))
    ?.trim() ?? '';

if (/^(Merge|Revert|fixup!|squash!) /.test(subject)) {
  process.exit(0);
}

const re = new RegExp(`^(${TYPES.join('|')})(\\([\\w./-]+\\))?!?: \\S.*$`);
if (!re.test(subject)) {
  console.error(`✖ Invalid commit message: "${subject}"

Expected: <type>(<scope>)?!?: <subject>
Types:    ${TYPES.join(', ')}

Examples:
  feat: add CSV export
  fix(ui): handle empty resume list
  feat!: change the config format   (breaking change)`);
  process.exit(1);
}
if (subject.length > 100) {
  console.error('✖ Commit subject is longer than 100 characters.');
  process.exit(1);
}
