/**
 * Looks for the numbers of rows that stayed behind in what does come over, where no foreign key says that
 * it is one: a plain number column, JSON, a link. It only warns: nobody but the user can tell whether it is.
 */
import { escapeRegExp } from "@branchkit/core/env-injection";
import type { Client } from "pg";

import { type Catalog, type Link, plain, type Table } from "./catalog";
import type { Change } from "./changes";
import { queryRows } from "./session";
import type { RowId } from "./state";

export interface LooseId {
  column: string;
  /** The column itself says so, and holds nothing else: as a link, it can be followed. */
  direct: boolean;
  example: string;
  /** The table that the number seems to be of. */
  of: string;
  rows: number;
  table: string;
}

const flat = (name: string): string => name.replaceAll("_", "").toLowerCase();

/**
 * What the rows of a table can be called: `orders` and `order`, for a table with either name, as Prisma calls one after a
 * single row, and a link to it still says `/orders/1`. Some are no words at all (`movy`), which does no harm. With an
 * underscore between words.
 */
function namesOf(table: Table): string[] {
  const name = plain(table.name.slice(table.name.lastIndexOf('."') + 1))
    .replaceAll(/(?<=[a-z\d])(?=[A-Z])/g, "_")
    .toLowerCase();
  const many = `${name.replace(/(?<![aeiou])y$/, "ie").replace(/(s|x|ch|sh)$/, "$1e")}s`;
  return [name, many, name.replace(/ies$/, "y"), name.replace(/(s|x|ch|sh)es$/, "$1"), name.replace(/s$/, "")];
}

/** `name` in a text, however its words are put together there. */
const inText = (name: string): string => name.split("_").map(escapeRegExp).join("[_-]?");

/** The numbers in `value`, of the column `column` of `row`, that are written like the id of a row that is called one of `names`. */
function idsIn(value: string, column: string, row: Record<string, string | null>, names: string[]): { direct: boolean; ids: string[] } {
  if (/^-?\d+$/.test(value)) {
    // `order_id`, or `subject_id` next to a `subject_type` that says Order.
    const direct = names.some((name) => flat(column).endsWith(`${flat(name)}id`));
    const typeColumn = Object.keys(row).find((name) => flat(name) === flat(column).replace(/id$/, "type"));
    const type = flat((typeColumn && row[typeColumn]) || "");
    return { direct, ids: direct || names.some((name) => flat(name) === type) ? [value] : [] };
  }
  const name = `(?:${names.map(inText).join("|")})`;
  const written = new RegExp(`(?:${name}_?ids?"?\\s*[:=]\\s*\\[?\\s*"?|/${name}/)(\\d+)`, "gi");
  return { direct: false, ids: [...value.matchAll(written)].map((match) => match[1]) };
}

export async function findLooseIds(
  target: Client,
  { tables }: Catalog,
  changes: Iterable<Change>,
  links: Link[],
  stayed: RowId[]
): Promise<LooseId[]> {
  if (stayed.length === 0) {
    return [];
  }
  const idsPerTable = new Map<string, Set<string>>();
  for (const { id, table } of stayed) {
    idsPerTable.set(table, (idsPerTable.get(table) ?? new Set()).add(id));
  }
  const loose = new Map<string, LooseId>();
  for (const { after, table } of changes) {
    const known = new Set([
      ...links.filter(({ child }) => child === table.name).flatMap(({ childColumns }) => childColumns),
      table.counted?.column,
    ]);
    const columns = table.columns.filter(
      (column) => !known.has(column) && /^(integer|bigint|text|character varying|jsonb?)/.test(String(table.types.get(column)))
    );
    if (columns.length === 0) {
      continue;
    }
    const rows = await queryRows<Record<string, string | null>>(
      target,
      `SELECT ${columns.map((column) => `${column}::text AS ${column}`).join(", ")} FROM ${after}`
    );
    for (const row of rows) {
      for (const column of columns.map(plain)) {
        const value = row[column];
        for (const [name, ids] of value === null ? [] : idsPerTable) {
          const of = tables.get(name) as Table;
          const { direct, ids: hits } = idsIn(value as string, column, row, namesOf(of));
          if (hits.some((id) => ids.has(id))) {
            const key = JSON.stringify([table.name, column, name]);
            const example = (value as string).slice(0, 80);
            const found = loose.get(key) ?? { column, direct, example, of: of.label, rows: 0, table: table.label };
            loose.set(key, { ...found, rows: found.rows + 1 });
          }
        }
      }
    }
  }
  return [...loose.values()];
}
