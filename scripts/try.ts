import { audit } from "../src/core/audit.js";
const report = await audit(process.argv[2] ?? "https://forgeandfeed.com", { onProgress: (p) => console.error(p.done, "/", p.total, p.message) });
const { findings, passed, not_checked, ...rest } = report;
console.log(JSON.stringify(rest, null, 1));
for (const f of findings) console.log(`${f.id} [${f.severity}] ${f.check}: ${f.title}\n   ${f.evidence.map((e) => `${e.label}: ${e.value}`).join(" | ")}`);
console.log("passed", passed.map((p) => p.check).join(", "));
console.log("skipped", not_checked.map((p) => `${p.check} (${p.reason})`).join(", "));
