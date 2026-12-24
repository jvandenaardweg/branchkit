import type { ReactNode } from "react";

import { AGENTS } from "./agents";
import {
  Appear,
  AppWindow,
  Dash,
  Database,
  DatabaseTile,
  Dot,
  Gone,
  Icon,
  IconTile,
  Label,
  Line,
  Lit,
  Move,
  PACE,
  Picture,
  Tile,
  Tip,
  Wake,
  Wire,
} from "./drawing";

/* ---------- Under the title: one dev database, a copy for every branch, and that branch's app on it ---------- */

const SPOTS = [
  { app: "pricing", x: 330, y: 122, side: -1, at: 0.4 },
  { app: "emails", x: 910, y: 122, side: 1, at: 0.7 },
  { app: "search", x: 330, y: 348, side: -1, at: 1 },
  { app: "invoices", x: 910, y: 348, side: 1, at: 1.3 },
] as const;

function OverviewWide() {
  return (
    <Picture size={[1240, 470]} className="wide" first>
      <Dash d="M620 0V141M620 382V470M-144 235H526M714 235H1384M330 0V70M330 210V296M330 436V470M910 0V70M910 210V296M910 436V470" />
      {SPOTS.map(({ app, x, y, side, at }) => {
        const [start, near, far, page] = [620 + side * 94, x - side * 52, x + side * 52, x + side * 158];
        return (
          <g key={app}>
            <Wire
              d={`M${start} 235C${start + side * 92} 235 ${near - side * 92} ${y} ${near} ${y}H${page}`}
              ink="g"
              at={at}
              takes={405 / PACE}
            />
            <AppWindow app={app} x={page + side * 118} y={y} width={236} height={154} at={at + 1.25} />
            <DatabaseTile x={x} y={y} size={104} ink="g" at={at + 0.6} />
            <Dot x={near} y={y} ink="g" at={at + 0.6} />
            <Dot x={far} y={y} ink="g" at={at + 0.9} />
            <Dot x={page} y={y} ink="g" at={at + 1.25} />
            <Label x={x} y={y + 78} ink="w" at={at + 0.7}>
              {app}
            </Label>
          </g>
        );
      })}
      <DatabaseTile x={620} y={235} size={188} ink="w" />
      <Dot x={526} y={235} ink="w" />
      <Dot x={714} y={235} ink="w" />
      <Label x={620} y={363} ink="w">
        dev database
      </Label>
    </Picture>
  );
}

function OverviewNarrow() {
  return (
    <Picture size={[358, 470]} className="narrow" first>
      <Dash d="M179 0V30M0 92H117M328 92H358" />
      {(
        [
          { app: "pricing", x: 90, at: 0.4, labelX: 77, anchor: "end" },
          { app: "emails", x: 268, at: 0.8, labelX: 281, anchor: "start" },
        ] as const
      ).map(({ app, x, at, labelX, anchor }) => (
        <g key={app}>
          <Wire d={`M179 154C179 204 ${x} 170 ${x} 220V372`} ink="g" at={at} takes={277 / PACE} />
          <AppWindow app={app} x={x} y={440} width={150} height={136} at={at + 0.85} />
          <DatabaseTile x={x} y={266} size={92} ink="g" at={at + 0.4} />
          <Dot x={x} y={220} ink="g" at={at + 0.4} />
          <Dot x={x} y={312} ink="g" at={at + 0.7} />
          <Dot x={x} y={372} ink="g" at={at + 0.85} />
          <Label x={labelX} y={346} ink="w" at={at + 0.5} anchor={anchor}>
            {app}
          </Label>
        </g>
      ))}
      <DatabaseTile x={179} y={92} size={124} ink="w" />
      <Dot x={179} y={154} ink="w" />
      <Label x={253} y={88} ink="w" anchor="start">
        dev
      </Label>
      <Label x={253} y={107} ink="w" anchor="start">
        database
      </Label>
    </Picture>
  );
}

export const Overview = () => (
  <>
    <OverviewWide />
    <OverviewNarrow />
  </>
);

/* ---------- The problem and the solution: the same three branches, and what is under them ---------- */

const BRANCHES = [
  { name: "pricing", x: 82 },
  { name: "search", x: 206 },
  { name: "emails", x: 330 },
];

/** A branch: its name over a square with the branch icon. */
const Branch = ({ name, x }: { name: string; x: number }) => (
  <g className="w">
    <Label x={x} y={62} ink="w">
      {name}
    </Label>
    <rect className="tile" x={x - 20} y={80} width={40} height={40} rx={3} />
    <Icon name="branch" x={x} y={100} size={31} ink="w" />
  </g>
);

/** The same branch, once it has stopped working. */
const BrokenBranch = ({ name, x, at }: { name: string; x: number; at: number }) => (
  <Appear at={at}>
    <Label x={x} y={62} ink="r">
      {name}
    </Label>
    <g className="r">
      <rect className="tile" x={x - 20} y={80} width={40} height={40} rx={3} />
      <path d={`M${x - 7} 93l14 14M${x + 7} 93l-14 14`} />
    </g>
  </Appear>
);

export function CodePerBranch() {
  return (
    <Picture size={[412, 280]}>
      {BRANCHES.map(({ name, x }, i) => (
        <g key={name}>
          <Branch name={name} x={x} />
          <Wire d={`M${x} 120V185`} ink="w" at={0.2 + i * 0.15} takes={0.4} />
          <Icon name="file" x={x} y={204} size={53} ink="w" at={0.55 + i * 0.15} />
        </g>
      ))}
    </Picture>
  );
}

/** Pricing changes something in the database, and that breaks the other two. */
export function SharedDatabase() {
  return (
    <Picture size={[412, 280]}>
      {BRANCHES.map(({ name, x }, i) => {
        const end = 206 + (i - 1) * 12;
        const down = `M${x} 120C${x} 162 ${end} 140 ${end} 186`;
        const breaks = 1.6 + i * 0.15;
        const before = (
          <>
            <Branch name={name} x={x} />
            <Wire d={down} ink="w" at={0.2 + i * 0.15} takes={0.4} />
          </>
        );
        return i === 0 ? (
          <g key={name}>
            {before}
            <Tip d={down} at={1.25} takes={0.4} />
          </g>
        ) : (
          <g key={name}>
            <Gone at={breaks + 0.8}>{before}</Gone>
            <Line d={`M${end} 186C${end} 140 ${x} 162 ${x} 120`} ink="r" at={breaks} takes={0.4} />
            <BrokenBranch name={name} x={x} at={breaks + 0.35} />
          </g>
        );
      })}
      <Gone at={2}>
        <Database x={206} y={204} width={42} ink="w" at={0.6} />
      </Gone>
      <Appear at={1.55}>
        <Database x={206} y={204} width={42} ink="r" />
      </Appear>
    </Picture>
  );
}

export function DatabasePerBranch() {
  return (
    <Picture size={[412, 280]}>
      {BRANCHES.map(({ name, x }, i) => (
        <g key={name}>
          <Branch name={name} x={x} />
          <Wire d={`M${x} 120V185`} ink="w" at={0.2 + i * 0.15} takes={0.4} />
          <Database x={x} y={204} width={42} ink="w" at={0.6 + i * 0.15} />
        </g>
      ))}
    </Picture>
  );
}

/* ---------- init, new, run. On wide screens one line runs through all three. ---------- */

export function InitPicture() {
  return (
    <Picture size={[412, 206]}>
      <Dash d="M0 92H62M104 0V50M104 162V206M300 0V50M300 162V206" />
      <Wire d="M146 92H258" ink="w" at={0.3} takes={112 / PACE} />
      <Wire d="M342 92H412" ink="g" at={0.9} takes={70 / PACE} />
      <DatabaseTile x={104} y={92} size={84} ink="w" />
      <DatabaseTile x={300} y={92} size={84} ink="w" at={0.6} />
      <Dot x={146} y={92} ink="w" />
      <Dot x={258} y={92} ink="w" at={0.6} />
      <Dot x={342} y={92} ink="g" at={0.85} />
      <Label x={104} y={158}>
        dev database
      </Label>
      <Label x={300} y={158} at={0.7}>
        copy
      </Label>
    </Picture>
  );
}

export function NewPicture() {
  return (
    <Picture size={[412, 206]}>
      <Dash d="M206 0V50M206 162V206" />
      <Wire d="M0 92H412" ink="g" takes={412 / PACE} />
      <DatabaseTile x={206} y={92} size={84} ink="g" at={0.5} />
      <Dot x={164} y={92} ink="g" at={0.5} />
      <Dot x={248} y={92} ink="g" at={0.75} />
      <Label x={206} y={158} ink="w" at={0.6}>
        pricing
      </Label>
    </Picture>
  );
}

export function RunPicture() {
  return (
    <Picture size={[412, 206]}>
      <Dash d="M314 92H412" />
      <Wire d="M0 92H106" ink="g" takes={106 / PACE} />
      <AppWindow app="pricing" x={210} y={92} width={208} height={136} at={0.3} />
      <Dot x={106} y={92} ink="g" at={0.3} />
      <Label x={210} y={184} ink="w" at={0.4}>
        your app
      </Label>
    </Picture>
  );
}

/* ---------- Check, diff, merge: a picture for each. On wide screens they play one after the other. ---------- */

/** The running app turns out to be on the branch's database, not on the dev database. The line goes around the place of the check mark, which comes last. */
export function CheckPicture() {
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 118H26M98 0V60M98 176V250M330 0V24M366 60H412M366 176H412" />
      <Wire d="M170 118C193.8 118 208.2 110 220.2 99.9" ink="g" at={0.3} takes={0.17} />
      <Wire d="M220.2 99.9A16 16 0 0 1 243.8 78.1" ink="g" at={0.47} takes={0.16} />
      <Wire d="M220.2 99.9A16 16 0 0 0 243.8 78.1" ink="g" at={0.47} takes={0.16} />
      <Wire d="M243.8 78.1C255.8 68 270.2 60 294 60" ink="g" at={0.63} takes={0.17} />
      <AppWindow app="pricing" x={98} y={118} width={144} height={116} />
      <DatabaseTile x={330} y={60} size={72} ink="g" at={0.8} />
      <DatabaseTile x={330} y={176} size={72} ink="q" />
      <Dot x={170} y={118} ink="g" at={0.2} />
      <Dot x={294} y={60} ink="g" at={0.8} />
      <Line d="M225 89.5l5 5 9-10" ink="g" at={1.05} takes={0.35} />
      <Label x={98} y={204} ink="w">
        your app
      </Label>
      <Label x={330} y={118} ink="w" at={0.9}>
        pricing
      </Label>
      <Label x={330} y={234}>
        dev database
      </Label>
    </Picture>
  );
}

const PRODUCTS: { name: string; price: string; mark?: { sign: "-" | "+"; ink: "r" | "g"; at: number } }[] = [
  { name: "Pencil", price: "3.00" },
  { name: "Notebook", price: "12.00", mark: { sign: "-", ink: "r", at: 0.4 } },
  { name: "Notebook", price: "15.00", mark: { sign: "+", ink: "g", at: 1.1 } },
  { name: "Stapler", price: "8.00", mark: { sign: "+", ink: "g", at: 1.3 } },
];
const LAST = { name: "Tape", price: "2.00" };

interface ProductProps {
  name: string;
  price: string;
  y: number;
  ink?: "w" | "r" | "g";
  left?: number;
  right?: number;
}
function Product({ name, price, y, ink, left = 76, right = 360 }: ProductProps) {
  return (
    <>
      <Label x={left} y={y} ink={ink} anchor="start">
        {name}
      </Label>
      <Label x={right} y={y} ink={ink} anchor="end">
        {price}
      </Label>
    </>
  );
}

/** What's in the table's first line. It says that this is a table, because the other names in these pictures are branches. */
const TableName = ({ x, y }: { x: number; y: number }) => (
  <text x={x} y={y}>
    <tspan className="w">products</tspan> table
  </text>
);

/** A table in the branch's database, with the rows that the branch changed marked the way git does it. It gets longer for the new ones: the last row moves down. */
export function DiffPicture() {
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 125H36M376 125H412M206 0V20" />
      <path className="g tile" d="M36 172V28A8 8 0 0 1 44 20H368A8 8 0 0 1 376 28V172" />
      <path className="q" d="M37 52h338M37 82h338M37 112h338M37 142h338" />
      <g className="bare">
        <TableName x={52} y={41} />
        {PRODUCTS.map(({ name, price, mark }, i) => {
          const top = 52 + 30 * i;
          const product = { name, price, y: top + 20 };
          if (!mark) {
            return <Product key={price} {...product} />;
          }
          const { sign, ink, at } = mark;
          return (
            <g key={price}>
              {sign === "-" && (
                <Gone at={at}>
                  <Product {...product} />
                </Gone>
              )}
              <Appear at={at}>
                <rect className={`${ink} band`} x={37} y={top} width={338} height={30} />
                <Label x={52} y={product.y} ink={ink} anchor="start">
                  {sign}
                </Label>
                <Product {...product} ink={ink} />
              </Appear>
            </g>
          );
        })}
        <Move at={0.8} from={[0, -60]}>
          <rect className="patch" x={34} y={172} width={344} height={100} />
          <Dash d="M206 202V312" />
          <path className="g" d="M36 172V194A8 8 0 0 0 44 202H368A8 8 0 0 0 376 194V172" />
          <path className="q" d="M37 172H375" />
          <Product {...LAST} y={192} />
        </Move>
      </g>
      <Label x={206} y={234} ink="w">
        pricing
      </Label>
    </Picture>
  );
}

/** The two rows that diff shows in green go into the dev database. Its other rows, in white, stay. It gets longer for the new one, like in diff. */
export function MergePicture() {
  const place = { left: 188, right: 376 };
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 126H30M66 0V90M66 162V250M392 126H412M282 0V28" />
      <Wire d="M102 126C140 126 134 110 172 110" ink="g" at={0.3} takes={73 / PACE} />
      <Wire d="M102 126C140 126 134 142 172 142" ink="g" at={1.1} takes={73 / PACE} />
      <DatabaseTile x={66} y={126} size={72} ink="g" />
      <Dot x={102} y={126} ink="g" />
      <path className="w tile" d="M172 158V36A8 8 0 0 1 180 28H384A8 8 0 0 1 392 36V158" />
      <path className="q" d="M172 62h220M172 94h220M172 126h220" />
      <g className="bare">
        <TableName x={188} y={50} />
        <Product {...place} name="Pencil" price="3.00" y={83} ink="w" />
        <Gone at={0.55}>
          <Product {...place} name="Notebook" price="12.00" y={115} ink="w" />
        </Gone>
        <Appear at={0.55}>
          <rect className="g band" x={173} y={94} width={218} height={32} />
          <Product {...place} name="Notebook" price="15.00" y={115} ink="g" />
        </Appear>
        <Appear at={1.35}>
          <rect className="g band" x={173} y={126} width={218} height={32} />
          <Product {...place} name="Stapler" price="8.00" y={147} ink="g" />
        </Appear>
        <Move at={0.6} from={[0, -32]}>
          <rect className="patch" x={170} y={158} width={224} height={34} />
          <path className="w" d="M172 158V182A8 8 0 0 0 180 190H384A8 8 0 0 0 392 182V158" />
          <path className="q" d="M172 158H392" />
          <Product {...place} {...LAST} y={179} ink="w" />
        </Move>
      </g>
      <Dot x={172} y={110} ink="g" at={0.55} />
      <Dot x={172} y={142} ink="g" at={1.35} />
      <Label x={66} y={186} ink="w">
        pricing
      </Label>
      <Label x={282} y={224} ink="w">
        dev database
      </Label>
    </Picture>
  );
}

/* ---------- Three agents: one line that runs through three cards. The answer to the agent's question decides which line. ---------- */

const TASKS = [
  { name: "pricing", y: 60 },
  { name: "search", y: 140 },
  { name: "emails", y: 220 },
];
const Answer = ({ own, shared }: { own: ReactNode; shared: ReactNode }) => (
  <>
    <g className="if-own">{own}</g>
    <g className="if-shared">{shared}</g>
  </>
);

/** The options are real: a radio button in every row, on top of the picture. */
export function AskPicture() {
  const lines = (from: number, ink: "g" | "w") =>
    TASKS.map(({ name, y }) => (
      <Wire key={name} d={`M280 ${from}C348 ${from} 336 ${y} 404 ${y}H412`} ink={ink} at={1.2} takes={132 / PACE} />
    ));
  return (
    <figure className="ask">
      <Picture size={[412, 280]}>
        <Answer own={lines(140, "g")} shared={lines(192, "w")} />
      </Picture>
      <fieldset>
        <legend>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <Icon name="bot" x={12} y={12} size={24} ink="w" />
          </svg>
          Which database?
        </legend>
        <label>
          <input type="radio" name="database" value="own" defaultChecked />
          Its own copy
        </label>
        <label>
          <input type="radio" name="database" value="shared" />
          The shared one
        </label>
      </fieldset>
    </figure>
  );
}

/** An agent waits until the line reaches it. */
const Agent = ({ y }: { y: number }) => (
  <>
    <Tile x={96} y={y} size={52} ink="w" at={0.2} />
    <Icon name="bot" x={96} y={y} size={34} ink="w" at={0.2} />
  </>
);

export const SideBySidePicture = () => (
  <Picture size={[412, 280]}>
    <Answer
      own={TASKS.map(({ name, y }) => (
        <g key={name}>
          <Wire d={`M0 ${y}H412`} ink="g" takes={412 / PACE} />
          <Agent y={y} />
          <DatabaseTile x={226} y={y} size={52} ink="g" at={0.6} />
          <Label x={268} y={y - 13} ink="w" at={0.7} anchor="start">
            {name}
          </Label>
        </g>
      ))}
      shared={
        <>
          {TASKS.map(({ name, y }) => (
            <g key={name}>
              <Wire d={`M0 ${y}H122C176 ${y} 160 140 214 140`} ink="w" takes={214 / PACE} />
              <Agent y={y} />
            </g>
          ))}
          <Wire d="M278 140H412" ink="w" at={278 / PACE} takes={134 / PACE} />
          <DatabaseTile x={246} y={140} size={64} ink="w" at={0.65} />
          <Label x={246} y={196} ink="w" at={0.75}>
            shared
          </Label>
        </>
      }
    />
  </Picture>
);

/** The end of a line: a check mark or a cross, once the line is there. */
const End = ({ y, ink, at }: { y: number; ink: "g" | "r"; at: number }) => (
  <>
    <Lit at={at} ink={ink}>
      <circle className="tile" cx={346} cy={y} r={16} />
    </Lit>
    <Appear at={at}>
      <g className={ink}>
        <path d={ink === "g" ? `M339 ${y + 0.5}l5 5 9-10` : `M340 ${y - 6}l12 12M352 ${y - 6}l-12 12`} />
      </g>
    </Appear>
  </>
);
const Broken = ({ x, size, at }: { x: number; size: number; at: number }) => (
  <>
    <Lit at={at} ink="r">
      <rect className="tile" x={x} y={140 - size / 2} width={size} height={size} rx={4} />
    </Lit>
    <Appear at={at}>
      <g className="r">
        <path d={`M${x + size * 0.3} ${140 - size * 0.2}l${size * 0.4} ${size * 0.4}m0 ${-size * 0.4}l${-size * 0.4} ${size * 0.4}`} />
        <Label x={x + size / 2} y={140 - size / 2 - 13}>
          broke it
        </Label>
      </g>
    </Appear>
  </>
);

export const OneFailsPicture = () => (
  <Picture size={[412, 280]}>
    <Answer
      own={
        <>
          {TASKS.map(({ name, y }) =>
            name === "search" ? (
              <g key={name}>
                <Wire d="M0 140H96" ink="g" takes={96 / PACE} />
                <Wire d="M96 140H206" ink="r" at={96 / PACE} takes={110 / PACE} />
                <Broken x={206} size={30} at={0.6} />
                <Line d="M96 140C130 140 126 182 160 182H244C284 182 284 140 330 140" ink="g" at={1.4} takes={234 / PACE} />
              </g>
            ) : (
              <Wire key={name} d={`M0 ${y}H330`} ink="g" takes={330 / PACE} />
            )
          )}
          <Gone at={1.4}>
            <Dash d="M236 140H330" />
          </Gone>
          <Lit at={0.25} ink="g">
            <path className="solid" d="M96 131l9 9-9 9-9-9z" />
          </Lit>
          <Label x={96} y={112} ink="w" at={0.25}>
            checkpoint
          </Label>
          {TASKS.map(({ name, y }) => (
            <End key={name} y={y} ink="g" at={name === "search" ? 2.05 : 0.95} />
          ))}
        </>
      }
      shared={
        <>
          <Wire d="M0 140H110" ink="w" takes={110 / PACE} />
          <Broken x={110} size={38} at={0.3} />
          {TASKS.map(({ name, y }) => (
            <g key={name}>
              <Wire d={`M148 140C236 140 220 ${y} 296 ${y}H330`} ink="r" at={0.8} takes={182 / PACE} />
              <End y={y} ink="r" at={1.3} />
            </g>
          ))}
        </>
      }
    />
  </Picture>
);

/* ---------- One skill for every agent ---------- */

/** The skill at x, and the agents that read it under each other at `to`. */
function SkillLines({ size, className, x, to, tile }: { size: [number, number]; className: string; x: number; to: number; tile: number }) {
  const middle = size[1] / 2;
  const [start, end] = [x + tile / 2, to - 20];
  const bend = (end - start) * 0.55;
  return (
    <Picture size={size} className={className}>
      <Dash d={`M0 ${middle}H${x - tile / 2}M${x} 0V${middle - tile / 2}M${x} ${middle + tile / 2 + 34}V${size[1]}`} />
      {AGENTS.map(({ name, logo, width, height }, i) => {
        const y = middle + (i - 2.5) * 52;
        const takes = Math.hypot(end - start, y - middle) / PACE;
        const at = 0.3 + takes;
        const [w, h] = [width * 0.56, height * 0.56];
        return (
          <g key={name}>
            <Wire d={`M${start} ${middle}C${start + bend} ${middle} ${end - bend} ${y} ${end} ${y}`} ink="w" at={0.3} takes={takes} />
            <Tile x={to} y={y} size={40} ink="w" at={at} />
            <Wake at={at}>
              <image href={logo} x={to - w / 2} y={y - h / 2} width={w} height={h} />
            </Wake>
            <Label x={to + 32} y={y + 5} ink="w" at={at} anchor="start">
              {name}
            </Label>
          </g>
        );
      })}
      <IconTile icon="file" x={x} y={middle} size={tile} ink="w" />
      <Dot x={start} y={middle} ink="w" />
      <Label x={x} y={middle + tile / 2 + 24}>
        SKILL.md
      </Label>
    </Picture>
  );
}

export const SkillPicture = () => (
  <>
    <SkillLines className="wide" size={[826, 356]} x={200} to={516} tile={96} />
    <SkillLines className="narrow" size={[358, 336]} x={58} to={190} tile={72} />
  </>
);
