import { createApiClient, type ApiClientOptions } from "./api-client.ts";

export function createConfiguredApiClient(
    options: Pick<ApiClientOptions, "getToken" | "mockScenario" | "timeoutMs" | "retryReads"> = {},
) {
    const environment = import.meta.env;
    const mode = environment.VITE_API_MODE || "real";
    if (mode !== "real" && mode !== "mock") throw new Error("VITE_API_MODE must be real or mock.");
    return createApiClient({
        ...options,
        mode,
        allowMock: environment.DEV,
        baseUrl: mode === "mock"
            ? environment.VITE_MOCK_API_BASE_URL || "http://127.0.0.1:8010"
            : environment.VITE_API_BASE_URL || window.location.origin,
        mockScenario: options.mockScenario ?? environment.VITE_MOCK_SCENARIO,
    });
}
