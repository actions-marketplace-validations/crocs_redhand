# Contributing to redhand

Bug reports, false-positive fixes, and language detector improvements are welcome.

## Setup

```bash
npm ci
npm run typecheck
npm test
```

## Adding a detector or rule

1. Keep zero runtime dependencies (`node:*` standard library only).
2. Add both positive cases (catches real cheating/shortcuts) and negative cases (does not trigger on normal code or string literals) in `tests/`.
3. Verify `redhand` still passes its own scan cleanly:

```bash
npm test && node ./dist/cli.js scan
```

For a detector change, add a representative pair to the [benchmark](./bench/README.md) when possible. Run `npm run benchmark` against the rebuilt engine. Commit the updated `dist/` files with the source so the GitHub Action uses the same code.

## GitHub distribution

Keep the versions in both package files, the root plugin and both native plugin manifests in sync. Commit the compiled CLI before packaging. From the release commit, run `node scripts/package-github.mjs ../redhand-release` to export the skill ZIP, portable ZIP, package tarball and SHA-256 checksums from Git. The packager reads HEAD and never publishes anything. Keep both ZIP names stable for README download links.
