// @vitest-environment jsdom
//
// 0.4.0 reviewer-created topics + the round-handled marker, end to end through
// the pure helpers, the client store and the server handlers.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAnchorSelector,
  newTopicId,
  topicItemsFromMap,
  TOPIC_ID_PREFIX,
} from "../src/client/topics.js";
import { QAStore } from "../src/client/store.js";
import { createQAReviewHandlers } from "../src/server/handlers.js";
import type { QAReviewStorage, StoredVerdictMap, VerdictPatch } from "../src/server/storage.js";

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("topic helpers", () => {
  it("newTopicId is prefixed and distinct", () => {
    const a = newTopicId(1000, () => 0.1);
    const b = newTopicId(1000, () => 0.2);
    expect(a.startsWith(TOPIC_ID_PREFIX)).toBe(true);
    expect(a).not.toBe(b);
  });

  it("topicItemsFromMap keeps only topic rows, oldest first, with their anchor", () => {
    const items = topicItemsFromMap({
      hero: { verdict: "approve" },
      "topic-b": { topic: { title: "Second", createdAt: "2026-12-28T10:00:00Z" } },
      "topic-a": { topic: { title: "First", selector: "#x", createdAt: "2026-12-28T09:00:00Z" }, verdict: "reject" },
    });
    expect(items.map((i) => i.id)).toEqual(["topic-a", "topic-b"]);
    expect(items[0]).toMatchObject({ title: "First", selector: "#x" });
    expect(items[1].selector).toBeUndefined();
  });
});

describe("buildAnchorSelector", () => {
  it("prefers the element's own data-qa / data-testid / stable id", () => {
    document.body.innerHTML = `<div data-qa="hero"></div><button data-testid="save"></button><p id="intro"></p>`;
    expect(buildAnchorSelector(document.querySelector("[data-qa]")!)).toBe('[data-qa="hero"]');
    expect(buildAnchorSelector(document.querySelector("button")!)).toBe('[data-testid="save"]');
    expect(buildAnchorSelector(document.querySelector("p")!)).toBe('[id="intro"]');
  });

  it("ignores React useId-style ids and builds a path from the nearest keyed ancestor", () => {
    document.body.innerHTML = `<section data-qa="table"><div><span>a</span><span id=":r1:">b</span></div></section>`;
    const el = document.getElementById(":r1:")!;
    const sel = buildAnchorSelector(el)!;
    expect(sel.startsWith('[data-qa="table"] > ')).toBe(true);
    expect(document.querySelector(sel)).toBe(el);
  });

  it("falls back to a body path that resolves back to the element", () => {
    document.body.innerHTML = `<main><ul><li>1</li><li>2</li></ul></main>`;
    const li = document.querySelectorAll("li")[1];
    const sel = buildAnchorSelector(li)!;
    expect(document.querySelector(sel)).toBe(li);
  });
});

describe("QAStore with topics", () => {
  it("clearing a topic's verdict keeps the topic (undo of a verdict is not deleting the topic)", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const s = new QAStore({ target: "t" });
    s.persistLocal("topic-1", { topic: { title: "T" }, verdict: "reject", note: "n" });
    s.remove("topic-1");
    expect(s.load()["topic-1"]).toEqual({ topic: { title: "T" }, note: "n", fp: undefined });
    s.persistLocal("hero", { verdict: "approve" });
    s.remove("hero");
    expect(s.load().hero).toBeUndefined();
  });

  it("removeTopic deletes the row and tells the server deleteTopic", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const s = new QAStore({ target: "t" });
    s.persistLocal("topic-1", { topic: { title: "T" } });
    s.removeTopic("topic-1");
    await s.flush();
    expect(s.load()["topic-1"]).toBeUndefined();
    expect(bodies).toContainEqual({ target: "t", itemId: "topic-1", verdict: null, deleteTopic: true });
  });

  it("serverLoad exposes roundHandledAt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, verdicts: {}, roundHandledAt: "2026-12-28T12:00:00.000Z" }), {
            status: 200,
          }),
      ),
    );
    const s = new QAStore({ target: "t" });
    await s.serverLoad();
    expect(s.roundHandledAt).toBe("2026-12-28T12:00:00.000Z");
  });
});

/** In-memory storage with the 0.4.0 semantics of the Postgres adapter. */
function topicStorage(opts: { rounds?: boolean } = {}) {
  const rows = new Map<string, StoredVerdictMap>();
  const rounds = new Map<string, string>();
  const bucket = (site: string, target: string) => {
    const k = `${site}|${target}`;
    if (!rows.has(k)) rows.set(k, {});
    return rows.get(k)!;
  };
  let clock = Date.parse("2026-12-28T10:00:00.000Z");
  const now = () => new Date((clock += 1000)).toISOString();
  const storage: QAReviewStorage = {
    async getState(site, target) {
      return structuredClone(bucket(site, target));
    },
    async upsertState(site, target, itemId, patch: VerdictPatch) {
      const b = bucket(site, target);
      const prev = b[itemId] ?? {};
      b[itemId] = {
        ...prev,
        ...(patch.verdict !== undefined ? { verdict: patch.verdict, verdictAt: now() } : null),
        ...(patch.note !== undefined ? { note: patch.note ?? undefined } : null),
        ...(patch.fp !== undefined ? { fp: patch.fp ?? undefined } : null),
        ...(patch.topic
          ? {
              topic: {
                title: patch.topic.title,
                selector: patch.topic.selector ?? undefined,
                createdAt: prev.topic?.createdAt ?? now(),
                createdBy: prev.topic?.createdBy ?? patch.topic.createdBy ?? undefined,
              },
            }
          : null),
      };
    },
    async deleteState(site, target, itemId) {
      const b = bucket(site, target);
      const e = b[itemId];
      if (e?.topic) b[itemId] = { topic: e.topic, note: e.note, fp: e.fp };
      else delete b[itemId];
    },
    async deleteTopic(site, target, itemId) {
      delete bucket(site, target)[itemId];
    },
    async invalidateState() {},
    async insertSession() {
      return { id: "s1" };
    },
    async listSessions() {
      return [];
    },
    ...(opts.rounds === false
      ? null
      : {
          async markRoundHandled(site: string, target: string) {
            const at = now();
            rounds.set(`${site}|${target}`, at);
            return at;
          },
          async getRoundHandledAt(site: string, target: string) {
            return rounds.get(`${site}|${target}`) ?? null;
          },
        }),
  };
  return storage;
}

const post = (body: unknown) =>
  new Request("http://x/api/qa/state", { method: "POST", body: JSON.stringify(body) });
const get = (target: string) => new Request(`http://x/api/qa/state?target=${encodeURIComponent(target)}`);

describe("handlers: topics", () => {
  const authorize = async () => ({ reviewer: "Arty" });

  it("creates a topic, returns it in GET state with its creator, and keeps it through a verdict undo", async () => {
    const h = createQAReviewHandlers({ site: "s", authorize, storage: topicStorage() });
    const r = await h.statePOST(
      post({ target: "t", itemId: "topic-1", topic: { title: " Spacing is off ", selector: "#row" }, note: "fix" }),
    );
    expect(r.status).toBe(200);
    let state = await (await h.stateGET(get("t"))).json();
    expect(state.verdicts["topic-1"].topic).toMatchObject({ title: "Spacing is off", selector: "#row", createdBy: "Arty" });
    expect(state.verdicts["topic-1"].note).toBe("fix");
    expect(state.verdicts["topic-1"].codename).toBeTruthy();

    await h.statePOST(post({ target: "t", itemId: "topic-1", verdict: "reject" }));
    await h.statePOST(post({ target: "t", itemId: "topic-1", verdict: null })); // undo the verdict
    state = await (await h.stateGET(get("t"))).json();
    expect(state.verdicts["topic-1"].topic.title).toBe("Spacing is off");
    expect(state.verdicts["topic-1"].verdict).toBeUndefined();

    await h.statePOST(post({ target: "t", itemId: "topic-1", verdict: null, deleteTopic: true }));
    state = await (await h.stateGET(get("t"))).json();
    expect(state.verdicts["topic-1"]).toBeUndefined();
  });

  it("rejects a topic without a title", async () => {
    const h = createQAReviewHandlers({ site: "s", authorize, storage: topicStorage() });
    const r = await h.statePOST(post({ target: "t", itemId: "topic-1", topic: { title: "  " } }));
    expect(r.status).toBe(400);
  });

  it("the session snapshot keeps the custom flag and anchor of topic rows", async () => {
    const inserted: unknown[] = [];
    const storage = { ...topicStorage(), insertSession: async (_s: string, sess: unknown) => (inserted.push(sess), { id: "x" }) };
    const h = createQAReviewHandlers({ site: "s", authorize, storage });
    await h.submitPOST(
      new Request("http://x/api/qa/submit", {
        method: "POST",
        body: JSON.stringify({
          target: "t",
          results: [
            { id: "hero", title: "Hero", verdict: "approve" },
            { id: "topic-1", title: "Mine", verdict: "reject", note: "n", custom: true, selector: "#row" },
          ],
        }),
      }),
    );
    const rows = (inserted[0] as { results: Array<Record<string, unknown>> }).results;
    expect(rows[0].custom).toBeUndefined();
    expect(rows[1]).toMatchObject({ id: "topic-1", custom: true, selector: "#row", verdict: "reject" });
  });
});

describe("handlers: round-handled marker", () => {
  const authorize = async () => ({ reviewer: "fix-agent" });

  it("an agent marks the round handled; GET state returns roundHandledAt", async () => {
    const h = createQAReviewHandlers({ site: "s", authorize, storage: topicStorage() });
    let state = await (await h.stateGET(get("t"))).json();
    expect(state.roundHandledAt).toBeNull();
    const r = await h.statePOST(post({ target: "t", roundHandled: true }));
    const body = await r.json();
    expect(body.ok).toBe(true);
    state = await (await h.stateGET(get("t"))).json();
    expect(state.roundHandledAt).toBe(body.roundHandledAt);
  });

  it("a verdict's verdictAt and the marker order deterministically", async () => {
    const h = createQAReviewHandlers({ site: "s", authorize, storage: topicStorage() });
    await h.statePOST(post({ target: "t", itemId: "hero", verdict: "reject", fp: "aa" }));
    await h.statePOST(post({ target: "t", roundHandled: true }));
    const state = await (await h.stateGET(get("t"))).json();
    expect(Date.parse(state.roundHandledAt)).toBeGreaterThan(Date.parse(state.verdicts.hero.verdictAt));
  });

  it("a storage without round support answers 501 and GET stays backwards compatible", async () => {
    const h = createQAReviewHandlers({ site: "s", authorize, storage: topicStorage({ rounds: false }) });
    expect((await h.statePOST(post({ target: "t", roundHandled: true }))).status).toBe(501);
    const state = await (await h.stateGET(get("t"))).json();
    expect(state.ok).toBe(true);
    expect(state.roundHandledAt).toBeNull();
  });
});
