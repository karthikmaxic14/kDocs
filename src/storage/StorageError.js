/* Errors from document storage adapters.
   - code:        "notFound" | "conflict" | "offline" | "unauthorized" | "forbidden" | "quota" | "server"
   - notFound:    true only when there is simply no draft yet — the editor may
                  start fresh. Any other load error makes the editor stop autosaving,
                  so a real document can't be replaced by the sample text.
   - userMessage: plain words the editor shows in its status note. */
export class StorageError extends Error {
  constructor(code, userMessage = "", details = {}) {
    super(userMessage || code);
    this.name = "StorageError";
    this.code = code;
    this.notFound = code === "notFound";
    this.userMessage = userMessage;
    Object.assign(this, details);
  }
}
