import { useEffect, useState } from "react";

/* Hash routes, so the app works from any static host with no server rewrites:
     #/            the documents of the current workspace
     #/doc/<id>    one document in the editor
     #/generated   generated files: your generation jobs, by date */
export function parseRoute(hash) {
  if (/^#\/generated\/?$/.test(hash || "")) return { page: "generated" };
  const m = /^#\/doc\/([0-9a-fA-F-]{36})\/?$/.exec(hash || "");
  return m ? { page: "doc", id: m[1].toLowerCase() } : { page: "docs" };
}

export function useRoute() {
  const [hash, setHash] = useState(() => (typeof location !== "undefined" ? location.hash : ""));
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return parseRoute(hash);
}

export function navigate(path) {
  const target = path.startsWith("#") ? path : `#${path}`;
  if (location.hash !== target) location.hash = target;
}
