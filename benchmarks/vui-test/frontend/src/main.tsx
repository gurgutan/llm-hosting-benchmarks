import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { EventPage } from "./features/event/EventPage";
import { isEventPage, loadEvent } from "./features/event/transfer";
import { AuthGate, useAuth } from "./features/auth/AuthGate";
import { App } from "./App";
import "./styles.css";
import "./features/workspace/workspace.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element is missing");
}

function ProtectedContent() {
  const { snapshot } = useAuth();
  return isEventPage(window.location.hash)
    ? <EventPage event={loadEvent(snapshot?.session_id ?? null)} /> : <App />;
}

createRoot(root).render(
  <StrictMode>
    <AuthGate>
      <ProtectedContent />
    </AuthGate>
  </StrictMode>,
);
