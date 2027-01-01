import { Command, Option } from "commander";
import type { CrawlParams } from "spidra";
import { requireClient } from "../client.js";
import { CliError, EXIT } from "../errors.js";
import { emit, info, printJson, progress, reportCredits, wantsJson } from "../output.js";
import { asText, intOption, listOption, normalizeUrl, pollOptions, proxyParams, readJsonOption } from "./shared.js";

interface CrawlOptions {
  instruction: string;
  extract?: string;
  schema?: string;
  maxPages?: number;
  maxDepth?: number;
  include?: string[];
  exclude?: string[];
  subdomains?: boolean;
  browser?: boolean;
  proxy?: string | boolean;
  cookies?: string;
  format?: "json" | "markdown";
  output?: string;
  timeout?: number;
}

export function registerCrawlCommand(program: Command) {
  program
    .command("crawl")
    .description("Follow links across a site and read every page that matches your instruction")
    .argument("<url>", "where to start")
    .requiredOption("-i, --instruction <text>", 'which pages to visit, in plain words: "every blog post", "all product pages"')
    .option("-e, --extract <text>", "what to pull out of each page (uses AI, costs more; without it you get each page as Markdown)")
    .option("--schema <json|file>", "a JSON Schema each page's data must match")
    .option("--max-pages <n>", "the most pages to read (default 5; your plan sets the ceiling)", intOption(1))
    .option("--max-depth <n>", "how many links deep to go from the start page", intOption(0))
    .option("--include <paths>", "only follow these paths, comma-separated (/blog,/docs)", listOption)
    .option("--exclude <paths>", "never follow these paths, comma-separated", listOption)
    .option("--subdomains", "follow links onto subdomains too")
    .option("--browser", "load every page in a real browser (slower; for sites that need JavaScript)")
    .option("--proxy [country]", "go through a residential proxy (Stealth Mode), optionally from a country")
    .option("--cookies <cookies>", 'cookies to send, as "name=value; name2=value2"')
    .addOption(new Option("-f, --format <format>", "json (default): an array of pages; markdown: every page one after another").choices(["json", "markdown"]))
    .option("-o, --output <file>", "write the result to a file instead of stdout")
    .option("--timeout <seconds>", "stop waiting after this many seconds (the crawl keeps running)", intOption(1))
    .addHelpText(
      "after",
      `
Examples:
  spidra crawl https://example.com/blog -i "every blog post" --max-pages 20 -o posts.json
  spidra crawl https://shop.example.com -i "product pages" -e "name, price and stock" --max-pages 50
  spidra crawl https://docs.example.com -i "all docs pages" -f markdown -o docs.md`
    )
    .action(async (rawUrl: string, opts: CrawlOptions) => {
      const baseUrl = normalizeUrl(rawUrl);
      if (!opts.instruction.trim()) throw new CliError("--instruction can't be empty.", EXIT.USAGE);
      const schema = opts.schema ? ((await readJsonOption(opts.schema, "--schema")) as Record<string, unknown>) : undefined;
      const { client } = await requireClient();

      const params = {
        baseUrl,
        crawlInstruction: opts.instruction.trim(),
        ...(opts.extract ? { transformInstruction: opts.extract } : {}),
        ...(schema ? { schema } : {}),
        ...(opts.maxPages ? { maxPages: opts.maxPages } : {}),
        ...(opts.maxDepth !== undefined ? { maxDepth: opts.maxDepth } : {}),
        ...(opts.include?.length ? { includePaths: opts.include } : {}),
        ...(opts.exclude?.length ? { excludePaths: opts.exclude } : {}),
        ...(opts.subdomains ? { allowSubdomains: true } : {}),
        ...proxyParams(opts.proxy),
        ...(opts.cookies ? { cookies: opts.cookies } : {}),
        scrapeMode: opts.browser ? "default" : "fast",
      } as CrawlParams;

      const spinner = progress();
      spinner.update(`Crawling ${baseUrl} … this can take a few minutes. Ctrl-C stops waiting.`);
      let job;
      try {
        job = await client.crawl(params, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (wantsJson()) return printJson(job);
      const pages = job.result ?? [];
      if (opts.format === "markdown") {
        const text = pages
          .map(p => `# ${p.title || p.url}\n\n${p.url}\n\n${asText(p.markdown ?? p.data ?? "")}`)
          .join("\n\n---\n\n");
        await emit(text, opts.output);
      } else {
        const rows = pages.map(p => ({ url: p.url, title: p.title ?? null, data: p.data ?? null }));
        await emit(JSON.stringify(rows, null, 2), opts.output);
      }
      info(`${pages.length} page${pages.length === 1 ? "" : "s"} read.`);
      reportCredits((job as { creditsUsed?: number }).creditsUsed);
    });
}
