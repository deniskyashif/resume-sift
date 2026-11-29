# Code style

Formatting is enforced by Prettier (`.prettierrc.json`, 120 columns) and ESLint (`eslint.config.js`).

- After editing code, run `npm run format` and `npm run lint:fix`. `npm run format:check` and `npm run lint` must pass; the pre-commit hook and the release workflow both check them.
- One statement per line. Never write `if (x) doThing();` on one line; always use braces for `if`/`else`/`for`/`while`.
- Break object literals with more than ~3 properties, long argument lists, and long chains across multiple lines, one item per line.
- Write long JSDoc `@typedef`s as multi-line object types.
- Keep `htm` templates in `public/js` readable by hand: one element per line when nested or long (Prettier does not format them).
- Do not mix formatting changes into unrelated edits.
