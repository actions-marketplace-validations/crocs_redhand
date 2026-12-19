# Contributing to redhand

Bug reports, false-positive fixes, and language detector improvements are welcome.

## Setup

```bash
npm install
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
