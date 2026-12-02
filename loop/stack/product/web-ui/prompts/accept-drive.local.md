2. Run what was merged, never the working tree. From a clean copy of the merged branch:
   `git worktree add {{WORK}}/wt origin/{{BASE}}`, then in it install the dependencies from the
   lockfile and make the production build, the way `CLAUDE.md` says. Start that build with
   `node loop/scripts/serve.mjs start --dir {{WORK}} --cwd {{WORK}}/wt --marker '<text only this commit serves>' -- <start command>`:
   it picks a free port, sets `PORT`, writes the output to `{{WORK}}/serve.log`, waits until the
   page answers with that text (another process on a port gives a convincing false pass) and
   prints the address. Keep any data file the build writes under `{{WORK}}/`.
3. With Playwright against that local address, at 360 px, a common phone size and a desktop
   width: walk **every user journey** this milestone enables, including the unhappy paths:
   invalid input, empty and full states, expired or wrong links, keyboard only, slow network.
   Check every acceptance criterion against what you actually see, not against the code. Test
   data: only obviously fake names and `@example.com` addresses. Stop the server when you are
   done (`node loop/scripts/serve.mjs stop --dir {{WORK}}`), and leave the worktree where it is: the packet step uses it.
