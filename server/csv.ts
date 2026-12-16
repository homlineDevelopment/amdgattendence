/** Builds CSV text (with a UTF-8 byte-order mark, so Excel reads the names correctly). */
export function toCsv(rows: string[][]): string {
  let out = "\ufeff";
  for (const row of rows) {
    out += row.map((cell) => (/[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell)).join(",");
    out += "\r\n";
  }
  return out;
}
