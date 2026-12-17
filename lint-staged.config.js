// Runs on staged files before each commit (via .husky/pre-commit).
export default {
  '*.{ts,tsx,js,jsx,mjs}': ['oxlint --fix', 'prettier --write'],
  '*.{json,md,css,html,yml,yaml}': 'prettier --write',
}
