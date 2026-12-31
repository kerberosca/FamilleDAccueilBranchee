const SEARCH_RETURN_KEY = "fab.home-nanny.search-return";
const POSTAL_CODE = /^(?:[A-Z][0-9][A-Z])(?:[0-9][A-Z][0-9])?$/;
const ALLOWED_PARAMETERS = new Set(["postalCode", "tags", "deliveryMode", "page"]);

function normalizeSearchReturn(path: string): string | null {
  if (!path.startsWith("/search?") || path.length > 2048 || /[\\\u0000-\u001f]/.test(path)) return null;
  try {
    const url = new URL(path, "https://fab.invalid");
    if (url.origin !== "https://fab.invalid" || url.pathname !== "/search" || url.hash) return null;
    const params = url.searchParams;
    if ([...params.keys()].some((key) => !ALLOWED_PARAMETERS.has(key) || params.getAll(key).length !== 1)) return null;
    const postalCode = (params.get("postalCode") ?? "").replace(/\s+/g, "").toUpperCase();
    const mode = params.get("deliveryMode");
    const page = params.get("page");
    if (!POSTAL_CODE.test(postalCode) || (mode && mode !== "IN_PERSON" && mode !== "REMOTE")) return null;
    if (page && !/^[1-9]\d*$/.test(page)) return null;
    params.set("postalCode", postalCode);
    return `/search?${params.toString()}`;
  } catch {
    return null;
  }
}

export function saveSearchReturn(path: string): void {
  if (typeof window === "undefined") return;
  try {
    const validPath = normalizeSearchReturn(path);
    if (validPath) window.sessionStorage.setItem(SEARCH_RETURN_KEY, validPath);
    else window.sessionStorage.removeItem(SEARCH_RETURN_KEY);
  } catch {
    // Le parcours reste utilisable si le navigateur bloque le stockage de l'onglet.
  }
}

export function getSearchReturn(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.sessionStorage.getItem(SEARCH_RETURN_KEY);
    const validPath = stored ? normalizeSearchReturn(stored) : null;
    if (!validPath) window.sessionStorage.removeItem(SEARCH_RETURN_KEY);
    return validPath;
  } catch {
    return null;
  }
}
