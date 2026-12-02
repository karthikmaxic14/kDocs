import React from "react";
import { createRoot } from "react-dom/client";
import WordDocumentEditor from "../WordDocumentEditor.jsx";
import "../fonts.js";

/* The server's layout page (layout.html). The PDF renderer opens it in headless Chromium
   to lay out documents made through the API, with the very editor people use, so a PDF
   made from the API looks exactly like one made with the Generate button.

   window.kdLayout(job) → { ok: <generation job> } | { error: "a message for the caller" }
     job: { content: "<the document's draft JSON>", data: { kind: "xlsx", base64, sheet } | { kind: "text", text },
            fileName?, fields?, name?, maxRecords? }

   Each page load lays out one job: the renderer opens a fresh page for every job. */
function laidOut(content) {
  return new Promise((resolve) => {
    const storage = {
      get: async (key) => ({ key, value: content }),
      set: async (key) => ({ key, savedAt: new Date().toISOString() }),     // never saves: this is a copy
    };
    const el = document.getElementById("root");
    createRoot(el).render(<WordDocumentEditor storage={storage} docKey="layout" onAutomationReady={resolve} />);
  });
}

/* The app's page frame (index.html), so the editor fills the page the same way. */
const frame = document.createElement("style");
frame.textContent = "html,body,#root{height:100%;margin:0}body{background:#f4f5f8;font-family:ui-sans-serif,system-ui,sans-serif}";
document.head.appendChild(frame);

let used = false;
window.kdLayout = async (job) => {
  if (used) return { error: "This layout page has been used already." };
  used = true;
  try {
    if (typeof job?.content !== "string") return { error: "No document to lay out." };
    const editor = await laidOut(job.content);
    const { content, ...rest } = job;                // eslint-disable-line no-unused-vars
    return { ok: await editor.generate(rest) };
  } catch (e) {
    if (e?.userError) return { error: e.userError };
    console.error(e);
    return { error: "The document couldn't be laid out.", detail: String(e?.message || e).slice(0, 300) };
  }
};
window.kdLayoutReady = true;
