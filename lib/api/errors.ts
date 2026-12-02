// Clean-room repair written by Kai for the data-room fork (2026-12-02).
// The published Papermark repo imports this module from core code
// (lib/api/documents/validate-external-url.ts, lib/api/usage.ts) but does
// not ship it, so every route that loads those modules fails at import
// time. Implemented from the observable call-site contract:
//   new PapermarkApiError(code, message)  — thrown with positional args,
//     e.g. new PapermarkApiError("unprocessable_entity", "Invalid URL …")
//   ErrorCode                             — type-only, the error-code
//     label recorded on API usage-log events (null on success).

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "conflict"
  | "unprocessable_entity"
  | "too_many_requests"
  | "internal_server_error"
  | (string & {});

const STATUS_BY_CODE: Record<string, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  unprocessable_entity: 422,
  too_many_requests: 429,
  internal_server_error: 500,
};

export class PapermarkApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "PapermarkApiError";
    this.code = code;
    this.status = STATUS_BY_CODE[code] ?? 500;
    Object.setPrototypeOf(this, PapermarkApiError.prototype);
  }
}
