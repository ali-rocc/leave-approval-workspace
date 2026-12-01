import "server-only";

interface SafeServerErrorContext {
  requestId?: string | undefined;
}

interface SafeErrorFields {
  code?: string;
  constraint?: string;
  name?: string;
}

interface SafeServerErrorLog {
  error?: SafeErrorFields;
  event: string;
  requestId?: string;
}

const safeEventPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i;
const safeFieldPattern = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const requestIdPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function safeEventName(value: string): string {
  return value.length <= 96 && safeEventPattern.test(value)
    ? value
    : "server.error";
}

function safeFieldValue(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  if (typeof value !== "string" || !safeFieldPattern.test(value)) {
    return undefined;
  }
  return value;
}

function readProperty(value: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

function safeErrorFields(error: unknown): SafeErrorFields | undefined {
  if (
    (typeof error !== "object" || error === null) &&
    typeof error !== "function"
  ) {
    return undefined;
  }

  const name = safeFieldValue(readProperty(error, "name"));
  const code = safeFieldValue(readProperty(error, "code"));
  const constraint =
    safeFieldValue(readProperty(error, "constraint")) ??
    safeFieldValue(readProperty(error, "constraint_name"));
  if (!name && !code && !constraint) return undefined;

  return {
    ...(code ? { code } : {}),
    ...(constraint ? { constraint } : {}),
    ...(name ? { name } : {}),
  };
}

/**
 * Emit a deliberately narrow server error record.
 *
 * Error messages, stacks, causes, query details, parameters, and the original
 * error object are never passed to the logger.
 */
export function logServerError(
  event: string,
  error: unknown,
  context: SafeServerErrorContext = {},
): void {
  const requestId =
    typeof context.requestId === "string" &&
    requestIdPattern.test(context.requestId)
      ? context.requestId
      : undefined;
  const fields = safeErrorFields(error);
  const entry: SafeServerErrorLog = {
    event: safeEventName(event),
    ...(fields ? { error: fields } : {}),
    ...(requestId ? { requestId } : {}),
  };

  try {
    console.error(entry);
  } catch {
    // Observability must never change the application response or control flow.
  }
}
