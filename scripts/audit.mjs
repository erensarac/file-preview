#!/usr/bin/env node
/**
 * The dependency audit gate.
 *
 * `npm audit --audit-level=high` was the gate until a high-severity advisory
 * arrived that cannot be fixed: `unzipper` reaches this tree through
 * `exceljs`, and npm's only offered remedy is `exceljs@1.7.0` — a downgrade
 * across three major versions of the parser this project leans on hardest.
 *
 * That left the gate permanently red, which is worse than no gate. A check
 * that always fails and a check that always passes carry the same amount of
 * information, and this repository has already paid once for not knowing the
 * difference: the deployment check reported "skipped" after every release for
 * a week and looked exactly like a check that had passed.
 *
 * So the gate now fails on any high or critical advisory except the ones
 * listed below, by identifier, with the reason written down. And the list
 * cannot rot: an exception that stops being reported is itself a failure,
 * because it means the advisory was fixed and the exception outlived it.
 */
import { execFileSync } from "node:child_process";

/**
 * Advisories this project has looked at and accepted, with why.
 *
 * Accepting one means someone read the advisory against how this code
 * actually calls the dependency — not that the severity was inconvenient.
 */
const ACCEPTED = [
  {
    id: "GHSA-2756-j7rr-9464",
    package: "unzipper",
    reason:
      "Zip Slip when extracted entries are written to disk. exceljs reaches " +
      "unzipper, but lib/parse-child.mjs calls workbook.xlsx.load(bytes), " +
      "which parses in memory and never extracts to a path. npm's only fix " +
      "is exceljs@1.7.0, three majors back.",
  },
];

/*
 * npm exits non-zero whenever it finds anything at all, which here is the
 * normal case rather than the failure — the report on its stdout is what this
 * script exists to read. So a throw is caught and the output taken from it,
 * and only a run that produced no output is treated as a real failure.
 */
function auditReport() {
  const options = { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 };
  try {
    return execFileSync("npm", ["audit", "--json", "--package-lock-only"], options);
  } catch (error) {
    if (error.stdout) return error.stdout;
    throw error;
  }
}

const report = JSON.parse(auditReport());

/** Every high or critical advisory in the report, by GHSA identifier. */
const found = new Map();
for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
  if (vulnerability.severity !== "high" && vulnerability.severity !== "critical") {
    continue;
  }
  for (const via of vulnerability.via) {
    // A string in `via` is another package's name, not an advisory.
    if (typeof via === "string" || !via.url) continue;
    const id = via.url.split("/").pop();
    if (!found.has(id)) {
      found.set(id, { id, package: via.name, title: via.title, severity: via.severity });
    }
  }
}

const accepted = new Set(ACCEPTED.map((entry) => entry.id));
const unexpected = [...found.values()].filter((entry) => !accepted.has(entry.id));
const stale = ACCEPTED.filter((entry) => !found.has(entry.id));

for (const entry of ACCEPTED) {
  if (found.has(entry.id)) {
    console.log(`accepted  ${entry.id}  ${entry.package}`);
    console.log(`          ${entry.reason}`);
  }
}

for (const entry of stale) {
  console.error(
    `\nStale exception: ${entry.id} (${entry.package}) is no longer reported.`,
  );
  console.error("Remove it from scripts/audit.mjs — it has outlived the advisory.");
}

for (const entry of unexpected) {
  console.error(`\n${entry.severity.toUpperCase()}  ${entry.package}  ${entry.id}`);
  console.error(`  ${entry.title}`);
  console.error(`  https://github.com/advisories/${entry.id}`);
}

if (unexpected.length > 0 || stale.length > 0) {
  console.error(
    `\n${unexpected.length} unreviewed, ${stale.length} stale. ` +
      "Fix the dependency, or add the advisory to ACCEPTED with the reason.",
  );
  process.exit(1);
}

console.log(`\nNo unreviewed high or critical advisories.`);
