import {
  SpidraAuthenticationError,
  SpidraError,
  SpidraInsufficientCreditsError,
  SpidraNotFoundError,
  SpidraPaymentRequiredError,
  SpidraRateLimitError,
  SpidraTimeoutError,
  SpidraValidationError,
} from "spidra";

/**
 * Exit codes, documented in `spidra --help` and the README. Scripts and agents branch on these, so they only ever
 * gain values; an existing one never changes meaning.
 */
export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  PAYMENT: 3,
  AUTH: 4,
  INTERRUPTED: 130,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** An error the CLI reports itself: one plain message, an optional next step, and the exit code. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode = EXIT.ERROR,
    readonly hint?: string,
    readonly code?: string
  ) {
    super(message);
    this.name = "CliError";
  }
}

export const notSignedIn = () =>
  new CliError("You're not signed in.", EXIT.AUTH, "Run `spidra login`, or set SPIDRA_API_KEY.", "not_signed_in");

/** Turns anything thrown into a CliError, mapping the SDK's errors to exit codes and a next step. */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  if (err instanceof SpidraAuthenticationError) {
    return new CliError(
      "Spidra didn't accept your API key.",
      EXIT.AUTH,
      "It may be deleted or turned off. Run `spidra login` to sign in again, or check SPIDRA_API_KEY.",
      "auth_failed"
    );
  }
  if (err instanceof SpidraInsufficientCreditsError || err instanceof SpidraPaymentRequiredError) {
    return new CliError(err.message, EXIT.PAYMENT, "Buy credits or change plan at https://app.spidra.io/dashboard/billing", err.code ?? "payment_required");
  }
  if (err instanceof SpidraValidationError) return new CliError(err.message, EXIT.USAGE, undefined, err.code ?? "invalid_request");
  if (err instanceof SpidraNotFoundError) return new CliError(err.message, EXIT.ERROR, undefined, err.code ?? "not_found");
  if (err instanceof SpidraRateLimitError) {
    const wait = err.retryAfterMs ? ` Try again in ${Math.ceil(err.retryAfterMs / 1000)} s.` : " Try again shortly.";
    return new CliError(`${err.message}${wait}`, EXIT.ERROR, undefined, "rate_limited");
  }
  if (err instanceof SpidraTimeoutError) {
    return new CliError("Stopped waiting. The job keeps running on Spidra.", EXIT.ERROR, "Check it in Logs on the dashboard.", "timeout");
  }
  if (err instanceof SpidraError) return new CliError(err.message, EXIT.ERROR, undefined, err.code);
  if (err instanceof Error && (err.name === "AbortError" || (err as any).code === "ABORT_ERR")) {
    return new CliError("Interrupted.", EXIT.INTERRUPTED, undefined, "interrupted");
  }
  if (err instanceof Error && /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(`${err.message} ${(err as any).cause?.code ?? ""}`)) {
    return new CliError("Couldn't reach Spidra. Check your internet connection.", EXIT.ERROR, undefined, "network_error");
  }
  return new CliError(err instanceof Error ? err.message : String(err), EXIT.ERROR);
}
