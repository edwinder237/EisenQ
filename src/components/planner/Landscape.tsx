import { Fragment } from "react";
import { pathThrough, type RoadLayout } from "~/lib/year-goals";

// The hills behind the year's road (GoalsView), drawn in the app's own
// colours (the --sun, --h… variables in src/styles/globals.css). No sky: the
// page's texture shows through.

type Point = [x: number, y: number];
interface Scene {
  w: number;
  h: number;
  sun: [x: number, y: number, r: number];
  rings: number[];
  hills: { line: Point[]; fill: string; edge: string; pines: [x: number, y: number, h: number][]; pine: string }[];
  house: Point;
  flag: Point;
}

const WIDE: Scene = {
  w: 1170, h: 556.3, sun: [1000, 262, 80], rings: [128, 182, 244, 314, 392], house: [52, 456], flag: [1104, 262],
  hills: [
    { line: [[-10, 352], [90, 318], [190, 342], [330, 268], [450, 326], [560, 300], [690, 344], [830, 318], [960, 350], [1180, 322]], fill: "--h1", edge: "--h1e", pines: [], pine: "" },
    { line: [[-10, 384], [120, 372], [250, 346], [400, 378], [540, 340], [680, 372], [800, 344], [930, 372], [1180, 350]], fill: "--h2", edge: "--h2e", pine: "--h2e",
      pines: [[212, 361, 24], [226, 357, 30], [241, 357, 22], [520, 353, 24], [535, 350, 30], [552, 350, 22], [566, 353, 18]] },
    { line: [[-10, 436], [130, 416], [300, 398], [470, 414], [610, 418], [720, 384], [810, 326], [890, 296], [965, 300], [1025, 276], [1081, 248], [1125, 268], [1180, 302]], fill: "--h3", edge: "--h3e", pine: "--tree",
      pines: [[372, 436, 30], [388, 440, 40], [405, 438, 28], [664, 436, 28], [680, 432, 38], [697, 432, 26], [1134, 316, 26], [1148, 322, 34]] },
    { line: [[-10, 532], [180, 538], [400, 522], [620, 514], [790, 474], [960, 428], [1180, 384]], fill: "--h4", edge: "--h4e", pine: "--tree2",
      pines: [[892, 470, 34], [912, 470, 48], [934, 462, 36], [1096, 424, 42], [1118, 424, 58], [1142, 416, 44], [300, 548, 30], [318, 552, 42], [338, 548, 30]] },
  ],
};

/** The same picture in less width: hills and trees move together, circles stay round. */
const squeezed = (s: Scene, w: number): Scene => {
  const x = (v: number) => (v * w) / s.w;
  return {
    ...s, w, sun: [x(s.sun[0]), s.sun[1], s.sun[2]], house: [x(s.house[0]), s.house[1]], flag: [x(s.flag[0]), s.flag[1]],
    hills: s.hills.map((h) => ({ ...h, line: h.line.map(([a, b]): Point => [x(a), b]), pines: h.pines.map(([a, b, c]): [number, number, number] => [x(a), b, c]) })),
  };
};

const SCENES: Record<RoadLayout, Scene> = {
  wide: WIDE,
  side: squeezed(WIDE, 875),
  tall: {
    w: 400, h: 520, sun: [292, 84, 40], rings: [66, 96, 130, 168, 210], house: [30, 394], flag: [232, 66],
    hills: [
      { line: [[-10, 214], [60, 190], [130, 118], [180, 66], [214, 52], [252, 72], [310, 116], [360, 128], [410, 160]], fill: "--h1", edge: "--h1e", pines: [], pine: "" },
      { line: [[-10, 236], [60, 214], [140, 188], [230, 176], [320, 128], [410, 142]], fill: "--h2", edge: "--h2e", pine: "--h2e", pines: [[196, 172, 20], [208, 170, 26], [382, 158, 24]] },
      { line: [[-10, 330], [50, 268], [120, 266], [220, 298], [320, 306], [410, 288]], fill: "--h3", edge: "--h3e", pine: "--tree", pines: [[196, 296, 22], [210, 298, 30], [372, 312, 26], [386, 310, 34]] },
      { line: [[-10, 420], [90, 428], [200, 418], [300, 366], [410, 356]], fill: "--h4", edge: "--h4e", pine: "--tree2", pines: [[352, 432, 34], [370, 436, 46], [388, 430, 34], [30, 510, 28], [46, 514, 38]] },
    ],
  },
};

const PULL = 0.17;
const pine = (x: number, y: number, h: number) => {
  const w = h * 0.3;
  return `M${x},${y - h}l${w * 0.62},${h * 0.42}h${-w * 0.24}l${w * 0.62},${h * 0.44}h${-w * 0.84}v${h * 0.14}h${-w * 0.32}v${-h * 0.14}h${-w * 0.84}l${w * 0.62},${-h * 0.44}h${-w * 0.24}Z`;
};

export function Landscape({ layout }: { layout: RoadLayout }) {
  const { h, sun, rings, hills, house, flag } = SCENES[layout];
  return (
    <>
      {rings.map((r) => <circle key={r} cx={sun[0]} cy={sun[1]} r={r} fill="none" stroke="var(--ring)" />)}
      <circle cx={sun[0]} cy={sun[1]} r={sun[2]} fill="var(--sun)" />
      {hills.map(({ line, fill, edge, pines, pine: tree }, i) => {
        const d = pathThrough(line, PULL);
        return (
          <Fragment key={fill}>
            {i === 3 && (
              <g transform={`translate(${house[0]},${house[1]})`}>
                <path d="M-17,14V-3L0,-17L17,-3V14Z" fill="var(--tree)" />
                <path d="M-21,0L0,-18L21,0" fill="none" stroke="var(--h3e)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                <rect x="-5" y="-2" width="10" height="9" rx="1" fill="var(--go)" />
              </g>
            )}
            <path d={`${d}V${h + 4}H${line[0]![0]}Z`} fill={`var(${fill})`} />
            <path d={d} fill="none" stroke={`var(${edge})`} />
            {pines.length > 0 && <path d={pines.map((p) => pine(...p)).join("")} fill={`var(${tree})`} />}
          </Fragment>
        );
      })}
      <path d={`M${flag[0]},${flag[1]}v-50`} stroke="var(--ink)" strokeWidth="2.2" strokeLinecap="round" />
      <path d={`M${flag[0] + 1},${flag[1] - 50}l25,8l-25,8Z`} fill="var(--go)" />
    </>
  );
}
