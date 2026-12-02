2. Run what was merged, never the working tree. From a clean copy of the merged branch:
   `git worktree add {{WORK}}/wt origin/{{BASE}}`, then in it install the dependencies from the
   lockfile and make the production build, the way `CLAUDE.md` says. Start that build with
   `node loop/scripts/serve.mjs start --dir {{WORK}} --cwd {{WORK}}/wt --marker '<text only this commit answers>' -- <start command>`:
   it picks a free port, sets `PORT`, writes the output to `{{WORK}}/serve.log`, waits until the
   server answers with that text (another process on a port gives a convincing false pass) and
   prints the address. Keep any data file the build writes under `{{WORK}}/`.
3. Call **every endpoint** this milestone enables on that local address, the way the author of
   a client would: the documented examples first, then the unhappy paths: a missing field, a
   wrong type, an empty and a very large body, a wrong method, an unknown route, no credentials
   and the wrong ones, the same write twice. Check every acceptance criterion against the
   status, the headers and the body you actually get, not against the code. Test data: only
   obviously fake names and `@example.com` addresses. Stop the server when you are done
   (`node loop/scripts/serve.mjs stop --dir {{WORK}}`), and leave the worktree where it is: the packet step uses it.
