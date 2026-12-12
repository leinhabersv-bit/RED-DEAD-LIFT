import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { VoiceCoachView } from "./VoiceCoachView.tsx";

const params = new URLSearchParams(window.location.search);
const initialScenario = params.get("scenario") ?? "healthy-athlete";

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <VoiceCoachView initialScenario={initialScenario} />
    </StrictMode>,
);
