import { afterEach, expect, it, vi } from "vitest";
import {
  defaultTownConnection,
  townCredentialKey,
  townRequestURL,
  pairingPrompt,
} from "../web/town-connection";
import { createTownAPI } from "../web/town-api";
import { loadDeployment } from "../web/deployment";

vi.mock("../web/deployment", () => ({
  loadDeployment: vi.fn(async () => ({ mode: "static", apiBase: "" })),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}
function setup() {
  const local = storage(),
    session = storage();
  vi.stubGlobal("location", { origin: "https://site.test" });
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  const fetcher = vi.fn(
    async () =>
      new Response('{"version":"0.3.0"}', {
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  return { local, session, fetcher };
}
it("does not fall back to PRE when a Portal deployment explicitly disables Town", () => {
  expect(() =>
    defaultTownConnection({ mode: "static", apiBase: "", townOrigin: null }, "https://site.test"),
  ).toThrow();
});
it("actually sends Town requests from the default static package with an empty apiBase", async () => {
  const { fetcher } = setup();
  const town = createTownAPI();
  try {
    expect((await town.api.town({ kind: "home" })).ok).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(
      "https://beings.town/api",
      expect.objectContaining({ credentials: "omit" }),
    );
  } finally {
    town.dispose();
  }
});
it("routes custom Town requests without forwarding credentials from another destination", async () => {
  const { session, fetcher } = setup();
  const old = { townOrigin: "https://beings.town", apiBase: "" };
  const next = { townOrigin: "https://custom.test", apiBase: "" };
  session.setItem(
    townCredentialKey(old),
    JSON.stringify({
      token: "old-town-token-1234",
      beingId: "willow",
      display: "Willow",
    }),
  );
  vi.mocked(loadDeployment).mockResolvedValueOnce({ mode: "static", ...next });
  const town = createTownAPI();
  try {
    expect((await town.api.townAuth()).configured).toBe(false);
    expect(await town.api.town({ kind: "bonfire" })).toMatchObject({ok: false, code: "unpaired"});
    expect(fetcher).not.toHaveBeenCalled();
    await town.api.town({ kind: "home" });
    expect(fetcher).toHaveBeenCalledWith(
      "https://custom.test/api",
      expect.objectContaining({ headers: expect.not.objectContaining({ Authorization: expect.anything() }) }),
    );
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain("old-town-token");
  } finally {
    town.dispose();
  }
});
it("keeps the local gateway default and supports cross-domain gateways and pairing prompts", () => {
  const connection = defaultTownConnection(
    { mode: "server", apiBase: "" },
    "https://site.test",
  );
  expect(townRequestURL(connection, "/api")).toBe(
    "https://site.test/town-api/api",
  );
  const other = {
    townOrigin: "https://custom.test",
    apiBase: "https://api.test/gateway",
  };
  expect(townRequestURL(other, "/api/client/stream?token=x")).toBe(
    "https://api.test/gateway/town-api/api/client/stream?token=x",
  );
  expect(pairingPrompt(other)).toContain(
    "POST https://custom.test/api/client/pair",
  );
  expect(pairingPrompt(other)).not.toContain("beings.town");
});
it("sends pairing directly without domain detection or an API connectivity probe", async () => {
  const { fetcher } = setup();
  fetcher.mockImplementation(async () => new Response("{}", { status: 401 }));
  const town = createTownAPI();
  try {
    await town.api.townAuth();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(
      town.api.pairTown({ beingId: "willow", code: "AB3XY9" }),
    ).rejects.toThrow("HTTP 401");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      "https://beings.town/api/client/pair/confirm",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ being_id: "willow", code: "AB3XY9" }),
      }),
    );
  } finally {
    town.dispose();
  }
});

it("pairs through the active Portal session using the Being ID and isolates accounts", async () => {
  const { fetcher } = setup();
  const portalFetch = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response('event: text\ndata: {"text":"AB3XY9"}\n\nevent: message_stop\ndata: {}\n\n', {
      headers: { "Content-Type": "text/event-stream" },
    }),
  );
  const account = {
    api: "https://site.test/v1/me/heart/chat",
    endpoint: "https://site.test/account/first/willow",
    name: "柳树",
    beingId: "willow",
    token: "",
    relaySecret: "",
    portalFetch,
  };
  fetcher.mockResolvedValueOnce(
    Response.json({ ok: true, token: "fixture-town-token-123", being_id: "willow" }),
  );
  const scene = { scene_id: "web-portal-selected", scene_meta: { client: "town-web", scene_label: "当前讨论" } };
  const town = createTownAPI(account, () => scene);
  try {
    expect((await town.api.townAuth()).chatBeing).toBe("willow");
    await town.api.autoPairTown({
      requestId: "11111111-2222-4333-8444-555555555555",
      beingId: "willow",
    });
    expect(portalFetch).toHaveBeenCalledWith(
      account.api + "/api/chat/stream",
      expect.objectContaining({ method: "POST" }),
    );
    const payload = JSON.parse(String(portalFetch.mock.calls[0][1].body));
    expect(payload).toMatchObject(scene);
    expect(payload).not.toHaveProperty("session_id");
    expect(fetcher).toHaveBeenCalledWith(
      "https://beings.town/api/client/pair/confirm",
      expect.objectContaining({ body: JSON.stringify({ being_id: "willow", code: "AB3XY9" }) }),
    );
    expect((await town.api.townAuth()).configured).toBe(true);
  } finally {
    town.dispose();
  }
  const other = createTownAPI({ ...account, endpoint: "https://site.test/account/second/willow" });
  try {
    expect((await other.api.townAuth()).configured).toBe(false);
  } finally {
    other.dispose();
  }
});
