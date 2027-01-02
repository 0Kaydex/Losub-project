# Project Rules

## Git Workflow
1. Every fix or feature gets its own new branch from the latest `origin/main`, in a separate worktree if the main folder has uncommitted work.
2. Work and commit only on that branch.
3. Run `npm test` and report the counts, plus what was not tested.
4. Never push, merge, or deploy without explicit user approval.
5. After the user confirms the change is live, check it is merged into `origin/main`, then delete the branch locally and remotely and remove its worktree. No need to ask again.
6. Never stash, reset, clean, force push, or overwrite uncommitted files or the stash.
