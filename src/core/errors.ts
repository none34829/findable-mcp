/**
 * Every failure a caller can see has a stable code, a plain sentence about what
 * happened, and the next thing to try. Nothing else is allowed to leak out.
 */
export type ErrorCode =
  | "invalid_url"
  | "blocked_address"
  | "dns_failed"
  | "connection_failed"
  | "tls_failed"
  | "timeout"
  | "too_many_redirects"
  | "unreadable_response"
  | "cancelled"
  | "rate_limited"
  | "busy"
  | "report_not_found"
  | "run_lost"
  | "internal";

export class CheckError extends Error {
  readonly code: ErrorCode;
  readonly nextStep: string;

  constructor(code: ErrorCode, message: string, nextStep: string) {
    super(message);
    this.name = "CheckError";
    this.code = code;
    this.nextStep = nextStep;
  }

  toJSON() {
    return { code: this.code, message: this.message, next_step: this.nextStep };
  }
}

export function cancelled(): CheckError {
  return new CheckError("cancelled", "The check was cancelled before it finished.", "Start it again when you're ready.");
}

export function toCheckError(error: unknown): CheckError {
  if (error instanceof CheckError) return error;
  return new CheckError(
    "internal",
    "The checker hit a bug of its own. This says nothing about the site.",
    "Try once more. If it happens again, open an issue at https://github.com/none34829/findable-mcp/issues with the URL you checked.",
  );
}
