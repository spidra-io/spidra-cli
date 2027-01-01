import { writeFile } from "node:fs/promises";
import { CliError, EXIT } from "./errors.js";

/**
 * The output rules, which scripts and agents rely on:
 *  - stdout carries only the result (Markdown, JSON, one URL per line), so it can be piped or redirected.
 *  - stderr carries everything meant for a person: progress, hints, errors.
 *  - --json makes stdout one JSON document, and errors a JSON object on stderr.
 *  - No colour when NO_COLOR is set, TERM is dumb, --no-color is passed, or stderr isn't a terminal.
 */
export interface GlobalOptions {
  json?: boolean;
  quiet?: boolean;
  color?: boolean;
}

let globals: GlobalOptions = {};

export function setGlobalOptions(opts: GlobalOptions) {
  globals = opts;
}

export const wantsJson = () => Boolean(globals.json);

function colorEnabled(stream: NodeJS.WriteStream): boolean {
  if (globals.color === false) return false;
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  if (process.env.TERM === "dumb") return false;
  return Boolean(stream.isTTY);
}

const paint =
  (code: number, stream: NodeJS.WriteStream = process.stderr) =>
  (text: string) =>
    colorEnabled(stream) ? `\x1b[${code}m${text}\x1b[0m` : text;

/** Styles for messages on stderr. */
export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const cyan = paint(36);

export interface Style {
  bold: (text: string) => string;
  dim: (text: string) => string;
}

const plain = (text: string) => text;

/** Styles for a result on stdout: none when it goes to a file (-o) or a pipe. */
export const resultStyle = (toFile: boolean): Style =>
  toFile ? { bold: plain, dim: plain } : { bold: paint(1, process.stdout), dim: paint(2, process.stdout) };

/** A line for a person, on stderr. Hidden by --quiet and --json. */
export function info(message: string) {
  if (globals.quiet || globals.json) return;
  process.stderr.write(message + "\n");
}

/** A warning the server sent back with a result. Shown unless --quiet; with --json it stays inside the JSON. */
export function warn(message: string) {
  if (globals.quiet || globals.json) return;
  process.stderr.write(`${paint(33)("warning:")} ${message}\n`);
}

export function printResult(text: string) {
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
}

export function printJson(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

/** Writes the result to a file when -o is given, else to stdout. */
export async function emit(text: string, outputFile?: string) {
  if (!outputFile) return printResult(text);
  try {
    await writeFile(outputFile, text.endsWith("\n") ? text : text + "\n");
  } catch (err: any) {
    throw new CliError(`Couldn't write ${outputFile}: ${err?.message ?? err}`, EXIT.ERROR);
  }
  info(`Saved to ${outputFile}`);
}

export function printError(err: CliError) {
  if (globals.json) {
    const body: Record<string, unknown> = { error: { message: err.message, exitCode: err.exitCode } };
    if (err.code) (body.error as any).code = err.code;
    if (err.hint) (body.error as any).hint = err.hint;
    process.stderr.write(JSON.stringify(body) + "\n");
    return;
  }
  process.stderr.write(`${red("Error:")} ${err.message}\n`);
  if (err.hint) process.stderr.write(`${err.hint}\n`);
}

/** Shows what a run used. On stderr, so it never mixes with the result. */
export function reportCredits(credits: number | null | undefined) {
  if (typeof credits === "number") info(dim(`${credits} credit${credits === 1 ? "" : "s"} used`));
}

/** A spinner-free progress line: only on a terminal, rewritten in place, cleared when done. */
export function progress() {
  const live = Boolean(process.stderr.isTTY) && !globals.quiet && !globals.json;
  let shown = false;
  return {
    update(message: string) {
      if (!live) return;
      process.stderr.write(`\r\x1b[2K${dim(message)}`);
      shown = true;
    },
    done() {
      if (live && shown) process.stderr.write("\r\x1b[2K");
      shown = false;
    },
  };
}
