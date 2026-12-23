import { Appear, Bar, Dash, Database, DatabaseTile, Dot, Fade, Halo, Icon, IconTile, Label, Layer, Picture, Wire, Window } from "./drawing";
import type { IconName } from "./drawing";

/**
 * Pictures for a card, to pick from and to extend. `pnpm dev` shows them all on /library.
 * In every picture one thing is green (red for a problem) and what is around it is quiet.
 */
const SIZE: [number, number] = [412, 250];

/* ---------- About Branchkit: git, databases, terminals, agents ---------- */

/** The code and the data branch at the same moment. */
export function TwinBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M150 0V56M150 56V160M150 160V250" />
      {[56, 160].map((y) => (
        <g key={y}>
          <path className="q" d={`M0 ${y}H412`} />
          <Wire d={`M150 ${y}C196 ${y} 186 ${y + 46} 232 ${y + 46}H412`} ink="g" at={0.3} takes={0.9} light={0.6} />
        </g>
      ))}
      {[70, 240, 330].map((x) => (
        <Dot key={x} x={x} y={56} ink="q" r={5.5} solid />
      ))}
      <Dot x={150} y={56} ink="w" r={5.5} solid />
      {[262, 312, 362].map((x, i) => (
        <Dot key={x} x={x} y={102} ink="g" at={0.7 + i * 0.12} r={5.5} solid />
      ))}
      <g className="w">
        <rect className="patch" x={130} y={142} width={40} height={36} />
        <Database x={150} y={160} width={32} ink="w" />
      </g>
      <Appear at={1}>
        <rect className="patch" x={292} y={188} width={40} height={36} />
      </Appear>
      <Database x={312} y={206} width={32} ink="g" at={1} />
      <Label x={14} y={42} anchor="start">
        code
      </Label>
      <Label x={14} y={146} anchor="start">
        data
      </Label>
    </Picture>
  );
}

const FOLDERS = [
  { name: "shop", y: 58, ink: "q" },
  { name: "shop-search", y: 125, ink: "g" },
  { name: "shop-emails", y: 192, ink: "q" },
] as const;

/** Every worktree is a folder, and every folder has its own database. */
export function FoldersBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M56 0V40M56 78V104M56 146V171M56 212V250M377 58H412M377 125H412M377 192H412" />
      {FOLDERS.map(({ name, y, ink }) => (
        <g key={name}>
          <Icon name="folder" x={56} y={y} size={42} ink={ink} />
          <Label x={88} y={y + 5} ink={ink === "g" ? "w" : undefined} anchor="start">
            {name}
          </Label>
          {ink === "g" ? (
            <>
              <Wire d={`M218 ${y}H325`} ink="g" at={0.3} takes={0.5} light={0.3} />
              <DatabaseTile x={351} y={y} size={52} ink="g" at={0.8} />
              <Dot x={325} y={y} ink="g" at={0.8} />
            </>
          ) : (
            <>
              <path className="q" d={`M${name === "shop" ? 150 : 218} ${y}H325`} />
              <DatabaseTile x={351} y={y} size={52} ink="q" />
              <Dot x={325} y={y} ink="q" />
            </>
          )}
        </g>
      ))}
    </Picture>
  );
}

/** The one line that sends your app to another database, as git shows it. */
export function EnvBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 142H36M160 0V38" />
      <path className="q tile" d="M412 38H46A10 10 0 0 0 36 48V250H412Z" />
      <path className="q" d="M36 72H412" />
      <Label x={54} y={60} anchor="start">
        .env.local
      </Label>
      <Appear at={0.4}>
        <rect className="r band" x={37} y={118} width={375} height={34} />
      </Appear>
      <Appear at={0.8}>
        <rect className="g band" x={37} y={152} width={375} height={34} />
      </Appear>
      <g className="bare">
        <Label x={74} y={106} anchor="start">
          PORT=3001
        </Label>
        <Label x={52} y={140} ink="r" at={0.4} anchor="start">
          -
        </Label>
        <Label x={74} y={140} ink="r" anchor="start">
          DATABASE_URL=…/shop
        </Label>
        <Label x={52} y={174} ink="g" at={0.8} anchor="start">
          +
        </Label>
        <Label x={74} y={174} ink="g" at={0.8} anchor="start">
          DATABASE_URL=…/shop_dev_search
        </Label>
        <Label x={74} y={210} anchor="start">
          LOG_LEVEL=info
        </Label>
      </g>
    </Picture>
  );
}

/** Two versions of your app next to each other, each on its own data. */
export function PortsBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M108 230V250M304 230V250M0 200H80M136 200H276M332 200H412" />
      {(
        [
          { port: 3000, x: 108, ink: "q", bars: [60, 96] },
          { port: 3001, x: 304, ink: "g", bars: [82, 50] },
        ] as const
      ).map(({ port, x, ink, bars }) => (
        <g key={port}>
          <g className={`${ink} app`}>
            <rect className="tile" x={x - 88} y={24} width={176} height={112} rx={8} />
            <path d={`M${x - 88} 56H${x + 88}`} />
            {bars.map((width, i) => (
              <Bar key={width} x={x - 72} y={74 + i * 16} width={width} />
            ))}
          </g>
          <Label x={x} y={45} ink={ink === "g" ? "w" : undefined}>
            {`localhost:${port}`}
          </Label>
          {ink === "g" ? (
            <>
              <Appear at={1}>
                <rect className="g solid" x={x - 72} y={108} width={62} height={14} rx={4} />
              </Appear>
              <Wire d={`M${x} 172V136`} ink="g" at={0.6} takes={0.4} light={0.2} />
              <DatabaseTile x={x} y={200} size={56} ink="g" at={0.2} />
              <Dot x={x} y={172} ink="g" at={0.4} />
              <Dot x={x} y={136} ink="g" at={0.9} />
            </>
          ) : (
            <>
              <path className="q" d={`M${x} 172V136`} />
              <DatabaseTile x={x} y={200} size={56} ink="q" />
              <Dot x={x} y={172} ink="q" />
              <Dot x={x} y={136} ink="q" />
            </>
          )}
        </g>
      ))}
    </Picture>
  );
}

/** Several agents at work in one terminal. Everyone has their own database. */
export function PanesBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 125H30M382 125H412M206 0V24M206 226V250" />
      <Window x={206} y={125} width={352} height={202}>
        <path d="M206 48V226M206 137H382" />
        <Bar x={222} y={92} width={84} />
        <Bar x={222} y={108} width={52} />
        <Bar x={222} y={181} width={60} />
        <Bar x={222} y={197} width={96} />
        {[96, 118, 70, 104, 84].map((width, i) => (
          <Appear key={width} at={0.3 + i * 0.25}>
            <Bar x={46} y={92 + i * 18} width={width} />
          </Appear>
        ))}
      </Window>
      <Label x={46} y={76} ink="w" anchor="start">
        search
      </Label>
      <Label x={222} y={76} anchor="start">
        checkout
      </Label>
      <Label x={222} y={165} anchor="start">
        emails
      </Label>
      <Database x={182} y={71} width={22} ink="g" />
      <Database x={360} y={71} width={22} ink="q" />
      <Database x={360} y={160} width={22} ink="q" />
      <path className="g" d="M206 48V226H40A10 10 0 0 1 30 216V48Z" />
      <Appear at={1.6}>
        <rect className="g solid" x={46} y={184} width={9} height={18} />
      </Appear>
    </Picture>
  );
}

/** The agent asks in your terminal, you decide. */
export function AskBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 78H34M56 0V56M56 100V250M382 125H412" />
      <IconTile icon="spark" x={56} y={78} size={44} ink="w" />
      <path
        className="q tile"
        d="M108 36H372A10 10 0 0 1 382 46V204A10 10 0 0 1 372 214H108A10 10 0 0 1 98 204V86L88 78L98 70V46A10 10 0 0 1 108 36Z"
      />
      <Appear at={1}>
        <rect className="g band" x={108} y={108} width={264} height={40} rx={6} />
      </Appear>
      <g className="bare">
        <Label x={122} y={83} ink="w" at={0.2} anchor="start">
          Which database?
        </Label>
        <Label x={122} y={133} ink="g" at={1} anchor="start">
          ❯
        </Label>
        <Label x={146} y={133} ink="w" at={0.5} anchor="start">
          a branched one
        </Label>
        <Label x={146} y={173} at={0.7} anchor="start">
          the shared one
        </Label>
      </g>
      <Wire d="M340 128L346 134L356 122" ink="g" at={1.4} takes={0.3} />
    </Picture>
  );
}

/** Your tables, and the column that the branch added. */
export function SchemaBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M96 0V58M96 154V250M306 0V26M306 220V250M0 106H30M382 106H412" />
      {[
        { x: 30, y: 58, width: 132, table: "users", columns: ["id", "email"] },
        { x: 230, y: 26, width: 152, table: "orders", columns: ["id", "user_id", "total", "status"] },
      ].map(({ x, y, width, table, columns }) => (
        <g key={table}>
          <rect className="q tile" x={x} y={y} width={width} height={32 * (columns.length + 1)} rx={8} />
          <Label x={x + 14} y={y + 21} ink="w" anchor="start">
            {table}
          </Label>
          {columns.map((column, i) => (
            <g key={column}>
              <path className="q" d={`M${x} ${y + 32 * (i + 1)}h${width}`} />
              <Label x={x + 14} y={y + 32 * (i + 1) + 21} anchor="start">
                {column}
              </Label>
            </g>
          ))}
        </g>
      ))}
      <Wire d="M162 106H230" ink="w" takes={0.5} light={0.2} />
      <Dot x={162} y={106} ink="w" />
      <Dot x={230} y={106} ink="w" at={0.4} />
      <Appear at={0.8}>
        <rect className="g tile" x={222} y={186} width={168} height={34} rx={6} />
      </Appear>
      <Label x={244} y={208} ink="g" at={0.9} anchor="start">
        discount
      </Label>
    </Picture>
  );
}

/** The problem: two branches number their migration the same, on one database. */
export function ClashBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 66H20M0 184H20M346 0V83M346 167V250M388 125H412" />
      <Wire d="M190 66C232 66 214 125 256 125" ink="r" at={0.2} takes={0.6} light={0.2} />
      <Wire d="M190 184C232 184 214 125 256 125" ink="r" at={0.2} takes={0.6} light={0.2} />
      <Dash d="M270 125H304" />
      <DatabaseTile x={346} y={125} size={84} ink="q" />
      {[
        { name: "0004_discount", branch: "checkout", y: 66 },
        { name: "0004_inbox", branch: "emails", y: 184 },
      ].map(({ name, branch, y }) => (
        <g key={name}>
          <rect className="q tile" x={20} y={y - 20} width={170} height={40} rx={8} />
          <Label x={34} y={y + 5} ink="w" anchor="start">
            {name}
          </Label>
          <Label x={20} y={y - 30} anchor="start">
            {branch}
          </Label>
          <Dot x={190} y={y} ink="r" at={0.2} />
        </g>
      ))}
      <Halo x={256} y={125} ink="r" at={0.8} r={20} />
      <Wire d="M249 118L263 132M263 118L249 132" ink="r" at={0.8} takes={0.3} />
    </Picture>
  );
}

/** Ask both databases the same, and get two answers. */
export function QueryBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M206 0V22M0 144H78M150 144H262M334 144H412" />
      <Wire d="M206 62C206 90 114 80 114 108" ink="q" takes={0.6} />
      <Wire d="M206 62C206 90 298 80 298 108" ink="g" takes={0.6} light={0.2} />
      <rect className="q tile" x={46} y={22} width={320} height={40} rx={8} />
      <Label x={206} y={47} ink="w">
        select count(*) from orders
      </Label>
      <Dot x={206} y={62} ink="w" />
      <DatabaseTile x={114} y={144} size={72} ink="q" />
      <DatabaseTile x={298} y={144} size={72} ink="g" at={0.5} />
      <Dot x={114} y={108} ink="q" />
      <Dot x={298} y={108} ink="g" at={0.5} />
      <Label x={114} y={204}>
        main
      </Label>
      <Label x={298} y={204}>
        search
      </Label>
      <Label x={114} y={230} ink="w" big at={0.8}>
        5,000
      </Label>
      <Label x={298} y={230} ink="g" big at={1}>
        5,003
      </Label>
    </Picture>
  );
}

/** It all stays on your machine: the line to the cloud goes nowhere. */
export function LaptopBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 208H18M290 208H412M264 116H350A12 12 0 0 0 362 104V84" />
      <Icon name="cloud" x={362} y={60} size={70} ink="q" />
      <path
        className="q tile"
        d="M44 192V52A10 10 0 0 1 54 42H254A10 10 0 0 1 264 52V192M18 192H290V200A12 12 0 0 1 278 212H30A12 12 0 0 1 18 200Z"
      />
      <Wire d="M125 116H183" ink="g" at={0.3} takes={0.4} light={0.2} />
      <DatabaseTile x={97} y={116} size={56} ink="w" />
      <DatabaseTile x={211} y={116} size={56} ink="g" at={0.6} />
      <Dot x={125} y={116} ink="w" />
      <Dot x={183} y={116} ink="g" at={0.6} />
      <Appear at={1}>
        <rect className="patch" x={300} y={104} width={26} height={24} />
      </Appear>
      <Wire d="M306 109L320 123M320 109L306 123" ink="w" at={1} takes={0.3} />
    </Picture>
  );
}

/* ---------- For anything ---------- */

/** Your app, or anything else with a screen. */
export function WindowBlock({ icon = "lock" }: { icon?: IconName }) {
  return (
    <Picture size={SIZE}>
      <path
        className="q dash"
        d="M96 0V14A8 8 0 0 0 104 22H308A8 8 0 0 0 316 14V0M0 58H12A8 8 0 0 1 20 66V202A8 8 0 0 1 12 210H0M412 58H400A8 8 0 0 0 392 66V202A8 8 0 0 0 400 210H412"
      />
      <Window x={206} y={134} width={278} height={152}>
        <Icon name={icon} x={206} y={146} size={46} ink="g" at={0.4} />
      </Window>
    </Picture>
  );
}

/** More of the same, and they know each other. */
export function RowBlock({ icon = "database" }: { icon?: IconName }) {
  const columns = [82, 206, 330];
  return (
    <Picture size={SIZE}>
      <Appear at={0.8}>
        <path
          className="g dash"
          strokeOpacity={0.6}
          d={[-42, ...columns]
            .map((x) => `M${x} 90C${x + 28} 36 ${x + 96} 36 ${x + 124} 90M${x} 160C${x + 28} 214 ${x + 96} 214 ${x + 124} 160`)
            .join("")}
        />
      </Appear>
      <Dash d={columns.map((x) => `M${x} 0V90M${x} 160V250`).join("")} />
      {columns.map((x, i) => (
        <g key={x}>
          <IconTile icon={icon} x={x} y={125} size={70} ink="g" at={0.1 + i * 0.2} />
          <Dot x={x} y={90} ink="g" at={0.3 + i * 0.2} />
          <Dot x={x} y={160} ink="g" at={0.3 + i * 0.2} />
        </g>
      ))}
    </Picture>
  );
}

/** One thing in the middle of everything. */
export function HubBlock({ icon = "spark", around = "database" }: { icon?: IconName; around?: IconName }) {
  return (
    <Picture size={SIZE}>
      <Dash d="M50 26V103M50 147V224M362 26V103M362 147V224M0 125H28M384 125H412" />
      <Fade from={[161, 125]} to={[72, 125]} dashed at={0.5} />
      <Fade from={[251, 125]} to={[340, 125]} dashed at={0.5} />
      <Fade from={[206, 80]} to={[206, 26]} dashed at={0.5} />
      <Fade from={[206, 170]} to={[206, 224]} dashed at={0.5} />
      {[50, 206, 362].flatMap((x) =>
        [4, 246].map((y) => <IconTile key={`${x} ${y}`} icon={around} x={x} y={y} size={44} ink="q" dashed />)
      )}
      {[50, 362].map((x) => (
        <IconTile key={x} icon={around} x={x} y={125} size={44} ink="q" dashed />
      ))}
      <IconTile icon={icon} x={206} y={125} size={90} ink="g" at={0} />
      <Dot x={161} y={125} ink="g" at={0.2} />
      <Dot x={251} y={125} ink="g" at={0.2} />
      <Dot x={206} y={80} ink="g" at={0.2} />
      <Dot x={206} y={170} ink="g" at={0.2} />
    </Picture>
  );
}

const TOOLS: { icon: IconName; x: number; y: number }[] = [
  { icon: "branch", x: 56, y: 84 },
  { icon: "table", x: 356, y: 84 },
  { icon: "file", x: 56, y: 206 },
  { icon: "database", x: 206, y: 206 },
  { icon: "clock", x: 356, y: 206 },
];

/** One thing in charge of a few others. */
export function TreeBlock({ icon = "prompt" }: { icon?: IconName }) {
  return (
    <Picture size={SIZE}>
      <path className="q" d="M0 84H34M378 84H412M56 106V184M356 106V184" />
      <Fade from={[164, 84]} to={[78, 84]} at={0.3} />
      <Fade from={[248, 84]} to={[334, 84]} at={0.3} />
      <Fade from={[206, 126]} to={[206, 184]} at={0.3} />
      {TOOLS.map((tool) => (
        <IconTile key={tool.icon} {...tool} size={44} ink="q" dashed />
      ))}
      <IconTile icon={icon} x={206} y={84} size={84} ink="g" at={0} />
      <Dot x={164} y={84} ink="g" at={0.2} />
      <Dot x={248} y={84} ink="g" at={0.2} />
      <Dot x={206} y={126} ink="g" at={0.2} />
    </Picture>
  );
}

/** Things come together, and something comes out. */
export function FunnelBlock({ icon = "database" }: { icon?: IconName }) {
  return (
    <Picture size={SIZE}>
      <path className="q" d="M0 38H66A8 8 0 0 1 74 46V72A8 8 0 0 1 66 80H0M0 170H66A8 8 0 0 1 74 178V204A8 8 0 0 1 66 212H0" />
      <Fade from={[150, 125]} to={[74, 59]} d="M74 59C96 104 116 125 150 125" />
      <Fade from={[150, 125]} to={[74, 191]} d="M74 191C96 146 116 125 150 125" />
      <Fade from={[234, 125]} to={[314, 125]} at={0.9} />
      <Dot x={74} y={59} ink="q" />
      <Dot x={74} y={191} ink="q" />
      <IconTile icon={icon} x={192} y={125} size={84} ink="g" at={0.5} />
      <Dot x={150} y={125} ink="g" at={0.6} />
      <Dot x={234} y={125} ink="g" at={0.9} />
      <Window x={414} y={125} width={200} height={156}>
        <rect className="button" x={332} y={87} width={100} height={54} rx={4} />
        <Bar x={332} y={156} width={100} />
        <Bar x={332} y={174} width={100} />
      </Window>
      <Dot x={314} y={125} ink="q" />
    </Picture>
  );
}

/** Two that started the same and moved apart. */
export function ApartBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d={[54, 130, 206, 282, 358].map((x) => `M${x} 0V250`).join("")} />
      <Wire
        d="M0 154L22 142L42 160L66 130L88 146L110 122L130 134L172 140L196 128L220 160L246 150L270 184L298 172L322 204L350 194L378 226L412 218"
        ink="q"
        takes={1.6}
      />
      <Wire
        d="M0 154L22 142L42 160L66 130L88 146L110 122L130 134L172 96L196 110L222 78L246 92L282 52L306 66L330 38L352 48L384 14L400 -6"
        ink="g"
        takes={1.6}
        light={1.4}
      />
      <Dot x={130} y={134} ink="w" at={0.6} />
      <Halo x={282} y={52} ink="g" at={1.2} />
      <Dot x={282} y={52} ink="g" at={1.2} r={6.5} solid />
    </Picture>
  );
}

/** What is there, layer by layer, with something new on top. Or something that is missing. */
export function StackBlock({ missing }: { missing?: boolean }) {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 66H112M300 66H412M206 0V24M206 226V250" />
      {[168, 141, 114].map((y) => (
        <Layer key={y} x={206} y={y} width={156} height={27} ink="q" />
      ))}
      <Dash d="M128 80V114M284 80V114" />
      <Layer x={206} y={53} width={156} height={27} ink={missing ? "r" : "g"} at={0.4} dashed={missing} />
    </Picture>
  );
}

/** Data, and the one row it is about. */
export function TableBlock() {
  const rows = [34, 76, 118, 160, 202];
  return (
    <Picture size={SIZE}>
      <path
        className="q"
        d={`M412 34H56A8 8 0 0 0 48 42V250M154 34V250M282 34V250${rows
          .slice(1)
          .map((y) => `M48 ${y}H412`)
          .join("")}`}
      />
      <Dash d="M0 118H48M0 160H48" />
      <g className="app">
        {rows.flatMap((y, i) =>
          [68, 174, 302].map((x, j) => (
            <Bar
              key={`${x} ${y}`}
              x={x}
              y={y + 18}
              width={
                [
                  [40, 74, 60],
                  [58, 50, 84],
                  [48, 66, 72],
                  [62, 82, 52],
                  [44, 58, 78],
                ][i][j]
              }
            />
          ))
        )}
      </g>
      <Appear at={0.4}>
        <path className="g tile" d="M412 118H40V160H412M154 118V160M282 118V160" />
      </Appear>
      {[
        [68, 48],
        [174, 66],
        [302, 72],
      ].map(([x, width], i) => (
        <Wire key={x} d={`M${x} 139H${x + width}`} ink="g" at={0.6 + i * 0.15} takes={0.4} />
      ))}
      <Dot x={40} y={139} ink="g" at={0.5} />
    </Picture>
  );
}

/** Back to how it was. */
export function BackBlock() {
  return (
    <Picture size={SIZE}>
      <Dash d={`${[62, 134, 206, 278, 350].map((x) => `M${x} 0V250`).join("")}M134 158H412`} />
      <Wire d="M0 158H134" ink="g" takes={0.4} />
      {[206, 278].map((x) => (
        <Dot key={x} x={x} y={158} ink="q" r={5.5} solid />
      ))}
      <Dot x={62} y={158} ink="g" at={0.1} r={5.5} solid />
      <Dot x={350} y={158} ink="w" />
      <Wire d="M350 146C340 60 154 56 136 138" ink="g" at={0.6} takes={1} light={0.6} />
      <Wire d="M126 124L135 139L148 128" ink="g" at={1.4} takes={0.3} />
      <Halo x={134} y={158} ink="g" at={1.5} />
      <Dot x={134} y={158} ink="g" at={0.3} r={6.5} solid />
    </Picture>
  );
}

/** A command, and that it worked. */
export function TerminalBlock({ command = "branchkit new" }: { command?: string }) {
  return (
    <Picture size={SIZE}>
      <Dash d="M0 125H67M345 125H412M206 0V44M206 206V250" />
      <Window x={206} y={125} width={278} height={162}>
        <Appear at={0.9}>
          <Bar x={118} y={135} width={118} />
          <Bar x={118} y={163} width={164} />
        </Appear>
      </Window>
      <Label x={90} y={101} ink="w" at={0.2} anchor="start">
        {`$ ${command}`}
      </Label>
      <Wire d="M90 138L95 143L104 132" ink="g" at={1} takes={0.3} />
      <Wire d="M90 166L95 171L104 160" ink="g" at={1.2} takes={0.3} />
    </Picture>
  );
}
