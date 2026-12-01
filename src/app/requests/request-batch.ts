import {
  apiErrorMessage,
  parseRequestListPayload,
  type RequestSummary,
  type UserRole,
} from "@/lib/domain/approval-ui";

export type BatchAction = "approve" | "review_later" | "restore_review";
export type BatchResult = {
  id: string;
  name: string;
  ok: boolean;
  message: string;
};

export function canSelectRequest(
  request: RequestSummary,
  role: UserRole,
  later: boolean,
) {
  return (
    request.status === "pending" &&
    Boolean(request.reviewLater) === later &&
    (role === "director" ||
      (!later && request.allowedActions.includes("approve")))
  );
}

export function canBatchApprove(request: RequestSummary) {
  return (
    request.status === "pending" &&
    !request.reviewLater &&
    request.allowedActions.includes("approve")
  );
}

/** Freeze the IDs and versions the user selected; never approve a fresh query. */
export async function collectMatchingRequests(
  query: string,
  role: UserRole,
  later: boolean,
  fetcher = fetch,
): Promise<RequestSummary[]> {
  const parameters = new URLSearchParams(query);
  parameters.set("limit", "250");
  const matches = new Map<string, RequestSummary>();
  for (let offset = 0; ; offset += 250) {
    parameters.set("offset", String(offset));
    const response = await fetcher(`/api/v1/requests?${parameters}`, {
      cache: "no-store",
      credentials: "same-origin",
    });
    const payload: unknown = await response.json();
    if (!response.ok)
      throw new Error(
        apiErrorMessage(payload, "Could not select matching requests."),
      );
    const page = parseRequestListPayload(payload);
    for (const request of page.items)
      if (canSelectRequest(request, role, later))
        matches.set(request.id, request);
    if (offset + page.items.length >= page.total) break;
    if (page.items.length === 0)
      throw new Error(
        "The list changed while selecting. Refresh and try again.",
      );
  }
  return [...matches.values()];
}

export async function runRequestBatch(
  requests: RequestSummary[],
  action: BatchAction,
  note: string,
  confirmations: { coverageConfirmed?: true; balanceVerified?: true },
  onProgress: (done: number) => void,
  fetcher = fetch,
): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  for (const request of requests) {
    if (action === "approve" && !canBatchApprove(request)) {
      results.push({
        id: request.id,
        name: request.employeeName,
        ok: false,
        message:
          "Restore this request and wait for your approval stage before approving.",
      });
      onProgress(results.length);
      continue;
    }
    try {
      const response = await fetcher(
        `/api/v1/requests/${encodeURIComponent(request.id)}/${action === "approve" ? "actions" : "review-group"}`,
        {
          method: action === "approve" ? "POST" : "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            version: request.version,
            note,
            ...(action === "approve" ? confirmations : {}),
          }),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      results.push({
        id: request.id,
        name: request.employeeName,
        ok: response.ok,
        message: response.ok
          ? "Saved"
          : apiErrorMessage(payload, "This request could not be updated."),
      });
      onProgress(results.length);
      if (response.status === 401 || response.status === 403) {
        for (const pending of requests.slice(results.length))
          results.push({
            id: pending.id,
            name: pending.employeeName,
            ok: false,
            message:
              "Not attempted. Sign in and check your access before retrying.",
          });
        break;
      }
    } catch {
      results.push({
        id: request.id,
        name: request.employeeName,
        ok: false,
        message:
          "Connection interrupted. Refresh this request to check whether it was saved.",
      });
      for (const pending of requests.slice(results.length))
        results.push({
          id: pending.id,
          name: pending.employeeName,
          ok: false,
          message: "Not attempted because the connection was interrupted.",
        });
      break;
    }
  }
  return results;
}
