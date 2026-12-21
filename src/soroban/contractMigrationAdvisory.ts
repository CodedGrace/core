/**
 * Structured migration advisories from declared contract version metadata (#371).
 *
 * Detecting that a deployed contract's declared version differs from the version
 * an application was built against only says that *something* changed. Consumers
 * still need to know how to migrate stored state and which call sites to update.
 *
 * This module turns declared version metadata plus a set of application-declared
 * migration steps into a structured advisory: the ordered recipe (if one is
 * known), the classification when it is not, and the concrete state/API actions
 * each hop requires.
 *
 * Design rules:
 *  - Advisories are read-only. No migration is ever executed, scheduled, or
 *    recorded automatically; `requiresManualMigration` is always `true` so the
 *    caller stays in control of applying the recipe.
 *  - Unknown and unsupported transitions are distinguished: unparseable or
 *    missing version metadata is `unknown-version`, a forward jump without a
 *    complete declared recipe chain is `unknown-transition`, and a downgrade is
 *    `unsupported-transition`.
 *  - The recipe search is offline and deterministic: it only inspects the
 *    declared step list, never the ledger or an RPC endpoint.
 */

/** One declared migration hop between two contract versions. */
export interface DeclaredContractMigrationStep {
  /** Declared version the hop starts from (for example `"1.2.0"`). */
  fromVersion: string;
  /** Declared version the hop lands on. */
  toVersion: string;
  /** Short description of what changed between the two versions. */
  summary: string;
  /** Stored-state migrations the application must apply manually for this hop. */
  stateActions: string[];
  /** Public API / call-site changes required by this hop. */
  apiActions: string[];
  /** Whether the hop removes or changes existing call signatures. */
  breaking: boolean;
}

/** Classification of a version transition. */
export type ContractMigrationAdvisoryStatus =
  | "current"
  | "advised"
  | "unknown-version"
  | "unknown-transition"
  | "unsupported-transition";

/** Structured migration advisory for a version transition. */
export interface ContractMigrationAdvisory {
  /** Classification of the transition; see the type docs for each meaning. */
  status: ContractMigrationAdvisoryStatus;
  /** Declared current version, or `null` when it could not be resolved. */
  currentVersion: string | null;
  /** Declared target version, or `null` when it could not be resolved. */
  targetVersion: string | null;
  /** Ordered hop versions from current to target; empty unless `advised`. */
  path: string[];
  /** Ordered declared steps that cover `path`; empty unless `advised`. */
  steps: DeclaredContractMigrationStep[];
  /** Explanation of the classification, naming the unresolved metadata when relevant. */
  reason: string;
  /** Always `true`: advisories describe the work; they never perform it. */
  requiresManualMigration: boolean;
  /** `true` when any resolved hop is declared breaking. */
  breaking: boolean;
}

/** Parsed declared version metadata. */
export interface DeclaredContractVersion {
  /** Raw declared string. */
  raw: string;
  major: number;
  minor: number;
  patch: number;
}

const DECLARED_VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;

/**
 * Parse a declared contract version string.
 *
 * Accepts the shapes contracts commonly declare in `contractmetav0` metadata —
 * `1`, `1.2`, `1.2.3`, and the same with a leading `v`. Returns `null` for
 * anything else so unparseable metadata stays visibly unknown instead of being
 * coerced to `0.0.0`.
 */
export function parseDeclaredContractVersion(
  value: unknown,
): DeclaredContractVersion | null {
  if (typeof value !== "string") return null;
  const match = DECLARED_VERSION_PATTERN.exec(value.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = match[2] !== undefined ? Number(match[2]) : 0;
  const patch = match[3] !== undefined ? Number(match[3]) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return { raw: value.trim(), major, minor, patch };
}

/**
 * Compare two declared versions.
 *
 * Returns a negative number when `a` is older than `b`, `0` when they are
 * equal, and a positive number when `a` is newer.
 */
export function compareDeclaredContractVersions(
  a: DeclaredContractVersion,
  b: DeclaredContractVersion,
): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function versionKey(version: DeclaredContractVersion): string {
  return version.raw;
}

function findShortestRecipePath(
  steps: DeclaredContractMigrationStep[],
  current: DeclaredContractVersion,
  target: DeclaredContractVersion,
): { path: string[]; steps: DeclaredContractMigrationStep[] } | null {
  // Breadth-first search over declared hops keeps the recipe minimal and
  // deterministic regardless of the order the steps were declared in.
  const queue: Array<{
    version: DeclaredContractVersion;
    path: string[];
    steps: DeclaredContractMigrationStep[];
  }> = [
    {
      version: current,
      path: [versionKey(current)],
      steps: [],
    },
  ];
  const visited = new Set<string>([versionKey(current)]);

  while (queue.length > 0) {
    const node = queue.shift();
    if (node === undefined) break;
    if (compareDeclaredContractVersions(node.version, target) === 0) {
      return { path: node.path, steps: node.steps };
    }
    for (const step of steps) {
      const from = parseDeclaredContractVersion(step.fromVersion);
      const to = parseDeclaredContractVersion(step.toVersion);
      if (
        from === null ||
        to === null ||
        compareDeclaredContractVersions(from, node.version) !== 0
      ) {
        continue;
      }
      const key = versionKey(to);
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({
        version: to,
        path: [...node.path, key],
        steps: [...node.steps, step],
      });
    }
  }
  return null;
}

/** Input accepted by {@link recommendContractMigrationAdvisory}. */
export interface ContractMigrationAdvisoryInput {
  /** Version metadata the application currently relies on. */
  currentVersion?: string | null | undefined;
  /** Declared version metadata observed for the deployed contract. */
  targetVersion?: string | null | undefined;
  /** Declared migration steps the application recognizes. */
  steps?: DeclaredContractMigrationStep[] | undefined;
}

function advisory(
  status: ContractMigrationAdvisoryStatus,
  currentVersion: string | null,
  targetVersion: string | null,
  reason: string,
  recipe?: { path: string[]; steps: DeclaredContractMigrationStep[] },
): ContractMigrationAdvisory {
  const path = recipe?.path ?? [];
  const steps = recipe?.steps ?? [];
  return {
    status,
    currentVersion,
    targetVersion,
    path,
    steps,
    reason,
    requiresManualMigration: true,
    breaking:
      status === "advised"
        ? steps.some((step) => step.breaking)
        : false,
  };
}

/**
 * Recommend a migration recipe for a declared version transition.
 *
 * The result is advisory only: it lists the ordered declared steps (state and
 * API actions) that carry the application from `currentVersion` to
 * `targetVersion`, or explains why no recipe could be produced. Nothing is
 * executed and no stored state is touched.
 */
export function recommendContractMigrationAdvisory(
  input: ContractMigrationAdvisoryInput,
): ContractMigrationAdvisory {
  const steps = input.steps ?? [];

  const current = parseDeclaredContractVersion(input.currentVersion ?? null);
  const target = parseDeclaredContractVersion(input.targetVersion ?? null);

  if (current === null) {
    return advisory(
      "unknown-version",
      typeof input.currentVersion === "string" ? input.currentVersion : null,
      typeof input.targetVersion === "string" ? input.targetVersion : null,
      "currentVersion metadata is missing or not a declared version string (expected forms like 1, 1.2, or 1.2.3); the transition cannot be classified.",
    );
  }
  if (target === null) {
    return advisory(
      "unknown-version",
      current.raw,
      typeof input.targetVersion === "string" ? input.targetVersion : null,
      "targetVersion metadata is missing or not a declared version string (expected forms like 1, 1.2, or 1.2.3); the transition cannot be classified.",
    );
  }

  if (compareDeclaredContractVersions(current, target) === 0) {
    return advisory(
      "current",
      current.raw,
      target.raw,
      "Declared versions match; no migration is required.",
    );
  }

  if (compareDeclaredContractVersions(target, current) < 0) {
    return advisory(
      "unsupported-transition",
      current.raw,
      target.raw,
      `Downgrading declared contract metadata from ${current.raw} to ${target.raw} has no supported recipe; declared steps only move forward.`,
    );
  }

  const recipe = findShortestRecipePath(steps, current, target);
  if (recipe === null) {
    return advisory(
      "unknown-transition",
      current.raw,
      target.raw,
      `No declared migration recipe connects ${current.raw} to ${target.raw}; declare the missing hop(s) or review the contract's published migration notes before changing stored state or call sites.`,
    );
  }

  return advisory(
    "advised",
    current.raw,
    target.raw,
    `Declared recipe moves ${current.raw} → ${target.raw} across ${recipe.steps.length} step(s); apply the listed state and API actions manually.`,
    recipe,
  );
}

/** Snapshots carrying declared version metadata, as built by the compatibility module. */
interface SnapshotWithVersion {
  version?: string | undefined;
}

/**
 * Derive an advisory directly from metadata snapshots (#371 hook).
 *
 * Reads the declared `version` field of the baseline snapshot the application
 * relies on and the freshly discovered candidate snapshot, then recommends the
 * migration recipe. Snapshots without declared version metadata classify as
 * `unknown-version` rather than being guessed from fingerprints, and no
 * migration hook is invoked or executed by this function.
 */
export function contractMigrationAdvisoryFromSnapshots(input: {
  baseline: SnapshotWithVersion;
  candidate?: SnapshotWithVersion | undefined;
  steps?: DeclaredContractMigrationStep[] | undefined;
}): ContractMigrationAdvisory {
  return recommendContractMigrationAdvisory({
    currentVersion: input.baseline?.version ?? null,
    targetVersion: input.candidate?.version ?? null,
    steps: input.steps,
  });
}

/**
 * Render an advisory as a log-safe, human-readable recipe.
 *
 * Includes statuses, version strings, and declared action text only; no
 * payloads, secrets, or ledger data are included.
 */
export function formatContractMigrationAdvisory(
  value: ContractMigrationAdvisory,
): string {
  const header =
    `contract migration advisory: ${value.status} (${value.currentVersion ?? "unknown current"} → ${value.targetVersion ?? "unknown target"})`;
  if (value.status !== "advised" || value.steps.length === 0) {
    return `${header}; ${value.reason}`;
  }
  const lines = value.steps.map((step, index) => {
    const actions = [...step.stateActions, ...step.apiActions];
    return `  ${index + 1}. ${step.fromVersion} → ${step.toVersion}: ${step.summary}${
      actions.length > 0 ? ` Actions: ${actions.join(" | ")}` : ""
    }`;
  });
  return [header, ...lines].join("\n");
}
