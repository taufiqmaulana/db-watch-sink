import { AlertTriangle, CheckCircle2, CircleDashed, Database, Loader2, PauseCircle, Workflow, Webhook, XCircle } from "lucide-react";
import { useId } from "react";
import { useNavigate } from "react-router-dom";
import type { JobView } from "@/api/client";
import { Card, CardHeader } from "@/components/ui/layout";
import { formatNumber, formatRelative } from "@/lib/format";
import { useConnectionNames } from "./jobs/actions";
import { Edge, FlowMarkers, Legend, Node, sinkFlow, type Flow, type Status } from "./jobs/flow";
import { sinkTarget } from "./jobs/jobForm";
import { sinkState, type SinkView } from "./jobs/SinksPanel";

// Layout in viewBox units; the SVG scales to the card width (with a minimum so text stays legible).
const NODE_H = 84;
const ROW = 100;
const W = { source: 220, job: 220, sink: 230 };
const GAP = 150;
const COL = { source: 0, job: W.source + GAP, sink: W.source + GAP + W.job + GAP };
const WIDTH = COL.sink + W.sink;

/** True while any job reads or any sink has data to move, so the dashboard can refresh faster. */
export function anyMoving(jobs: JobView[]) {
  return jobs.some((j) => j.running || j.sinks.some((s) => s.delivering || (s.backlog > 0 && s.status === "ACTIVE")));
}

interface SourceNode {
  key: string;
  connection: string;
  object: string;
  jobs: JobView[];
}
interface SinkNode {
  key: string;
  connection: string;
  target: string;
  webhook: boolean;
  feeds: { job: JobView; view: SinkView }[];
}
interface Link {
  from: string;
  to: string;
  flow: Flow;
  title: string;
}

/**
 * Every job as source → job → sink (design 6). A source table read by several jobs, or a sink target written by several,
 * is drawn once, so shared endpoints show up. Edges animate where data is moving; nodes show their status as an icon and a label.
 */
export function GlobalFlowDiagram({ jobs }: { jobs: JobView[] }) {
  const connectionName = useConnectionNames();
  const navigate = useNavigate();
  const markerId = useId().replace(/:/g, "");

  const sources = new Map<string, SourceNode>();
  const sinks = new Map<string, SinkNode>();
  const links: Link[] = [];
  for (const job of jobs) {
    const src = job.config.source;
    const sKey = `${src.connection}\u0000${src.object}`;
    if (!sources.has(sKey)) sources.set(sKey, { key: sKey, connection: src.connection, object: src.object, jobs: [] });
    sources.get(sKey)!.jobs.push(job);
    links.push({ from: `s:${sKey}`, to: `j:${job.id}`, flow: readFlow(job), title: `${src.object} → ${job.name}: ${jobStatus(job).label}` });

    job.sinks.forEach((view, i) => {
      const def = job.config.sinks[i];
      const target = def ? sinkTarget(def) : view.label;
      const kKey = def ? `${def.type}\u0000${def.connection}\u0000${target}` : `${job.id}\u0000${view.id}`;
      if (!sinks.has(kKey))
        sinks.set(kKey, { key: kKey, connection: def ? String(def.connection) : "", target, webhook: def?.type === "webhook", feeds: [] });
      sinks.get(kKey)!.feeds.push({ job, view });
      const state = sinkState(view);
      links.push({
        from: `j:${job.id}`,
        to: `k:${kKey}`,
        flow: sinkFlow(view),
        title: `${job.name} → ${view.label}: ${state.label}${view.backlog ? `, ${formatNumber(view.backlog)} waiting` : ""}`,
      });
    });
  }

  // Jobs keep the list's order; sources and sinks sit near the jobs they connect to (mean position), which keeps crossings down.
  const jobIndex = new Map(jobs.map((j, i) => [j.id, i]));
  const mean = (ids: string[]) => ids.reduce((n, id) => n + jobIndex.get(id)!, 0) / ids.length;
  const sourceList = [...sources.values()].sort((a, b) => mean(a.jobs.map((j) => j.id)) - mean(b.jobs.map((j) => j.id)));
  const sinkList = [...sinks.values()].sort((a, b) => mean(a.feeds.map((f) => f.job.id)) - mean(b.feeds.map((f) => f.job.id)));

  const rows = Math.max(sourceList.length, jobs.length, sinkList.length, 1);
  const height = rows * ROW - (ROW - NODE_H);
  const columnTop = (n: number) => (height - (n * ROW - (ROW - NODE_H))) / 2;
  const pos = new Map<string, { x: number; y: number; w: number }>();
  sourceList.forEach((s, i) => pos.set(`s:${s.key}`, { x: COL.source, y: columnTop(sourceList.length) + i * ROW, w: W.source }));
  jobs.forEach((j, i) => pos.set(`j:${j.id}`, { x: COL.job, y: columnTop(jobs.length) + i * ROW, w: W.job }));
  sinkList.forEach((k, i) => pos.set(`k:${k.key}`, { x: COL.sink, y: columnTop(sinkList.length) + i * ROW, w: W.sink }));

  // Spread the edges that meet a node along its side, ordered by where their other end is, so they do not all meet at one point.
  const ports = new Map<Link, { out: number; in: number }>();
  const spread = (side: "out" | "in", node: string, edges: Link[]) => {
    const other = (l: Link) => pos.get(side === "out" ? l.to : l.from)!.y;
    const sorted = [...edges].sort((a, b) => other(a) - other(b));
    const p = pos.get(node)!;
    const span = NODE_H * 0.5;
    sorted.forEach((l, i) => {
      const y = p.y + NODE_H / 2 + (sorted.length === 1 ? 0 : -span / 2 + (span * i) / (sorted.length - 1));
      ports.set(l, { ...(ports.get(l) ?? { out: 0, in: 0 }), [side]: y });
    });
  };
  for (const id of pos.keys()) {
    spread("out", id, links.filter((l) => l.from === id));
    spread("in", id, links.filter((l) => l.to === id));
  }

  const summary = [
    `${sourceList.length} source${sourceList.length === 1 ? "" : "s"}, ${jobs.length} job${jobs.length === 1 ? "" : "s"}, ${sinkList.length} sink${sinkList.length === 1 ? "" : "s"}`,
    ...jobs.map(
      (j) =>
        `${j.name} reads ${connectionName(j.config.source.connection)} ${j.config.source.object} (${jobStatus(j).label})` +
        (j.sinks.length ? ` and writes to ${j.sinks.map((s) => `${s.label} (${sinkState(s).label})`).join(", ")}` : ""),
    ),
  ].join(". ");

  const open = (job: JobView) => navigate(`/jobs/${job.id}?tab=flow`);

  return (
    <Card className="mb-6">
      <CardHeader title="Data flow" description="Every source, the jobs that read it and the sinks they write to. Select a job to open it." />
      <div className="max-h-[640px] overflow-auto p-5">
        <svg viewBox={`-2 -2 ${WIDTH + 4} ${height + 4}`} className="h-auto w-full min-w-[720px]" role="img" aria-label={summary}>
          <FlowMarkers id={markerId} />

          {links.map((l, i) => {
            const a = pos.get(l.from)!;
            const b = pos.get(l.to)!;
            const p = ports.get(l)!;
            return <Edge key={i} from={[a.x + a.w, p.out]} to={[b.x, p.in]} flow={l.flow} marker={markerId} title={l.title} />;
          })}

          {sourceList.map((s) => {
            const p = pos.get(`s:${s.key}`)!;
            const reading = s.jobs.filter((j) => j.running).length;
            const status: Status = reading
              ? { icon: Loader2, label: "Reading", tone: "info", spin: true }
              : { icon: CircleDashed, label: `Read by ${s.jobs.length} job${s.jobs.length === 1 ? "" : "s"}`, tone: "neutral" };
            return (
              <Node key={s.key} {...p} h={NODE_H} icon={Database} kicker="Source" title={connectionName(s.connection)} detail={s.object} status={status} />
            );
          })}

          {jobs.map((j) => (
            <Node
              key={j.id}
              {...pos.get(`j:${j.id}`)!}
              h={NODE_H}
              icon={Workflow}
              kicker={`Job · ${j.config.mode === "SNAPSHOT_DIFF" ? "Snapshot diff" : j.config.mode === "HYBRID" ? "Hybrid" : "Watermark"}`}
              title={j.name}
              detail={j.nextRunAt ? `next run ${formatRelative(j.nextRunAt)}` : undefined}
              status={jobStatus(j)}
              note={j.lastRun?.error ?? undefined}
              role="link"
              tabIndex={0}
              aria-label={`Open job ${j.name}`}
              className="cursor-pointer focus:outline-none [&>rect:first-of-type]:hover:stroke-primary [&>rect:first-of-type]:focus-visible:stroke-primary [&>rect:first-of-type]:focus-visible:stroke-2"
              onClick={() => open(j)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  open(j);
                }
              }}
            />
          ))}

          {sinkList.map((k) => {
            const p = pos.get(`k:${k.key}`)!;
            const backlog = k.feeds.reduce((n, f) => n + f.view.backlog, 0);
            const worst = sinkNodeStatus(k.feeds.map((f) => f.view));
            const label = worst.label === "Up to date" || worst.label === "Waiting" ? (backlog ? `${formatNumber(backlog)} waiting` : "Up to date") : worst.label;
            const fed = k.feeds.length > 1 ? ` · ${k.feeds.length} jobs` : "";
            return (
              <Node
                key={k.key}
                {...p}
                h={NODE_H}
                icon={k.webhook ? Webhook : Database}
                kicker={(k.webhook ? "Webhook sink" : "Table sink") + fed}
                title={k.connection ? connectionName(k.connection) : k.target}
                detail={k.webhook ? undefined : k.target}
                status={{ ...worst, label }}
                note={k.feeds.map((f) => f.view.lastError).find(Boolean) ?? undefined}
              />
            );
          })}
        </svg>
      </div>
      <Legend />
    </Card>
  );
}

function readFlow(job: JobView): Flow {
  if (job.running) return "flowing";
  if (job.status === "NEEDS_REVIEW") return "held";
  return "idle";
}

function jobStatus(job: JobView): Status {
  const last = job.lastRun;
  if (job.running) return { icon: Loader2, label: last?.kind === "RECONCILE" ? "Reconciling" : "Reading", tone: "info", spin: true };
  if (job.status === "PAUSED") return { icon: PauseCircle, label: "Paused", tone: "neutral" };
  if (job.status === "NEEDS_REVIEW") return { icon: AlertTriangle, label: "Deletes held", tone: "warning" };
  if (last?.state === "FAILED") return { icon: XCircle, label: "Last run failed", tone: "critical" };
  if (!last) return { icon: CircleDashed, label: "Never run", tone: "neutral" };
  return { icon: CheckCircle2, label: `Ran ${formatRelative(last.startedAt)}`, tone: "good" };
}

/** A sink written by several jobs shows the most urgent of their states. */
function sinkNodeStatus(views: SinkView[]): Status {
  const rank = ["Needs resnapshot", "Paused", "Retrying", "Delivering", "Waiting", "Up to date"];
  const states = views.map(sinkState).sort((a, b) => rank.indexOf(a.label) - rank.indexOf(b.label));
  return states[0] ?? { icon: CircleDashed, label: "Up to date", tone: "good" };
}
