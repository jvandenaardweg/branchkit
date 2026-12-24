import { AppWindow, Dash, DatabaseTile, Dot, Label, Line, Picture } from "../home/drawing";

/** The database of the project, and a copy of it for each of two branches. */
export function WorktreeCover() {
  return (
    <Picture size={[650, 304]} className="cover">
      <Dash d="M0 150H56M110 0V96M110 226V300M328 0V26M328 124V176M328 274V300M610 75H650M610 225H650M540 0V26M540 124V176M540 274V300" />
      <Line d="M164 150C222 150 222 75 279 75H470" ink="g" />
      <Line d="M164 150C222 150 222 225 279 225H470" ink="g" />
      <AppWindow app="new-prices" x={540} y={75} width={140} height={98} />
      <AppWindow app="invoices" x={540} y={225} width={140} height={98} />
      <DatabaseTile x={110} y={150} size={108} ink="w" />
      <DatabaseTile x={328} y={75} size={98} ink="g" />
      <DatabaseTile x={328} y={225} size={98} ink="g" />
      <Dot x={164} y={150} ink="w" />
      {[75, 225].flatMap((y) => [279, 377, 470].map((x) => <Dot key={`${x} ${y}`} x={x} y={y} ink="g" />))}
      <Label x={110} y={228} ink="w">
        shop_dev
      </Label>
      <Label x={328} y={146} ink="w">
        add-sale
      </Label>
      <Label x={328} y={296} ink="w">
        fix-tax
      </Label>
    </Picture>
  );
}
