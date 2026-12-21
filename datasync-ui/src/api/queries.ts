import { useQuery } from "@tanstack/react-query";
import { api, ApiError, call, type JobView, type Me } from "./client";

export const keys = {
  me: ["me"] as const,
  overview: ["overview"] as const,
  jobs: ["jobs"] as const,
  job: (id: string) => ["jobs", id] as const,
  runs: (id: string) => ["jobs", id, "runs"] as const,
  connections: ["connections"] as const,
  objects: (id: string, schema: string) => ["connections", id, "objects", schema] as const,
  objectSchema: (id: string, name: string) => ["connections", id, "schema", name] as const,
  users: ["users"] as const,
  settings: ["settings"] as const,
  audit: (entity?: string) => ["audit", entity ?? "all"] as const,
  deadLetters: (jobId: string, status: string) => ["dead-letters", jobId, status] as const,
  deadLetter: (id: string) => ["dead-letters", "one", id] as const,
};

/** The signed-in user, or null when signed out. */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async (): Promise<Me | null> => {
      try {
        return await call(api.GET("/api/v1/auth/me"));
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: Infinity,
  });
}

/** What the signed-in user may do. */
export function useAccess() {
  const role = useMe().data?.role;
  return { canOperate: role === "OPERATOR" || role === "ADMIN", canAdmin: role === "ADMIN" };
}

export const useOverview = () => useQuery({ queryKey: keys.overview, queryFn: () => call(api.GET("/api/v1/overview")) });

/**
 * Refreshed every 30 s as well as on live updates, so next-run times stay current. A view that animates live state can
 * pass `fastWhile` to refresh every 2 s while it holds for the latest list.
 */
export const useJobs = (fastWhile?: (jobs: JobView[]) => boolean) =>
  useQuery({
    queryKey: keys.jobs,
    queryFn: () => call(api.GET("/api/v1/jobs")),
    refetchInterval: (query) => (fastWhile && query.state.data && fastWhile(query.state.data) ? 2_000 : 30_000),
  });

/** Refreshed every 30 s by default; a view that animates live state can ask for a shorter interval while it is mounted. */
export const useJob = (id: string | undefined, refetchInterval = 30_000) =>
  useQuery({
    queryKey: keys.job(id ?? ""),
    queryFn: () => call(api.GET("/api/v1/jobs/{id}", { params: { path: { id: id! } } })),
    enabled: Boolean(id),
    refetchInterval,
  });

export const useRuns = (id: string) =>
  useQuery({
    queryKey: keys.runs(id),
    queryFn: () => call(api.GET("/api/v1/jobs/{id}/runs", { params: { path: { id }, query: { limit: 100 } } })),
  });

export const useConnections = () =>
  useQuery({ queryKey: keys.connections, queryFn: () => call(api.GET("/api/v1/connections")) });

export const useUsers = (enabled = true) =>
  useQuery({ queryKey: keys.users, queryFn: () => call(api.GET("/api/v1/users")), enabled });

export const useAudit = (entity?: string) =>
  useQuery({
    queryKey: keys.audit(entity),
    queryFn: () => call(api.GET("/api/v1/audit", { params: { query: { entity, limit: 200 } } })),
  });

export const useDeadLetters = (jobId: string, status: "OPEN" | "RESOLVED" | "ALL") =>
  useQuery({
    queryKey: keys.deadLetters(jobId, status),
    queryFn: () => call(api.GET("/api/v1/dead-letters", { params: { query: { jobId: jobId || undefined, status, limit: 500 } } })),
  });

export const useObjects = (connectionId: string, schema: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.objects(connectionId, schema),
    queryFn: () => call(api.GET("/api/v1/connections/{id}/objects", { params: { path: { id: connectionId }, query: { schema } } })),
    enabled,
    staleTime: 60_000,
  });

export const useObjectSchema = (connectionId: string, name: string) =>
  useQuery({
    queryKey: keys.objectSchema(connectionId, name),
    queryFn: () =>
      call(api.GET("/api/v1/connections/{id}/objects/{name}/schema", { params: { path: { id: connectionId, name } } })),
    enabled: Boolean(connectionId && name),
    staleTime: 60_000,
    retry: false,
  });
