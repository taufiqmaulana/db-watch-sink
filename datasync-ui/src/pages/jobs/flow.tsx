import type { LucideIcon } from "lucide-react";
import type { SVGProps } from "react";
import { cn } from "@/lib/format";
import type { SinkView } from "./SinksPanel";

/** Shared pieces of the flow diagrams: the job's own pipeline and the dashboard's view of every job. */

export type Tone = "good" | "warning" | "critical" | "info" | "neutral";
/** How data moves along an edge: animated while it moves, dashed where it is held back. */
export type Flow = "flowing" | "retrying" | "waiting" | "held" | "broken" | "idle";

export interface Status {
  icon: LucideIcon;
  label: string;
  tone: Tone;
  spin?: boolean;
}

export const toneFill: Record<Tone, string> = {
  good: "fill-good",
  warning: "fill-warning",
  critical: "fill-critical",
  info: "fill-primary",
  neutral: "fill-border",
};
export const toneText: Record<Tone, string> = {
  good: "fill-good-text",
  warning: "fill-warning-text",
  critical: "fill-critical-text",
  info: "fill-primary",
  neutral: "fill-muted-foreground",
};
export const flowStroke: Record<Flow, string> = {
  flowing: "stroke-primary",
  retrying: "stroke-warning",
  waiting: "stroke-primary",
  held: "stroke-warning",
  broken: "stroke-critical",
  idle: "stroke-border",
};

export function sinkFlow(sink: SinkView): Flow {
  if (sink.status === "RESNAPSHOT_REQUIRED") return "broken";
  if (sink.status === "PAUSED") return "held";
  if (sink.delivering) return "flowing";
  if (sink.attempts > 0) return "retrying";
  return sink.backlog > 0 ? "waiting" : "idle";
}

/** One arrowhead per flow, referenced by Edge as `${id}-${flow}`. */
export function FlowMarkers({ id }: { id: string }) {
  return (
    <defs>
      {(Object.keys(flowStroke) as Flow[]).map((f) => (
        <marker key={f} id={`${id}-${f}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 1 L9 5 L0 9 z" className={flowStroke[f].replace("stroke-", "fill-")} />
        </marker>
      ))}
    </defs>
  );
}

export function Edge({
  from: [x1, y1],
  to: [x2, y2],
  flow,
  marker,
  title,
}: {
  from: [number, number];
  to: [number, number];
  flow: Flow;
  marker: string;
  title?: string;
}) {
  const mx = (x1 + x2) / 2;
  const d = `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2 - 2} ${y2}`;
  const moving = flow === "flowing" || flow === "retrying";
  return (
    <g>
      {title && <title>{title}</title>}
      <path
        d={d}
        fill="none"
        strokeWidth={2}
        className={cn(flowStroke[flow], moving && "opacity-40")}
        strokeDasharray={dashed(flow) ? "5 5" : undefined}
        markerEnd={`url(#${marker}-${flow})`}
      />
      {moving && (
        <path d={d} fill="none" strokeWidth={6} strokeLinecap="round" className={cn("flow-dots", flow === "retrying" && "flow-dots-slow", flowStroke[flow])} />
      )}
    </g>
  );
}

/** A stage as a card: kicker, title, optional detail, and its status as an icon plus a label. Heights under 100 use a compact layout. */
export function Node({
  x,
  y,
  w,
  h,
  icon: Icon,
  kicker,
  title,
  detail,
  status,
  note,
  ...rest
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  icon: LucideIcon;
  kicker: string;
  title: string;
  detail?: string;
  status: Status;
  note?: string;
} & Omit<SVGProps<SVGGElement>, "x" | "y">) {
  const StatusIcon = status.icon;
  const chars = Math.floor((w - 28) / 7.2);
  const at = h < 100 ? { kicker: 19, title: 38, detail: 54, status: h - 24 } : { kicker: 22, title: 45, detail: 63, status: h - 26 };
  return (
    <g transform={`translate(${x} ${y})`} {...rest}>
      <title>{[kicker, title, detail, status.label, note].filter(Boolean).join("\n")}</title>
      <rect width={w} height={h} rx={8} strokeWidth={1} className="fill-surface stroke-border" />
      <rect x={0} y={10} width={4} height={h - 20} rx={2} className={toneFill[status.tone]} />
      <Icon x={14} y={at.kicker - 11} width={13} height={13} className="text-subtle-foreground" aria-hidden />
      <text x={32} y={at.kicker} className="fill-subtle-foreground text-[11px] font-medium tracking-wide uppercase">
        {truncate(kicker, chars - 2)}
      </text>
      <text x={14} y={at.title} className="fill-foreground text-[14px] font-medium">
        {truncate(title, chars - 2)}
      </text>
      {detail && (
        <text x={14} y={at.detail} className="fill-muted-foreground font-mono text-[11px]">
          {truncate(detail, chars)}
        </text>
      )}
      <g transform={`translate(14 ${at.status})`}>
        {/* a <g> spins about its own box; nested <svg> elements do not take CSS transforms reliably */}
        <g className={cn(status.spin && "animate-spin [transform-box:fill-box] origin-center")}>
          <StatusIcon width={14} height={14} className={toneText[status.tone].replace("fill-", "text-")} aria-hidden />
        </g>
        <text x={20} y={11} className={cn("text-[12px] font-medium", toneText[status.tone])}>
          {truncate(status.label, chars - 3)}
        </text>
      </g>
    </g>
  );
}

export function Legend() {
  const items: [Flow, string][] = [
    ["flowing", "Data moving"],
    ["retrying", "Retrying after a failure"],
    ["waiting", "Changes waiting"],
    ["held", "Held: paused or awaiting review"],
    ["broken", "Needs resnapshot"],
    ["idle", "Idle"],
  ];
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 border-t px-5 py-3 text-xs text-muted-foreground">
      {items.map(([flow, label]) => (
        <li key={flow} className="flex items-center gap-2">
          <svg width="28" height="8" aria-hidden>
            <line
              x1="1"
              y1="4"
              x2="27"
              y2="4"
              strokeWidth={flow === "flowing" || flow === "retrying" ? 4 : 2}
              strokeLinecap="round"
              strokeDasharray={dashed(flow) ? "4 4" : flow === "idle" ? undefined : "0.1 8"}
              className={flowStroke[flow]}
            />
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}

function dashed(flow: Flow) {
  return flow === "waiting" || flow === "held" || flow === "broken";
}

export function truncate(text: string, max: number) {
  return text.length > max ? `${text.slice(0, Math.max(max - 1, 1))}…` : text;
}
