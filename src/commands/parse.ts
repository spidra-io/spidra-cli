import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { Command, Option } from "commander";
import type { ParseInput, ParseOptions } from "spidra";
import { requireClient } from "../client.js";
import { CliError, EXIT } from "../errors.js";
import { emit, printJson, progress, reportCredits, warn, wantsJson } from "../output.js";
import { asText, intOption, normalizeUrl, pollOptions, readJsonOption } from "./shared.js";

interface ParseCliOptions {
  mode?: ParseOptions["mode"];
  pages?: string;
  maxPages?: number;
  prompt?: string;
  schema?: string;
  pageMarkers?: boolean;
  output?: string;
  timeout?: number;
}

const isUrl = (value: string) => /^https?:\/\//i.test(value);

async function inputFor(source: string): Promise<ParseInput> {
  if (isUrl(source)) return { url: normalizeUrl(source) };
  try {
    return { file: await readFile(source), fileName: basename(source) };
  } catch (err: any) {
    if (err?.code === "ENOENT") throw new CliError(`No such file: ${source}`, EXIT.USAGE, "Give a file path or an https:// link to a document.");
    if (err?.code === "EISDIR") throw new CliError(`${source} is a folder, not a file.`, EXIT.USAGE);
    throw new CliError(`Couldn't read ${source}: ${err?.message ?? err}`, EXIT.ERROR);
  }
}

export function registerParseCommand(program: Command) {
  program
    .command("parse")
    .description("Turn a PDF, Word, Excel or PowerPoint file (local or a link) into Markdown, or pull fields out as JSON")
    .argument("<file-or-url>", "a file on this computer, or an https:// link to one")
    .addOption(new Option("-m, --mode <mode>", "auto (default), fast (text only) or ocr (read scans and images)").choices(["auto", "fast", "ocr"]))
    .option("--pages <range>", 'which pages, such as "1-5" or "1,3,8-10"')
    .option("--max-pages <n>", "stop after this many pages", intOption(1))
    .option("-p, --prompt <text>", "what to pull out of the document, in plain words (returns JSON)")
    .option("--schema <json|file>", "a JSON Schema the result must match (returns JSON)")
    .option("--page-markers", "mark where each page starts in the Markdown")
    .option("-o, --output <file>", "write the result to a file instead of stdout")
    .option("--timeout <seconds>", "stop waiting after this many seconds", intOption(1))
    .addHelpText(
      "after",
      `
Examples:
  spidra parse report.pdf -o report.md
  spidra parse https://example.com/annual-report.pdf --pages 1-10
  spidra parse invoice.pdf --schema invoice.schema.json
  spidra parse scan.pdf --mode ocr`
    )
    .action(async (source: string, opts: ParseCliOptions) => {
      const input = await inputFor(source);
      const schema = opts.schema ? ((await readJsonOption(opts.schema, "--schema")) as Record<string, unknown>) : undefined;
      const { client } = await requireClient();

      const options: ParseOptions = {
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(opts.pages ? { pages: opts.pages } : {}),
        ...(opts.maxPages ? { maxPages: opts.maxPages } : {}),
        ...(opts.prompt ? { prompt: opts.prompt } : {}),
        ...(schema ? { schema } : {}),
        ...(opts.pageMarkers ? { pageMarkers: true } : {}),
      };

      const spinner = progress();
      spinner.update(`Parsing ${source} …`);
      let job;
      try {
        job = await client.parse(input, options, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (job.status === "failed") throw new CliError(job.error || "The document couldn't be parsed.", EXIT.ERROR, undefined, "parse_failed");
      if (wantsJson()) return printJson(job);
      for (const w of job.warnings ?? []) warn(w);
      const wantsData = Boolean(opts.prompt || schema);
      await emit(wantsData && job.json !== undefined ? asText(job.json) : job.markdown ?? "", opts.output);
      reportCredits(job.creditsUsed);
    });
}
