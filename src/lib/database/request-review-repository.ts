import { isRequestQueueToolsEnabled } from "@/lib/config/request-queue-tools";
import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import type { ApprovalActor, RequestAuditEvent } from "@/lib/domain/approval";
import type {
  RequestReviewHold,
  RequestReviewInput,
} from "@/lib/domain/request-review";

type Sql = PostgresClient | PostgresTransaction;

export async function loadRequestReviewHolds(
  sql: Sql,
  requestId: string | null,
) {
  const result = new Map<string, RequestReviewHold>();
  if (!isRequestQueueToolsEnabled()) return result;
  const rows = await sql<
    Array<{ request_id: string; note: string; created_at: Date | string }>
  >`
    select hold.request_id, hold.note, hold.created_at
    from public.request_review_holds hold
    join public.leave_requests lr on lr.id = hold.request_id
      and lr.approval_cycle = hold.approval_cycle and lr.status = 'pending'
    where (${requestId}::text is null or hold.request_id = ${requestId})
  `;
  for (const row of rows)
    result.set(row.request_id, {
      note: row.note,
      since: new Date(row.created_at).toISOString(),
    });
  return result;
}

export async function loadRequestReviewAudit(
  sql: Sql,
  requestId: string,
): Promise<RequestAuditEvent[]> {
  if (!isRequestQueueToolsEnabled()) return [];
  const rows = await sql<
    Array<{
      id: string;
      approval_cycle: number;
      action: "review_later" | "restore_review";
      actor_user_id: string;
      display_name: string;
      email: string;
      note: string;
      created_at: Date | string;
    }>
  >`
    select event.*, actor.display_name, actor.email
    from public.request_review_events event
    join public.users actor on actor.id = event.actor_user_id
    where event.request_id = ${requestId}
  `;
  return rows.map((row) => ({
    id: `review:${row.id}`,
    kind: "review_queue",
    action: row.action,
    actor: {
      id: row.actor_user_id,
      displayName: row.display_name,
      email: row.email,
    },
    approvalCycle: row.approval_cycle,
    note: row.note,
    occurredAt: new Date(row.created_at).toISOString(),
  }));
}

export async function changeRequestReviewGroup(
  sql: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: RequestReviewInput,
): Promise<
  | { kind: "ok"; version: number }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | { kind: "invalid"; message: string }
> {
  if (!isRequestQueueToolsEnabled() || actor.role !== "director")
    return { kind: "forbidden" };
  return sql.begin(async (tx) => {
    // The same lock as approval prevents deferral racing with a decision.
    const [row] = await tx<
      Array<{ version: number; status: string; approval_cycle: number }>
    >`
      select version, status, approval_cycle from public.leave_requests
      where id = ${requestId} for update
    `;
    if (!row) return { kind: "not_found" } as const;
    if (row.version !== input.version) return { kind: "conflict" } as const;
    if (row.status !== "pending")
      return {
        kind: "invalid",
        message: "Only pending requests can change review groups.",
      } as const;
    const held = (await loadRequestReviewHolds(tx, requestId)).has(requestId);
    if (held === (input.action === "review_later"))
      return {
        kind: "invalid",
        message: held
          ? "This request is already in Review later."
          : "This request is already in the main queue.",
      } as const;
    if (input.action === "review_later") {
      await tx`insert into public.request_review_holds (request_id, approval_cycle, actor_user_id, note)
        values (${requestId}, ${row.approval_cycle}, ${actor.id}, ${input.note})
        on conflict (request_id) do update set approval_cycle = excluded.approval_cycle,
          actor_user_id = excluded.actor_user_id, note = excluded.note, created_at = now()`;
    } else {
      await tx`delete from public.request_review_holds where request_id = ${requestId}`;
    }
    await tx`update public.leave_requests set version = version + 1 where id = ${requestId}`;
    await tx`insert into public.request_review_events (request_id, approval_cycle, actor_user_id, action, note)
      values (${requestId}, ${row.approval_cycle}, ${actor.id}, ${input.action}, ${input.note})`;
    return { kind: "ok", version: row.version + 1 } as const;
  });
}
