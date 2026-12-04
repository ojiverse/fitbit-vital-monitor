#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";

const SCOPES = [
  "googlehealth.activity_and_fitness.readonly",
  "googlehealth.health_metrics_and_measurements.readonly",
  "googlehealth.sleep.readonly",
  "googlehealth.settings.readonly",
].map((scope) => `https://www.googleapis.com/auth/${scope}`);

class BootstrapInstruction extends Error {}

async function main(): Promise<void> {
  const clientId = process.env.GOOGLE_HEALTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_HEALTH_CLIENT_SECRET;
  if (!clientId || !clientSecret)
    throw new BootstrapInstruction(
      "Set GOOGLE_HEALTH_CLIENT_ID and GOOGLE_HEALTH_CLIENT_SECRET from a Google OAuth Desktop app client.",
    );
  const port = Number(process.env.PORT ?? 48125);
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const verifier = randomBytes(64).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
  }).toString();

  await new Promise<void>((resolve, reject) => {
    let processing = false;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== "/callback") {
        res.writeHead(404).end("Not found");
        return;
      }
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400).end("Invalid state");
        return;
      }
      if (processing) {
        res.writeHead(409).end("Authorization is already being processed");
        return;
      }
      processing = true;
      try {
        const code = url.searchParams.get("code");
        if (!code || url.searchParams.has("error"))
          throw new BootstrapInstruction("Google authorization was denied. Run bootstrap again.");
        const response = await fetch("https://oauth2.googleapis.com/token", {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "authorization_code",
            redirect_uri: redirectUri,
            code,
            code_verifier: verifier,
          }),
        });
        if (!response.ok)
          throw new BootstrapInstruction(`Token exchange failed (HTTP ${response.status}).`);
        const token = (await response.json()) as {
          access_token?: string;
          refresh_token?: string;
          scope?: string;
        };
        if (!token.access_token || !token.refresh_token)
          throw new BootstrapInstruction(
            "Google did not return offline credentials. Revoke the previous consent and authorize again.",
          );
        const granted = new Set((token.scope ?? "").split(" "));
        const missing = SCOPES.filter((scope) => !granted.has(scope));
        for (const scope of missing) console.warn(`Missing consent scope: ${scope}`);
        if (missing.length)
          throw new BootstrapInstruction(
            "Partial consent: authorize all four read-only scopes before continuing.",
          );
        const identity = await fetch("https://health.googleapis.com/v4/users/me/identity", {
          redirect: "error",
          headers: { Authorization: `Bearer ${token.access_token}` },
        });
        if (!identity.ok) {
          // Do not print the identity, upstream message, or body.
          const body = (await identity.json().catch(() => null)) as {
            error?: { details?: Array<{ reason?: string }> };
          } | null;
          if (body?.error?.details?.some((detail) => detail.reason === "ACCOUNT_NOT_LINKED")) {
            throw new BootstrapInstruction(
              "ACCOUNT_NOT_LINKED: Open the Google Health mobile app, link or migrate your Fitbit account to this Google account, then run bootstrap again.",
            );
          }
          throw new BootstrapInstruction(
            `Google Health identity check failed (HTTP ${identity.status}).`,
          );
        }
        const directory = mkdtempSync(join(tmpdir(), "google-health-oauth-"));
        const path = join(directory, "refresh-token");
        writeFileSync(path, token.refresh_token, { mode: 0o600, flag: "wx" });
        console.log("Google Health authorization succeeded. No tokens are printed.");
        console.log("Store the refresh token using stdin, then remove the temporary file:");
        console.log(
          `cf workers secrets update GOOGLE_HEALTH_REFRESH_TOKEN --worker fitbit-vital-monitor --type secret_text < '${path}'`,
        );
        console.log(`rm -- '${path}'`);
        console.log(
          "Store GOOGLE_HEALTH_CLIENT_ID and GOOGLE_HEALTH_CLIENT_SECRET with the same cf command (stdin). Do not put secrets in shell arguments.",
        );
        console.log(
          "Keep the consent screen In production (unverified for personal use); Testing refresh tokens expire after 7 days.",
        );
        res
          .writeHead(200, { "Content-Type": "text/plain" })
          .end("Google Health authorization complete. Return to your terminal.");
        server.close();
        resolve();
      } catch (error) {
        res.writeHead(400).end("Authorization failed. See the terminal for instructions.");
        server.close();
        reject(error);
      }
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(`Authorize Google Health in your browser:\n${authUrl}`);
      const opener =
        platform() === "darwin" ? "open" : platform() === "win32" ? "start" : "xdg-open";
      const child = spawn(opener, [authUrl.toString()], { detached: true, stdio: "ignore" });
      child.on("error", () => {
        /* The URL is printed for manual opening. */
      });
      child.unref();
    });
  });
}
main().catch((error: unknown) => {
  // Unexpected parser/network errors may embed response data. Only print our own instructions.
  console.error(
    error instanceof BootstrapInstruction
      ? error.message
      : "Authorization failed. Check the network and client configuration, then run bootstrap again.",
  );
  process.exitCode = 1;
});
