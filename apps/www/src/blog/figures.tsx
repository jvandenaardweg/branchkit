import type { ReactNode } from "react";

import { Appear, Dot, Gone, Label, Line, Lit, Picture, round, Wire } from "../home/drawing";
import type { Ink } from "../home/drawing";

/**
 * The drawings in the text of the articles, with the tables and names of the shop. Each is drawn twice, for a phone and for a
 * desktop, so its text is easy to read on both.
 */
interface Size {
  wide: boolean;
  width: number;
  /** How high a row is, how far its text is from the side, and how wide a letter is. */
  row: number;
  pad: number;
  letter: number;
}
const NARROW: Size = { wide: false, width: 358, row: 29, pad: 11, letter: 7.8 };
const WIDE: Size = { wide: true, width: 720, row: 32, pad: 15, letter: 8.4 };

type TextInk = Exclude<Ink, "q">;
interface Row {
  name: string;
  value?: string;
  ink?: TextInk;
  /** The new value, that many seconds later. An old one that differs stays next to it, crossed out in red. */
  change?: { to: string; at: number; ink: TextInk };
}

const middleOf = ({ row }: Size, top: number, index: number) => top + row * (index + 0.5);
/** Where text goes to be in the middle of a row. */
const textAt = (size: Size, top: number, index: number) => middleOf(size, top, index) + 4.8;

const down = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
const across = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;

function Change({ size, right, y, old, to, ink }: { size: Size; right: number; y: number; old: string; to: string; ink: TextInk }) {
  const end = right - (to.length + 1.2) * size.letter;

  return (
    <>
      {old !== to && (
        <>
          <Label x={end} y={y} ink="r" anchor="end">
            {old}
          </Label>
          <path className="r" d={`M${round(end - old.length * size.letter - 2)} ${y - 4.8}H${round(end + 2)}`} />
        </>
      )}
      <Label x={right} y={y} ink={ink} anchor="end">
        {to}
      </Label>
    </>
  );
}

interface ListProps {
  size: Size;
  x: number;
  y: number;
  width: number;
  title: ReactNode;
  /** Without a row, its place stays empty. */
  rows: (Row | undefined)[];
  ink: Ink;
  at?: number;
  /** Without lines between the rows, the text is one piece of code. */
  code?: boolean;
  children?: ReactNode;
}

/** A table, a list or files: a box with a line of text for each. The first line says what it is. */
function List({ size, x, y, width, title, rows, ink, at, code, children }: ListProps) {
  const [left, right] = [x + size.pad, x + width - size.pad];
  const outline = <rect className="tile" x={x} y={y} width={width} height={(rows.length + 1) * size.row} rx={8} />;

  return (
    <>
      {at === undefined ? (
        <g className={ink}>{outline}</g>
      ) : (
        <Lit at={at} ink={ink}>
          {outline}
        </Lit>
      )}
      <path className="q" d={(code ? [""] : rows).map((_, i) => `M${x + 1} ${y + size.row * (i + 1)}h${width - 2}`).join("")} />
      <text x={left} y={textAt(size, y, 0)}>
        {title}
      </text>
      {rows.map((row, i) => {
        if (!row) {
          return null;
        }

        const { name, value = "", ink: textInk, change } = row;
        const base = textAt(size, y, i + 1);

        const old = value && (
          <Label x={right} y={base} anchor="end" ink={textInk}>
            {value}
          </Label>
        );

        return (
          <g key={name}>
            {change && (
              <Appear at={change.at}>
                <rect className={`${change.ink} band`} x={x + 1} y={y + size.row * (i + 1)} width={width - 2} height={size.row} />
              </Appear>
            )}
            <Label x={left} y={base} anchor="start" ink={textInk}>
              {name}
            </Label>
            {change ? <Gone at={change.at}>{old}</Gone> : old}
            {change && (
              <Appear at={change.at}>
                <Change size={size} right={right} y={base} old={value} to={change.to} ink={change.ink} />
              </Appear>
            )}
          </g>
        );
      })}
      {children}
    </>
  );
}

const PRODUCTS = (
  <>
    <tspan className="w">products</tspan> table
  </>
);

const HEAD: Row = { name: "name", value: "price" };
const PENCIL: Row = { name: "Pencil", value: "3.00", ink: "w" };
const NOTEBOOK: Row = { name: "Notebook", value: "15.00", ink: "w" };
const STAPLER: Row = { name: "Stapler", value: "8.00", ink: "w" };
const TAPE: Row = { name: "Tape", value: "2.00", ink: "w" };
/** What `fix-tax` does to the table, and `add-sale`. */
const renamed = (at: number, ink: TextInk): Row[] => [{ ...HEAD, change: { to: "net_price", at, ink } }, NOTEBOOK, STAPLER];

const onSale = (first: number, second: number): Row[] => [
  { ...NOTEBOOK, change: { to: "12.00", at: first, ink: "g" } },
  { ...STAPLER, change: { to: "6.00", at: second, ink: "g" } },
];

/** `fix-tax` renames the column that `add-sale` asks for. */
function SharedDatabase({ size }: { size: Size }) {
  const { wide, width, row } = size;
  const [app, gap, table] = wide ? [236, 68, 380] : [158, 12, 328];
  const [left, right, middle] = [width / 2 - gap / 2 - app, width / 2 + gap / 2, width / 2];
  const top = wide ? 40 : 34;
  const bottom = top + row * 3;
  const under = bottom + (wide ? 58 : 48);
  const [from, to] = [left + app / 2, right + app / 2];

  const asks = (x: number, name: string, ink: TextInk, rows: ListProps["rows"]) => (
    <List size={size} x={x} y={top} width={app} title={<tspan className={ink}>{name}</tspan>} rows={rows} ink={ink} code />
  );

  return (
    <>
      <Wire d={down(from, bottom, middle - 60, under)} ink="w" at={0.3} takes={0.5} />
      {asks(left, "fix-tax", "w", [{ name: "rename price" }, { name: "to net_price" }])}
      <Gone at={1.9}>{asks(right, "add-sale", "w", [{ name: "select price" }, undefined])}</Gone>
      <Dot x={from} y={bottom} ink="w" at={0.3} />
      <Line d={down(middle + 60, under, to, bottom)} ink="r" at={1.4} takes={0.5} />
      <Appear at={1.9}>{asks(right, "add-sale", "r", [{ name: "select price" }, { name: "does not exist", ink: "r" }])}</Appear>
      <List size={size} x={middle - table / 2} y={under} width={table} title={PRODUCTS} rows={renamed(0.85, "w")} ink="w" />
      <Dot x={middle - 60} y={under} ink="w" at={0.8} />
      <Appear at={1.4}>
        <Dot x={middle + 60} y={under} ink="r" />
      </Appear>
      <Appear at={1.9}>
        <Dot x={to} y={bottom} ink="r" />
      </Appear>
      <Label x={middle} y={under + row * 4 + 25} ink="w">
        main
      </Label>
    </>
  );
}

/** A copy for each branch, where only its own change is. */
const COPIES = [
  { name: "add-sale", rows: [HEAD, ...onSale(1.3, 1.5)] },
  { name: "fix-tax", rows: renamed(1.9, "g") },
];

function OwnCopies({ size }: { size: Size }) {
  const height = size.row * 4;
  const table = { size, title: PRODUCTS, width: size.wide ? 262 : 218 };
  const { width } = table;
  const main = { ...table, ink: "w" as const, rows: [HEAD, NOTEBOOK, STAPLER] };

  if (size.wide) {
    const [top, under] = [34, 34 + height + 62];
    const middle = size.width / 2;

    return (
      <>
        <List {...main} x={middle - width / 2} y={top} />
        <Label x={middle + width / 2 + 14} y={top + height / 2 + 5} anchor="start" ink="w">
          main
        </Label>
        {COPIES.map(({ name, rows }, i) => {
          const left = i ? middle + 36 : middle - 36 - width;
          const center = left + width / 2;

          return (
            <g key={name}>
              <Wire d={down(middle, top + height, center, under)} ink="g" at={0.3} takes={0.5} />
              <List {...table} x={left} y={under} ink="g" at={0.8} rows={rows} />
              <Dot x={center} y={under} ink="g" at={0.8} />
              <Label x={center} y={under + height + 25} ink="w" at={0.9}>
                {name}
              </Label>
            </g>
          );
        })}
        <Dot x={middle} y={top + height} ink="w" />
      </>
    );
  }

  // Below each other on a phone, so that the old price fits too.
  const [x, line, first] = [48, 24, 32];
  const middle = first + height / 2;
  const label = { x: x + width + 11, anchor: "start", ink: "w" } as const;

  return (
    <>
      <List {...main} x={x} y={first} />
      <Label {...label} y={middle + 4.8}>
        main
      </Label>
      {COPIES.map(({ name, rows }, i) => {
        const top = first + (i + 1) * (height + 24);
        const to = top + height / 2;
        const wire = `M${x} ${middle}H${line + 10}Q${line} ${middle} ${line} ${middle + 10}V${to - 10}Q${line} ${to} ${line + 10} ${to}H${x}`;

        return (
          <g key={name}>
            <Wire d={wire} ink="g" at={0.3} takes={0.4 + i * 0.2} />
            <List {...table} x={x} y={top} ink="g" at={0.8} rows={rows} />
            <Dot x={x} y={to} ink="g" at={0.7 + i * 0.2} />
            <Label {...label} y={to + 4.8} at={0.9}>
              {name}
            </Label>
          </g>
        );
      })}
      <Dot x={x} y={middle} ink="w" />
    </>
  );
}

/** The two rows that a branch changed go to the dev database, and the others stay as they are. */
function ChangedRows({ size }: { size: Size }) {
  const [side, from, to] = size.wide ? [38, 262, 262] : [10, 134, 180];
  const [top, right] = [size.wide ? 36 : 32, size.width - side - to];
  const under = top + size.row * 5 + 25;

  const changed: Row[] = [
    { name: "Pencil", value: "3.00" },
    { name: "Notebook", value: "12.00", ink: "g" },
    { name: "Stapler", value: "6.00", ink: "g" },
    { name: "Tape", value: "2.00" },
  ];

  return (
    <>
      <List size={size} x={side} y={top} width={from} title={PRODUCTS} ink="g" rows={changed} />
      <List size={size} x={right} y={top} width={to} title={PRODUCTS} ink="w" rows={[PENCIL, ...onSale(0.9, 1.6), TAPE]} />
      {[2, 3].map((index) => {
        const [y, leaves] = [middleOf(size, top, index), index === 2 ? 0.4 : 1.1];

        return (
          <g key={index}>
            <Wire d={`M${side + from} ${y}H${right}`} ink="g" at={leaves} takes={0.5} />
            <Dot x={side + from} y={y} ink="g" />
            <Dot x={right} y={y} ink="g" at={leaves + 0.5} />
          </g>
        );
      })}
      <Label x={side + from / 2} y={under} ink="w">
        add-sale
      </Label>
      <Label x={right + to / 2} y={under} ink="w">
        main
      </Label>
    </>
  );
}

/** The files of a branch, Prisma's own list and the table: the first one misses a migration that the other two have. */
function PrismaCompares({ size }: { size: Size }) {
  const { wide, row } = size;
  const [width, gap, first, top] = wide ? [208, 24, 24, 38] : [158, 12, 15, 32];
  const second = first + width + gap;
  // On a phone the table is below the other two.
  const table = wide ? { x: second + width + gap, y: top, width } : { x: first, y: top + row * 4 + 48, width: 2 * width + gap };
  const [last, lastTop] = [middleOf(size, top, 3), top + row * 3];
  const rows: ListProps["rows"] = [{ name: "…" }, { name: "0004_add_stock", ink: "w" }, undefined];

  const title = (name: string, what: string) => (
    <>
      <tspan className="w">{name}</tspan> {what}
    </>
  );

  return (
    <>
      <List size={size} x={first} y={top} width={width} title={title("add-sale", "files")} ink="w" rows={rows}>
        <Appear at={0.9}>
          <rect className="r dash" x={first + 6} y={lastTop + 5} width={width - 12} height={row - 10} rx={4} />
          <Label x={first + width / 2} y={textAt(size, top, 3)} ink="r">
            missing
          </Label>
        </Appear>
      </List>
      <List size={size} x={second} y={top} width={width} title={title("Prisma’s", "list")} ink="w" rows={rows}>
        <Appear at={0.9}>
          <rect className="r band" x={second + 1} y={lastTop} width={width - 2} height={row} />
        </Appear>
        <Label x={second + size.pad} y={textAt(size, top, 3)} anchor="start" ink="r" at={0.9}>
          0005_rename_price
        </Label>
      </List>
      <List
        size={size}
        {...table}
        title={PRODUCTS}
        ink="w"
        rows={[{ ...HEAD, value: "net_price", change: { to: "net_price", at: 1.7, ink: "r" } }, NOTEBOOK, STAPLER]}
      />
      <Line d={`M${first + width} ${last}H${second}`} ink="r" at={0.5} takes={0.3} />
      <Line
        d={wide ? across(second + width, last, table.x, middleOf(size, top, 1)) : `M${second + width / 2} ${top + row * 4}V${table.y}`}
        ink="r"
        at={1.2}
        takes={0.4}
      />
    </>
  );
}

/** What git puts in a worktree: the code, and not the files that it ignores. */
function NewWorktree({ size }: { size: Size }) {
  const { wide, row } = size;
  const [width, gap, top] = wide ? [262, 84, 38] : [158, 12, 32];
  const [left, right] = [size.width / 2 - gap / 2 - width, size.width / 2 + gap / 2];

  const code: Row[] = [
    { name: "server.js", ink: "w" },
    { name: "package.json", ink: "w" },
  ];

  const ignored = [".env", "node_modules"];

  const folder = (name: string) => (
    <>
      <tspan className="w">{name}</tspan> folder
    </>
  );

  return (
    <>
      <List
        size={size}
        x={left}
        y={top}
        width={width}
        title={folder("shop")}
        ink="w"
        rows={[...code, ...ignored.map((name) => ({ name, ink: "w" as const }))]}
      />
      <List
        size={size}
        x={right}
        y={top}
        width={width}
        title={folder(wide ? "shop-add-sale" : "add-sale")}
        ink="w"
        rows={[...code, undefined, undefined]}
      >
        {ignored.map((name, i) => {
          const at = 1 + i * 0.4;

          return (
            <Appear at={at} key={name}>
              <rect className="r dash" x={right + 6} y={top + row * (i + 3) + 5} width={width - 12} height={row - 10} rx={4} />
              <Label x={right + width / 2} y={textAt(size, top, i + 3)} ink="r">
                {wide ? `no ${name}` : "missing"}
              </Label>
            </Appear>
          );
        })}
      </List>
      {code.map(({ name }, i) => {
        const y = middleOf(size, top, i + 1);

        return (
          <g key={name}>
            <Wire d={`M${left + width} ${y}H${right}`} ink="w" at={0.3 + i * 0.2} takes={0.4} />
            <Dot x={left + width} y={y} ink="w" />
            <Dot x={right} y={y} ink="w" at={0.7 + i * 0.2} />
          </g>
        );
      })}
    </>
  );
}

/** With how high it is on a phone and on a desktop. */
const FIGURES = {
  "shared-database": { Drawing: SharedDatabase, heights: [333, 370] },
  "own-copies": { Drawing: OwnCopies, heights: [454, 400] },
  "changed-rows": { Drawing: ChangedRows, heights: [225, 244] },
  "new-worktree": { Drawing: NewWorktree, heights: [208, 230] },
  "prisma-compares": { Drawing: PrismaCompares, heights: [344, 204] },
} satisfies Record<string, { Drawing: (props: { size: Size }) => ReactNode; heights: [number, number] }>;

/** In an article: `children` says what the drawing shows, for who can't see it too. */
export function Figure({ of, title, children }: { of: keyof typeof FIGURES; title: string; children: ReactNode }) {
  const { Drawing, heights } = FIGURES[of];

  return (
    <figure className="fig not-prose">
      <div className="plate">
        {[NARROW, WIDE].map((size, i) => (
          <Picture size={[size.width, heights[i]]} className={size.wide ? "on-wide" : "on-narrow"} key={size.width}>
            <Drawing size={size} />
          </Picture>
        ))}
      </div>
      <figcaption>
        <p>
          <b>{title}</b>
        </p>
        {children}
      </figcaption>
    </figure>
  );
}
