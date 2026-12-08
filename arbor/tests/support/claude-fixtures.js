// Claude Code's own on-disk naming, for building transcript fixtures: a project's transcripts
// live in `~/.claude/projects/<dir>/`, where `<dir>` is the cwd with every non-alphanumeric
// character replaced by `-` (`/Users/a/my.repo` -> `-Users-a-my-repo`).
export function claudeProjectDir(cwd) {
  return String(cwd).replace(/[^A-Za-z0-9]/g, "-");
}
