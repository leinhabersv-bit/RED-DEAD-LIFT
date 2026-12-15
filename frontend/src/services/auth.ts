import type { AuthError, Session, SupabaseClient } from "@supabase/supabase-js";

import { cancelPendingGuidance, invalidateSession } from "./sessionInvalidation.ts";
import { getBrowserSupabase } from "./supabase.ts";

type AuthPort = Pick<SupabaseClient["auth"],
    "signUp" | "signInWithPassword" | "signOut" | "getSession" | "onAuthStateChange" |
    "refreshSession" | "resetPasswordForEmail" | "updateUser"
>;

export type AuthState =
    | { status: "authenticated"; userId: string; expiresAt: number }
    | { status: "anonymous" }
    | { status: "disabled" }
    | { status: "unavailable" }
    | { status: "rejected" };

export type AuthResult = AuthState | { status: "confirmation-required" | "accepted" };

const REFRESH_MARGIN = 30; // seconds
const anonymous: AuthState = { status: "anonymous" };
const disabled: AuthState = { status: "disabled" };
const unavailable: AuthState = { status: "unavailable" };
const rejected: AuthState = { status: "rejected" };

function failure(error: AuthError): AuthState {
    const status = error.status;
    return !status || status === 429 || status >= 500 ? unavailable : rejected;
}

// Expiry screening for browser UX only. FastAPI validates identity and every JWT claim it relies on.
export function accessTokenExpiry(token: string): number {
    try {
        const parts = token.split(".");
        if (parts.length !== 3) return 0;
        const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
        const exp = payload?.exp;
        return Number.isSafeInteger(exp) ? exp : 0;
    } catch {
        return 0;
    }
}

function expiresAt(session: Session): number {
    const exp = accessTokenExpiry(session.access_token);
    return Math.min(exp, session.expires_at ?? exp);
}

export function createAuthService(auth?: AuthPort, redirectOrigin?: string) {
    let blocked = false;
    let revision = 0;
    let refreshInFlight: Promise<Session | null> | undefined;
    const listeners = new Set<(state: AuthState, event: string) => void>();
    let subscription: { unsubscribe(): void } | undefined;

    function snapshot(session: Session | null): AuthState {
        if (!session || blocked) return anonymous;
        if (session.user.is_anonymous) return rejected;
        const expiry = expiresAt(session);
        return expiry > Date.now() / 1000
            ? { status: "authenticated", userId: session.user.id, expiresAt: expiry }
            : anonymous;
    }

    // The dashboard needs a synchronous token while mounted. Never retain one
    // beyond the SDK subscription or rely on a background tab timer alone.
    let active: { token: string; until: number } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function clearActive() {
        clearTimeout(timer);
        active = undefined;
    }

    function checkExpiry() {
        if (!active) return;
        clearTimeout(timer);
        const remaining = active.until - Date.now();
        if (remaining > 0) {
            timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
            return;
        }
        invalidateSession("expiry");
        notify(rejected, "SESSION_EXPIRED");
    }

    function notify(state: AuthState, event: string, session?: Session | null): void {
        clearActive();
        if (listeners.size && state.status === "authenticated" && session) {
            active = { token: session.access_token, until: state.expiresAt * 1000 };
            checkExpiry();
            if (!active) return;
        }
        for (const listener of listeners) listener(state, event);
    }

    async function refresh(): Promise<Session | null> {
        if (!auth || blocked) return null;
        if (!refreshInFlight) {
            const current = revision;
            const pending = auth.refreshSession().then(
                ({ data, error }) => !error && current === revision && !blocked ? data.session : null,
                () => null,
            );
            refreshInFlight = pending;
            void pending.finally(() => {
                if (refreshInFlight === pending) refreshInFlight = undefined;
            });
        }
        return refreshInFlight;
    }

    async function authenticate(email: string, password: string, register: boolean): Promise<AuthResult> {
        if (!auth) return disabled;
        const current = ++revision;
        refreshInFlight = undefined;
        try {
            const { data, error } = register
                ? await auth.signUp({ email, password })
                : await auth.signInWithPassword({ email, password });
            if (current !== revision) return anonymous;
            if (error) return failure(error);
            if (!data.session) return register ? { status: "confirmation-required" } : anonymous;
            blocked = false;
            const state = snapshot(data.session);
            notify(state, "SESSION_ESTABLISHED", data.session);
            return state;
        } catch {
            return unavailable;
        }
    }

    async function getSession(): Promise<AuthState> {
        if (!auth) return disabled;
        if (blocked) return anonymous;
        const current = revision;
        try {
            const { data, error } = await auth.getSession();
            if (current !== revision) return anonymous;
            return error ? failure(error) : snapshot(data.session);
        } catch {
            return unavailable;
        }
    }

    async function getAccessToken(): Promise<string | null> {
        if (!auth || blocked) return null;
        const current = revision;
        try {
            const { data, error } = await auth.getSession();
            if (error || !data.session || blocked || current !== revision) return null;
            const session = expiresAt(data.session) <= Date.now() / 1000 + REFRESH_MARGIN
                ? await refresh()
                : data.session;
            return session && current === revision && snapshot(session).status === "authenticated"
                ? session.access_token : null;
        } catch {
            return null;
        }
    }

    return {
        register: (email: string, password: string) => authenticate(email, password, true),
        login: (email: string, password: string) => authenticate(email, password, false),
        async logout(): Promise<AuthState> {
            if (!auth) return disabled;
            blocked = true;
            cancelPendingGuidance();
            ++revision;
            refreshInFlight = undefined;
            notify(anonymous, "LOCAL_SIGN_OUT");
            try {
                const { error } = await auth.signOut({ scope: "local" });
                return error ? failure(error) : anonymous;
            } catch {
                return unavailable;
            }
        },
        getSession,
        onAuthStateChange(listener: (state: AuthState, event: string) => void): () => void {
            if (!auth) {
                listener(disabled, "INITIAL_SESSION");
                return () => {};
            }
            listeners.add(listener);
            if (!subscription) {
                globalThis.document?.addEventListener("visibilitychange", checkExpiry);
                subscription = auth.onAuthStateChange((event, session) => {
                    if (event === "SIGNED_OUT") {
                        cancelPendingGuidance();
                        ++revision;
                        refreshInFlight = undefined;
                    }
                    if (event === "PASSWORD_RECOVERY" && session) {
                        ++revision;
                        blocked = false;
                    }
                    notify(snapshot(session), event, session);
                }).data.subscription;
            } else {
                void getSession().then(state => { if (listeners.has(listener)) listener(state, "INITIAL_SESSION"); });
            }
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) {
                    clearActive();
                    globalThis.document?.removeEventListener("visibilitychange", checkExpiry);
                    subscription?.unsubscribe();
                    subscription = undefined;
                }
            };
        },
        async refreshSession(): Promise<AuthState> {
            if (!auth) return disabled;
            if (blocked) return anonymous;
            const session = await refresh();
            return session ? snapshot(session) : unavailable;
        },
        getAccessToken,
        currentToken(): string | null {
            return active && !blocked && Date.now() < active.until ? active.token : null;
        },
        async requestPasswordReset(email: string, redirectTo: string): Promise<AuthResult> {
            if (!auth) return disabled;
            if (!redirectOrigin) return rejected;
            let callback: URL;
            try {
                callback = new URL(redirectTo, redirectOrigin);
            } catch {
                return rejected;
            }
            if (callback.origin !== redirectOrigin || callback.username || callback.password) return rejected;
            try {
                const { error } = await auth.resetPasswordForEmail(email, { redirectTo: callback.href });
                return error ? failure(error) : { status: "accepted" };
            } catch {
                return unavailable;
            }
        },
        async updatePassword(password: string): Promise<AuthResult> {
            if (!auth) return disabled;
            if (!await getAccessToken()) return rejected;
            try {
                const { error } = await auth.updateUser({ password });
                return error ? failure(error) : { status: "accepted" };
            } catch {
                return unavailable;
            }
        },
    };
}

let configuredAuth: ReturnType<typeof createAuthService> | undefined;

export function getConfiguredAuthService() {
    if (!configuredAuth) {
        const config = getBrowserSupabase();
        configuredAuth = createAuthService(
            config.status === "ready" ? config.client.auth : undefined,
            globalThis.location?.origin,
        );
    }
    return configuredAuth;
}
