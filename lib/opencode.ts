import { spawnSync } from "node:child_process";
import { getPaths } from "./paths";
import type { OAuthPayload } from "./types";

type Run = (args: string[], input?: string) => string;
type Credential = {
  id: string;
  integrationID: string;
  active: boolean;
  value: {
    type: string;
    access?: string;
    refresh?: string;
    expires?: number;
    metadata?: { accountID?: string };
  };
};

export const openCodeV2 = (): Run | null => {
  const { openCodeCli } = getPaths();
  if (openCodeCli === null) return null;
  const cli = openCodeCli ?? Bun.which("opencode");
  if (!cli) return null;

  const run: Run = (args, input) => {
    const result = spawnSync(cli, args, { input, encoding: "utf8", timeout: 30_000 });
    // Both CLI output and parse errors can contain OAuth secrets.
    if (result.error || result.status !== 0) {
      throw new Error(`OpenCode ${args.slice(0, 2).join(" ")} failed. Check your OpenCode CLI and service.`);
    }
    return result.stdout;
  };
  const version = run(["--version"]).trim();
  const major = /^(?:opencode\s+)?v?(\d+)\./i.exec(version)?.[1];
  if (major === "1" || major === "0") return null;
  if (major !== "2") throw new Error("Unsupported OpenCode CLI version.");
  return run;
};

export const readCredentials = (run: Run): Credential[] => {
  const raw = run(["auth", "export", "openai"]);
  try {
    const entries = JSON.parse(raw);
    if (Array.isArray(entries) && entries.every((entry) =>
      entry.integrationID === "openai" && typeof entry.id === "string" &&
      typeof entry.active === "boolean" && typeof entry.value?.type === "string"
    )) return entries;
  } catch {
    // Never include raw credentials in diagnostics.
  }
  throw new Error("Unexpected OpenCode auth export format.");
};

export const switchOpenCodeV2 = (run: Run, payload: OAuthPayload): void => {
  const { accountId, access, refresh, expires } = payload;
  const matches = readCredentials(run).filter(({ value }) =>
    value.type === "oauth" && value.metadata?.accountID === accountId
  );
  // OpenCode may have rotated the refresh token independently.
  const existing = matches
    .sort((a, b) => (b.value.expires ?? 0) - (a.value.expires ?? 0))
    .find(({ value }) => (value.expires ?? 0) > expires ||
      (value.access === access && value.refresh === refresh && value.expires === expires));
  if (existing?.active) return;

  const id = existing?.id ?? `cred_cdx_${crypto.randomUUID()}`;
  if (!existing) {
    const entry = {
      id, integrationID: "openai", label: `cdx: ${accountId}`, active: false,
      value: {
        type: "oauth", methodID: "chatgpt-browser", access, refresh, expires,
        metadata: { accountID: accountId },
      },
    };
    run(["auth", "import"], JSON.stringify([entry]));
  }
  run(["auth", "switch", "openai", id]);
  const active = readCredentials(run).find((entry) => entry.active);
  if (active?.id !== id || active.value.metadata?.accountID !== accountId) {
    throw new Error("OpenCode did not activate the requested OpenAI account.");
  }

  // Import skips existing IDs. Retire only superseded cdx entries after verification.
  for (const old of matches) {
    if (old.id !== id && /^cred_cdx_[0-9a-f-]{36}$/.test(old.id)) {
      try {
        run(["api", "delete", `/api/credential/${old.id}`]);
      } catch {
        console.warn("OpenCode switched, but an older cdx credential could not be removed.");
      }
    }
  }
};
