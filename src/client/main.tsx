import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Chat } from "./Chat";
import { StudioConsole } from "./StudioConsole";
import "./styles.css";

const isStudio = window.location.pathname.startsWith("/studio");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isStudio ? <StudioConsole /> : <Chat />}</StrictMode>
);
