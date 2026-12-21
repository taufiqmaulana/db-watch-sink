import { AlertTriangle, CheckCircle2, CircleDashed, Database, Inbox, Loader2, PauseCircle, Search, Webhook, XCircle } from "lucide-react";
import { useId } from "react";
import type { JobView } from "@/api/client";
import { useJob } from "@/api/queries";
import { Card, CardHeader } from "@/components/ui/layout";
import { formatNumber, formatRelative } from "@/lib/format";
import { useConnectionNames } from "./actions";
import { Edge, FlowMarkers, Legend, Node, sinkFlow, type Flow, type Status } from "./flow";
import { sinkTarget } from "./jobForm";
import { sinkState } from "./SinksPanel";

// Layout in viewBox units; the SVG scales to the card width (with a minimum so text stays legible).
const NODE_H = 104;
const ROW = 124;
const COL = { source: 0, detect: 240, outbox: 480, sink: 790 };
const W = { source: 200, detect: 200, outbox: 180, sink: 210 };
const WIDTH = COL.sink + W.sink;

/** While data is moving, refresh the job every 2 s so the diagram follows it; otherwise the usual 30 s. */
function useLiveJob(job: JobView) {
  const moving = job.running || job.sinks.some((s) => s.delivering || (s.backlog > 0 && s.status === "ACTIVE"));
  return useJob(job.id, moving ? 2_000 : 30_000).data ?? job;
}

/**
 * The job's pipeline as a diagram (design 6): one reader detects changes and writes them to the outbox, and each sink
 * drains the outbox on its own. Edges animate where data is moving, and every node shows its status as an icon and a label.
 */
export function JobFlowDiagram({ job: initial }: { job: JobView }) {
  const job = useLiveJob(initial);
  const connectionName = useConnectionNames();
  const markerId = useId().replace(/:/g, "");
  const c = job.config;
  const last = job.lastRun;
  const sinks = job.sinks.map((view, i) => ({ view, def: c.sinks[i] }));
  const height = Math.max(sinks.length, 1) * ROW - (ROW - NODE_H);
  const upstreamY = (height - NODE_H) / 2;
  const mid = upstreamY + NODE_H / 2;
  const totalBacklog = job.sinks.reduce((n, s) => n + s.backlog, 0);
  const reading: Flow = job.running ? "flowing" : "idle";
  const writing: Flow = job.running ? "flowing" : job.status === "NEEDS_REVIEW" ? "held" : "idle";

  const sourceStatus: Status = job.running
    ? { icon: Loader2, label: "Reading", tone: "info", spin: true }
    : job.status === "PAUSED"
      ? { icon: PauseCircle, label: "Job paused", tone: "neutral" }
      : { icon: CircleDashed, label: job.nextRunAt ? `Next read ${formatRelative(job.nextRunAt)}` : "Idle", tone: "neutral" };
  const detectStatus: Status = job.running
    ? { icon: Loader2, label: last?.kind === "RECONCILE" ? "Reconciling" : "Comparing", tone: "info", spin: true }
    : job.status === "NEEDS_REVIEW"
      ? { icon: AlertTriangle, label: "Deletes held", tone: "warning" }
      : last?.state === "FAILED"
        ? { icon: XCircle, label: "Last run failed", tone: "critical" }
        : last
          ? { icon: CheckCircle2, label: `${formatNumber(last.upserts)} upserts, ${formatNumber(last.deletes)} deletes`, tone: "good" }
          : { icon: CircleDashed, label: "Never run", tone: "neutral" };
  const outboxStatus: Status =
    totalBacklog > 0
      ? { icon: Inbox, label: `${formatNumber(totalBacklog)} batch${totalBacklog === 1 ? "" : "es"} queued`, tone: "info" }
      : { icon: CheckCircle2, label: "Empty", tone: "good" };

  const summary = [
    `${connectionName(c.source.connection)} ${c.source.object}: ${sourceStatus.label}`,
    `Change detection: ${detectStatus.label}`,
    `Outbox: ${outboxStatus.label}`,
    ...sinks.map(({ view }) => `${view.label}: ${sinkState(view).label}, ${view.backlog} waiting`),
  ].join(". ");

  return (
    <Card>
      <CardHeader
        title="Data flow"
        description="One reader detects changes and queues them in the outbox; each sink takes them from the queue on its own."
      />
      <div className="overflow-x-auto p-5">
        <svg
          viewBox={`-2 -2 ${WIDTH + 4} ${height + 4}`}
          className="h-auto w-full min-w-[680px]"
          role="img"
          aria-label={summary}
        >
          <FlowMarkers id={markerId} />

          <Edge from={[COL.source + W.source, mid]} to={[COL.detect, mid]} flow={reading} marker={markerId} />
          <Edge from={[COL.detect + W.detect, mid]} to={[COL.outbox, mid]} flow={writing} marker={markerId} />
          {sinks.map(({ view }, i) => {
            const flow = sinkFlow(view);
            const y = i * ROW + NODE_H / 2;
            return (
              <g key={view.id}>
                <Edge from={[COL.outbox + W.outbox, mid]} to={[COL.sink, y]} flow={flow} marker={markerId} />
                {view.backlog > 0 && (
                  <text x={COL.sink - 10} y={y - 8} textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
                    {formatNumber(view.backlog)} waiting
                  </text>
                )}
              </g>
            );
          })}

          <Node
            h={NODE_H}
            x={COL.source}
            y={upstreamY}
            w={W.source}
            icon={Database}
            kicker="Source"
            title={connectionName(c.source.connection)}
            detail={c.source.object}
            status={sourceStatus}
          />
          <Node
            h={NODE_H}
            x={COL.detect}
            y={upstreamY}
            w={W.detect}
            icon={Search}
            kicker="Change detection"
            title={c.mode === "SNAPSHOT_DIFF" ? "Snapshot diff" : c.mode === "HYBRID" ? "Hybrid" : "Watermark"}
            detail={c.mode === "SNAPSHOT_DIFF" ? "hash index" : job.watermarkValue ? `at ${job.watermarkValue}` : "no watermark yet"}
            status={detectStatus}
          />
          <Node h={NODE_H} x={COL.outbox} y={upstreamY} w={W.outbox} icon={Inbox} kicker="Outbox" title="Change queue" detail={`${sinks.length} recipient${sinks.length === 1 ? "" : "s"}`} status={outboxStatus} />
          {sinks.map(({ view, def }, i) => {
            const s = sinkState(view);
            const webhook = def?.type === "webhook";
            return (
              <Node
                h={NODE_H}
                key={view.id}
                x={COL.sink}
                y={i * ROW}
                w={W.sink}
                icon={webhook ? Webhook : Database}
                kicker={webhook ? "Webhook sink" : "Table sink"}
                title={view.label}
                detail={def ? `${connectionName(def.connection)} · ${sinkTarget(def)}` : undefined}
                status={{ ...s, label: view.attempts > 0 && view.nextRetryAt && s.label === "Retrying" ? `Retrying ${formatRelative(view.nextRetryAt)}` : s.label }}
                note={view.lastError ?? undefined}
              />
            );
          })}
        </svg>
      </div>
      <Legend />
    </Card>
  );
}
