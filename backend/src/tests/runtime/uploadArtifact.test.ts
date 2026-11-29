import fs from "node:fs";
import path from "node:path";
import { uploadArtifact } from "../../runtime/momentum/uploadArtifact";

const selected = fs.readFileSync(path.join(__dirname, "../fixtures/momentum/selected.json"), "utf8");
const base = { baseUrl: "http://x/", token: "secret" };
const reply = (status: number, body = "{}") => jest.fn(async () => new Response(body, { status }));

describe("uploadArtifact", () => {
  it("posts a valid weekly config with the bearer token", async () => {
    const f = reply(201, '{"id":"1"}');
    const r = await uploadArtifact({ ...base, kind: "weekly-config", json: selected, fetchImpl: f as never });
    expect(r.ok).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://x/api/momentum/artifacts/weekly-config");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret");
  });

  it("refuses without calling the server when the token is missing, JSON is bad or invalid", async () => {
    const f = reply(201);
    for (const o of [
      { token: "", json: selected },
      { token: "t", json: "{not json" },
      { token: "t", json: "{}" },
    ]) {
      const r = await uploadArtifact({ ...base, ...o, kind: "weekly-config", fetchImpl: f as never });
      expect(r.ok).toBe(false);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("reports conflicts, rejections and network errors without throwing, never echoing the token", async () => {
    const conflict = await uploadArtifact({ ...base, kind: "weekly-config", json: selected, fetchImpl: reply(409) as never });
    expect(conflict).toMatchObject({ ok: false, status: 409 });
    const denied = await uploadArtifact({ ...base, kind: "weekly-config", json: selected, fetchImpl: reply(401) as never });
    expect(denied.ok).toBe(false);
    const boom = await uploadArtifact({
      ...base,
      kind: "weekly-config",
      json: selected,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as never,
    });
    expect(boom.message).toContain("ECONNREFUSED");
    expect(JSON.stringify([conflict, denied, boom])).not.toContain("secret");
  });
});
