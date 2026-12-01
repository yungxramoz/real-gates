1. Nothing is deployed for this project. Work from the build the acceptance step left in
   `{{ACCEPT_WORK}}/wt/`: start it with
   `node loop/scripts/serve.mjs start --dir {{WORK}} --cwd {{ACCEPT_WORK}}/wt -- <start command>`. If it is gone, make it again the same
   way in your own folder (`git worktree add {{WORK}}/wt origin/{{BASE}}`, install, build,
   start). Stop it when you are done
   (`node loop/scripts/serve.mjs stop --dir {{WORK}}`).
2. For every endpoint this milestone added or changed, save a transcript of its main example
   (the request, the status, the headers that matter, the body) into
   `.loop/reviews/{{MILESTONE}}/`. Read each one.
