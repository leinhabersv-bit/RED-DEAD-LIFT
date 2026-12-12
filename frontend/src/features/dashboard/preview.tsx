import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { P4PreviewWorkspace } from "./P4PreviewWorkspace.tsx";

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <P4PreviewWorkspace />
    </StrictMode>,
);
