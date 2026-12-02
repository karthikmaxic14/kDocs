import { LocalStorageAdapter } from "./LocalStorageAdapter.js";
import { ApiStorageAdapter } from "./ApiStorageAdapter.js";

export { LocalStorageAdapter, ApiStorageAdapter };
export { StorageError } from "./StorageError.js";

/* Pick where a document's draft lives:
     createDocumentStorage({ mode: "local" })                        → this browser (today's behaviour)
     createDocumentStorage({ mode: "api", documentId, getAccessToken, onStatus }) → the server
   Hand the result to the editor:
     <WordDocumentEditor key={documentId} storage={adapter} docKey={documentId} onSaveState={…} /> */
export function createDocumentStorage({ mode = "local", ...options } = {}) {
  return mode === "api" ? new ApiStorageAdapter(options) : new LocalStorageAdapter(options);
}
