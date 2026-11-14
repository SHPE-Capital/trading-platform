/**
 * config/gitBuild.ts
 *
 * The commit this process runs and whether the working tree has uncommitted
 * changes, read from git when APP_BUILD_SHA / APP_BUILD_DIRTY are not set.
 * Docker images set both explicitly; a member's local checkout gets them from
 * git, so a backtest run from committed code is recorded as a clean build and
 * can serve as approval evidence on a lean deploy.
 *
 * Without git (or under Jest) it reports { sha: "local", dirty: true }, as before.
 */

import { execFileSync } from "child_process";

export interface GitBuild {
  sha: string;
  dirty: boolean;
}

const UNKNOWN: GitBuild = { sha: "local", dirty: true };

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { timeout: 3_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Reads HEAD and `git status --porcelain` from the current directory's repository. */
export function readGitBuild(run: (args: string[]) => string | null = git): GitBuild {
  const sha = run(["rev-parse", "HEAD"]);
  if (!sha) return UNKNOWN;
  // Untracked files count as dirty, like scripts/local-stack.mjs.
  const status = run(["status", "--porcelain"]);
  return { sha, dirty: status === null || status.length > 0 };
}

/**
 * The build identity for env.ts: explicit variables win; otherwise git, except
 * under Jest (NODE_ENV=test), which keeps the old defaults and spawns nothing.
 */
export function resolveBuild(
  vars: { sha?: string; dirty?: string; nodeEnv?: string },
  read: () => GitBuild = readGitBuild,
): GitBuild {
  const fromGit = !vars.sha || !vars.dirty ? (vars.nodeEnv === "test" ? UNKNOWN : read()) : UNKNOWN;
  return {
    sha: vars.sha || fromGit.sha,
    dirty: vars.dirty ? vars.dirty.toLowerCase() === "true" : fromGit.dirty,
  };
}
