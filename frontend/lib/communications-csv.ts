export type ImportRow = { email: string; firstName: string; source: string; status: string; consentAt?: string };

export function parseContacts(text: string) {
  const lines = text
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/);
  const sep = lines[0].includes(";") ? ";" : ",";
  const fields = (line: string) => {
    const values = [""];
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') {
          values[values.length - 1] += '"';
          i++;
        } else quoted = !quoted;
      } else if (!quoted && line[i] === sep) values.push("");
      else values[values.length - 1] += line[i];
    }
    if (quoted) throw new Error("Guillemets non fermés dans le fichier.");
    return values.map((v) => v.trim());
  };
  if (fields(lines[0]).join(",") !== "email,prenom,source,statut,consentement") {
    throw new Error("En-tête attendu : email,prenom,source,statut,consentement");
  }
  return lines
    .slice(1)
    .filter(Boolean)
    .map((line, index): ImportRow => {
      const cells = fields(line);
      if (cells.length !== 5) throw new Error("Vérifiez les cinq champs de la ligne " + (index + 2));
      const [email, firstName, source, status, consentAt] = cells;
      return { email, firstName, source, status, consentAt: consentAt || undefined };
    });
}

export function exportContacts(
  rows: { email: string; firstName: string; active: boolean; groups: string[]; sources: string[] }[]
) {
  const quote = (v: string) => '"' + (/^[=+@\-\t\r]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"';
  const csv = [
    "Courriel,Prénom,Statut,Provenances,Groupes",
    ...rows.map((r) =>
      [r.email, r.firstName, r.active ? "Actif" : "Retiré", r.sources.join(" / "), r.groups.join(" / ")]
        .map(quote)
        .join(",")
    )
  ];
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "abonnes-fab.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
