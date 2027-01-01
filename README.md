# Spidra CLI

Search the web, read any page as clean Markdown or exact JSON fields, crawl a site, and turn PDFs and Office files into text, from your terminal. It's built for people and for coding agents such as Claude Code, Cursor and Codex: results go to stdout, messages go to stderr, and every failure has its own exit code.

```bash
npm install -g spidra-cli
spidra login
spidra scrape https://example.com
```

You need Node.js 22.12 or newer and a Spidra account. The free plan comes with 300 credits, and [app.spidra.io/signup](https://app.spidra.io/signup) takes a minute.

## Sign in

```bash
spidra login
```

This shows a code such as `BCDF-GHJK` and opens `app.spidra.io/device` in your browser. Check that the page shows the same code, click Approve, and the CLI saves a new API key named "Spidra CLI on your-computer". No password or key is typed into the terminal.

Only approve a code you just asked for yourself. If someone sends you a code or a link to approve, deny it: approving gives them a key to your account.

The key is saved in `~/.config/spidra/credentials.json` (`%APPDATA%\spidra` on Windows), readable only by you. `spidra logout` deletes that key on Spidra and removes the file. You can also revoke it from the dashboard: it appears under Connected apps on the API Keys page.

Other ways in:

| You want to | Run |
| --- | --- |
| Use a key you already have | `spidra login --with-key` (paste it, or pipe it in) |
| Skip the file, as in CI | `export SPIDRA_API_KEY=spd_...` (wins over the saved key) |
| Sign in from an agent or a script | `spidra login --no-input`, then `spidra login --complete` |
| Sign in on a server over SSH | `spidra login --no-browser` and open the link on your laptop |

## Commands

| Command | What it does |
| --- | --- |
| `spidra search <query>` | Search the web: titles, links and snippets, with `--scrape` for each page's content |
| `spidra scrape <url>` | One page as Markdown, or exact fields with `--prompt` or `--schema` |
| `spidra batch <urls...>` | Many pages at once, same options, one result each |
| `spidra map <url>` | Every URL on a site, one per line |
| `spidra crawl <url> -i "..."` | Follow links and read every page that matches the instruction |
| `spidra parse <file-or-url>` | PDF, Word, Excel or PowerPoint to Markdown or JSON |
| `spidra templates` | Ready-made jobs for common sites: `list`, `show <slug>`, `run <slug>` |
| `spidra account` | Your plan, credits left, and which key is in use |

`spidra <command> --help` lists every option with examples.

```bash
# the page as Markdown, into a file
spidra scrape https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html -o book.md

# exact fields as JSON
spidra scrape https://books.toscrape.com -p "every book's title and price" -f json

# the links on a site that mention pricing, then read them all
spidra map https://example.com --search pricing --limit 5 | spidra batch --file -

# this week's news
spidra search "open source vector database" --sources news --time week

# a PDF to Markdown
spidra parse annual-report.pdf --pages 1-10 -o report.md
```

Pages load over plain HTTP first and switch to a real browser by themselves when a page needs one. `--browser` always uses a browser, and `--proxy` (or `--proxy gb`) goes through a residential proxy for sites that block automated visits.

## Output

- **stdout** gets only the result: Markdown, JSON, or one URL per line. Pipe it, or write it to a file with `-o`.
- **stderr** gets progress, warnings, credits used and errors.
- `--json` prints the full API response on stdout, and errors as one JSON object on stderr.
- `--quiet` prints the result and nothing else.
- Colours turn off with `--no-color`, `NO_COLOR`, `TERM=dumb`, or when stderr isn't a terminal.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | The request failed (network, a failed job, a server error) |
| 2 | Wrong usage: a missing argument, a bad option, invalid JSON |
| 3 | Out of credits, or a payment is due |
| 4 | Not signed in, or Spidra rejected the key |
| 130 | Stopped with Ctrl-C. A job already sent keeps running; see Logs on the dashboard |

## For coding agents

An agent can't watch a terminal prompt, so `spidra login` without a terminal (or with `--no-input`) doesn't wait. It prints:

```json
{
  "status": "pending",
  "userCode": "BCDF-GHJK",
  "verificationUriComplete": "https://app.spidra.io/device?code=BCDF-GHJK",
  "expiresIn": 600,
  "browserOpened": true,
  "nextStep": "Ask the user to open ..., check that the page shows BCDF-GHJK, and approve. Then run `spidra login --complete`, ..."
}
```

The agent shows the link to you, you approve, and `spidra login --complete` saves the key. When the CLI runs inside Claude Code, your runs show up as "CLI · Claude Code" in your Logs.

## Environment variables

| Variable | Use |
| --- | --- |
| `SPIDRA_API_KEY` | The API key to use. Wins over the saved one |
| `SPIDRA_CONFIG_DIR` | Where to keep `credentials.json` (default `~/.config/spidra`) |
| `SPIDRA_API_URL` | Another API host, for testing (default `https://api.spidra.io`) |
| `NO_COLOR` | Turn off colours |

The CLI sends no telemetry and doesn't check for updates. The only requests it makes go to the Spidra API.

## Develop

```bash
npm install
npm test        # builds, then runs the CLI against a fake API
npm link        # puts your build on your PATH as `spidra`
```

To release, bump the version in `package.json`, `package-lock.json` and `src/version.ts`, then push to `main`. GitHub Actions tests it, publishes it to npm and creates the GitHub release.

## License

MIT
