import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "@/api/client";
import { anyMoving, GlobalFlowDiagram } from "./GlobalFlowDiagram";

const sink = (id: string, over: Partial<JobView["sinks"][number]> = {}): JobView["sinks"][number] => ({
  id,
  label: id,
  status: "ACTIVE",
  backlog: 0,
  attempts: 0,
  nextRetryAt: null,
  lastError: null,
  deliveredAt: null,
  delivering: false,
  loaded: true,
  ...over,
});

const job = (id: string, object: string, sinks: [JobView["config"]["sinks"][number], JobView["sinks"][number]][], over: Partial<JobView> = {}) =>
  ({
    id,
    name: id,
    status: "ACTIVE",
    version: 1,
    running: false,
    lastRun: null,
    nextRunAt: null,
    nextReconcileAt: null,
    watermarkValue: null,
    periodSeconds: 60,
    config: { source: { connection: "c1", object }, mode: "WATERMARK", sinks: sinks.map(([d]) => d) },
    sinks: sinks.map(([, v]) => v),
    createdAt: "",
    updatedAt: "",
    ...over,
  }) as unknown as JobView;

const warehouse = { type: "jdbc", connection: "c2", target: "public.orders" } as JobView["config"]["sinks"][number];
const hook = { type: "webhook", connection: "c3" } as JobView["config"]["sinks"][number];

function renderDiagram(jobs: JobView[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GlobalFlowDiagram jobs={jobs} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("GlobalFlowDiagram", () => {
  beforeEach(() => vi.stubGlobal("fetch", () => new Promise(() => {})));
  afterEach(() => vi.unstubAllGlobals());

  it("draws a shared source or sink once and links every job to it", () => {
    const jobs = [
      job("orders-a", "SALES.ORDERS", [[warehouse, sink("w1", { delivering: true, backlog: 3 })], [hook, sink("h1")]], { running: true }),
      job("orders-b", "SALES.ORDERS", [[warehouse, sink("w2", { backlog: 2 })]]),
      job("customers", "SALES.CUSTOMERS", [[hook, sink("h2", { status: "PAUSED" })]]),
    ];
    const { container } = renderDiagram(jobs);
    expect(screen.getAllByText("Source", { selector: "text" })).toHaveLength(2);
    expect(screen.getByText("Table sink · 2 jobs", { selector: "text" })).toBeInTheDocument();
    expect(screen.getByText("Webhook sink · 2 jobs", { selector: "text" })).toBeInTheDocument();
    // one edge per job into it from its source, one per sink out of it
    expect(container.querySelectorAll("path[marker-end]")).toHaveLength(3 + 4);
    // the table written by two jobs shows the most urgent state; the webhook another job paused shows Paused
    expect(screen.getByText("Delivering")).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    // the source and the job reading it
    expect(screen.getAllByText("Reading")).toHaveLength(2);
    expect(screen.getAllByRole("link")).toHaveLength(3);
    // reading orders-a and delivering to the warehouse animate
    expect(container.querySelectorAll(".flow-dots")).toHaveLength(2);
    expect(anyMoving(jobs)).toBe(true);
  });

  it("does not animate when nothing moves", () => {
    const jobs = [job("orders", "SALES.ORDERS", [[warehouse, sink("w1")]])];
    const { container } = renderDiagram(jobs);
    expect(container.querySelectorAll(".flow-dots")).toHaveLength(0);
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(anyMoving(jobs)).toBe(false);
  });
});
