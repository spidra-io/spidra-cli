import { Command, CommanderError } from "commander";
import { registerAuthCommands } from "./commands/auth.js";
import { registerCrawlCommand } from "./commands/crawl.js";
import { registerParseCommand } from "./commands/parse.js";
import { registerScrapeCommands } from "./commands/scrape.js";
import { registerSearchCommand } from "./commands/search.js";
import { registerTemplateCommands } from "./commands/templates.js";
import { CliError, EXIT, toCliError } from "./errors.js";
import { printError, setGlobalOptions } from "./output.js";
import { handleSigint } from "./signal.js";
import { VERSION } from "./version.js";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`spidra needs Node.js 22.12 or newer (this is ${process.versions.node}).\n`);
  process.exit(EXIT.ERROR);
}

const program = new Command()
  .name("spidra")
  .description("Search the web, read pages as Markdown or JSON, crawl sites and parse documents, from your terminal.")
  .version(VERSION, "-v, --version", "print the version")
  .option("--json", "print the full API response as JSON on stdout, and errors as JSON on stderr")
  .option("-q, --quiet", "print only the result: no progress, hints or credit counts")
  .option("--no-color", "turn off colours (NO_COLOR works too)")
  .showSuggestionAfterError()
  .configureHelp({ sortSubcommands: false, showGlobalOptions: true })
  .exitOverride()
  .hook("preAction", (_this, action) => {
    setGlobalOptions(action.optsWithGlobals());
  })
  .addHelpText(
    "after",
    `
Sign in:
  spidra login            opens your browser to approve this computer
  export SPIDRA_API_KEY=… or use a key instead (it wins over the saved one)

Output:
  Results go to stdout, messages to stderr, so pipes and > files get only the data.

Exit codes:
  0 done   1 failed   2 wrong usage   3 out of credits   4 not signed in / key rejected   130 interrupted

Docs: https://docs.spidra.io/cli`
  );

registerAuthCommands(program);
registerSearchCommand(program);
registerScrapeCommands(program);
registerCrawlCommand(program);
registerParseCommand(program);
registerTemplateCommands(program);

// Every subcommand reports usage errors the same way: through the catch below, with exit code 2.
for (const cmd of program.commands) {
  cmd.exitOverride();
  for (const sub of cmd.commands) sub.exitOverride();
}

async function main() {
  handleSigint(() =>
    printError(new CliError("Stopped. Anything already sent to Spidra keeps running there; see Logs on the dashboard.", EXIT.INTERRUPTED, undefined, "interrupted"))
  );
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help and --version exit 0; commander already printed the message for usage errors.
      if (err.exitCode === 0 || err.code === "commander.helpDisplayed" || err.code === "commander.version") return;
      if (err.code === "commander.help") return;
      process.exitCode = EXIT.USAGE;
      return;
    }
    const cliError = toCliError(err);
    printError(cliError);
    process.exitCode = cliError.exitCode;
  }
}

await main();
