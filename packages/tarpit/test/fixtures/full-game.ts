const plays = [
  "50ce3igaha2cegiaecegig5aic4aicgagcieiaicgeiagciega",
  "icgeiagc1eiegai1cecegaceiagecaiegaceiagdicgaeciagc",
  "eciagaeaicgaeciagceaicgagci6eaeceaic6gegiaegiceaig",
  "eciaegiceg5aic4aicgageicgageiciaiegciageicgaiegcie",
  "3agaicgai3eaeceagciaecgaiceagciaeagcicecgaiceagcia",
  "eceag4i6ic5eiagciegaicgeiagciegaicgeiagciegaic1ege",
  "iag1ceceiacegaiecageiacegaiecageiacageiacegaieg6ca",
  "ceia6gcecgiaceigcaiecgiadgeaicegiafcgaicgeiagciega",
  "iciegaicgeiagc1eiegai1cecegaiecageiacegaidgciaecga",
  "iceagciaeagciaecgaicg6eae4icgaicg7eae5icgaiegche3a",
].join("");

const UPRIGHT = "abcdefghij";

export const fullGame = Array.from(plays, (play) =>
  UPRIGHT.includes(play)
    ? { column: UPRIGHT.indexOf(play), rotation: 1 as const }
    : { column: Number(play), rotation: 0 as const }
);
