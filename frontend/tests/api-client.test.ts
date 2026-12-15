import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { invalidateSession } from "../src/services/sessionInvalidation.ts";
import { createApiClient, type ApiState } from "../src/services/api-client.ts";
import type { ApiError, HealthResponse } from "../src/types/contracts.ts";

const health: HealthResponse = { status: "healthy", service: "safemove-api" };
const authError: ApiError = {
    code: "unauthenticated", message: "Synthetic auth failure", request_id: "00000000-0000-4000-8000-000000000001",
    details: [], retry_after_seconds: null,
};

test("mock uses its synthetic token, scenario header, and loading/result states", async () => {
    const states: ApiState<unknown>[] = [];
    const client = createApiClient({
        mode: "mock", allowMock: true, baseUrl: "http://127.0.0.1:8010/",
        mockScenario: "urgent",
        getToken() { throw new Error("A real token must never be read in mock mode."); },
        fetch: async (url, init) => {
            assert.equal(String(url), "http://127.0.0.1:8010/api/progress?limit=20");
            assert.equal(init?.method, "GET");
            const sent = new Headers(init?.headers);
            assert.equal(sent.get("Authorization"), "Bearer mock-user");
            assert.equal(sent.get("X-SafeMove-Mock-Scenario"), "urgent");
            return Response.json({ items: [], next_cursor: null }, { headers: { "X-SafeMove-Mode": "mock" } });
        },
    });
    const response = await client.request("getProgress", { query: { limit: 20 } }, { onState: s => states.push(s) });
    assert.deepEqual(response, { status: "success", data: { items: [], next_cursor: null } });
    assert.deepEqual(states, [{ status: "loading" }, response]);
});

test("real mode injects auth on protected requests only and parses errors", async () => {
    const auth: (string | null)[] = [];
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid/v1", getToken: () => "unit-test-token",
        mockScenario: "urgent",
        fetch: async (url, init) => {
            const sent = new Headers(init?.headers);
            auth.push(sent.get("Authorization"));
            assert.equal(sent.get("X-SafeMove-Mock-Scenario"), null);
            assert.equal(init?.redirect, "error");
            if (String(url).endsWith("/health")) return Response.json(health);
            assert.equal(String(url), "https://api.example.invalid/v1/api/report/fixture%2Fid");
            return Response.json(authError, { status: 401 });
        },
    });
    assert.deepEqual(await client.request("getHealth", {}), { status: "success", data: health });
    assert.deepEqual(await client.request("getReport", { path: { id: "fixture/id" } }),
        { status: "error", reason: "http", httpStatus: 401, error: authError });
    assert.deepEqual(auth, [null, "Bearer unit-test-token"]);
});

test("GET retries transient failure once, POST is not replayed, and Retry-After is respected", async () => {
    let calls = 0;
    const retryClient = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        fetch: async () => ++calls === 1 ? new Response("down", { status: 503 }) : Response.json(health),
    });
    assert.equal((await retryClient.request("getHealth", {})).status, "success");
    assert.equal(calls, 2);

    calls = 0;
    const unavailable = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        fetch: async (_url, init) => {
            calls++;
            assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
            assert.equal(JSON.parse(String(init?.body)).text, "Synthetic.");
            throw new TypeError("fixture offline");
        },
    });
    assert.deepEqual(await unavailable.request("speak", { body: {
        text: "Synthetic.", session_id: "session", safety_decision_id: "decision",
        language: "en", data_mode: "synthetic",
    } }), { status: "unavailable", reason: "network" });
    assert.equal(calls, 1);

    calls = 0;
    const limited = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        fetch: async () => {
            calls++;
            return new Response("later", { status: 429, headers: { "Retry-After": "30" } });
        },
    });
    assert.deepEqual(await limited.request("getHealth", {}), { status: "unavailable", reason: "http", httpStatus: 429, error: null });
    assert.equal(calls, 1);
});

function delayedFetch(_: URL | RequestInfo, init?: RequestInit): Promise<Response> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json(health)), 250);
        init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
        }, { once: true });
    });
}

test("timeouts and caller cancellations are distinguishable", async () => {
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        retryReads: false, timeoutMs: 20, fetch: delayedFetch,
    });
    assert.deepEqual(await client.request("getHealth", {}), { status: "unavailable", reason: "timeout" });
    const controller = new AbortController();
    const pending = client.request("getHealth", {}, { signal: controller.signal, timeoutMs: 200 });
    controller.abort();
    assert.deepEqual(await pending, { status: "cancelled" });
    assert.deepEqual(await client.request("getHealth", {}, { signal: controller.signal }), { status: "cancelled" });
});

test("mode mismatch and malformed success fail closed", async () => {
    assert.throws(() => createApiClient({ mode: "mock", baseUrl: "http://localhost:8010" }), /explicit development/);
    assert.throws(() => createApiClient({
        mode: "mock", allowMock: true, baseUrl: "https://example.invalid",
    }), /loopback/);
    const real = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        fetch: async () => Response.json(health, { headers: { "X-SafeMove-Mode": "mock" } }),
    });
    assert.deepEqual(await real.request("getHealth", {}), {
        status: "error", reason: "protocol", httpStatus: 200, error: null,
    });
    const mock = createApiClient({
        mode: "mock", allowMock: true, baseUrl: "http://localhost:8010",
        fetch: async () => new Response("not JSON", { headers: { "X-SafeMove-Mode": "mock" } }),
    });
    assert.deepEqual(await mock.request("getHealth", {}), {
        status: "error", reason: "protocol", httpStatus: 200, error: null,
    });
});

test("Vite rejects mock mode for production builds even with a development mode file", () => {
    const build = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--mode", "development"], {
        env: { ...process.env, VITE_API_MODE: "mock" },
        encoding: "utf-8",
        timeout: 30_000,
    });
    assert.ifError(build.error);
    assert.equal(build.status, 1);
    assert.match(build.stderr, /SafeMove mock API mode is development-only/);
});

test("a stale safety response cancels concurrent speech even when transport ignores abort", async () => {
    const held = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    let calls = 0;
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid", getToken: () => "fixture",
        fetch: async () => {
            if (++calls === 1) {
                started.resolve();
                return held.promise;
            }
            return Response.json({ code: "stale_safety" }, { status: 409 });
        },
    });
    const input = { body: { text: "Synthetic.", session_id: "session", safety_decision_id: "decision",
        language: "en", data_mode: "synthetic" } } as const;
    const speech = client.request("speak", input);
    await started.promise;
    assert.equal((await client.request("speak", input)).status, "error");
    held.resolve(Response.json({ text: "Late speech" }));
    assert.deepEqual(await speech, { status: "cancelled" });
    assert.equal(calls, 2);
});

test("withdrawal during token lookup prevents speech dispatch", async () => {
    const token = Promise.withResolvers<string>();
    let calls = 0;
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid", getToken: () => token.promise,
        fetch: async () => { calls++; return Response.json({}); },
    });
    const speech = client.request("speak", { body: {
        text: "Synthetic.", session_id: "session", safety_decision_id: "decision",
        language: "en", data_mode: "synthetic",
    } });
    invalidateSession("consent");
    token.resolve("fixture");
    assert.deepEqual(await speech, { status: "cancelled" });
    assert.equal(calls, 0);
});
