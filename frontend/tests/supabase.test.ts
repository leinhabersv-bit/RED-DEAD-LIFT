import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

import { browserSupabaseConfig } from "../src/services/supabase-config.ts";

const ref = "abcdefghijklmnopqrst";
const origin = "https://" + ref + ".supabase.co";
const publishable = "sb_" + "publishable_" + "synthetic_fixture_public";
const secret = "sb_" + "secret_" + "synthetic_fixture_backend_canary";
const adaptionCanary = "fixture-adaption-" + "backend-only";
const elevenCanary = "fixture-eleven-" + "backend-only";

function legacy(role: string) {
    return "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".fake";
}

test("browser settings accept only hosted project endpoints and public keys", () => {
    assert.deepEqual(browserSupabaseConfig("real", "https://supabase.com/dashboard/project/" + ref, publishable), {
        status: "ready", url: origin, publishableKey: publishable,
    });
    assert.equal(browserSupabaseConfig("real", origin + "/", legacy("anon")).status, "ready");
    for (const url of [origin + "@example.invalid", origin + "/rest/v1", origin + "?key=value", "http://" + ref + ".supabase.co"]) {
        assert.deepEqual(browserSupabaseConfig("real", url, publishable), { status: "invalid", setting: "VITE_SUPABASE_URL" });
    }
    for (const key of [secret, legacy("service_role"), "", "unknown"]) {
        assert.deepEqual(browserSupabaseConfig("real", origin, key), {
            status: "invalid", setting: "VITE_SUPABASE_PUBLISHABLE_KEY",
        });
    }
});

test("mock disables browser Supabase and real mode accommodates missing settings", () => {
    assert.deepEqual(browserSupabaseConfig("mock"), { status: "disabled", reason: "mock" });
    assert.deepEqual(browserSupabaseConfig("mock", origin, publishable), { status: "disabled", reason: "mock" });
    assert.deepEqual(browserSupabaseConfig("real"), { status: "disabled", reason: "missing" });
    assert.deepEqual(browserSupabaseConfig("invalid", origin, publishable), { status: "invalid", setting: "VITE_API_MODE" });
});

function viteBuild(root: string, extra: Record<string, string>) {
    return spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", root, "--config", "vite.config.ts"], {
        env: {
            ...process.env, VITE_API_MODE: "real", VITE_SUPABASE_URL: origin,
            VITE_SUPABASE_PUBLISHABLE_KEY: publishable, ...extra,
        },
        encoding: "utf-8",
        timeout: 30_000,
    });
}

test("Vite rejects secrets in browser variables without logging them", () => {
    for (const extra of [
        { VITE_SUPABASE_SECRET_KEY: secret },
        { VITE_SUPABASE_PUBLISHABLE_KEY: secret },
        { VITE_API_BASE_URL: "https://example.invalid/" + legacy("service_role") },
    ] as Record<string, string>[]) {
        const result = viteBuild(".", extra);
        assert.ifError(result.error);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Backend-only Supabase credentials are forbidden/);
        assert.ok(!result.stderr.includes(secret));
        assert.ok(!result.stderr.includes(legacy("service_role")));
    }
});

test("Vite rejects provider credentials in public variables and redacts its error", () => {
    for (const extra of [
        { VITE_ADAPTION_API_KEY: adaptionCanary },
        { VITE_ELEVENLABS_API_KEY: elevenCanary },
        { ELEVENLABS_API_KEY: elevenCanary, VITE_API_BASE_URL: "https://example.invalid/" + elevenCanary },
        { VITE_API_BASE_URL: "https://example.invalid/" + "pt_" + "live_" + "syntheticIdentifier" },
    ] as Record<string, string>[]) {
        const result = viteBuild(".", extra);
        assert.ifError(result.error);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Backend-only AI provider credentials are forbidden/);
        assert.ok(!result.stderr.includes(adaptionCanary));
        assert.ok(!result.stderr.includes(elevenCanary));
        assert.ok(!result.stderr.includes("syntheticIdentifier"));
    }
});

test("a compiled browser entry exposes the publishable key and excludes backend and unlisted values", () => {
    const root = mkdtempSync(join(resolve("."), "node_modules", "safemove-browser-"));
    const unlisted = "fixture-unlisted-browser-canary";
    try {
        writeFileSync(join(root, "index.html"), '<script type="module" src="/fixture.ts"></script>');
        const client = relative(root, resolve("src/services/supabase.ts")).split(sep).join("/");
        const auth = relative(root, resolve("src/services/auth.ts")).split(sep).join("/");
        writeFileSync(join(root, "fixture.ts"), [
            'import { getBrowserSupabase } from "' + client + '";',
            'import { getConfiguredAuthService } from "' + auth + '";',
            "Object.assign(globalThis, { getBrowserSupabase, getConfiguredAuthService, environment: import.meta.env });",
        ].join("\n"));
        const result = viteBuild(root, {
            VERCEL: '1', VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '',
            SUPABASE_URL: origin, SUPABASE_PUBLISHABLE_KEY: publishable,
            SUPABASE_SECRET_KEY: secret, VITE_UNLISTED_FIXTURE: unlisted,
            ADAPTION_API_KEY: adaptionCanary, ELEVENLABS_API_KEY: elevenCanary,
            VITE_POSE_WASM_URL: '/pose-fixture/wasm',
            VITE_POSE_MODEL_URL: '/pose-fixture/pose.task',
            VITE_POSE_DELEGATE: 'GPU',
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        const assets = join(root, "dist", "assets");
        const output = readdirSync(assets).filter(file => file.endsWith(".js"))
            .map(file => readFileSync(join(assets, file), "utf-8")).join("\n");
        assert.ok(output.includes(publishable));
        assert.ok(output.includes('/pose-fixture/wasm'));
        assert.ok(output.includes('/pose-fixture/pose.task'));
        assert.ok(/["'\x60]GPU["'\x60]/.test(output), "The browser build includes the configured pose delegate");
        assert.ok(!output.includes(secret));
        assert.ok(!output.includes(unlisted));
        assert.ok(!output.includes(adaptionCanary));
        assert.ok(!output.includes(elevenCanary));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("Vercel refuses mixed Supabase projects and privileged keys in public settings", () => {
    for (const runtime of [
        { SUPABASE_URL: "https://zyxwvutsrqponmlkjihg.supabase.co", SUPABASE_PUBLISHABLE_KEY: publishable },
        { SUPABASE_URL: origin, SUPABASE_PUBLISHABLE_KEY: secret },
    ]) {
        const result = viteBuild(".", { VERCEL: "1", ...runtime });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /matching Supabase project URLs/);
        assert.ok(!result.stderr.includes(secret));
    }
});
