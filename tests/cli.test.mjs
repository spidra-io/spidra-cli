// End-to-end tests: each one runs the built `dist/index.js` as a real process against a fake Spidra API on
// localhost, with its own empty config folder. Run with `npm test` (it builds first).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const PKG = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

// ---- fake API -------------------------------------------------------------------------------------------------

const GOOD_KEY = "spd_testkey_0123456789abcdef";
const LOGIN_KEY = "spd_loginkey_fedcba9876543210";
const requests = [];
const state = { tokenReplies: [], revoked: [] };

function readBody(req) {
  return new Promise(resolve => {
    let data = "";
    req.on("data", c => (data += c));
    req.on("end", () => resolve(data));
  });
}

const server = createServer(async (req, res) => {
  const body = await readBody(req);
  const url = new URL(req.url, "http://localhost");
  requests.push({ method: req.method, path: url.pathname, headers: req.headers, body });
  const json = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const form = () => Object.fromEntries(new URLSearchParams(body));

  if (url.pathname === "/api/device/code" && req.method === "POST") {
    const f = form();
    if (f.client_id !== "spidra-cli") return json(401, { error: "invalid_client" });
    return json(200, {
      device_code: "device-code-secret",
      user_code: "BCDF-GHJK",
      verification_uri: "https://app.spidra.io/device",
      verification_uri_complete: "https://app.spidra.io/device?code=BCDF-GHJK",
      expires_in: 600,
      interval: 1,
    });
  }
  if (url.pathname === "/api/device/token" && req.method === "POST") {
    const next = state.tokenReplies.shift() ?? { status: 400, body: { error: "authorization_pending" } };
    return json(next.status, next.body);
  }
  if (url.pathname === "/api/device/revoke" && req.method === "POST") {
    state.revoked.push(form().token);
    res.writeHead(200);
    return res.end();
  }

  const auth = req.headers.authorization ?? "";
  const key = auth.replace(/^Bearer /, "");
  if (key === "spd_broke") return json(402, { status: "error", message: "You've run out of credits.", code: "INSUFFICIENT_CREDITS" });
  if (key !== GOOD_KEY && key !== LOGIN_KEY) return json(401, { status: "error", message: "Invalid API key", code: "INVALID_API_KEY" });

  if (url.pathname === "/api/account") {
    return json(200, {
      status: "success",
      data: {
        plan: { name: "Starter" },
        credits: { limit: 5000, used: 790, remaining: 4210, billingCycleStart: null },
        proxyBandwidth: { limitMb: 0, usedMb: 0, remainingMb: 0 },
        subscription: null,
      },
    });
  }
  if (url.pathname === "/api/scrape" && req.method === "POST") {
    return json(200, {
      status: "completed",
      error: null,
      result: {
        content: "# Example Domain\n\nThis domain is for use in examples.",
        data: [{ url: "https://example.com/", success: true }],
        screenshots: [],
        ai_extraction_failed: false,
        creditsUsed: 1,
        stats: { durationMs: 250, captchaSolvedCount: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    });
  }
  if (url.pathname === "/api/map" && req.method === "POST") {
    return json(200, {
      links: [{ url: "https://example.com/" }, { url: "https://example.com/pricing" }],
      total: 2,
      creditsUsed: 1,
      durationMs: 100,
    });
  }
  if (url.pathname === "/api/templates/google-maps-leads" && req.method === "GET") {
    return json(200, {
      status: "success",
      template: {
        slug: "google-maps-leads",
        version: 1,
        title: "Google Maps leads",
        summary: "Businesses from Google Maps",
        site: null,
        categories: [],
        tool: "batch",
        inputs: [
          { key: "query", label: "Search", type: "text", required: true, example: "dentist" },
          { key: "areas", label: "Areas", type: "list", required: true, example: ["Lekki, Lagos"] },
          { key: "maxResults", label: "Max", type: "number" },
        ],
      },
    });
  }
  if (url.pathname === "/api/templates/google-maps-leads/estimate" && req.method === "POST") {
    return json(200, { status: "success", credits: 40, note: null });
  }
  return json(404, { status: "error", message: `No route ${req.method} ${url.pathname}` });
});

let apiUrl;
before(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// ---- helpers --------------------------------------------------------------------------------------------------

async function freshConfig() {
  return mkdtemp(join(tmpdir(), "spidra-cli-test-"));
}

/** Runs the CLI as a child process with a clean environment (no CLAUDECODE, no SPIDRA_API_KEY from the host). */
function run(args, { configDir, env = {}, input } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SPIDRA_API_URL: apiUrl,
        SPIDRA_CONFIG_DIR: configDir ?? "/nonexistent/spidra-test",
        NO_COLOR: "1",
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", d => (stdout += d));
    child.stderr.on("data", d => (stderr += d));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
    child.on("close", code => resolve({ code, stdout, stderr }));
  });
}

const lastRequest = path => [...requests].reverse().find(r => r.path === path);

// ---- basics ---------------------------------------------------------------------------------------------------

test("--version prints the package version", async () => {
  const r = await run(["--version"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), PKG.version);
});

test("unknown options are usage errors (exit 2)", async () => {
  const r = await run(["scrape", "https://example.com", "--nope"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown option/);
});

test("a bad URL is a usage error (exit 2)", async () => {
  const r = await run(["scrape", "not a url"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /isn't a valid URL/);
});

test("without a key, commands exit 4 with a next step", async () => {
  const configDir = await freshConfig();
  const r = await run(["account"], { configDir });
  assert.equal(r.code, 4);
  assert.match(r.stderr, /not signed in/);
  assert.match(r.stderr, /spidra login/);
});

test("--json errors are one JSON object on stderr, stdout stays empty", async () => {
  const configDir = await freshConfig();
  const r = await run(["account", "--json"], { configDir });
  assert.equal(r.code, 4);
  assert.equal(r.stdout, "");
  const err = JSON.parse(r.stderr);
  assert.equal(err.error.code, "not_signed_in");
  assert.equal(err.error.exitCode, 4);
});

// ---- commands -------------------------------------------------------------------------------------------------

test("scrape prints only the Markdown on stdout, fast mode, no proxy, with the CLI's client header", async () => {
  const r = await run(["scrape", "example.com"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "# Example Domain\n\nThis domain is for use in examples.\n");
  assert.match(r.stderr, /1 credit used/);
  const req = lastRequest("/api/scrape");
  const sent = JSON.parse(req.body);
  assert.equal(sent.urls[0].url, "https://example.com/");
  assert.equal(sent.scrapeMode, "fast");
  assert.equal(sent.useProxy, false);
  assert.equal(req.headers["x-spidra-client"], `spidra-cli/${PKG.version}`);
});

test("scrape names Claude Code in the client header when CLAUDECODE=1", async () => {
  await run(["scrape", "https://example.com"], { env: { SPIDRA_API_KEY: GOOD_KEY, CLAUDECODE: "1" } });
  assert.equal(lastRequest("/api/scrape").headers["x-spidra-client"], `spidra-cli/${PKG.version} (claude-code)`);
});

test("scrape --browser --proxy gb asks for a browser and a British exit", async () => {
  await run(["scrape", "https://example.com", "--browser", "--proxy", "gb"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  const sent = JSON.parse(lastRequest("/api/scrape").body);
  assert.equal(sent.scrapeMode, "default");
  assert.equal(sent.useProxy, true);
  assert.equal(sent.proxyCountry, "gb");
});

test("--quiet leaves only the result", async () => {
  const r = await run(["scrape", "https://example.com", "-q"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, "");
});

test("-o writes the result to a file", async () => {
  const dir = await freshConfig();
  const out = join(dir, "page.md");
  const r = await run(["scrape", "https://example.com", "-o", out], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(await readFile(out, "utf8"), /Example Domain/);
});

test("a rejected key exits 4, no credits exits 3", async () => {
  const bad = await run(["scrape", "https://example.com"], { env: { SPIDRA_API_KEY: "spd_wrong" } });
  assert.equal(bad.code, 4);
  assert.match(bad.stderr, /didn't accept your API key/);
  const broke = await run(["scrape", "https://example.com"], { env: { SPIDRA_API_KEY: "spd_broke" } });
  assert.equal(broke.code, 3);
  assert.match(broke.stderr, /run out of credits/);
});

test("map prints one URL per line", async () => {
  const r = await run(["map", "https://example.com"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "https://example.com/\nhttps://example.com/pricing\n");
});

test("templates run turns --input values into the types the template wants", async () => {
  const r = await run(
    ["templates", "run", "google-maps-leads", "--input", "query=dentist", "--input", "areas=Lekki, Ikeja", "--input", "maxResults=20", "--estimate"],
    { env: { SPIDRA_API_KEY: GOOD_KEY } }
  );
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /about 40 credits/);
  const sent = JSON.parse(lastRequest("/api/templates/google-maps-leads/estimate").body);
  assert.deepEqual(sent.inputs, { query: "dentist", areas: ["Lekki", "Ikeja"], maxResults: 20 });
});

test("templates run names missing required inputs before calling the API", async () => {
  const r = await run(["templates", "run", "google-maps-leads", "--input", "query=dentist"], { env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Missing required input: areas/);
});

// ---- sign-in --------------------------------------------------------------------------------------------------

test("login without a terminal: --no-input style JSON, then --complete saves a private key file", async () => {
  const configDir = await freshConfig();
  const start = await run(["login"], { configDir });
  assert.equal(start.code, 0, start.stderr);
  const pending = JSON.parse(start.stdout);
  assert.equal(pending.status, "pending");
  assert.equal(pending.userCode, "BCDF-GHJK");
  assert.equal(pending.verificationUriComplete, "https://app.spidra.io/device?code=BCDF-GHJK");
  assert.equal(pending.browserOpened, false);
  assert.match(pending.nextStep, /spidra login --complete/);
  assert.ok(!start.stdout.includes("device-code-secret"), "the device code never appears in output");

  const codeReq = Object.fromEntries(new URLSearchParams(lastRequest("/api/device/code").body));
  assert.equal(codeReq.client_id, "spidra-cli");
  assert.ok(codeReq.device_name);

  const pendingFile = join(configDir, "pending-login.json");
  assert.equal((await stat(pendingFile)).mode & 0o777, 0o600);

  state.tokenReplies = [
    { status: 400, body: { error: "authorization_pending" } },
    { status: 200, body: { access_token: LOGIN_KEY, token_type: "Bearer" } },
  ];
  const done = await run(["login", "--complete"], { configDir });
  assert.equal(done.code, 0, done.stderr);
  const signedIn = JSON.parse(done.stdout);
  assert.equal(signedIn.status, "signed_in");
  assert.equal(signedIn.plan, "Starter");

  const tokenReq = Object.fromEntries(new URLSearchParams(lastRequest("/api/device/token").body));
  assert.equal(tokenReq.grant_type, "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(tokenReq.device_code, "device-code-secret");

  const credsFile = join(configDir, "credentials.json");
  assert.equal((await stat(credsFile)).mode & 0o777, 0o600);
  assert.equal((await stat(configDir)).mode & 0o777, 0o700);
  const saved = JSON.parse(await readFile(credsFile, "utf8"));
  assert.equal(saved.apiKey, LOGIN_KEY);
  assert.equal(saved.source, "login");
  await assert.rejects(stat(pendingFile), { code: "ENOENT" });

  // The saved key is used, and shown masked.
  const acct = await run(["account"], { configDir });
  assert.equal(acct.code, 0, acct.stderr);
  assert.match(acct.stdout, /spd_logi…3210/);
  assert.match(acct.stdout, /4,210 left/);
  assert.ok(!acct.stdout.includes(LOGIN_KEY));

  // Logout deletes that key on Spidra, then locally.
  const out = await run(["logout"], { configDir });
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(state.revoked, [LOGIN_KEY]);
  await assert.rejects(stat(credsFile), { code: "ENOENT" });
  const again = await run(["logout"], { configDir });
  assert.equal(again.code, 0);
  assert.match(again.stderr, /No saved key/);
});

test("a denied sign-in exits 4 and forgets the pending code", async () => {
  const configDir = await freshConfig();
  await run(["login", "--no-input"], { configDir });
  state.tokenReplies = [{ status: 400, body: { error: "access_denied" } }];
  const r = await run(["login", "--complete"], { configDir });
  assert.equal(r.code, 4);
  assert.match(r.stderr, /denied/);
  await assert.rejects(stat(join(configDir, "pending-login.json")), { code: "ENOENT" });
});

test("slow_down makes the CLI wait longer before the next poll", async () => {
  const configDir = await freshConfig();
  await run(["login", "--no-input"], { configDir });
  state.tokenReplies = [
    { status: 400, body: { error: "slow_down", interval: 2 } },
    { status: 200, body: { access_token: LOGIN_KEY, token_type: "Bearer" } },
  ];
  const before = requests.length;
  const started = Date.now();
  const r = await run(["login", "--complete"], { configDir });
  assert.equal(r.code, 0, r.stderr);
  const polls = requests.slice(before).filter(q => q.path === "/api/device/token");
  assert.equal(polls.length, 2);
  // 1 s before the first poll, then at least 6 s (1 + 5) after slow_down.
  assert.ok(Date.now() - started >= 7000, "waited the longer interval");
});

test("Ctrl-C stops at once with exit 130 and keeps the pending sign-in for later", async () => {
  const configDir = await freshConfig();
  await run(["login", "--no-input"], { configDir });
  state.tokenReplies = [];
  const child = spawn(process.execPath, [BIN, "login", "--complete"], {
    env: { PATH: process.env.PATH, SPIDRA_API_URL: apiUrl, SPIDRA_CONFIG_DIR: configDir, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", d => (stderr += d));
  setTimeout(() => child.kill("SIGINT"), 1500);
  const code = await new Promise(resolve => child.on("close", resolve));
  assert.equal(code, 130);
  assert.match(stderr, /Stopped/);
  assert.ok(await stat(join(configDir, "pending-login.json")), "an interrupted sign-in can still be completed");
});

test("--complete with nothing pending is a usage error", async () => {
  const configDir = await freshConfig();
  const r = await run(["login", "--complete"], { configDir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /No sign-in is waiting/);
});

test("login --with-key checks the key, saves it, and logout leaves it alone on Spidra", async () => {
  const configDir = await freshConfig();
  const bad = await run(["login", "--with-key"], { configDir, input: "spd_wrong\n" });
  assert.equal(bad.code, 4);
  await assert.rejects(stat(join(configDir, "credentials.json")), { code: "ENOENT" });

  const ok = await run(["login", "--with-key"], { configDir, input: `${GOOD_KEY}\n` });
  assert.equal(ok.code, 0, ok.stderr);
  const saved = JSON.parse(await readFile(join(configDir, "credentials.json"), "utf8"));
  assert.equal(saved.source, "key");

  const revokedBefore = state.revoked.length;
  const out = await run(["logout"], { configDir });
  assert.equal(out.code, 0);
  assert.equal(state.revoked.length, revokedBefore, "a pasted key is never deleted on Spidra");
  assert.match(out.stderr, /still works/);
});

test("SPIDRA_API_KEY wins over the saved key", async () => {
  const configDir = await freshConfig();
  await writeFile(join(configDir, "credentials.json"), JSON.stringify({ apiKey: "spd_wrong", source: "key", savedAt: "" }));
  const r = await run(["account", "--json"], { configDir, env: { SPIDRA_API_KEY: GOOD_KEY } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).keySource, "env");
  await rm(configDir, { recursive: true, force: true });
});
