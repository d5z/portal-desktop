import { afterEach, expect, it, vi } from "vitest";
import {
  readConnection,
  readChatConnection,
  parseWebConnection,
  saveConnection,
  CONNECTION_KEY,
} from "../web/connection";
import { readCredential, writeCredential } from "../web/credential-storage";
import { createTownAPI, savedTownName } from "../web/town-api";
import { townCredentialKey } from "../web/town-connection";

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

it("keeps direct Town pairings across Being switches and refreshed chat tokens", async () => {
  setup();
  const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const willow = parseWebConnection("https://being.test/willow?token=fixture-a");
  const oak = parseWebConnection("https://being.test/oak?token=fixture-b");
  saveConnection(willow);
  let town = createTownAPI(willow);
  try {
    await town.api.saveTownToken("fixture-willow-town-token");
    town.dispose();
    saveConnection(oak);
    town = createTownAPI(oak);
    expect((await town.api.townAuth()).configured).toBe(false);
    expect(await town.api.town({kind:"inbox"})).toMatchObject({ok:false,code:"unpaired"});
    await town.api.saveTownToken("fixture-oak-town-token");
    town.dispose();
    const next = parseWebConnection("https://being.test/willow?token=changed");
    saveConnection(next);
    town = createTownAPI(next);
    expect((await town.api.townAuth()).configured).toBe(true);
    await town.api.town({kind:"inbox"});
    expect(fetcher).toHaveBeenLastCalledWith(
      "https://beings.town/api/messages?with=received",
      expect.objectContaining({ headers: expect.objectContaining({Authorization: "Bearer fixture-willow-town-token"}) }),
    );
  } finally {
    town.dispose();
  }
});

it("never claims an unscoped legacy pairing by name across direct endpoints", async () => {
  setup();
  const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const target = { townOrigin: "https://beings.town", apiBase: "" };
  const shared = townCredentialKey(target);
  const legacy = { token: "fixture-legacy-token", beingId: "willow", display: "Willow" };
  writeCredential(shared, legacy);
  saveConnection(parseWebConnection("https://first.test/willow?token=fixture-a"));
  const other = parseWebConnection("https://second.test/willow?token=fixture-b");
  const town = createTownAPI(other);
  try {
    expect(savedTownName(target, other)).toBe("");
    expect((await town.api.townAuth()).configured).toBe(false);
    expect(readCredential(townCredentialKey(target, other.endpoint))).toBeNull();
    expect(readCredential(shared)).toEqual(legacy);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    town.dispose();
  }
});

it("does not restore a stale shared pairing after an endpoint is explicitly unpaired", async () => {
  const { local, session } = setup();
  const fetcher = vi.fn(async () => new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const target = { townOrigin: "https://beings.town", apiBase: "" };
  const willow = parseWebConnection("https://being.test/willow?token=fixture-a");
  const other = parseWebConnection("https://other.test/willow?token=fixture-b");
  const current = townCredentialKey(target, willow.endpoint);
  const shared = townCredentialKey(target);
  const otherKey = townCredentialKey(target, other.endpoint);
  const legacy = { token: "fixture-legacy-token", beingId: "willow", display: "Legacy" };
  const separate = { ...legacy, token: "fixture-other-token", display: "Other" };
  writeCredential(shared, legacy);
  writeCredential(otherKey, separate);
  writeCredential(current, { ...legacy, token: "fixture-current-token", display: "Current" });
  saveConnection(willow);
  let town = createTownAPI(willow);
  try {
    expect((await town.api.townAuth()).display).toBe("Current");
    await town.api.saveTownToken("");
    town.dispose();
    expect(local.getItem(current)).toBe("null");
    session.setItem(current, JSON.stringify(legacy));
    fetcher.mockClear();
    expect(savedTownName(target, willow)).toBe("");
    town = createTownAPI(willow);
    expect((await town.api.townAuth()).configured).toBe(false);
    expect((await town.api.town({ kind: "inbox" })).ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(readCredential(shared)).toEqual(legacy);
    expect(readCredential(otherKey)).toEqual(separate);
  } finally {
    town.dispose();
  }
});

it("does not save a pending manual token after the Town instance is disposed", async () => {
  setup();
  const willow = parseWebConnection("https://being.test/willow?token=fixture");
  const town = createTownAPI(willow);
  const pending = town.api.saveTownToken("fixture-pending-token");
  town.dispose();
  await expect(pending).rejects.toThrow();
  expect(readCredential("town-web:town")).toBeNull();
});
