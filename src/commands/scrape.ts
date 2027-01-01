import { Command, Option } from "commander";
import type { BatchScrapeParams, ScrapeParams } from "spidra";
import { requireClient } from "../client.js";
import { CliError, EXIT } from "../errors.js";
import { emit, info, printJson, progress, reportCredits, warn, wantsJson } from "../output.js";
import { asText, collectUrls, intOption, normalizeUrl, pollOptions, proxyParams, readJsonOption } from "./shared.js";

interface PageOptions {
  prompt?: string;
  schema?: string;
  format?: "markdown" | "json";
  browser?: boolean;
  proxy?: string | boolean;
  mainContent?: boolean;
  screenshot?: boolean;
  fullPage?: boolean;
  cookies?: string;
  output?: string;
  timeout?: number;
}

/** The options scrape and batch share: how to load the page and what to return. */
function addPageOptions(cmd: Command): Command {
  return cmd
    .option("-p, --prompt <text>", "what to pull out of the page, in plain words (uses AI, costs more)")
    .option("--schema <json|file>", "a JSON Schema the result must match (inline JSON or a .json file; implies --format json)")
    .addOption(new Option("-f, --format <format>", "markdown or json").choices(["markdown", "json"]))
    .option("--browser", "always load the page in a real browser (slower; for pages that need JavaScript)")
    .option("--proxy [country]", "go through a residential proxy (Stealth Mode), optionally from a country: us, gb, de …")
    .option("--main-content", "drop navigation, headers and footers, keep the main content")
    .option("--screenshot", "also take a screenshot of the visible page")
    .option("--full-page", "also take a screenshot of the whole page")
    .option("--cookies <cookies>", 'cookies to send, as "name=value; name2=value2"')
    .option("-o, --output <file>", "write the result to a file instead of stdout")
    .option("--timeout <seconds>", "stop waiting after this many seconds (the job keeps running)", intOption(1));
}

async function sharedParams(opts: PageOptions) {
  const schema = opts.schema ? ((await readJsonOption(opts.schema, "--schema")) as Record<string, unknown>) : undefined;
  if (schema && opts.format === "markdown") throw new CliError("--schema returns JSON, so it can't be used with --format markdown.", EXIT.USAGE);
  return {
    prompt: opts.prompt ?? "",
    ...(schema ? { schema, output: "json" as const } : opts.format ? { output: opts.format } : {}),
    ...proxyParams(opts.proxy),
    ...(opts.mainContent ? { extractContentOnly: true } : {}),
    ...(opts.screenshot ? { screenshot: true } : {}),
    ...(opts.fullPage ? { fullPageScreenshot: true } : {}),
    ...(opts.cookies ? { cookies: opts.cookies } : {}),
  };
}

export function registerScrapeCommands(program: Command) {
  addPageOptions(
    program
      .command("scrape")
      .description("Read one web page and print it as Markdown, or pull exact fields out of it as JSON")
      .argument("<url>", "the page to read")
      .option("--actions <json|file>", "browser steps to run first (click, type, scroll, wait …) as a JSON array; implies --browser")
  )
    .addHelpText(
      "after",
      `
Examples:
  spidra scrape https://example.com
  spidra scrape https://books.toscrape.com -p "every book's title and price" -f json
  spidra scrape https://example.com/product --schema product.schema.json -o product.json
  spidra scrape https://example.com --proxy gb --main-content`
    )
    .action(async (rawUrl: string, opts: PageOptions & { actions?: string }) => {
      const url = normalizeUrl(rawUrl);
      const actions = opts.actions ? await readJsonOption(opts.actions, "--actions") : undefined;
      if (actions !== undefined && !Array.isArray(actions)) throw new CliError("--actions must be a JSON array of steps.", EXIT.USAGE);
      const { client } = await requireClient();

      const params = {
        urls: [{ url, ...(actions ? { actions } : {}) }],
        ...(await sharedParams(opts)),
        // HTTP first, falling back to a browser by itself when the page needs one. Steps always need a browser.
        scrapeMode: opts.browser || actions ? "default" : "fast",
      } as ScrapeParams;

      const spinner = progress();
      spinner.update(`Reading ${url} …`);
      let result;
      try {
        result = await client.scrape(params, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (wantsJson()) return printJson(result);

      const page = result.data?.[0];
      for (const w of result.warnings ?? page?.warnings ?? []) warn(w);
      if (result.ai_extraction_failed) warn("The AI extraction failed, so this is the page as Markdown instead.");
      if (page?.lowContent) {
        warn(
          opts.proxy
            ? "The page came back nearly empty even through a proxy. It may need a login (--cookies) or browser steps (--actions)."
            : "The page came back nearly empty, usually because the site blocks automated visits. Try again with --proxy."
        );
      }
      for (const shot of result.screenshots ?? []) info(`Screenshot: ${shot}`);
      await emit(asText(result.content ?? ""), opts.output);
      reportCredits(result.creditsUsed);
    });

  addPageOptions(
    program
      .command("batch")
      .description("Read many pages at once, each with its own result, using the same options for all")
      .argument("[urls...]", "the pages to read")
      .option("--file <path>", "read URLs from a file, one per line (- for stdin)")
  )
    .addHelpText(
      "after",
      `
Prints a JSON array with one item per URL: { url, status, result, error }.

Examples:
  spidra batch https://a.com https://b.com -p "the page's main heading"
  cat urls.txt | spidra batch --file - --format json -o results.json`
    )
    .action(async (args: string[], opts: PageOptions & { file?: string }) => {
      const urls = await collectUrls(args, opts.file);
      if (urls.length === 0) throw new CliError("Give at least one URL, or --file.", EXIT.USAGE);
      const { client } = await requireClient();

      const params = {
        urls,
        ...(await sharedParams(opts)),
        scrapeMode: opts.browser ? "default" : "fast",
      } as BatchScrapeParams;

      const spinner = progress();
      spinner.update(`Reading ${urls.length} page${urls.length === 1 ? "" : "s"} …`);
      let batch;
      try {
        batch = await client.batchScrape(params, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (wantsJson()) return printJson(batch);
      const items = batch.items.map(item => ({
        url: item.url,
        status: item.status,
        result: item.result,
        ...(item.error ? { error: item.error } : {}),
        ...(item.screenshotUrl ? { screenshotUrl: item.screenshotUrl } : {}),
      }));
      await emit(JSON.stringify(items, null, 2), opts.output);
      info(`${batch.completedCount} of ${batch.totalUrls} pages read${batch.failedCount ? `, ${batch.failedCount} failed (failed pages are free)` : ""}.`);
      reportCredits(batch.items.reduce((sum, i) => sum + (i.creditsUsed || 0), 0));
    });

  program
    .command("map")
    .description("List the URLs on a website, one per line, without reading the pages")
    .argument("<url>", "the site to map")
    .option("-s, --search <words>", "only URLs that match these words, best first")
    .option("-l, --limit <n>", "the most URLs to return", intOption(1))
    .addOption(new Option("--sitemap <mode>", "use the sitemap: include (default), skip, or only").choices(["include", "skip", "only"]))
    .option("--subdomains", "include URLs on subdomains")
    .option("-o, --output <file>", "write the URLs to a file instead of stdout")
    .addHelpText(
      "after",
      `
Examples:
  spidra map https://docs.example.com
  spidra map https://example.com --search pricing --limit 5
  spidra map https://example.com | grep /blog/ | spidra batch --file -`
    )
    .action(async (rawUrl: string, opts: { search?: string; limit?: number; sitemap?: "include" | "skip" | "only"; subdomains?: boolean; output?: string }) => {
      const url = normalizeUrl(rawUrl);
      const { client } = await requireClient();
      const spinner = progress();
      spinner.update(`Mapping ${url} …`);
      let result;
      try {
        result = await client.map({
          url,
          ...(opts.search ? { search: opts.search } : {}),
          ...(opts.limit ? { limit: opts.limit } : {}),
          ...(opts.sitemap ? { sitemap: opts.sitemap } : {}),
          ...(opts.subdomains ? { includeSubdomains: true } : {}),
        });
      } finally {
        spinner.done();
      }
      if (wantsJson()) return printJson(result);
      await emit(result.links.map(l => l.url).join("\n"), opts.output);
      info(`${result.links.length} URL${result.links.length === 1 ? "" : "s"}${result.total > result.links.length ? ` (of ${result.total} found)` : ""}.`);
      reportCredits(result.creditsUsed);
    });
}
