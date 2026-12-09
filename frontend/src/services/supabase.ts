import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { browserSupabaseConfig, type BrowserSupabaseConfig } from "./supabase-config.ts";

type BrowserSupabase =
    | Exclude<BrowserSupabaseConfig, { status: "ready" }>
    | { status: "ready"; client: SupabaseClient };

let configured: BrowserSupabase | undefined;

/** Shared browser client for future P3 auth work. Mock mode never creates an SDK client. */
export function getBrowserSupabase(): BrowserSupabase {
    if (configured) return configured;
    const config = browserSupabaseConfig(
        import.meta.env.VITE_API_MODE || "real",
        import.meta.env.VITE_SUPABASE_URL,
        import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    );
    configured = config.status === "ready"
        ? {
            status: "ready",
            client: createClient(config.url, config.publishableKey, {
                auth: { flowType: "pkce" },
                global: {
                    fetch: (input, init) => {
                        const url = new URL(input instanceof Request ? input.url : String(input), config.url);
                        if (url.origin !== config.url || url.username || url.password) {
                            throw new Error("Blocked a Supabase request outside the configured project origin.");
                        }
                        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
                        if (config.publishableKey.startsWith("sb_") &&
                            headers.get("Authorization") === "Bearer " + config.publishableKey) {
                            headers.delete("Authorization");
                        }
                        return fetch(input instanceof Request ? input : url, { ...init, headers, redirect: "error" });
                    },
                },
            }),
        }
        : config;
    return configured;
}
