export type RequestLinkIntent = "approve" | "reject";

interface RequestSearchParams {
  id?: string | string[];
  intent?: string | string[];
}

export interface ParsedRequestLink {
  id: string | null;
  intent: RequestLinkIntent | null;
  returnPath: string;
}

export function parseRequestLink(
  searchParams: RequestSearchParams,
): ParsedRequestLink {
  const id =
    typeof searchParams.id === "string" &&
    searchParams.id.trim().length > 0 &&
    searchParams.id.length <= 200
      ? searchParams.id
      : null;
  const intent =
    searchParams.intent === "approve" || searchParams.intent === "reject"
      ? searchParams.intent
      : null;
  const query = new URLSearchParams();
  if (id) query.set("id", id);
  if (id && intent) query.set("intent", intent);
  const serialized = query.toString();
  return {
    id,
    intent: id ? intent : null,
    returnPath: serialized ? `/requests?${serialized}` : "/requests",
  };
}
