# Building and releasing

## Build executables

Requires [Bun](https://bun.sh).

```bash
bun install
bun run build                        # all platforms into dist/
bun scripts/build.js bun-darwin-arm64  # a single target
```

## Release

Pushing a tag like `v1.0.0` runs `.github/workflows/release.yml`, which builds all platforms and attaches the zips to a GitHub Release:

```bash
npm run release              # preview, confirm, bump, tag & push
npm run release -- --dry-run # preview only
npm run release -- --minor   # force a bump (--major / --minor / --patch)
```

The script picks the next version from commits since the last tag: `BREAKING CHANGE` / `feat!:` → major, `feat:` or subjects with add/new/introduce/support → minor, everything else → patch. It updates `package.json`, commits `chore(release): vX.Y.Z`, creates an annotated tag with grouped release notes and pushes it.
