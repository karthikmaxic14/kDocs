import { StorageError } from "./StorageError.js";

/* Today's behaviour as an adapter: drafts in this browser's localStorage.
   Same shape as window.storage, so the editor can't tell the difference. */
export class LocalStorageAdapter {
  constructor({ storage = globalThis.localStorage, prefix = "" } = {}) {
    this.storage = storage;
    this.prefix = prefix;
  }

  async get(key) {
    const value = this.storage?.getItem(this.prefix + key);
    if (value === null || value === undefined) throw new StorageError("notFound");
    return { key, value };
  }

  async set(key, value) {
    try {
      this.storage.setItem(this.prefix + key, value);
    } catch (e) {
      /* Usually the browser's quota: pictures are stored inside the draft. */
      throw new StorageError("quota",
        "This browser's storage is full, so the draft wasn't saved. Export a copy (.docx) to keep your work.", { cause: e });
    }
    return { key, savedAt: new Date().toISOString() };
  }

  async delete(key) {
    this.storage?.removeItem(this.prefix + key);
    return { key, deleted: true };
  }
}
