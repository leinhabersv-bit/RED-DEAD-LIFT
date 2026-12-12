import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CoachingView } from "./CoachingView.tsx";

const params = new URLSearchParams(window.location.search);
const initialScenario = params.get("scenario") ?? "healthy-athlete";

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <CoachingView initialScenario={initialScenario} />
    </StrictMode>,
);
