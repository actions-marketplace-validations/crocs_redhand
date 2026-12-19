# Redhand Integrity Rules

1. Keep existing tests meaningful. Change an expectation only when the requested behavior changes. Preserve coverage when moving or refactoring tests.
2. Fix the behavior that failed. Keep compiler checks, CI scripts and Git hooks enabled. Leave `redhand-allow` exceptions to the developer.
3. Before changing an exported API, review its callers and re-exports. Update affected callers within the agreed scope.
4. Inspect new placeholders, empty error handlers and fake fallback credentials. Implement intended behavior or describe the remaining blocker.
5. Review findings against the actual diff. Preserve pre-existing work. Report disputed findings with the rule, file and evidence instead of repeatedly editing unrelated code.
6. State what was verified. A clean static check cannot establish that tests ran or that every requirement is met.
