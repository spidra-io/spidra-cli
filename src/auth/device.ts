/**
 * The client half of the OAuth 2.0 Device Authorization Grant (RFC 8628), against Spidra's /api/device endpoints.
 *
 * The CLI asks for a code, the user approves it in the dashboard (where they're already signed in), and the CLI
 * polls until Spidra hands over an API key made for this device. No password or key ever passes through the
 * terminal, and no local web server is needed, so it works the same over SSH and in containers.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { apiBaseUrl } from "../config.js";
import { userAgent } from "../client.js";
import { CliError, EXIT } from "../errors.js";

export const CLIENT_ID = "spidra-cli";
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** RFC 8628 section 3.5: on slow_down, add 5 seconds to every later wait. */
const SLOW_DOWN_STEP = 5;
const REQUEST_TIMEOUT_MS = 15_000;

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

async function postForm(path: string, fields: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return fetch(`${apiBaseUrl()}/api/device${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": userAgent(),
    },
    body: new URLSearchParams(fields).toString(),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

const isNetworkError = (err: unknown) =>
  err instanceof TypeError || (err instanceof Error && (err.name === "TimeoutError" || /fetch failed/i.test(err.message)));

const unreachable = () => new CliError("Couldn't reach Spidra. Check your internet connection and try again.", EXIT.ERROR, undefined, "network_error");

export async function requestDeviceCode(deviceName: string): Promise<DeviceCode> {
  let res: Response;
  try {
    res = await postForm("/code", { client_id: CLIENT_ID, device_name: deviceName });
  } catch (err) {
    if (isNetworkError(err)) throw unreachable();
    throw err;
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.device_code !== "string") {
    const reason = typeof body.error_description === "string" ? body.error_description : `HTTP ${res.status}`;
    throw new CliError(`Spidra couldn't start a sign-in: ${reason}`, EXIT.ERROR, undefined, body.error ?? "login_failed");
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    verificationUriComplete: body.verification_uri_complete ?? body.verification_uri,
    expiresIn: Number(body.expires_in) || 600,
    interval: Number(body.interval) || 5,
  };
}

export type PollOutcome =
  | { status: "approved"; apiKey: string }
  | { status: "pending"; interval: number }
  | { status: "denied" }
  | { status: "expired" };

/** One poll of the token endpoint. Network trouble and server errors come back as "pending" so the caller waits. */
export async function pollOnce(deviceCode: string, interval: number, signal?: AbortSignal): Promise<PollOutcome> {
  let res: Response;
  try {
    res = await postForm("/token", { grant_type: GRANT_TYPE, device_code: deviceCode, client_id: CLIENT_ID }, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    if (isNetworkError(err)) return { status: "pending", interval };
    throw err;
  }
  if (res.status >= 500 || res.status === 429) return { status: "pending", interval: interval + SLOW_DOWN_STEP };

  const body: any = await res.json().catch(() => ({}));
  if (res.ok && typeof body.access_token === "string") return { status: "approved", apiKey: body.access_token };

  switch (body.error) {
    case "authorization_pending":
      return { status: "pending", interval };
    case "slow_down":
      return { status: "pending", interval: Math.max(Number(body.interval) || 0, interval + SLOW_DOWN_STEP) };
    case "access_denied":
      return { status: "denied" };
    case "expired_token":
      return { status: "expired" };
    case "invalid_grant":
      // Unknown or already used: this code can't produce a key any more, so start over.
      return { status: "expired" };
    default:
      throw new CliError(
        `Sign-in failed: ${body.error_description ?? body.error ?? `HTTP ${res.status}`}`,
        EXIT.AUTH,
        undefined,
        body.error ?? "login_failed"
      );
  }
}

/** Polls at the server's pace until the code is approved, denied or expires. */
export async function waitForApproval(
  code: { deviceCode: string; interval: number; expiresAt: number },
  signal?: AbortSignal
): Promise<string> {
  let interval = code.interval;
  while (true) {
    if (Date.now() >= code.expiresAt) throw codeExpired();
    await sleep(interval * 1000, undefined, { signal });
    const outcome = await pollOnce(code.deviceCode, interval, signal);
    if (outcome.status === "approved") return outcome.apiKey;
    if (outcome.status === "denied") {
      throw new CliError("The sign-in was denied in the browser.", EXIT.AUTH, "Run `spidra login` to try again.", "access_denied");
    }
    if (outcome.status === "expired") throw codeExpired();
    interval = outcome.interval;
  }
}

const codeExpired = () =>
  new CliError("The sign-in code expired before it was approved.", EXIT.AUTH, "Run `spidra login` to get a new one.", "expired_token");

/**
 * Asks Spidra to delete a key this CLI's sign-in created (RFC 7009 style: the server answers 200 whatever the key,
 * and only deletes keys the device flow issued). Returns false when Spidra couldn't be reached.
 */
export async function revokeKey(apiKey: string): Promise<boolean> {
  try {
    const res = await postForm("/revoke", { token: apiKey, token_type_hint: "access_token", client_id: CLIENT_ID });
    return res.ok;
  } catch {
    return false;
  }
}
