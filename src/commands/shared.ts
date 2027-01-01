import { readFile } from "node:fs/promises";
import { InvalidArgumentError } from "commander";
import type { PollOptions } from "spidra";
import { CliError, EXIT } from "../errors.js";
import { readStdin } from "../prompt.js";

/** commander argParser for whole numbers in a range. */
export const intOption =
  (min: number, max = Number.MAX_SAFE_INTEGER) =>
  (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new InvalidArgumentError(max === Number.MAX_SAFE_INTEGER ? `Use a whole number of ${min} or more.` : `Use a whole number from ${min} to ${max}.`);
    }
    return n;
  };

/** commander argParser for comma-separated lists, repeatable: `--include /blog --include /docs,/guides`. */
export const listOption = (value: string, previous: string[] = []): string[] => [
  ...previous,
  ...value
    .split(",")
    .map(v => v.trim())
    .filter(Boolean),
];

/** Accepts `https://x.com/page`, or a bare `x.com/page`, which gets https://. Anything else is a usage error. */
export function normalizeUrl(input: string): string {
  const raw = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new CliError(`"${input}" isn't a valid URL.`, EXIT.USAGE, undefined, "invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new CliError(`"${input}" isn't a web address (only http and https work).`, EXIT.USAGE, undefined, "invalid_url");
  }
  if (!url.hostname.includes(".") && url.hostname !== "localhost") {
    throw new CliError(`"${input}" isn't a valid URL.`, EXIT.USAGE, undefined, "invalid_url");
  }
  return url.toString();
}

/**
 * JSON given inline (`'{"type":"object",...}'`) or as a file (`schema.json` or `@schema.json`). Used for --schema,
 * --actions and --inputs.
 */
export async function readJsonOption(value: string, flag: string): Promise<unknown> {
  const text = value.trim();
  let source = text;
  if (!text.startsWith("{") && !text.startsWith("[")) {
    const file = text.startsWith("@") ? text.slice(1) : text;
    try {
      source = await readFile(file, "utf8");
    } catch {
      throw new CliError(`${flag}: "${value}" isn't JSON and isn't a file I can read.`, EXIT.USAGE, undefined, "invalid_json");
    }
  }
  try {
    return JSON.parse(source);
  } catch (err: any) {
    throw new CliError(`${flag} isn't valid JSON: ${err?.message ?? err}`, EXIT.USAGE, undefined, "invalid_json");
  }
}

/** URLs from the arguments, plus one per line from --file (`-` for stdin). Blank lines and # comments are skipped. */
export async function collectUrls(args: string[], file?: string): Promise<string[]> {
  const lines: string[] = [...args];
  if (file) {
    let text: string;
    try {
      text = file === "-" ? await readStdin() : await readFile(file, "utf8");
    } catch {
      throw new CliError(`Couldn't read ${file}.`, EXIT.USAGE);
    }
    lines.push(...text.split(/\r?\n/));
  }
  return lines.map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(normalizeUrl);
}

/** Waiting rules for every job: until it finishes, or until --timeout. */
export const pollOptions = (timeoutSeconds?: number): PollOptions => ({
  timeout: timeoutSeconds ? timeoutSeconds * 1000 : null,
});

/**
 * Proxy flags shared by scrape, batch and crawl. `--proxy` turns on Stealth Mode; `--proxy us` also picks the
 * country. Without it, no proxy is used.
 */
export function proxyParams(proxy: string | boolean | undefined): { useProxy: boolean; proxyCountry?: string } {
  if (!proxy) return { useProxy: false };
  if (proxy === true) return { useProxy: true };
  const country = proxy.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country) && country !== "global" && country !== "eu") {
    throw new CliError(`--proxy takes a two-letter country code such as us or gb (got "${proxy}").`, EXIT.USAGE);
  }
  return { useProxy: true, proxyCountry: country };
}

/** Text for stdout: strings as they are, anything else as pretty JSON. */
export const asText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
