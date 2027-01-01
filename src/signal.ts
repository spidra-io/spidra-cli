import { EXIT } from "./errors.js";

/**
 * Ctrl-C stops the CLI at once with exit code 130. It only stops the waiting: a job already sent to Spidra keeps
 * running there, and `onInterrupt` says so. Files are never left half-written, because every write is an atomic
 * rename.
 */
export function handleSigint(onInterrupt: () => void) {
  process.once("SIGINT", () => {
    if (process.stderr.isTTY) process.stderr.write("\r\x1b[2K");
    onInterrupt();
    process.exit(EXIT.INTERRUPTED);
  });
}
