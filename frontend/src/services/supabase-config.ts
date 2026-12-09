const projectOrigin = /^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/;
const dashboardProject = /^https:\/\/supabase\.com\/dashboard\/project\/([a-z0-9]{20})\/?$/;
const publishableFormat = /^sb_publishable_[A-Za-z0-9_-]{16,}$/;
const jwtFormat = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function legacyRole(token: string): unknown {
    if (!jwtFormat.test(token)) return null;
    try {
        const body = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        return JSON.parse(atob(body))?.role;
    } catch {
        return null;
    }
}

export function containsPrivilegedKey(value: string): boolean {
    if (value.includes("sb_secret_")) return true;
    const tokens = value.match(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? [];
    return tokens.some(token => ["service_role", "supabase_admin"].includes(String(legacyRole(token))));
}

export type BrowserSupabaseConfig =
    | { status: "disabled"; reason: "mock" | "missing" }
    | { status: "invalid"; setting: "VITE_API_MODE" | "VITE_SUPABASE_URL" | "VITE_SUPABASE_PUBLISHABLE_KEY" }
    | { status: "ready"; url: string; publishableKey: string };

export function browserSupabaseConfig(
    mode: string,
    projectUrl?: string,
    key?: string,
): BrowserSupabaseConfig {
    if (mode === "mock") return { status: "disabled", reason: "mock" };
    if (mode !== "real") return { status: "invalid", setting: "VITE_API_MODE" };
    const rawUrl = (projectUrl ?? "").trim();
    const publishableKey = (key ?? "").trim();
    if (!rawUrl && !publishableKey) return { status: "disabled", reason: "missing" };
    const dashboard = dashboardProject.exec(rawUrl);
    const url = dashboard ? "https://" + dashboard[1] + ".supabase.co" : rawUrl.replace(/\/$/, "");
    if (!projectOrigin.test(url)) return { status: "invalid", setting: "VITE_SUPABASE_URL" };
    if (!publishableFormat.test(publishableKey) && legacyRole(publishableKey) !== "anon") {
        return { status: "invalid", setting: "VITE_SUPABASE_PUBLISHABLE_KEY" };
    }
    return { status: "ready", url, publishableKey };
}
