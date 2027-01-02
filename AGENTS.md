# Project Rules

## Git Workflow
1. Start every fix or feature on a new branch created from the latest `origin/main`, switched to in the main folder.
2. If there are uncommitted changes in the main folder, stop and ask before switching branches or editing files.
3. Work and commit only on that branch. Run `npm test` and report the pass/fail counts plus what was not tested, then wait for explicit user approval.
4. After explicit user approval, merge the branch into `main` and push. Never deploy without explicit user approval.
5. After the user confirms the change is live, verify it is merged into `origin/main`, delete the branch locally and remotely, and stay on `main`.
6. Never run `git reset`, `git clean`, `git push --force`, or `git stash` commands, and never overwrite uncommitted files or the stash.
