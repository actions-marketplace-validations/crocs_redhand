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

Run `node scripts/prepare-release.mjs X.Y.Z` to align the package, lockfile, three plugin manifests and pinned installation examples. Add optional notes in `releases/vX.Y.Z.md`. Commit these changes and the compiled CLI on main. Once the same commit passes CI, pushing its stable `vX.Y.Z` tag starts [the release workflow](.github/workflows/release.yml).

The workflow checks the tag, builds the skill ZIP, portable ZIP, package tarball and SHA-256 checksums from Git, signs provenance on GitHub-hosted runners and verifies the updater's policy before publishing. A tag mismatch or failed verification stops publication. Inspect the draft and workflow logs before retrying. npm publication stays separate.

Use `node scripts/package-github.mjs ../redhand-release` for a local preview from HEAD. The portable manifest records file digests. Keep both ZIP names, the manifest format, and the release workflow path stable across updates. The updater verifies the published portable ZIP against that workflow identity.
