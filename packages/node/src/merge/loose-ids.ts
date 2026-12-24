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
  /** The column holds nothing but such numbers: as a link, it can be followed. */
  direct: boolean;
  example: string;
  /** The tables that the numbers seem to be of. More than one when only the number tells. */
  of: string[];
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
  return [
    name,
    many,
    name.replace(/ies$/, "y"),
    name.replace(/(s|x|ch|sh)es$/, "$1"),
    name.replace(/s$/, ""),
  ];
}

/** `name` in a text, however its words are put together there. */
const inText = (name: string): string => name.split("_").map(escapeRegExp).join("[_-]?");

const NUMBER = /^-?\d+$/;
/** An id, and it does not say of what: `ownerId`, `created_by`. Not `paid`. */
const VAGUE_ID = /(?:_id|[a-z\d]I[dD]|_by|[a-z\d]By)$/;
/** An id that goes with a column like `table_name`, whatever it is called itself. */
const ANY_ROW_ID = /^(?:entity|item|model|object|record|ref|resource|row|subject|target)id$/;
const ANY_TABLE = /^(?:entity|model|object|record|resource|table)(?:name|type)?$/;

type Row = Record<string, string | null>;

/** A table of which rows stay behind. */
interface Stayed {
  ids: Set<string>;
  label: string;
  name: string;
  names: string[];
  /** Finds its ids in a text. */
  written: RegExp;
}

/** What a column is compared with. */
interface Search {
  /** The columns of a table that the user said points at another one, with that one. */
  refs: Map<string, string>;
  stayed: Stayed[];
  /** What a row can be called, of all tables. */
  words: Set<string>;
}

const isIdOf = (column: string, name: string, end = "id"): boolean =>
  flat(column).endsWith(`${flat(name)}${end}`);

/** The column of `table` that says which table the ids in `column` are of: `entity` or `entity_type`, for `entity_id`. */
function typeColumnOf(table: Table, column: string): string | undefined {
  const names = table.columns.map(plain).filter((name) => name !== column);
  const own = flat(column).replace(/id$/, "");
  return (
    names.find(
      (name) =>
        own !== flat(column) &&
        ["", "type", "kind", "table", "model", "class"].some((end) => flat(name) === own + end),
    ) ??
    (ANY_ROW_ID.test(flat(column)) ? names.find((name) => ANY_TABLE.test(flat(name))) : undefined)
  );
}

/** How to tell of which tables a number in a column can be. */
interface Reader {
  /** As in {@link LooseId}. */
  direct: boolean;
  /** By the row that it is in. */
  tablesIn(row: Row): Stayed[];
  /** What `tablesIn` reads in that. */
  typeColumn?: string;
}

function readerOf(table: Table, column: string, { refs, stayed, words }: Search): Reader {
  const parent = refs.get(column);
  if (parent !== undefined) {
    return { direct: false, tablesIn: () => stayed.filter(({ name }) => name === parent) };
  }
  if ([...words].some((word) => isIdOf(column, word))) {
    const named = stayed.filter(({ names }) => names.some((name) => isIdOf(column, name)));
    return { direct: true, tablesIn: () => named };
  }
  const typeColumn = typeColumnOf(table, column);
  if (typeColumn !== undefined) {
    return {
      // The other rows of this one can point at other tables.
      direct: false,
      tablesIn: (row) => {
        // Laravel has `App\Models\Order` in it.
        const type = flat(row[typeColumn]?.match(/\w+$/)?.[0] ?? "");
        return stayed.filter(({ names }) => names.some((name) => flat(name) === type));
      },
      typeColumn,
    };
  }
  return { direct: true, tablesIn: () => (VAGUE_ID.test(column) ? stayed : []) };
}

/** The tables of which `value`, of the column `column` of `row`, has the id of a row that stays behind. */
function tablesOf(value: string, column: string, inRow: Stayed[], stayed: Stayed[]): Stayed[] {
  if (NUMBER.test(value)) {
    return inRow.filter(({ ids }) => ids.has(value));
  }
  const listed = /^\{[-\d,]+\}$/.test(value) ? value.slice(1, -1).split(",") : [];
  return stayed.filter(({ ids, names, written }) => {
    const isList = listed.length > 0 && names.some((name) => isIdOf(column, name, "ids"));
    return (isList ? listed : [...value.matchAll(written)].map((match) => match[1])).some((id) =>
      ids.has(id),
    );
  });
}

export async function findLooseIds(
  target: Client,
  { foreignKeys, tables }: Catalog,
  changes: Iterable<Change>,
  links: Link[],
  rows: RowId[],
): Promise<LooseId[]> {
  if (rows.length === 0) {
    return [];
  }
  const idsPerTable = new Map<string, Set<string>>();
  for (const { id, table } of rows) {
    idsPerTable.set(table, (idsPerTable.get(table) ?? new Set()).add(id));
  }
  const stayed = [...idsPerTable].map(([name, ids]): Stayed => {
    const table = tables.get(name) as Table;
    const names = namesOf(table);
    const called = `(?:${names.map(inText).join("|")})`;
    const written = new RegExp(
      `(?:${called}_?ids?"?\\s*[:=]\\s*\\[?\\s*"?|/${called}/)(\\d+)`,
      "gi",
    );
    return { ids, label: table.label, name, names, written };
  });
  const words = new Set([...tables.values()].flatMap(namesOf));
  const foreign = new Set<Link>(foreignKeys);
  const loose = new Map<string, LooseId>();
  for (const { after, table } of changes) {
    const own = links.filter(({ child }) => child === table.name);
    const refs = new Map(
      own
        .filter((link) => !foreign.has(link))
        .map((link) => [plain(link.childColumns[0]), link.parent]),
    );
    // Postgres sees to those with a foreign key.
    const known = new Set([
      ...own.filter((link) => foreign.has(link)).flatMap((link) => link.childColumns),
      table.counted?.column,
    ]);
    const columns = table.columns.filter(
      (column) =>
        !known.has(column) &&
        /^(integer|bigint|text|character varying|jsonb?)/.test(String(table.types.get(column))),
    );
    if (columns.length === 0) {
      continue;
    }
    const readers = columns.map((column) => ({
      column: plain(column),
      ...readerOf(table, plain(column), { refs, stayed, words }),
    }));
    const types = new Set(readers.map(({ typeColumn }) => typeColumn));
    // The one that says which table it is can have any type.
    const read = table.columns.filter(
      (column) => columns.includes(column) || types.has(plain(column)),
    );
    const found = await queryRows<Row>(
      target,
      `SELECT ${read.map((column) => `${column}::text AS ${column}`).join(", ")} FROM ${after}`,
    );
    for (const row of found) {
      for (const { column, direct, tablesIn } of readers) {
        const value = row[column];
        const of =
          value === null
            ? []
            : tablesOf(value, column, tablesIn(row), stayed).map(({ label }) => label);
        if (value !== null && of.length > 0) {
          const key = JSON.stringify([table.name, column]);
          const before = loose.get(key) ?? {
            column,
            direct: true,
            example: value.slice(0, 80),
            of: [],
            rows: 0,
            table: table.label,
          };
          loose.set(key, {
            ...before,
            direct: before.direct && direct && NUMBER.test(value),
            of: [...new Set([...before.of, ...of])],
            rows: before.rows + 1,
          });
        }
      }
    }
  }
  return [...loose.values()];
}
