# AGENTS.md

`@mars-sea/dsh-commandcode-provider` is a DeepSeek Harness LLM provider bundle (`src/index.ts` Host entry, `src/client/index.ts` Web client entry, built to `lib/`).

## Rules
- Preserve unrelated worktree changes.
- Never commit, tag, push, publish, or create a GitHub Release unless explicitly asked.
- Before fixing a reported issue, check `gh pr list --state open` for existing contributor PRs.

## Verification
- Run `npm run typecheck`, `npm test`, and `npm run build` (CI requires `lib/` to match `src/`).
- Report any checks that could not run in this environment.
