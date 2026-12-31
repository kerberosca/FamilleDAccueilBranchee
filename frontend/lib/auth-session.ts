// Les requêtes déjà parties ne peuvent pas remplacer une connexion plus récente.
let version = 0;

export function getAuthSessionVersion(): number {
  return version;
}

export function invalidateAuthSession(): void {
  version += 1;
}
