import { cancelPendingGuidance, guidanceSignal, invalidateSession } from "./sessionInvalidation.ts";
import { operations, type OperationInput, type OperationOutput } from "./operations.ts";
import type { ApiError } from "../types/contracts.ts";

export type ApiMode = "mock" | "real";
export type OperationId = keyof OperationInput;

type UnavailableReason = "network" | "timeout" | "http";

export type ApiResult<T> =
    | { status: "success"; data: T }
    | { status: "error"; reason: "http" | "protocol"; httpStatus: number; error: ApiError | null }
    | { status: "unavailable"; reason: UnavailableReason; httpStatus?: number; error?: ApiError | null }
    | { status: "cancelled" };

export type ApiState<T> = { status: "loading" } | ApiResult<T>;

export interface ApiClientOptions {
    mode: ApiMode;
    baseUrl: string;
    allowMock?: boolean;
    mockScenario?: string;
    mockBaseUrl?: string;
    timeoutMs?: number;
    retryReads?: boolean;
    getToken?: () => string | null | undefined | Promise<string | null | undefined>;
    fetch?: typeof fetch;
}

export interface RequestOptions<T> {
    signal?: AbortSignal;
    timeoutMs?: number;
    onState?: (state: ApiState<T>) => void;
}

interface WireInput {
    path?: Record<string, string>;
    query?: Record<string, string | number | undefined>;
    body?: unknown;
}

interface Attempt<T> {
    result: ApiResult<T>;
    retry: boolean;
}

const errorCodes: Record<ApiError["code"], true> = {
    invalid_request: true, unauthenticated: true, forbidden: true, not_found: true,
    conflict: true, payload_too_large: true, validation_failed: true, rate_limited: true,
    internal_error: true, unavailable: true,
};
const guidanceOperations = new Set<OperationId>([
    "getRecommendations", "explainCoaching", "recommendCoaching", "speak", "chat",
]);
const retryableHttp = new Set([429, 502, 503, 504]);
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

function endpoint(url: URL): string {
    return loopbackHosts.has(url.hostname) ? url.protocol + "//loopback:" + url.port : url.origin;
}

function readError(value: unknown): ApiError | null {
    if (!value || typeof value !== "object") return null;
    const error = value as Partial<ApiError>;
    if (
        typeof error.code !== "string" || !Object.hasOwn(errorCodes, error.code) ||
        typeof error.message !== "string" || typeof error.request_id !== "string" ||
        !Array.isArray(error.details) || !error.details.every(
            item => item && typeof item.path === "string" && typeof item.message === "string",
        ) ||
        !(error.retry_after_seconds === null ||
            (Number.isInteger(error.retry_after_seconds) && Number(error.retry_after_seconds) >= 0))
    ) return null;
    return error as ApiError;
}

function checkedTimeout(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
        throw new RangeError("API timeout must be a positive integer in milliseconds.");
    }
    return value;
}

function eligibleForRetry(response: Response, error: ApiError | null): boolean {
    if (!retryableHttp.has(response.status)) return false;
    const hint = response.headers.get("Retry-After");
    if (hint !== null) {
        const value = hint.trim();
        return /^\d+$/.test(value) ? Number(value) === 0 : Date.parse(value) <= Date.now();
    }
    if (error?.retry_after_seconds != null) return error.retry_after_seconds === 0;
    return response.status !== 429;
}

async function resolveToken(getToken: NonNullable<ApiClientOptions["getToken"]>, signal: AbortSignal) {
    signal.throwIfAborted();
    let cancel: () => void = () => {};
    const stopped = new Promise<never>((_, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
    });
    try {
        return await Promise.race([getToken(), stopped]);
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}

export function createApiClient(config: ApiClientOptions) {
    if (config.mode === "mock" && (!config.allowMock || import.meta.env?.PROD)) {
        throw new Error("Mock mode requires an explicit development opt-in.");
    }
    const base = new URL(config.baseUrl);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
        throw new Error("API base URL must be an HTTP(S) URL without credentials, a query, or a fragment.");
    }
    if (config.mode === "mock" && (base.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(base.hostname))) {
        throw new Error("Mock API base URL must use loopback HTTP.");
    }
    if (config.mode === "real" && config.getToken && base.protocol !== "https:" &&
        !loopbackHosts.has(base.hostname)) {
        throw new Error("Authenticated APIs require HTTPS outside loopback.");
    }
    if (config.mode === "real" && config.getToken &&
        endpoint(base) === endpoint(new URL(config.mockBaseUrl || "http://127.0.0.1:8010"))) {
        throw new Error("Authenticated requests cannot use the mock API origin.");
    }
    base.pathname = base.pathname.replace(/\/+$/, "") + "/";
    const defaultTimeout = checkedTimeout(config.timeoutMs ?? 4_000);
    const transport = config.fetch ?? globalThis.fetch.bind(globalThis);

    async function attempt<T>(
        url: URL, init: RequestInit, authenticated: boolean, timeoutMs: number, callerSignal?: AbortSignal,
    ): Promise<Attempt<T>> {
        if (callerSignal?.aborted) return { result: { status: "cancelled" }, retry: false };
        const timeout = AbortSignal.timeout(timeoutMs);
        const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
        try {
            const headers = new Headers(init.headers);
            if (authenticated && config.mode === "real" && config.getToken) {
                const token = await resolveToken(config.getToken, signal);
                signal.throwIfAborted();
                if (!token) {
                    return { result: { status: "error", reason: "http", httpStatus: 401, error: null }, retry: false };
                }
                headers.set("Authorization", "Bearer " + token);
            }
            const response = await transport(url, { ...init, headers, signal });
            signal.throwIfAborted();
            const mockResponse = response.headers.get("X-SafeMove-Mode") === "mock";
            if (mockResponse !== (config.mode === "mock")) {
                return { result: { status: "error", reason: "protocol", httpStatus: response.status, error: null }, retry: false };
            }
            let payload: unknown;
            try {
                payload = await response.json();
            } catch {
                signal.throwIfAborted();
            }
            signal.throwIfAborted();
            if (response.ok) {
                if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
                    return { result: { status: "error", reason: "protocol", httpStatus: response.status, error: null }, retry: false };
                }
                return { result: { status: "success", data: payload as T }, retry: false };
            }
            const error = readError(payload);
            const retry = eligibleForRetry(response, error);
            const status = retryableHttp.has(response.status) ? "unavailable" : "error";
            return { result: { status, reason: "http", httpStatus: response.status, error }, retry };
        } catch {
            if (callerSignal?.aborted) return { result: { status: "cancelled" }, retry: false };
            return { result: { status: "unavailable", reason: timeout.aborted ? "timeout" : "network" }, retry: true };
        }
    }

    return {
        mode: config.mode,
        async request<K extends OperationId>(
            operation: K,
            input: OperationInput[K],
            options: RequestOptions<OperationOutput[K]> = {},
        ): Promise<ApiResult<OperationOutput[K]>> {
            const route = operations[operation];
            const fields = input as WireInput;
            const pathname = route.path.replace(/\{([^}]+)\}/g, (_, key: string) => {
                const value = fields.path?.[key];
                if (!value || value === "." || value === "..") throw new Error("Invalid API path parameter.");
                return encodeURIComponent(value);
            });
            const url = new URL(pathname.slice(1), base);
            for (const [key, value] of Object.entries(fields.query ?? {})) {
                if (value !== undefined) url.searchParams.set(key, String(value));
            }
            const headers = new Headers({ Accept: "application/json" });
            if (route.authenticated && config.mode === "mock") headers.set("Authorization", "Bearer mock-user");
            if (config.mode === "mock" && config.mockScenario) {
                headers.set("X-SafeMove-Mock-Scenario", config.mockScenario);
            }
            const body = fields.body === undefined ? undefined : JSON.stringify(fields.body);
            if (body !== undefined) headers.set("Content-Type", "application/json");
            const init: RequestInit = { method: route.method, headers, body, redirect: "error", credentials: "omit" };
            const timeout = checkedTimeout(options.timeoutMs ?? defaultTimeout);

            const guidance = route.authenticated && config.mode === "real" && guidanceOperations.has(operation);
            // Never cancel a symptom write as a side effect of revoking guidance.
            if (config.mode === "real" && (operation === "recordPain" || operation === "recordInjury" || operation === "putProfile")) {
                cancelPendingGuidance();
            }
            const signal = guidance
                ? AbortSignal.any(options.signal ? [guidanceSignal(), options.signal] : [guidanceSignal()])
                : options.signal;
            options.onState?.({ status: "loading" });
            let outcome = await attempt<OperationOutput[K]>(url, init, route.authenticated, timeout, signal);
            if (outcome.retry && route.method === "GET" && config.retryReads !== false) {
                outcome = await attempt<OperationOutput[K]>(url, init, route.authenticated, timeout, signal);
            }
            if (guidance && signal?.aborted) outcome = { result: { status: "cancelled" }, retry: false };
            if (guidance && outcome.result.status === "error" && outcome.result.reason === "http") {
                if (outcome.result.httpStatus === 401) invalidateSession("expiry");
                if (outcome.result.httpStatus === 409) invalidateSession("revision");
            }
            options.onState?.(outcome.result);
            return outcome.result;
        },
    };
}
