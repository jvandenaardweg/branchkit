import { AGENTS } from "./agents";
import { Appear, AppWindow, Dash, Database, DatabaseTile, Dot, Gone, Halo, Icon, Label, Picture, Tile, Wire } from "./drawing";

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
            <Label x={x} y={y + 78} ink="w" at={at + 0.9}>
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
          <Label x={labelX} y={346} ink="w" at={at + 0.8} anchor={anchor}>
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
  { name: "checkout", x: 82 },
  { name: "search", x: 206 },
  { name: "emails", x: 330 },
];

/** A branch: its name over a square with a solid middle. */
const Branch = ({ name, x }: { name: string; x: number }) => (
  <g className="w">
    <Label x={x} y={62} ink="w">
      {name}
    </Label>
    <rect className="tile" x={x - 20} y={80} width={40} height={40} rx={3} />
    <rect className="solid" x={x - 7} y={93} width={14} height={14} rx={1} />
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
          <Icon name="file" x={x} y={204} size={53} ink="w" at={0.5 + i * 0.15} />
        </g>
      ))}
    </Picture>
  );
}

export function SharedDatabase() {
  return (
    <Picture size={[412, 280]}>
      {BRANCHES.map(({ name, x }, i) => {
        const end = 206 + (i - 1) * 12;
        const down = i === 1 ? "M206 120V185" : `M${x} 120C${x} 162 ${end} 140 ${end} 186`;
        const up = i === 1 ? "M206 185V120" : `M${end} 186C${end} 140 ${x} 162 ${x} 120`;
        const before = (
          <>
            <Branch name={name} x={x} />
            <Wire d={down} ink="w" at={0.2 + i * 0.15} takes={0.4} light={i === 0 ? 0.4 : undefined} />
          </>
        );
        const breaks = 1.4 + i * 0.2;
        return i === 0 ? (
          <g key={name}>{before}</g>
        ) : (
          <g key={name}>
            <Gone at={breaks + 0.2}>{before}</Gone>
            <Wire d={up} ink="r" at={breaks} takes={0.4} />
            <BrokenBranch name={name} x={x} at={breaks + 0.2} />
          </g>
        );
      })}
      <Gone at={1.4}>
        <Database x={206} y={204} width={42} ink="w" at={0.5} />
      </Gone>
      <Appear at={1.4}>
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
          <Wire d={`M${x} 120V185`} ink="w" at={0.2 + i * 0.15} takes={0.4} light={i === 0 ? 0.9 : undefined} />
          <Database x={x} y={204} width={42} ink="w" at={0.5 + i * 0.15} />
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
      <Label x={206} y={158} ink="w" at={0.6}>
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
      <Label x={210} y={184} ink="w">
        your app
      </Label>
    </Picture>
  );
}

/* ---------- Check, diff, promote: a picture for each. On wide screens they play one after the other. ---------- */

/** The running app turns out to be on the branch's database, not on the dev database. */
export function CheckPicture() {
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 118H26M98 0V60M98 176V250M330 0V24M366 60H412M366 176H412" />
      <Wire d="M170 118C234 118 230 60 294 60" ink="g" at={0.3} takes={0.7} light={0.4} />
      <AppWindow app="checkout" x={98} y={118} width={144} height={116} at={0} />
      <DatabaseTile x={330} y={60} size={72} ink="q" />
      <Appear at={0.9}>
        <DatabaseTile x={330} y={60} size={72} ink="g" />
      </Appear>
      <DatabaseTile x={330} y={176} size={72} ink="q" />
      <Dot x={170} y={118} ink="g" />
      <Dot x={294} y={60} ink="g" at={0.9} />
      <Appear at={1.1}>
        <circle className="patch" cx={232} cy={89} r={17} />
      </Appear>
      <Halo x={232} y={89} ink="g" at={1.1} />
      <Wire d="M225 89L230 94L240 83" ink="g" at={1.2} takes={0.3} />
      <Label x={98} y={204} ink="w">
        your app
      </Label>
      <Label x={330} y={118} ink="w">
        checkout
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
  { name: "Notebook", price: "15.00", mark: { sign: "+", ink: "g", at: 0.8 } },
  { name: "Stapler", price: "8.00", mark: { sign: "+", ink: "g", at: 1.1 } },
  { name: "Tape", price: "2.00" },
];

function Product({ name, price, y, ink }: { name: string; price: string; y: number; ink?: "r" | "g" }) {
  return (
    <>
      <Label x={76} y={y + 21} ink={ink} anchor="start">
        {name}
      </Label>
      <Label x={360} y={y + 21} ink={ink} anchor="end">
        {price}
      </Label>
    </>
  );
}

/** A table, with the rows that the branch changed marked the way git does it. */
export function DiffPicture() {
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 125H36M376 125H412M206 0V28M206 222V250" />
      <rect className="q tile" x={36} y={28} width={340} height={194} rx={8} />
      <path className="q" d="M36 62h340M36 94h340M36 126h340M36 158h340M36 190h340" />
      <g className="bare">
        <Label x={52} y={50} ink="w" anchor="start">
          products
        </Label>
        {PRODUCTS.map(({ name, price, mark }, i) => {
          const product = { name, price, y: 62 + 32 * i };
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
                <rect className={`${ink} band`} x={37} y={product.y} width={338} height={32} />
                <Label x={52} y={product.y + 21} ink={ink} anchor="start">
                  {sign}
                </Label>
                <Product {...product} ink={ink} />
              </Appear>
            </g>
          );
        })}
      </g>
    </Picture>
  );
}

/** The branch's database moves into the place of the dev database, and the old one moves on to a backup. */
export function PromotePicture() {
  return (
    <Picture size={[412, 250]}>
      <Dash d="M0 112H38M374 112H412M206 0V60M256 112H310" />
      <Tile x={70} y={112} size={64} ink="q" dashed />
      <Database x={70} y={112} width={32} ink="q" dashed />
      <Gone at={0.5}>
        <DatabaseTile x={70} y={112} size={64} ink="g" />
      </Gone>
      <Wire d="M102 112H156" ink="g" at={0.6} takes={0.4} light={0.1} />
      <Tile x={206} y={112} size={100} ink="q" />
      <Gone at={0.6}>
        <Database x={206} y={112} width={50} ink="q" />
      </Gone>
      <Appear at={0.8}>
        <Tile x={342} y={112} size={64} ink="q" dashed />
        <Database x={342} y={112} width={32} ink="q" dashed />
      </Appear>
      <DatabaseTile x={206} y={112} size={100} ink="g" at={1} />
      <Dot x={102} y={112} ink="g" />
      <Dot x={156} y={112} ink="g" at={0.9} />
      <Label x={70} y={186}>
        checkout
      </Label>
      <Label x={206} y={186} ink="w">
        dev database
      </Label>
      <Label x={342} y={186} at={0.9}>
        backup
      </Label>
    </Picture>
  );
}

/* ---------- The agent's question. The line goes to the answer only. ---------- */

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
        <Label {...label} ink="w">
          your agent
        </Label>
      </g>
      {AGENTS.map(({ name, logo, width, height }) => (
        <g key={name} className="turn">
          <image href={logo} x={x - (width * scale) / 2} y={y - (height * scale) / 2} width={width * scale} height={height * scale} />
          <Label {...label} ink="w">
            {name}
          </Label>
        </g>
      ))}
    </>
  );
}

/** Where the agent asks. The dot turns green with the answer. */
const QuestionDot = ({ x, y }: { x: number; y: number }) => (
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
    <Dash d="M0 200H124M900 0V54M900 346V400" />
    <Wire d="M236 200H560" ink="w" takes={0.6} light={0.4} />
    <Wire d="M560 200C705 200 682 104 850 104" ink="g" at={1.8} takes={0.7} light={0.5} />
    <AgentTile x={180} y={200} size={112} label={{ x: 180, y: 284, anchor: "middle" }} />
    <Dot x={236} y={200} ink="w" />
    <QuestionDot x={560} y={200} />
    <Label x={560} y={158} ink="w" big at={0.6}>
      Which database?
    </Label>
    <DatabaseTile x={900} y={104} size={100} ink="q" />
    <DatabaseTile x={900} y={104} size={100} ink="g" at={2.3} />
    <Dot x={850} y={104} ink="g" at={2.3} />
    <Label x={976} y={100} ink="w" big anchor="start">
      Branched
    </Label>
    <Label x={976} y={126} anchor="start">
      branchkit new
    </Label>
    <DatabaseTile x={900} y={296} size={100} ink="q" />
    <Label x={976} y={292} ink="w" big anchor="start">
      Shared
    </Label>
    <Label x={976} y={318} anchor="start">
      branchkit use-base
    </Label>
  </Picture>
);

const QuestionNarrow = () => (
  <Picture size={[358, 440]} className="narrow" says={ANSWERS}>
    <Dash d="M179 0V22M0 64H137M0 314H46M312 314H358" />
    <Wire d="M179 106V172" ink="w" takes={0.3} />
    <Wire d="M179 172C179 230 92 203 92 268" ink="g" at={1.8} takes={0.6} light={0.4} />
    <AgentTile x={179} y={64} size={84} label={{ x: 234, y: 69, anchor: "start" }} />
    <Dot x={179} y={106} ink="w" />
    <QuestionDot x={179} y={172} />
    <Label x={214} y={164} ink="w" big at={0.4} anchor="start">
      Which
    </Label>
    <Label x={214} y={187} ink="w" big at={0.4} anchor="start">
      database?
    </Label>
    <DatabaseTile x={92} y={314} size={92} ink="q" />
    <DatabaseTile x={92} y={314} size={92} ink="g" at={2.2} />
    <Dot x={92} y={268} ink="g" at={2.2} />
    <Label x={92} y={390} ink="w" big>
      Branched
    </Label>
    <Label x={92} y={413}>
      branchkit new
    </Label>
    <DatabaseTile x={266} y={314} size={92} ink="q" />
    <Label x={266} y={390} ink="w" big>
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
