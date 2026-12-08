import "server-only";
import type { Column } from "./xlsx";

// Exportar a CSV (solo admin), con las mismas columnas que el Excel. Quien lo use ya llamó a
// assertPermission("export") y registró log_audit('export'): este módulo solo arma el archivo.
// UTF-8 con BOM para que Excel lea bien los acentos; separador coma y CRLF (RFC 4180).

/** Un texto que empieza con = + - @ lo abriría Excel como fórmula: se antepone un apóstrofo. Los números (+52…) no. */
function safe(text: string): string {
  return /^[=@\t\r]/.test(text) || /^[+-](?![\d\s])/.test(text) ? `'${text}` : text;
}

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const text = typeof v === "number" ? String(v) : safe(v);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv<T>(columns: Column<T>[], rows: T[]): string {
  const lines = [columns.map((c) => cell(c.header)).join(","), ...rows.map((r) => columns.map((c) => cell(c.value(r))).join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}

export const CSV_MIME = "text/csv; charset=utf-8";
