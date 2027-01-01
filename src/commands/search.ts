import { Command, Option } from "commander";
import type { SearchParams, SearchResultItem, SearchSource } from "spidra";
import { requireClient } from "../client.js";
import { CliError, EXIT } from "../errors.js";
import { emit, printJson, progress, reportCredits, resultStyle, warn, wantsJson, type Style } from "../output.js";
import { intOption, listOption, pollOptions } from "./shared.js";

const SOURCES: SearchSource[] = ["web", "news", "images", "videos", "research", "developer"];

interface SearchOptions {
  sources?: string[];
  limit?: number;
  page?: number;
  time?: SearchParams["timeRange"];
  country?: string;
  language?: string;
  site?: string[];
  excludeSite?: string[];
  filetype?: string;
  scrape?: boolean;
  urls?: boolean;
  output?: string;
  timeout?: number;
}

/** A result list a person can read: numbered titles, the URL under each, then the snippet. */
function formatResults(data: Partial<Record<SearchSource, SearchResultItem[]>>, sources: SearchSource[], { bold, dim }: Style): string {
  const blocks: string[] = [];
  for (const source of sources) {
    const items = data[source] ?? [];
    if (sources.length > 1) blocks.push(bold(`${source[0].toUpperCase()}${source.slice(1)}`));
    if (items.length === 0) blocks.push(dim("  No results."));
    items.forEach((item, i) => {
      const meta = [item.source, item.date].filter(Boolean).join(" · ");
      const lines = [`${i + 1}. ${item.title}`, `   ${item.url}`];
      if (meta) lines.push(`   ${dim(meta)}`);
      if (item.description) lines.push(`   ${item.description}`);
      blocks.push(lines.join("\n"));
    });
  }
  return blocks.join("\n\n");
}

export function registerSearchCommand(program: Command) {
  program
    .command("search")
    .description("Search the web and get back titles, links and snippets, optionally with each page's content")
    .argument("<query...>", "what to search for")
    .option("--sources <list>", `where to search, comma-separated: ${SOURCES.join(", ")} (default: web)`, listOption)
    .option("-l, --limit <n>", "results per source", intOption(1))
    .option("--page <n>", "the page of results, from 1", intOption(1))
    .addOption(new Option("-t, --time <range>", "only results from the last hour, day, week, month or year").choices(["hour", "day", "week", "month", "year"]))
    .option("--country <code>", "search as if from this country (two-letter code, such as us or de)")
    .option("--language <code>", "results in this language (such as en, fr, zh-CN)")
    .option("--site <domains>", "only results from these domains, comma-separated", listOption)
    .option("--exclude-site <domains>", "leave out results from these domains, comma-separated", listOption)
    .option("--filetype <type>", "only files of this type, such as pdf or xlsx")
    .option("--scrape", "also read every result page and include its content as Markdown (costs more)")
    .option("--urls", "print only the result URLs, one per line")
    .option("-o, --output <file>", "write the results to a file instead of stdout")
    .option("--timeout <seconds>", "stop waiting after this many seconds", intOption(1))
    .addHelpText(
      "after",
      `
Examples:
  spidra search "best open source vector database"
  spidra search "openai" --sources news --time day
  spidra search "quarterly report" --filetype pdf --site sec.gov
  spidra search "rust async runtime" --urls | spidra batch --file -`
    )
    .action(async (words: string[], opts: SearchOptions) => {
      const query = words.join(" ").trim();
      if (!query) throw new CliError("Give something to search for.", EXIT.USAGE);
      const sources = (opts.sources?.length ? opts.sources : ["web"]) as SearchSource[];
      const unknown = sources.filter(s => !SOURCES.includes(s));
      if (unknown.length) throw new CliError(`Unknown source: ${unknown.join(", ")}. Use ${SOURCES.join(", ")}.`, EXIT.USAGE);
      const { client } = await requireClient();

      const params: SearchParams = {
        query,
        sources,
        ...(opts.limit ? { limit: opts.limit } : {}),
        ...(opts.page ? { page: opts.page } : {}),
        ...(opts.time ? { timeRange: opts.time } : {}),
        ...(opts.country ? { country: opts.country.toLowerCase() } : {}),
        ...(opts.language ? { language: opts.language as SearchParams["language"] } : {}),
        ...(opts.site?.length ? { includeDomains: opts.site } : {}),
        ...(opts.excludeSite?.length ? { excludeDomains: opts.excludeSite } : {}),
        ...(opts.filetype ? { filetype: opts.filetype.toLowerCase() as SearchParams["filetype"] } : {}),
        ...(opts.scrape ? { scrapeOptions: { formats: ["markdown"] } } : {}),
      };

      const spinner = progress();
      spinner.update(`Searching for "${query}" …`);
      let result;
      try {
        result = await client.search(params, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (wantsJson()) return printJson(result);
      for (const w of result.warnings ?? []) warn(w);
      if (opts.urls) {
        const urls = sources.flatMap(s => (result.data[s] ?? []).map(item => item.url));
        await emit(urls.join("\n"), opts.output);
      } else if (opts.scrape) {
        // With page content the list would be unreadable in a terminal; JSON keeps each page with its result.
        await emit(JSON.stringify(result.data, null, 2), opts.output);
      } else {
        await emit(formatResults(result.data, sources, resultStyle(Boolean(opts.output))), opts.output);
      }
      reportCredits(result.creditsUsed);
    });
}
