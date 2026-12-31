import { readFileSync } from "node:fs";
import { join } from "node:path";

export const logoContentId = "logo-fab@familledaccueilbranchee.ca";
export const logoCid = "cid:" + logoContentId;

// Le PNG est livré avec le message individuel. Aucune requête externe du lecteur n’est nécessaire.
export function logoAttachment() {
  return {
    contentId: logoContentId,
    filename: "logo-fab.png",
    contentType: "image/png",
    content: readFileSync(join(__dirname, "assets", "logo-courriel.png"))
  };
}
