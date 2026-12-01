// What the guard lets a read-only step do, in the words a session is given before it starts.
//
// A session used to learn these rules by being refused: most refusals of a run were review and
// acceptance sessions writing where they may not, or the right thing spelled a way the guard
// cannot read. Told up front, a session does it the allowed way the first time. Every line here is
// held to the real guard by loop/test/guard-core.test.mjs: a rule the guard does not have, or a
// way it would refuse, fails there.

/** Shell lines a read-only step may use, and the same intent spelled a way the guard refuses. */
export const READ_ONLY_WAYS = (work) => ({
  allowed: [
    `node bin/cli.mjs --help > ${work}/help.txt 2>&1`,
    `cd ${work} && npm test > test.txt 2>&1`,
    `printf 'a note\\n' >> ${work}/notes.txt`,
    `git worktree add ${work}/wt origin/feat/x`,
    `sed 's/a/b/' ${work}/wt/src/a.mjs > ${work}/a.new && cp ${work}/a.new ${work}/wt/src/a.mjs`,
    `cd ${work}/wt && npm test > ../mutation.txt 2>&1; echo "exit=$?"`,
    `cd ${work} && npm ci > install.txt 2>&1; npm test > test.txt 2>&1`,
    `node -e "process.stdin.on('data', (d) => console.log(d.length > 0))" < ${work}/test.txt`,
    `git worktree remove --force ${work}/wt`,
    `rm -rf ${work}/tmp`,
  ],
  refused: [
    `OUT=${work}/out.txt; npm test > $OUT`,
    `npm ci && cd ${work}; npm test > test.txt`,
    `npm test > test.txt`,
    `sed -i 's/a/b/' src/a.mjs`,
    `sed -i 's/a/b/' ${work}/wt/src/a.mjs`,
    `git -C ${work}/wt checkout -- src/a.mjs`,
    'git stash',
    'git commit -m x',
  ],
});

/** The paragraph a review, acceptance, packet or retro session reads. `work`: its working folder. */
export function readOnlyRules(work) {
  return [
    '**What the guard lets this step do.** A hook reads every shell line before it runs, so an unattended run stays safe. Its rules for a read-only step are these four. A refusal is the guard working: it is never a fault to report and never a reason to stop. Do the same thing the allowed way and carry on.',
    `- **Write only under \`.loop/\`**, best in your working folder. Notes and probe scripts go there with the Write tool, which may write under \`.loop/work/\`, \`.loop/shots/\` and \`.loop/reviews/\`. In the shell, name the target from the repository root (\`npm test > ${work}/test.txt 2>&1\`), or start the line with \`cd\` into a folder that exists (\`cd ${work} && npm test > test.txt\`): what follows on that line, after \`&&\` or \`;\`, writes there. A target in a variable (\`> $OUT/test.txt\`), or after a \`cd\` that is not the first command (\`npm ci && cd ${work}; …\`), is refused: the guard cannot see where it lands. Code you hand to \`node -e\` or \`python -c\`, or as a here-document to \`node -\` or \`python -\`, is that program's: its \`>\` and \`=>\` are no redirects.`,
    `- **Never change a file in place.** \`sed -i\`, \`perl -i\` and their like are refused everywhere, also on a copy. To try a change (a mutation test, a what-if), make a worktree in your folder (\`git worktree add ${work}/wt origin/<branch>\`), write the changed file through a redirect and copy it over (\`sed '…' ${work}/wt/src/a.mjs > ${work}/a.new && cp ${work}/a.new ${work}/wt/src/a.mjs\`), run what you want to see there, and remove the worktree afterwards. To undo a change, remove the worktree and add it again.`,
    '- **No commits, pushes, checkouts, stashes, branch or pull request changes**, in the repository or in a worktree. You report; the runner acts.',
    `- **Delete only inside your folder**, by its path from the repository root (\`rm -rf ${work}/tmp\`).`,
  ].join('\n');
}
