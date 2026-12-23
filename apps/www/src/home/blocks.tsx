import { Appear, Bar, Dash, Dot, Fade, Halo, Icon, IconTile, Label, Layer, Picture, Wire, Window } from "./drawing";
import type { IconName } from "./drawing";

/**
 * Pictures for a card, to pick from and to extend. `pnpm dev` shows them all on /library.
 * In every picture one thing is green and what is around it is quiet.
 */
const SIZE: [number, number] = [412, 250];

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
