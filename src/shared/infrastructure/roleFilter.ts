import { TITLE_ALLOWLIST } from "@/shared/config/candidate-constraints";

// Builds a PostgREST `.or()` filter that matches a job's title against
// any expanded role term OR TITLE_ALLOWLIST (parity with ingest roleMatch.ts).
// Lives in `shared/infrastructure` so both jobs and insights repositories
// can use it without crossing feature boundaries (architecture.md §5 rule 5).

// PostgREST .or() filter syntax treats `,`, `(`, `)` as structural and
// `%`/`*` as wildcards -- strip them from role strings before interpolating
// into `title.ilike.%...%` clauses. `.` is preserved for tokens like `.net`.
const FILTER_UNSAFE_CHARS = /[,()%*]/g;

export function sanitizeRoleForFilter(role: string): string {
  return role.replace(FILTER_UNSAFE_CHARS, "").trim();
}

// Returns a PostgREST .or() filter matching title against any
// expandedRoles term or TITLE_ALLOWLIST term, or null if no usable roles exist.
export function buildRoleFilter(expandedRoles: readonly string[]): string | null {
  const sanitizedRoles = expandedRoles.map(sanitizeRoleForFilter).filter((role) => role.length > 0);
  if (sanitizedRoles.length === 0) return null;

  const seenLower = new Set<string>();
  const terms: string[] = [];
  for (const rawTerm of [...sanitizedRoles, ...TITLE_ALLOWLIST]) {
    const cleaned = sanitizeRoleForFilter(rawTerm);
    const lower = cleaned.toLowerCase();
    if (cleaned.length > 0 && !seenLower.has(lower)) {
      seenLower.add(lower);
      terms.push(cleaned);
    }
  }

  return terms.map((role) => `title.ilike.%${role}%`).join(",");
}
