import { AGENTS } from "./agents";
import { Appear, AppWindow, BranchTile, Dash, Database, DatabaseTile, Dot, Halo, Label, Picture, Tile, Wire } from "./drawing";

/* ---------- Under the title: one dev database, a copy for every branch, and that branch's app on it ---------- */

const SPOTS = [
  { app: "checkout", x: 330, y: 122, side: -1, at: 0.2 },
  { app: "emails", x: 910, y: 122, side: 1, at: 0.55 },
  { app: "search", x: 330, y: 348, side: -1, at: 0.9 },
  { app: "invoices", x: 910, y: 348, side: 1, at: 1.25 },
] as const;

function OverviewWide() {
  return (
    <Picture size={[1240, 470]} className="wide" playsNow>
      <Dash d="M620 0V141M620 382V470M0 235H526M714 235H1240M330 0V70M330 210V296M330 436V470M910 0V70M910 210V296M910 436V470" />
      {SPOTS.map(({ app, x, y, side, at }) => {
        const [start, near, far, page] = [620 + side * 94, x - side * 52, x + side * 52, x + side * 158];
        return (
          <g key={app}>
            <Wire
              d={`M${start} 235C${start + side * 92} 235 ${near - side * 92} ${y} ${near} ${y}`}
              ink="g"
              at={at}
              takes={0.9}
              light={0.7}
            />
            <Wire d={`M${far} ${y}H${page}`} ink="g" at={at + 1.3} takes={0.4} />
            <AppWindow app={app} x={page + side * 118} y={y} width={236} height={154} at={at + 1.7} />
            <DatabaseTile x={x} y={y} size={104} ink="g" at={at + 0.8} />
            <Dot x={near} y={y} ink="g" at={at + 0.8} />
            <Dot x={far} y={y} ink="g" at={at + 1.2} />
            <Dot x={page} y={y} ink="g" at={at + 1.6} />
            <Label x={x} y={y + 78} look="ink" at={at + 0.9}>
              {app}
            </Label>
          </g>
        );
      })}
      <DatabaseTile x={620} y={235} size={188} ink="w" />
      <Dot x={526} y={235} ink="w" />
      <Dot x={714} y={235} ink="w" />
      <Label x={620} y={363} look="ink">
        dev database
      </Label>
    </Picture>
  );
}

function OverviewNarrow() {
  return (
    <Picture size={[358, 470]} className="narrow" playsNow>
      <Dash d="M179 0V30M0 92H117M328 92H358" />
      {(
        [
          { app: "checkout", x: 90, at: 0.2, labelX: 77, anchor: "end" },
          { app: "emails", x: 268, at: 0.65, labelX: 281, anchor: "start" },
        ] as const
      ).map(({ app, x, at, labelX, anchor }) => (
        <g key={app}>
          <Wire d={`M179 154C179 204 ${x} 170 ${x} 220`} ink="g" at={at} takes={0.8} light={0.6} />
          <Wire d={`M${x} 312V372`} ink="g" at={at + 1.1} takes={0.3} />
          <AppWindow app={app} x={x} y={440} width={150} height={136} at={at + 1.4} />
          <DatabaseTile x={x} y={266} size={92} ink="g" at={at + 0.7} />
          <Dot x={x} y={220} ink="g" at={at + 0.7} />
          <Dot x={x} y={312} ink="g" at={at + 1.1} />
          <Dot x={x} y={372} ink="g" at={at + 1.4} />
          <Label x={labelX} y={346} look="ink" at={at + 0.8} anchor={anchor}>
            {app}
          </Label>
        </g>
      ))}
      <DatabaseTile x={179} y={92} size={124} ink="w" />
      <Dot x={179} y={154} ink="w" />
      <Label x={253} y={88} look="ink" anchor="start">
        dev
      </Label>
      <Label x={253} y={107} look="ink" anchor="start">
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

/* ---------- The problem and the solution: the same two branches, the same migration ---------- */

export function SharedDatabase() {
  return (
    <Picture size={[560, 300]}>
      <Dash d="M0 84H70M0 216H70M422 0V92M422 208V300M480 150H560" />
      <Wire d="M154 84H276C340 84 306 150 364 150" ink="w" at={0.2} takes={0.8} light={0.4} />
      <Wire d="M364 150C306 150 340 216 276 216H154" ink="r" at={1.5} takes={0.8} light={0.4} />
      <BranchTile x={112} y={84} size={84} ink="w" />
      <BranchTile x={112} y={216} size={84} ink="q" />
      <DatabaseTile x={422} y={150} size={116} ink="q" />
      <Appear at={1.1}>
        <DatabaseTile x={422} y={150} size={116} ink="w" />
      </Appear>
      <Appear at={1.5}>
        <DatabaseTile x={422} y={150} size={116} ink="r" />
      </Appear>
      <Appear at={2.2}>
        <BranchTile x={112} y={216} size={84} ink="r" />
      </Appear>
      <Dot x={154} y={84} ink="w" />
      <Dot x={154} y={216} ink="r" at={2.2} />
      <Dot x={364} y={150} ink="r" at={1.5} />
      <Label x={168} y={66} look="ink" anchor="start">
        checkout
      </Label>
      <Label x={168} y={116} at={1.1} anchor="start">
        Migrated.
      </Label>
      <Label x={168} y={198} look="ink" anchor="start">
        search
      </Label>
      <Label x={168} y={248} look="red" at={2.3} anchor="start">
        Drift detected.
      </Label>
    </Picture>
  );
}

export function DatabasePerBranch() {
  return (
    <Picture size={[560, 300]}>
      <Dash d="M0 84H70M0 216H70M480 84H560M480 216H560" />
      {[
        { name: "checkout", y: 84, at: 0.2, result: "Migrated." },
        { name: "search", y: 216, at: 0.4, result: "Nothing changed." },
      ].map(({ name, y, at, result }) => (
        <g key={name}>
          <Wire d={`M154 ${y}H380`} ink="w" at={at} takes={0.7} light={name === "checkout" ? 0.4 : undefined} />
          <BranchTile x={112} y={y} size={84} ink="w" />
          <DatabaseTile x={422} y={y} size={84} ink="w" />
          <Dot x={154} y={y} ink="w" />
          <Dot x={380} y={y} ink="w" />
          <Label x={168} y={y - 18} look="ink" anchor="start">
            {name}
          </Label>
          <Label x={168} y={y + 32} at={at + 0.9} anchor="start">
            {result}
          </Label>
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
      <Wire d="M146 92H258" ink="w" at={0.1} takes={0.5} light={0.3} />
      <Wire d="M342 92H412" ink="g" at={1} takes={0.3} />
      <DatabaseTile x={104} y={92} size={84} ink="w" />
      <Tile x={300} y={92} size={84} ink="q" />
      <Appear at={0.6}>
        <DatabaseTile x={300} y={92} size={84} ink="w" />
      </Appear>
      <Dot x={146} y={92} ink="w" />
      <Dot x={258} y={92} ink="w" at={0.5} />
      <Dot x={342} y={92} ink="g" at={1} />
      <Label x={104} y={158}>
        dev database
      </Label>
      <Label x={300} y={158} at={0.6}>
        idle copy
      </Label>
    </Picture>
  );
}

export function NewPicture() {
  return (
    <Picture size={[412, 206]}>
      <Dash d="M206 0V50M206 162V206" />
      <Wire d="M0 92H164" ink="g" takes={0.5} light={0.2} />
      <Wire d="M248 92H412" ink="g" at={1} takes={0.4} />
      <DatabaseTile x={206} y={92} size={84} ink="g" at={0.4} />
      <Dot x={164} y={92} ink="g" at={0.4} />
      <Dot x={248} y={92} ink="g" at={0.9} />
      <Label x={82} y={78} look="ink" at={0.4}>
        1.4 s
      </Label>
      <Label x={206} y={158} look="ink" at={0.6}>
        checkout
      </Label>
    </Picture>
  );
}

export function RunPicture() {
  return (
    <Picture size={[412, 206]}>
      <Dash d="M314 92H412" />
      <Wire d="M0 92H106" ink="g" takes={0.4} light={0.1} />
      <AppWindow app="checkout" x={210} y={92} width={208} height={136} at={0.4} />
      <Dot x={106} y={92} ink="g" at={0.4} />
      <Label x={210} y={184} look="ink">
        your app
      </Label>
    </Picture>
  );
}

/* ---------- Every line is a branch, every dot a migration it has ---------- */

/** In the words `branchkit` uses. A ring is a migration that isn't in the branch's database. */
const BRANCHES = [
  { name: "checkout", has: 5, status: "in sync", look: "green" },
  { name: "search", has: 4, ring: "r", status: "1 missing", look: "red" },
  { name: "emails", has: 5, ring: "a", status: "1 pending", look: "amber" },
  { name: "invoices", has: 6, status: "1 not on main", look: "red" },
] as const;
const STATUSES = `Migrations per branch. ${BRANCHES.map(({ name, status }) => `${name}: ${status}.`).join(" ")}`;

function Migrations({
  size,
  className,
  column,
  row,
  name,
  status,
}: {
  size: [number, number];
  className: "wide" | "narrow";
  column: (i: number) => number;
  row: (i: number) => number;
  /** Where the names and the statuses are, seen from their line. */
  name: { x: number; dy: number };
  status: { x: number; dy: number; anchor: "start" | "end" };
}) {
  const columns = [0, 1, 2, 3, 4, 5];
  const wide = className === "wide";
  const start = wide ? column(0) - 60 : 0;
  return (
    <Picture size={size} className={className} says={STATUSES}>
      <Dash d={columns.map((i) => `M${column(i)} ${row(0) - 34}V${size[1]}`).join("")} />
      {columns.map((i) => (
        <Label key={i} x={column(i)} y={row(0) - 46}>
          {`000${i + 1}`}
        </Label>
      ))}
      {wide && (
        <Label x={name.x} y={row(0) - 46} anchor="start">
          migration
        </Label>
      )}
      <Wire d={`M${start} ${row(0)}H${column(4)}`} ink="w" takes={0.8} light={0.4} />
      {columns.slice(0, 5).map((i) => (
        <Dot key={i} x={column(i)} y={row(0)} ink="w" at={0.1 + i * 0.15} r={5.5} solid />
      ))}
      <Label x={name.x} y={row(0) + name.dy} look="ink" anchor="start">
        main
      </Label>
      {BRANCHES.map((branch, b) => {
        const y = row(b + 1);
        const at = 0.7 + b * 0.35;
        const ring = "ring" in branch ? branch.ring : undefined;
        const own = branch.has === 6;
        return (
          <g key={branch.name}>
            <Wire d={`M${start} ${y}H${column(Math.max(branch.has, ring ? branch.has + 1 : 0) - 1)}`} ink="q" at={at} takes={0.6} />
            {columns.slice(0, own ? 5 : branch.has).map((i) => (
              <Dot key={i} x={column(i)} y={y} ink="q" at={at + i * 0.1} r={5.5} solid />
            ))}
            {ring === "r" && <Halo x={column(4)} y={y} ink="r" at={at + 0.6} r={15} />}
            {ring && <Dot x={column(branch.has)} y={y} ink={ring} at={at + 0.6} r={6} />}
            {own && <Dot x={column(5)} y={y} ink="r" at={at + 0.6} r={6} solid />}
            <Label x={name.x} y={y + name.dy} anchor="start">
              {branch.name}
            </Label>
            <Label x={status.x} y={y + status.dy} look={branch.look} at={at + 0.7} anchor={status.anchor}>
              {branch.status}
            </Label>
          </g>
        );
      })}
    </Picture>
  );
}

export const EveryBranch = () => (
  <>
    <Migrations
      size={[1240, 440]}
      className="wide"
      column={(i) => 330 + i * 112}
      row={(i) => 104 + i * 70}
      name={{ x: 100, dy: 5 }}
      status={{ x: 970, dy: 5, anchor: "start" }}
    />
    <Migrations
      size={[358, 398]}
      className="narrow"
      column={(i) => 28 + i * 60}
      row={(i) => 80 + i * 70}
      name={{ x: 14, dy: -21 }}
      status={{ x: 344, dy: -21, anchor: "end" }}
    />
  </>
);

/* ---------- Check, diff, promote: one drawing over three cards. The same three lines run through all of them. ---------- */

const COLUMNS = [103, 206, 309];
const LINES = [
  { name: "search", y: 62, ink: "q" },
  { name: "checkout", y: 125, ink: "g" },
  { name: "dev database", y: 188, ink: "q" },
] as const;

/** One of the three lines, or its part up to `end`. On wide screens only the first card names them. */
function Lane({
  line,
  end = 412,
  dots = COLUMNS,
  repeats,
}: {
  line: (typeof LINES)[number];
  end?: number;
  dots?: number[];
  repeats?: boolean;
}) {
  const { name, y, ink } = line;
  return (
    <>
      <Wire d={`M0 ${y}H${end}`} ink={ink} takes={(0.8 * end) / 412} />
      {dots.map((x) => (
        <Dot key={x} x={x} y={y} ink={ink} at={(0.8 * x) / 412} r={5.5} solid />
      ))}
      <Label x={14} y={y - 12} look={ink === "g" ? "ink" : undefined} anchor="start" repeats={repeats}>
        {name}
      </Label>
    </>
  );
}

/** The running app turns out to be on the branch's line. */
export function CheckPicture() {
  const [search, checkout, dev] = LINES;
  return (
    <Picture size={[412, 250]}>
      <Dash d="M103 0V250M206 0V98M206 152V250M309 0V250" />
      <Lane line={search} />
      <Lane line={checkout} dots={[103, 309]} />
      <Lane line={dev} />
      <Appear at={0.7}>
        <rect className="w tile" x={168} y={98} width={76} height={54} rx={7} />
        <path className="w" d="M168 111H244" />
      </Appear>
      <Wire d="M197 131L204 138L217 124" ink="g" at={1.1} takes={0.4} />
      <Label x={256} y={113} look="ink" at={0.8} anchor="start">
        your app
      </Label>
    </Picture>
  );
}

/** The branch next to the dev database: everything is the same, except one value. */
export function DiffPicture() {
  const [search, checkout, dev] = LINES;
  return (
    <Picture size={[412, 250]}>
      <Dash d="M103 0V250M206 0V108M206 205V250M309 0V250" />
      <Lane line={search} repeats />
      <Lane line={checkout} dots={[103, 309]} repeats />
      <Lane line={dev} dots={[103, 309]} repeats />
      <Appear at={0.8}>
        <rect className="pair" x={189} y={108} width={34} height={97} rx={17} />
      </Appear>
      <Dot x={206} y={125} ink="g" at={0.8} r={6.5} solid />
      <Dot x={206} y={188} ink="r" at={0.8} r={6.5} solid />
      <Label x={230} y={111} look="green" at={1} anchor="start">
        + Notebook 15.00
      </Label>
      <Label x={230} y={212} look="red" at={1} anchor="start">
        - Notebook 12.00
      </Label>
    </Picture>
  );
}

/** The branch's line takes the place of the dev database. The old one goes to a backup. */
export function PromotePicture() {
  const [search, checkout, dev] = LINES;
  return (
    <Picture size={[412, 250]}>
      <Dash d="M103 0V250M206 0V250M309 0V196" />
      <Lane line={search} repeats />
      <Lane line={dev} end={206} dots={[103]} repeats />
      <Appear at={0.9}>
        <Dash d="M206 188C246 188 250 226 284 226H302" />
        <Database x={322} y={226} width={34} ink="q" dashed />
      </Appear>
      <Lane line={checkout} end={110} dots={[103]} repeats />
      <Wire d="M110 125C170 125 146 188 206 188H412" ink="g" at={0.21} takes={0.7} light={0.7} />
      <Halo x={206} y={188} ink="g" at={0.6} />
      <Dot x={206} y={188} ink="g" at={0.6} r={6.5} solid />
      <Dot x={309} y={188} ink="g" at={0.8} r={5.5} solid />
      <Label x={398} y={172} look="ink" at={1} anchor="end">
        dev database
      </Label>
      <Label x={402} y={231} at={1.1} anchor="end">
        backup
      </Label>
    </Picture>
  );
}

/* ---------- The agent's question, where the line splits ---------- */

/** The agents take turns, after "your agent". start.ts decides whose turn it is. */
function AgentTile({
  x,
  y,
  size,
  label,
}: {
  x: number;
  y: number;
  size: number;
  label: { x: number; y: number; anchor: "start" | "middle" };
}) {
  const scale = size / 76;
  return (
    <>
      <Tile x={x} y={y} size={size} ink="w" />
      <g className="turn on">
        <path
          className="w"
          d={`M${x - size * 0.17} ${y - size * 0.12}l${size * 0.12} ${size * 0.12}l${-size * 0.12} ${size * 0.12}M${x + size * 0.01} ${y + size * 0.12}h${size * 0.17}`}
        />
        <Label {...label} look="ink">
          your agent
        </Label>
      </g>
      {AGENTS.map(({ name, logo, width, height }) => (
        <g key={name} className="turn">
          <image href={logo} x={x - (width * scale) / 2} y={y - (height * scale) / 2} width={width * scale} height={height * scale} />
          <Label {...label} look="ink">
            {name}
          </Label>
        </g>
      ))}
    </>
  );
}

/** Where the line splits. The dot turns green with the answer. */
const Split = ({ x, y }: { x: number; y: number }) => (
  <>
    <circle className="w ring" cx={x} cy={y} r={14} />
    <Dot x={x} y={y} ink="w" r={7} solid />
    <Halo x={x} y={y} ink="g" at={1.6} r={20} />
    <Dot x={x} y={y} ink="g" at={1.6} r={7} solid />
  </>
);

const ANSWERS = "The agent asks: which database? Branched is branchkit new. Shared is branchkit use-base.";

const QuestionWide = () => (
  <Picture size={[1240, 400]} className="wide" says={ANSWERS}>
    <Dash d="M0 200H124M900 0V54M900 154V246M900 346V400" />
    <Wire d="M236 200H560" ink="w" takes={0.6} light={0.4} />
    <Wire d="M560 200C705 200 682 296 850 296" ink="q" at={0.9} takes={0.7} />
    <Wire d="M560 200C705 200 682 104 850 104" ink="g" at={1.8} takes={0.7} light={0.5} />
    <AgentTile x={180} y={200} size={112} label={{ x: 180, y: 284, anchor: "middle" }} />
    <Dot x={236} y={200} ink="w" />
    <Split x={560} y={200} />
    <Label x={560} y={158} look="big" at={0.6}>
      Which database?
    </Label>
    <DatabaseTile x={900} y={104} size={100} ink="g" at={2.3} />
    <Dot x={850} y={104} ink="g" at={2.3} />
    <Label x={976} y={100} look="big" anchor="start">
      Branched
    </Label>
    <Label x={976} y={126} anchor="start">
      branchkit new
    </Label>
    <DatabaseTile x={900} y={296} size={100} ink="q" />
    <Dot x={850} y={296} ink="q" />
    <Label x={976} y={292} look="big" anchor="start">
      Shared
    </Label>
    <Label x={976} y={318} anchor="start">
      branchkit use-base
    </Label>
  </Picture>
);

const QuestionNarrow = () => (
  <Picture size={[358, 440]} className="narrow" says={ANSWERS}>
    <Dash d="M179 0V22M0 64H137M0 314H46M138 314H220M312 314H358" />
    <Wire d="M179 106V172" ink="w" takes={0.3} />
    <Wire d="M179 172C179 230 266 203 266 268" ink="q" at={0.9} takes={0.6} />
    <Wire d="M179 172C179 230 92 203 92 268" ink="g" at={1.8} takes={0.6} light={0.4} />
    <AgentTile x={179} y={64} size={84} label={{ x: 234, y: 69, anchor: "start" }} />
    <Dot x={179} y={106} ink="w" />
    <Split x={179} y={172} />
    <Label x={214} y={164} look="big" at={0.4} anchor="start">
      Which
    </Label>
    <Label x={214} y={187} look="big" at={0.4} anchor="start">
      database?
    </Label>
    <DatabaseTile x={92} y={314} size={92} ink="g" at={2.2} />
    <Dot x={92} y={268} ink="g" at={2.2} />
    <Label x={92} y={390} look="big">
      Branched
    </Label>
    <Label x={92} y={413}>
      branchkit new
    </Label>
    <DatabaseTile x={266} y={314} size={92} ink="q" />
    <Dot x={266} y={268} ink="q" />
    <Label x={266} y={390} look="big">
      Shared
    </Label>
    <Label x={266} y={413}>
      branchkit use-base
    </Label>
  </Picture>
);

export const Question = () => (
  <>
    <QuestionWide />
    <QuestionNarrow />
  </>
);
