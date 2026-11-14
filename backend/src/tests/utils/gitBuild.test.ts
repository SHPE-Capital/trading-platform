import { readGitBuild, resolveBuild } from "../../config/gitBuild";

describe("readGitBuild", () => {
  it("reports HEAD and a clean tree", () => {
    const run = (args: string[]) => (args[0] === "rev-parse" ? "abc123" : "");
    expect(readGitBuild(run)).toEqual({ sha: "abc123", dirty: false });
  });

  it("is dirty with uncommitted or untracked changes, or when status fails", () => {
    expect(readGitBuild((a) => (a[0] === "rev-parse" ? "abc" : " M src/x.ts"))).toEqual({ sha: "abc", dirty: true });
    expect(readGitBuild((a) => (a[0] === "rev-parse" ? "abc" : "?? new.ts"))).toEqual({ sha: "abc", dirty: true });
    expect(readGitBuild((a) => (a[0] === "rev-parse" ? "abc" : null))).toEqual({ sha: "abc", dirty: true });
  });

  it("falls back to the old local defaults without git", () => {
    expect(readGitBuild(() => null)).toEqual({ sha: "local", dirty: true });
  });
});

describe("resolveBuild", () => {
  const clean = () => ({ sha: "fromgit", dirty: false });

  it("prefers explicit variables (Docker images, CI)", () => {
    const read = jest.fn(clean);
    expect(resolveBuild({ sha: "deadbeef", dirty: "false" }, read)).toEqual({ sha: "deadbeef", dirty: false });
    expect(read).not.toHaveBeenCalled();
  });

  it("reads git for whatever is unset", () => {
    expect(resolveBuild({}, clean)).toEqual({ sha: "fromgit", dirty: false });
    expect(resolveBuild({ dirty: "true" }, clean)).toEqual({ sha: "fromgit", dirty: true });
  });

  it("never spawns git under Jest", () => {
    const read = jest.fn(clean);
    expect(resolveBuild({ nodeEnv: "test" }, read)).toEqual({ sha: "local", dirty: true });
    expect(read).not.toHaveBeenCalled();
  });
});
