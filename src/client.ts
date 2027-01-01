import { SpidraClient } from "spidra";
import { apiBaseUrl, resolveApiKey, type KeySource } from "./config.js";
import { notSignedIn } from "./errors.js";
import { VERSION } from "./version.js";

/**
 * The coding agent running the CLI, when it says so in the environment. Used only to label runs in the user's own
 * Logs ("CLI · Claude Code"); nothing else about the machine is sent.
 */
export function agentName(): string | null {
  if (process.env.CLAUDECODE === "1") return "claude-code";
  return null;
}

/** "spidra-cli/0.1.0" or "spidra-cli/0.1.0 (claude-code)". The backend reads it to label the run's source. */
export function clientHeader(): string {
  const agent = agentName();
  return agent ? `spidra-cli/${VERSION} (${agent})` : `spidra-cli/${VERSION}`;
}

export const userAgent = () => `${clientHeader()} node/${process.versions.node} ${process.platform}`;

/** fetch with the CLI's own client header in place of the SDK's. */
const cliFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("X-Spidra-Client", clientHeader());
  headers.set("User-Agent", userAgent());
  return fetch(input, { ...init, headers });
};

export function makeClient(apiKey: string): SpidraClient {
  return new SpidraClient({ apiKey, baseUrl: `${apiBaseUrl()}/api`, fetch: cliFetch });
}

/** A client for the signed-in user, or exit code 4 with a hint to sign in. */
export async function requireClient(): Promise<{ client: SpidraClient; key: KeySource }> {
  const key = await resolveApiKey();
  if (!key) throw notSignedIn();
  return { client: makeClient(key.apiKey), key };
}
