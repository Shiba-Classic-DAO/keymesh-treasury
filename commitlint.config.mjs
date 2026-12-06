/**
 * Commit-message linting — Conventional Commits.
 * Format: <type>(<scope>): <description>
 * Types: feat, fix, chore, docs, refactor, test, build, ci, perf, style, revert
 */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 72],
    // Uncomment and fill to enforce a fixed set of scopes for this project:
    // 'scope-enum': [2, 'always', ['api', 'auth', 'ui', 'ci', 'deps']],
  },
};
