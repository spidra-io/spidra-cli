import { hostname } from "node:os";
import type { Command } from "commander";
import { SpidraAuthenticationError } from "spidra";
import { agentName, makeClient } from "../client.js";
import {
  apiBaseUrl,
  credentialsPath,
  deleteCredentials,
  deletePendingLogin,
  maskKey,
  readCredentials,
  readPendingLogin,
  resolveApiKey,
  saveCredentials,
  savePendingLogin,
  type StoredCredentials,
} from "../config.js";
import { canOpenBrowser, openBrowser } from "../auth/browser.js";
import { requestDeviceCode, revokeKey, waitForApproval } from "../auth/device.js";
import { CliError, EXIT } from "../errors.js";
import { bold, cyan, dim, green, info, printJson, resultStyle, warn, wantsJson } from "../output.js";
import { promptSecret, readStdin } from "../prompt.js";

interface LoginOptions {
  browser: boolean;
  input: boolean;
  complete?: boolean;
  withKey?: boolean;
  deviceName?: string;
}

/** A person at a terminal can watch and approve; anything else (an agent, a script, CI) gets the two-step flow. */
const interactive = (opts: LoginOptions) =>
  opts.input && !wantsJson() && Boolean(process.stdin.isTTY) && Boolean(process.stderr.isTTY);

export function registerAuthCommands(program: Command) {
  program
    .command("login")
    .description("Sign in through your browser and save an API key for this computer")
    .option("--no-browser", "print the sign-in link instead of opening a browser")
    .option("--no-input", "don't wait: print the code and link as JSON, then finish with `spidra login --complete`")
    .option("--complete", "finish a sign-in started with --no-input")
    .option("--with-key", "save an API key you already have, read from stdin or typed in")
    .option("--device-name <name>", "the name shown on the approval page and on the key (default: this computer's name)")
    .addHelpText(
      "after",
      `
How it works:
  spidra login shows a code and opens app.spidra.io/device. Check the code matches, approve,
  and the CLI saves a new API key named "Spidra CLI on <computer>" to ${dim(credentialsPath())}.
  spidra logout deletes that key again.

For agents and scripts:
  spidra login --no-input     prints {"userCode", "verificationUriComplete", ...} and returns
  spidra login --complete     waits for the approval and saves the key

Or skip the file entirely and set SPIDRA_API_KEY.`
    )
    .action(async (opts: LoginOptions) => {
      if (opts.withKey) return loginWithKey();
      if (opts.complete) return completeLogin();
      if (!interactive(opts)) return startLoginForAgent(opts);
      return loginInteractive(opts);
    });

  program
    .command("logout")
    .description("Remove the saved API key from this computer, and delete it on Spidra if `spidra login` made it")
    .action(logout);

  program
    .command("account")
    .alias("whoami")
    .description("Show your plan, credits left and which API key the CLI is using")
    .action(account);
}

function deviceNameFor(opts: LoginOptions): string {
  const name = (opts.deviceName ?? hostname()).trim();
  return name.slice(0, 60);
}

function noteEnvOverride() {
  if (process.env.SPIDRA_API_KEY?.trim()) {
    warn("SPIDRA_API_KEY is set in this shell, and it wins over the saved key. Unset it to use the key saved here.");
  }
}

/** Saves the new key, then deletes the key an earlier `spidra login` made, so re-signing in doesn't pile up keys. */
async function storeLoginKey(apiKey: string) {
  const previous = await readCredentials();
  await saveCredentials({ apiKey, source: "login", savedAt: new Date().toISOString() });
  if (previous?.source === "login" && previous.apiKey !== apiKey) await revokeKey(previous.apiKey);
}

async function accountLine(apiKey: string): Promise<{ plan: string; creditsLeft: number } | null> {
  try {
    const summary = await makeClient(apiKey).account();
    return { plan: summary.plan.name, creditsLeft: summary.credits.remaining };
  } catch {
    return null;
  }
}

async function loginInteractive(opts: LoginOptions) {
  const code = await requestDeviceCode(deviceNameFor(opts));
  const expiresAt = Date.now() + code.expiresIn * 1000;
  const minutes = Math.round(code.expiresIn / 60);

  info(`\nTo sign in, approve this code in your browser:\n\n    ${bold(code.userCode)}\n`);
  const opened = opts.browser && canOpenBrowser() && (await openBrowser(code.verificationUriComplete));
  if (opened) {
    info(`Opened ${cyan(code.verificationUriComplete)}`);
    info(dim("If nothing opened, visit that link yourself."));
  } else {
    info(`Open ${cyan(code.verificationUriComplete)} on any device where you're signed in to Spidra.`);
  }
  info(dim(`\nOnly approve if the page shows ${code.userCode}. Waiting… the code expires in ${minutes} minutes. Ctrl-C cancels.`));

  const apiKey = await waitForApproval({ deviceCode: code.deviceCode, interval: code.interval, expiresAt });
  await storeLoginKey(apiKey);

  const acct = await accountLine(apiKey);
  info(`\n${green("Signed in.")} Saved a new API key to ${credentialsPath()}`);
  if (acct) info(`Plan: ${acct.plan}. Credits left: ${acct.creditsLeft.toLocaleString("en-US")}.`);
  info(dim("Try: spidra scrape https://example.com"));
  noteEnvOverride();
}

/** Step one for agents and scripts: get a code, keep it in a private file, print what the person needs, return. */
async function startLoginForAgent(opts: LoginOptions) {
  const code = await requestDeviceCode(deviceNameFor(opts));
  await savePendingLogin({
    deviceCode: code.deviceCode,
    userCode: code.userCode,
    interval: code.interval,
    expiresAt: new Date(Date.now() + code.expiresIn * 1000).toISOString(),
    apiUrl: apiBaseUrl(),
  });
  // A coding agent runs on the user's own machine, so opening their browser is what they'd expect. CI never gets here
  // with an agent set, and --no-browser always wins.
  const browserOpened = Boolean(opts.browser && agentName() && canOpenBrowser() && (await openBrowser(code.verificationUriComplete)));
  printJson({
    status: "pending",
    userCode: code.userCode,
    verificationUri: code.verificationUri,
    verificationUriComplete: code.verificationUriComplete,
    expiresIn: code.expiresIn,
    browserOpened,
    nextStep:
      `Ask the user to open ${code.verificationUriComplete}, check that the page shows ${code.userCode}, and approve. ` +
      "Then run `spidra login --complete`, which waits for the approval and saves the key.",
  });
}

/** Step two: wait for the approval of the code `spidra login --no-input` saved. */
async function completeLogin() {
  const pending = await readPendingLogin();
  if (!pending) {
    throw new CliError("No sign-in is waiting to be completed.", EXIT.USAGE, "Run `spidra login --no-input` first.", "no_pending_login");
  }
  if (pending.apiUrl !== apiBaseUrl()) {
    await deletePendingLogin();
    throw new CliError("That sign-in was started against a different Spidra server.", EXIT.USAGE, "Run `spidra login` again.", "no_pending_login");
  }
  let apiKey: string;
  try {
    apiKey = await waitForApproval({ deviceCode: pending.deviceCode, interval: pending.interval, expiresAt: Date.parse(pending.expiresAt) });
  } catch (err) {
    // Denied and expired codes can never be used again; an interrupted wait can be resumed.
    if (err instanceof CliError && err.exitCode === EXIT.AUTH) await deletePendingLogin();
    throw err;
  }
  await storeLoginKey(apiKey);
  await deletePendingLogin();
  const acct = await accountLine(apiKey);
  if (wantsJson() || !process.stdout.isTTY) {
    printJson({ status: "signed_in", credentialsFile: credentialsPath(), plan: acct?.plan ?? null, creditsLeft: acct?.creditsLeft ?? null });
  } else {
    info(`${green("Signed in.")} Saved a new API key to ${credentialsPath()}`);
  }
  noteEnvOverride();
}

async function loginWithKey() {
  let apiKey: string;
  if (process.stdin.isTTY) {
    apiKey = (await promptSecret("Paste your API key (from https://app.spidra.io/dashboard/api-keys): ")).trim();
  } else {
    apiKey = (await readStdin()).trim();
  }
  if (!apiKey) throw new CliError("No API key given.", EXIT.USAGE, "Pipe it in: `printenv SPIDRA_KEY | spidra login --with-key`", "missing_key");
  if (/\s/.test(apiKey)) throw new CliError("That doesn't look like an API key: it has spaces in it.", EXIT.USAGE);

  let summary;
  try {
    summary = await makeClient(apiKey).account();
  } catch (err) {
    if (err instanceof SpidraAuthenticationError) {
      throw new CliError("Spidra didn't accept that key.", EXIT.AUTH, "Check it on https://app.spidra.io/dashboard/api-keys", "auth_failed");
    }
    throw err;
  }
  await saveCredentials({ apiKey, source: "key", savedAt: new Date().toISOString() });
  if (wantsJson()) {
    printJson({ status: "signed_in", credentialsFile: credentialsPath(), plan: summary.plan.name, creditsLeft: summary.credits.remaining });
  } else {
    info(`${green("Saved.")} The CLI will use ${maskKey(apiKey)} (${summary.plan.name} plan).`);
  }
  noteEnvOverride();
}

async function logout() {
  await deletePendingLogin();
  const stored = await readCredentials();
  const envSet = Boolean(process.env.SPIDRA_API_KEY?.trim());
  const result: { removed: boolean; revoked: boolean | null } = { removed: false, revoked: null };

  if (stored) {
    if (stored.source === "login") result.revoked = await revokeKey(stored.apiKey);
    await deleteCredentials();
    result.removed = true;
  }

  if (wantsJson()) {
    printJson({ status: result.removed ? "signed_out" : "not_signed_in", ...result, apiKeyEnvStillSet: envSet });
    return;
  }
  if (!stored) info("No saved key on this computer.");
  else if (stored.source === "key") {
    info(`Removed ${maskKey(stored.apiKey)} from this computer. The key itself still works: delete it on the API Keys page if you no longer need it.`);
  } else if (result.revoked) info(`${green("Signed out.")} The key made by \`spidra login\` is deleted.`);
  else {
    info(`Removed the key from this computer, but couldn't reach Spidra to delete it.`);
    info("Revoke \"Spidra CLI\" under Connected apps on https://app.spidra.io/dashboard/api-keys");
  }
  if (envSet) info("SPIDRA_API_KEY is still set in this shell, so commands will keep using that key.");
}

function describeSource(key: { from: "env" } | { from: "file"; stored: StoredCredentials }): string {
  if (key.from === "env") return "from SPIDRA_API_KEY";
  return key.stored.source === "login" ? `saved by spidra login, in ${credentialsPath()}` : `saved in ${credentialsPath()}`;
}

async function account() {
  const key = await resolveApiKey();
  if (!key) throw new CliError("You're not signed in.", EXIT.AUTH, "Run `spidra login`, or set SPIDRA_API_KEY.", "not_signed_in");
  const summary = await makeClient(key.apiKey).account();
  if (wantsJson()) {
    printJson({ apiKey: maskKey(key.apiKey), keySource: key.from, ...summary });
    return;
  }
  const { credits } = summary;
  const { dim: faint } = resultStyle(false);
  const n = (v: number) => v.toLocaleString("en-US");
  process.stdout.write(
    [
      `API key   ${maskKey(key.apiKey)} ${faint(`(${describeSource(key)})`)}`,
      `Plan      ${summary.plan.name}`,
      `Credits   ${n(credits.remaining)} left ${faint(`(${n(credits.used)} of ${n(credits.limit)} used)`)}`,
    ].join("\n") + "\n"
  );
}
