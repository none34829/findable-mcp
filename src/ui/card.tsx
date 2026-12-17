import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import type { Finding, Report, Severity } from "../core/report.js";
import type { Job } from "../mcp/jobs.js";

const JOB_META_KEY = "findable/job";
const FIRST = 4;
const POLL_MS = 2_000;

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;

const jobOf = (result: ToolResult) => result._meta?.[JOB_META_KEY] as Job | undefined;
const idOf = (result: ToolResult) => (result.structuredContent as { report_id?: string } | undefined)?.report_id;
const textOf = (result: ToolResult) => result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
const site = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const path = (url: string) => {
  try {
    const { pathname, search } = new URL(url);
    return decodeURI(pathname + search);
  } catch {
    return url;
  }
};
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const SEVERITY: Record<Severity, string> = { blocker: "Blocker", high: "High", medium: "Medium", low: "Low", info: "Note" };

function Card() {
  const [job, setJob] = useState<Job | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const receive = (result: ToolResult, app: App) => {
    const found = jobOf(result);
    if (found) {
      setJob(found);
      setProblem(null);
      return;
    }
    const id = idOf(result);
    // A host that drops _meta still passes the ID, and the report can be fetched with it.
    if (id) void app.callServerTool({ name: "get_report", arguments: { report_id: id } }).then((again) => (jobOf(again) ? setJob(jobOf(again) ?? null) : setProblem(textOf(result))), () => setProblem(textOf(result)));
    else setProblem(textOf(result) || "The check didn't return a report.");
  };

  const { app, error } = useApp({
    appInfo: { name: "findable-card", version: "1" },
    capabilities: {},
    onAppCreated: (created) => {
      created.addEventListener("toolinput", ({ arguments: input }) => setTargets([input?.url, input?.url_a, input?.url_b].filter((value) => typeof value === "string")));
      created.addEventListener("toolresult", (result) => receive(result, created));
      created.addEventListener("toolcancelled", () => setProblem("The check was cancelled."));
    },
  });
  useHostStyles(app, app?.getHostContext());

  const waitedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!app || job?.status !== "running") return;
    waitedFor.current = job.id;
    const timer = setTimeout(() => {
      app.callServerTool({ name: "get_report", arguments: { report_id: job.id } }).then(
        (result) => (result.isError && !jobOf(result) ? setProblem(textOf(result)) : receive(result, app)),
        () => setJob({ ...job }),
      );
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [app, job]);

  useEffect(() => {
    // The model only saw "still running", so tell it the result has arrived.
    if (!app || !job || job.status === "running" || waitedFor.current !== job.id) return;
    waitedFor.current = null;
    if (!app.getHostCapabilities()?.updateModelContext) return;
    void app.updateModelContext({ content: [{ type: "text", text: `The Findable check ${job.id} is ${job.status}. Call get_report with this ID to read it.` }] }).catch(() => undefined);
  }, [app, job]);

  if (error) return <Message title="The report card couldn't load" text="The result is still in the conversation as text." />;
  if (problem) return <Problem text={problem} />;
  if (!app || !job) return <Waiting targets={targets} />;
  if (job.status === "running") return <Running app={app} job={job} />;
  if (job.status === "cancelled") return <Message title="Check cancelled" text={`Nothing more will be fetched from ${job.targets.map(site).join(" and ")}.`} />;
  if (job.status === "failed" || !job.result) return <Message title={job.error?.message ?? "The check failed"} text={job.error?.next_step ?? "Try again."} />;
  if (job.result.kind === "comparison") return <Comparison a={job.result.a} b={job.result.b} />;
  return <ReportView key={job.id} app={app} report={job.result.report} onResult={(result) => receive(result, app)} />;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <h1>{title}</h1>
      <p className="soft">{text}</p>
    </section>
  );
}

function Problem({ text }: { text: string }) {
  const [title = "", ...rest] = text.split("\n");
  return <Message title={title} text={rest.filter((line) => !line.startsWith("(error:")).join(" ").replace(/^What to try: /, "")} />;
}

function Waiting({ targets }: { targets: string[] }) {
  return (
    <section aria-busy="true">
      <h1>{targets.length > 0 ? `Checking ${targets.map(site).join(" and ")}` : "Checking"}</h1>
      <div className="bar" role="progressbar" aria-label="Checking">
        <i className="unknown" />
      </div>
    </section>
  );
}

function Running({ app, job }: { app: App; job: Job }) {
  const [stopping, setStopping] = useState(false);
  const { done, total, message } = job.progress;
  return (
    <section aria-busy="true">
      <h1>Checking {job.targets.map(site).join(" and ")}</h1>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Progress">
        <i style={{ width: `${Math.min(100, Math.max(4, (done / total) * 100))}%` }} />
      </div>
      <p className="soft" role="status">
        {stopping ? "Stopping" : message}
      </p>
      <footer>
        <button
          type="button"
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            app.callServerTool({ name: "cancel_check", arguments: { report_id: job.id } }).catch(() => setStopping(false));
          }}
        >
          Cancel
        </button>
      </footer>
    </section>
  );
}

function Score({ value, size = "big" }: { value: number | null; size?: "big" | "small" }) {
  if (value === null) return <span className={`score ${size}`}>n/a</span>;
  return (
    <span className={`score ${size}`} aria-label={`${value} out of 100`}>
      {value}
      <small aria-hidden="true">/100</small>
    </span>
  );
}

/** One bar per page read. Height is how many problems are on it, colour is the worst of them. */
function Pages({ report }: { report: Report }) {
  const order: Severity[] = ["blocker", "high", "medium", "low"];
  const on = (url: string) => report.findings.filter(({ severity, pages }) => severity !== "info" && pages.includes(url));
  const counts = report.pages.map(({ url }) => on(url).length);
  const uneven = new Set(counts).size > 1;
  return (
    <div className="pages">
      <ol aria-label="Pages read">
        {report.pages.map(({ url }, index) => {
          const severity = order.find((level) => on(url).some((finding) => finding.severity === level));
          const count = counts[index] ?? 0;
          const label = `${path(url)}: ${count === 0 ? "no problems" : plural(count, "problem")}`;
          return <li key={url} className={severity ?? "fine"} style={{ height: Math.min(24, 5 + count * 3) }} title={label} aria-label={label} />;
        })}
      </ol>
      <span className="soft">
        {plural(report.pages.length, "page")} read in {(report.duration_ms / 1000).toFixed(1)} s{uneven && ". Taller means more problems"}
      </span>
    </div>
  );
}

function ReportView({ app, report, onResult }: { app: App; report: Report; onResult: (result: ToolResult) => void }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const can = app.getHostCapabilities();
  const problems = report.findings.filter(({ severity }) => severity !== "info");
  const shown = all ? report.findings : problems.slice(0, FIRST);
  const hidden = report.findings.length - shown.length;
  const [top] = problems;

  const again = () => {
    setBusy(true);
    const call = report.mode === "page" ? { name: "check_page", arguments: { url: report.requested_url } } : { name: "check_site", arguments: { url: report.requested_url, max_pages: Math.max(10, report.pages.length) } };
    app
      .callServerTool(call)
      .then(onResult, () => undefined)
      .finally(() => setBusy(false));
  };
  const askForFix = () => {
    if (!top) return;
    const text = `Help me fix ${top.id} from the Findable report on ${report.url}: ${top.title}`;
    void app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => undefined);
  };

  return (
    <section>
      <header>
        <div>
          <h1>{site(report.url)}</h1>
          <p className="soft">{report.verdict}</p>
        </div>
        <Score value={report.score} />
      </header>

      {report.score !== null && (
        <dl>
          {report.categories.map(({ id, label, score }) => (
            <div key={id}>
              <dt>{label}</dt>
              <dd>
                <span className="bar" aria-hidden="true">
                  <i className={tone(score)} style={{ width: `${score ?? 0}%` }} />
                </span>
                {score ?? "n/a"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {report.pages.length > 0 && <Pages report={report} />}

      {shown.length > 0 ? (
        <ul className="findings">
          {shown.map((finding) => (
            <Item key={finding.id} finding={finding} />
          ))}
        </ul>
      ) : (
        <p>No problems found by the checks that ran.</p>
      )}
      {hidden > 0 && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          Show {hidden} more
        </button>
      )}

      <footer>
        {top && can?.message && (
          <button type="button" className="main" onClick={askForFix}>
            Fix the top problem
          </button>
        )}
        {can?.serverTools && (
          <button type="button" disabled={busy} onClick={again}>
            {busy ? "Checking" : "Check again"}
          </button>
        )}
        <span className="soft">Findable's own score, not Google's</span>
      </footer>
    </section>
  );
}

const tone = (score: number | null) => (score === null ? "" : score >= 90 ? "good" : score >= 60 ? "fair" : "poor");

function Item({ finding }: { finding: Finding }) {
  const { severity, title, pages, evidence, why, fix } = finding;
  return (
    <li>
      <details>
        <summary>
          <span className={`tag ${severity}`}>{SEVERITY[severity]}</span>
          <span className="title">{title}</span>
          {pages.length > 1 && <span className="soft count">{pages.length} pages</span>}
        </summary>
        <div className="more">
          {evidence.slice(0, 4).map((item, index) => (
            <p key={index} className="evidence">
              <span className="soft">
                {item.label}
                {item.page && ` on ${path(item.page)}`}
              </span>
              {item.from_site ? <q>{item.value}</q> : <span>{item.value}</span>}
            </p>
          ))}
          {evidence.length > 4 && <p className="soft">and {evidence.length - 4} more in the full report</p>}
          <p>{why}</p>
          <p>
            <b>Fix:</b> {fix}
          </p>
        </div>
      </details>
    </li>
  );
}

function Comparison({ a, b }: { a: Report; b: Report }) {
  const problems = (report: Report) => report.findings.filter(({ severity }) => severity !== "info");
  const passed = (report: Report) => new Set(report.passed.map(({ check }) => check));
  const only = (mine: Report, other: Report) => {
    const ok = passed(other);
    return problems(mine).filter(({ check }, index, list) => ok.has(check) && list.findIndex((item) => item.check === check) === index);
  };
  return (
    <section>
      <div className="versus">
        {[a, b].map((report, index) => (
          <div key={index}>
            <h1>{site(report.url)}</h1>
            <Score value={report.score} size="small" />
            <p className="soft">{plural(report.pages.length, "page")} read</p>
          </div>
        ))}
      </div>
      <table>
        <tbody>
          {a.categories.map((category, index) => (
            <tr key={category.id}>
              <td>{category.score ?? "n/a"}</td>
              <th scope="row">{category.label}</th>
              <td>{b.categories[index]?.score ?? "n/a"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="versus lists">
        {[only(a, b), only(b, a)].map((findings, index) => (
          <div key={index}>
            <h2>Problems only this site has</h2>
            {findings.length === 0 ? (
              <p className="soft">None</p>
            ) : (
              <ul className="findings">
                {findings.slice(0, 5).map((finding) => (
                  <Item key={finding.id} finding={finding} />
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
      <footer>
        <span className="soft">Compares how the sites are built, not their rankings or traffic</span>
      </footer>
    </section>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Card />);
