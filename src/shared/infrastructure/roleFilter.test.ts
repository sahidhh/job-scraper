import { describe, expect, it } from "vitest";
import { TITLE_ALLOWLIST } from "@/shared/config/candidate-constraints";
import { buildRoleFilter, sanitizeRoleForFilter } from "./roleFilter";

const ALLOWLIST_CLAUSES = TITLE_ALLOWLIST.map((term) => `title.ilike.%${term}%`);

describe("sanitizeRoleForFilter", () => {
  it("strips unsafe PostgREST characters while preserving dots", () => {
    expect(sanitizeRoleForFilter(".NET (Remote)*,")).toBe(".NET Remote");
  });
});

describe("buildRoleFilter", () => {
  it("returns null when no usable roles remain", () => {
    expect(buildRoleFilter(["", " ,()%* "])).toBeNull();
  });

  it("emits title.ilike clauses only and never description.ilike", () => {
    const filter = buildRoleFilter(["Software Engineer", "React Developer"]);
    expect(filter?.split(",")).toEqual(
      expect.arrayContaining(["title.ilike.%Software Engineer%", "title.ilike.%React Developer%"]),
    );
    expect(filter).not.toContain("description.ilike");
  });

  // Ingest (roleMatch.ts jobMatchesRoles) admits expanded roles OR
  // TITLE_ALLOWLIST; the scoring-time DB prefilter must be a superset of that,
  // or allowlist-only titles get stored and never scored.
  it("adds every TITLE_ALLOWLIST term so allowlist-only titles reach scoring", () => {
    const clauses = buildRoleFilter(["Full Stack Engineer"])?.split(",");
    expect(clauses).toEqual(expect.arrayContaining(["title.ilike.%Full Stack Engineer%", ...ALLOWLIST_CLAUSES]));
  });

  it("dedupes terms case-insensitively", () => {
    const clauses = buildRoleFilter(["Backend", "backend", "Software Engineer"])?.split(",") ?? [];
    const lowered = clauses.map((c) => c.toLowerCase());
    expect(new Set(lowered).size).toBe(lowered.length);
  });
});
