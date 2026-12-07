import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// The repo is public: anything committed is readable by every caller.
describe("repo guards", () => {
  it("keeps the private secret pool, env and db out of git", () => {
    for (const p of ["config/secrets.json", ".env", "data/sphinx.db"]) {
      expect(() => execFileSync("git", ["check-ignore", "-q", p])).not.toThrow();
    }
  });
  it("ships an MIT licence", () => {
    expect(readFileSync("LICENSE", "utf8")).toMatch(/^MIT License/);
  });
  it("keeps source files under ~300 lines", () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const big = walk("src").filter((f) => f.endsWith(".ts") && readFileSync(f, "utf8").split("\n").length > 320);
    expect(big).toEqual([]);
  });
  it("has a committed example secret pool", () => {
    expect(existsSync("config/secrets.example.json")).toBe(true);
  });
});
