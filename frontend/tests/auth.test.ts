import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "@supabase/supabase-js";

import { createApiClient } from "../src/services/api-client.ts";
import { createAuthService, type AuthState } from "../src/services/auth.ts";

const subject = "00000000-0000-4000-8000-000000000001";
const goodExpiry = Math.ceil(Date.now() / 1000) + 300;

function session(exp: number, metadataExpiry = exp): Session {
    const header = Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url");
    return {
        access_token: [header, Buffer.from(JSON.stringify({ exp })).toString("base64url"), "fixture"].join("."),
        expires_at: metadataExpiry,
        user: { id: subject },
    } as Session;
}

function mockAuth(initial: Session | null) {
    let current = initial;
    let listener: ((event: string, session: Session | null) => void) | undefined;
    const calls = { refresh: 0, logout: 0, recovery: 0, update: 0 };
    const port = {
        async getSession() { return { data: { session: current }, error: null }; },
        async signUp() { return { data: { session: null }, error: null }; },
        async signInWithPassword() {
            current = session(goodExpiry);
            listener?.("SIGNED_IN", current);
            return { data: { session: current }, error: null };
        },
        async refreshSession() {
            calls.refresh++;
            current = session(goodExpiry);
            return { data: { session: current }, error: null };
        },
        async signOut() {
            calls.logout++;
            current = null;
            listener?.("SIGNED_OUT", null);
            return { error: null };
        },
        async resetPasswordForEmail() {
            calls.recovery++;
            return { error: null };
        },
        async updateUser() {
            calls.update++;
            return { error: null };
        },
        onAuthStateChange(callback: typeof listener) {
            listener = callback;
            callback?.("INITIAL_SESSION", current);
            return { data: { subscription: { unsubscribe() { listener = undefined; } } } };
        },
    };
    const service = () => createAuthService(port as unknown as Parameters<typeof createAuthService>[0], "https://app.example.invalid");
    return { port, service, calls };
}

test("registration, login, session state, subscription and logout expose no access token", async () => {
    const { service, calls } = mockAuth(null);
    const auth = service();
    const states: AuthState[] = [];
    const off = auth.onAuthStateChange(state => states.push(state));
    assert.deepEqual(await auth.register("fixture@example.invalid", "synthetic input"), { status: "confirmation-required" });
    assert.deepEqual(await auth.login("fixture@example.invalid", "synthetic input"), {
        status: "authenticated", userId: subject, expiresAt: goodExpiry,
    });
    assert.equal((await auth.getSession()).status, "authenticated");
    const local = await auth.getAccessToken();
    assert.ok(local);
    assert.ok(!JSON.stringify(states).includes(local));
    assert.deepEqual(await auth.logout(), { status: "anonymous" });
    assert.equal(await auth.getAccessToken(), null);
    assert.equal(calls.logout, 1);
    assert.deepEqual(states.at(-1), { status: "anonymous" });
    off();
    const count = states.length;
    await auth.login("fixture@example.invalid", "synthetic input");
    assert.equal(states.length, count);
});

test("JWT expiry overrides stale session metadata and refresh is shared across concurrent reads", async () => {
    const { service, port, calls } = mockAuth(session(100, goodExpiry));
    const auth = service();
    assert.deepEqual(await auth.getSession(), { status: "anonymous" });
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const originalRefresh = port.refreshSession;
    port.refreshSession = async () => {
        await gate;
        return originalRefresh();
    };
    const a = auth.getAccessToken();
    const b = auth.getAccessToken();
    release();
    const fresh = await Promise.all([a, b]);
    assert.deepEqual(fresh, [session(goodExpiry).access_token, session(goodExpiry).access_token]);
    assert.equal(calls.refresh, 1);
});

test("refresh failure fails closed and logout invalidates in-flight token work", async () => {
    const { service, port } = mockAuth(session(100));
    const auth = service();
    const original = port.refreshSession;
    port.refreshSession = async () => { throw new Error("private provider diagnostic"); };
    assert.equal(await auth.getAccessToken(), null);
    assert.deepEqual(await auth.refreshSession(), { status: "unavailable" });

    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    port.refreshSession = async () => {
        await gate;
        return original();
    };
    const pending = auth.getAccessToken();
    await Promise.resolve();
    await auth.logout();
    release();
    assert.equal(await pending, null);
    assert.equal(await auth.getAccessToken(), null);
});

test("recovery accepts same-origin targets and missing credentials leave the service disabled", async () => {
    const { service, calls } = mockAuth(session(goodExpiry));
    const auth = service();
    assert.deepEqual(await auth.requestPasswordReset("fixture@example.invalid", "https://other.example.invalid/reset"), { status: "rejected" });
    assert.deepEqual(await auth.requestPasswordReset("fixture@example.invalid", "/reset"), { status: "accepted" });
    assert.deepEqual(await auth.updatePassword("synthetic input"), { status: "accepted" });
    assert.deepEqual([calls.recovery, calls.update], [1, 1]);
    const mock = createAuthService();
    assert.deepEqual(await mock.getSession(), { status: "disabled" });
    assert.equal(await mock.getAccessToken(), null);
    assert.deepEqual(await mock.login("fixture@example.invalid", "synthetic input"), { status: "disabled" });
});

test("protected requests wait for a fresh token and missing sessions send nothing", async () => {
    const { service, port } = mockAuth(session(100));
    const auth = service();
    let requests = 0;
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid", getToken: auth.getAccessToken,
        fetch: async (_url, init) => {
            requests++;
            assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + session(goodExpiry).access_token);
            return Response.json({ items: [], next_cursor: null });
        },
    });
    assert.equal((await client.request("getProgress", {})).status, "success");
    await auth.logout();
    port.refreshSession = async () => { throw new Error("fixture unreachable"); };
    assert.deepEqual(await client.request("getProgress", {}), {
        status: "error", reason: "http", httpStatus: 401, error: null,
    });
    assert.equal(requests, 1);
});

test("cancellation during token acquisition prevents transport and bearer requires HTTPS off loopback", async () => {
    const controller = new AbortController();
    const client = createApiClient({
        mode: "real", baseUrl: "https://api.example.invalid",
        getToken: () => new Promise(() => {}),
        fetch: async () => { assert.fail("cancelled request was sent"); },
    });
    const pending = client.request("getProgress", {}, { signal: controller.signal });
    controller.abort();
    assert.deepEqual(await pending, { status: "cancelled" });
    assert.throws(() => createApiClient({
        mode: "real", baseUrl: "http://non-local.example.invalid", getToken: async () => null,
    }), /HTTPS/);
    assert.throws(() => createApiClient({
        mode: "real", baseUrl: "http://localhost:8010", getToken: async () => null,
    }), /mock API origin/);
});

test("expiry clears the dashboard token and notifies mounted views without another SDK event", t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 });
    const auth = mockAuth(session(102, 500)).service();
    const events: string[] = [];
    const off = auth.onAuthStateChange((state, event) => events.push(event + ":" + state.status));
    assert.ok(auth.currentToken());
    t.mock.timers.tick(2000);
    assert.equal(auth.currentToken(), null);
    assert.deepEqual(events, ["INITIAL_SESSION:authenticated", "SESSION_EXPIRED:rejected"]);
    off();
});

test("anonymous Supabase identities cannot supply a dashboard token", async () => {
    const guest = session(goodExpiry);
    guest.user.is_anonymous = true;
    const auth = mockAuth(guest).service();
    const off = auth.onAuthStateChange(state => assert.equal(state.status, "rejected"));
    assert.equal(auth.currentToken(), null);
    assert.equal(await auth.getAccessToken(), null);
    off();
});

test("last unsubscribe releases the cached token and expiry timer", () => {
    const auth = mockAuth(session(goodExpiry)).service();
    const off = auth.onAuthStateChange(() => {});
    assert.ok(auth.currentToken());
    off();
    assert.equal(auth.currentToken(), null);
});
