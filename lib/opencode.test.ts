import { expect, test } from "bun:test";
import { readCredentials, switchOpenCodeV2 } from "./opencode";

const payload = { accountId: "A", access: "fake-access", refresh: "fake-refresh", expires: 100 };
const native = {
  id: "cred_native", integrationID: "openai", active: false,
  value: { ...payload, type: "oauth", metadata: { accountID: "A" } },
};

test("switches to a native credential without overwriting a newer token", () => {
  let active = false;
  switchOpenCodeV2((args) => {
    if (args[1] === "export") {
      expect(args[2]).toBe("openai");
      return JSON.stringify([{ ...native, active, value: { ...native.value, expires: 200, access: "new" } }]);
    }
    expect(args).toEqual(["auth", "switch", "openai", native.id]);
    active = true;
    return "";
  }, payload);
  expect(active).toBe(true);
});

test("imports via stdin, verifies activation, then retires only old cdx credentials", () => {
  const old = { ...native, id: `cred_cdx_${crypto.randomUUID()}`, active: true };
  let entries = [old, native];
  const actions: string[] = [];
  switchOpenCodeV2((args, input) => {
    actions.push(args[1]);
    expect(args.join(" ")).not.toContain(payload.refresh);
    if (args[1] === "export") return JSON.stringify(entries);
    if (args[1] === "import") {
      const [entry] = JSON.parse(input!);
      expect(entry.value).toEqual({
        type: "oauth", methodID: "chatgpt-browser", metadata: { accountID: "A" },
        access: payload.access, refresh: payload.refresh, expires: 300,
      });
      entries.push(entry);
    } else if (args[1] === "switch") {
      entries = entries.map((entry) => ({ ...entry, active: entry.id === args[3] }));
    } else {
      expect(args).toEqual(["api", "delete", `/api/credential/${old.id}`]);
    }
    return "";
  }, { ...payload, expires: 300 });
  expect(actions).toEqual(["export", "import", "switch", "export", "delete"]);
});

test("rejects a successful CLI exit if the requested account is still inactive", () => {
  const run = () => JSON.stringify([native]);
  expect(() => switchOpenCodeV2(run, payload)).toThrow("did not activate");
});

test("does not include exported secrets in JSON errors", () => {
  expect(() => readCredentials(() => "fake-refresh")).toThrow(/^Unexpected OpenCode auth export format\.$/);
});
