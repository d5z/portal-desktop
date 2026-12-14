import { afterEach, expect, it, vi } from "vitest";
import {
  readConnection,
  readChatConnection,
  parseWebConnection,
  saveConnection,
  CONNECTION_KEY,
} from "../web/connection";
import { readCredential, writeCredential } from "../web/credential-storage";
import { createTownAPI } from "../web/town-api";

vi.mock("../web/deployment", () => ({
  loadDeployment: async () => ({ mode: "static", apiBase: "" }),
}));
afterEach(() => vi.unstubAllGlobals());
function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => data.clear(),
  };
}
function setup() {
  const local = storage(),
    session = storage();
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  vi.stubGlobal("location", { origin: "https://web.test" });
  return { local, session };
}
it("restores Being after a cold launch and clears it on explicit disconnect", () => {
  const { session, local } = setup();
  const connection = parseWebConnection(
    "https://being.test/willow?token=fixture-token&relay_secret=fixture-relay",
  );
  saveConnection(connection);
  session.clear();
  expect(readConnection()).toEqual(connection);
  saveConnection(null);
  // An older tab must not resurrect its stale session after disconnect.
  session.setItem(CONNECTION_KEY, JSON.stringify(connection));
  expect(readConnection()).toBeNull();
  expect(local.getItem(CONNECTION_KEY)).not.toContain("fixture-token");
});
it("migrates an existing session connection and retains it after session loss", () => {
  const { local, session } = setup();
  const connection = parseWebConnection(
    "https://being.test/willow?token=fixture-token",
  );
  session.setItem(CONNECTION_KEY, JSON.stringify(connection));
  expect(readConnection()).toEqual(connection);
  expect(session.getItem(CONNECTION_KEY)).toBeNull();
  session.clear();
  expect(local.getItem(CONNECTION_KEY)).toBeTruthy();
  expect(readConnection()).toEqual(connection);
});
it("keeps a reloaded chat frame bound to its Being's history and outgoing queue", () => {
  setup();
  const first = parseWebConnection("https://being.test/willow?token=first");
  const second = parseWebConnection("https://being.test/oak?token=second");
  const frame = new URL("https://web.test/conversation.html?revision=original");
  frame.searchParams.set("history_scope", first.endpoint);
  vi.stubGlobal("location", frame);
  saveConnection(first);
  expect(readChatConnection()).toEqual(first);
  saveConnection(second);
  expect(readChatConnection()).toBeNull();
  frame.searchParams.set("history_scope", second.endpoint);
  frame.searchParams.set("chat_cache_scope", first.endpoint);
  expect(readChatConnection()).toBeNull();
  expect(readConnection()).toEqual(second);
});
it("scopes a standalone web chat to the saved Being without putting credentials in the URL", () => {
  setup();
  const connection = parseWebConnection("https://being.test/willow?token=private");
  saveConnection(connection);
  vi.stubGlobal("location", new URL("https://web.test/conversation.html"));
  const replaceState = vi.fn();
  vi.stubGlobal("history", { replaceState });
  expect(readChatConnection()).toEqual(connection);
  const url = new URL(replaceState.mock.calls[0][2]);
  expect(url.searchParams.get("history_scope")).toBe(connection.endpoint);
  expect(url.href).not.toContain("private");
});
it("does not claim to save when persistent storage is unavailable", () => {
  setup();
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceeded");
    },
  });
  expect(() => writeCredential("fixture", { token: "fixture-token" })).toThrow(
    "无法在此设备保存连接",
  );
  expect(readCredential("fixture")).toBeNull();
});
it("restores Town pairing after a cold launch and forgets it on disconnect", async () => {
  const { session } = setup();
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
  let town = createTownAPI();
  try {
    await town.api.saveTownToken("town-fixture-token-1234");
    town.dispose();
    session.clear();
    town = createTownAPI();
    expect((await town.api.townAuth()).configured).toBe(true);
    await town.api.saveTownToken("");
    town.dispose();
    town = createTownAPI();
    expect((await town.api.townAuth()).configured).toBe(false);
  } finally {
    town.dispose();
  }
});
