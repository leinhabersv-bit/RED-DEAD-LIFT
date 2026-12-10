import { createApiClient, type ApiClientOptions } from "./api-client.ts";
import { accessTokenExpiry, getConfiguredAuthService } from "./auth.ts";

export function createConfiguredApiClient(
    options: Pick<ApiClientOptions, "getToken" | "mockScenario" | "timeoutMs" | "retryReads"> = {},
) {
    const mode = import.meta.env.VITE_API_MODE || "real";
    if (mode !== "real" && mode !== "mock") throw new Error("VITE_API_MODE must be real or mock.");
    return createApiClient({
        ...options,
        mode,
        mockBaseUrl: import.meta.env.VITE_MOCK_API_BASE_URL,
        getToken: mode === "real" ? async () => {
            const token = options.getToken ? await options.getToken() : await getConfiguredAuthService().getAccessToken();
            return token && accessTokenExpiry(token) > Date.now() / 1000 ? token : null;
        } : undefined,
        allowMock: import.meta.env.DEV,
        baseUrl: mode === "mock"
            ? import.meta.env.VITE_MOCK_API_BASE_URL || "http://127.0.0.1:8010"
            : import.meta.env.VITE_API_BASE_URL || window.location.origin,
        mockScenario: options.mockScenario ?? import.meta.env.VITE_MOCK_SCENARIO,
    });
}
