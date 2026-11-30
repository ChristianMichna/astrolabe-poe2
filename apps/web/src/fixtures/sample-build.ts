// Sample data for layout and screenshots only.
// Everything here is invented: names, items, mods and numbers are fantasy
// values (marked as provenance "sample", fixture "calc-fake"). Nothing is
// game data and nothing may be copied into the catalog or a real guide.
// Real views get their data from packages/contracts once that lands.
import type { ItemView, ProvenanceView } from "@astrolabe/ui";

const SAMPLE: ProvenanceView = { kind: "sample", fixture: "calc-fake" };

export const SAMPLE_ITEMS: readonly ItemView[] = [
  {
    id: "sample/unique-helm",
    rarity: "unique",
    name: "Crown of the Silent Ember",
    baseType: "Soot Hood",
    itemClass: "Helmet",
    properties: [
      { label: "Energy Shield", value: "84", augmented: true },
      { label: "Quality", value: "+12%", augmented: true },
    ],
    requirements: [
      { label: "Level", value: "24", met: true },
      { label: "Int", value: "48", met: true },
    ],
    implicits: [],
    explicits: [
      { id: "u1", text: "+31 to maximum Energy Shield", kind: "prefix" },
      {
        id: "u2",
        text: "Ember stacks last 2 seconds longer",
        kind: "suffix",
        priority: true,
      },
      { id: "u3", text: "+22% to Fire Resistance", kind: "suffix" },
    ],
    flavour: "What once has burned never forgets the cold.",
    acquisition: "Drop, market price uncalibrated",
    provenance: SAMPLE,
  },
  {
    id: "sample/rare-body",
    rarity: "rare",
    name: "Ash Ward",
    baseType: "Slag Plate",
    itemClass: "Body Armour",
    properties: [
      { label: "Armour", value: "312", augmented: true },
      { label: "Energy Shield", value: "120" },
    ],
    requirements: [
      { label: "Level", value: "45", met: true },
      { label: "Str", value: "62", met: true },
      { label: "Int", value: "88", met: false },
    ],
    implicits: [{ id: "r0", text: "+12% to Fire Resistance", kind: "implicit" }],
    explicits: [
      {
        id: "r1",
        text: "+86 to maximum Life",
        kind: "prefix",
        tier: 2,
        range: "(80–94)",
        priority: true,
      },
      { id: "r2", text: "34% increased Energy Shield", kind: "prefix", tier: 3, range: "(27–35)" },
      { id: "r3", text: "+28% to Cold Resistance", kind: "suffix", tier: 4, range: "(26–30)" },
      { id: "r4", text: "+19 to Intelligence", kind: "suffix", tier: 5, range: "(18–22)" },
    ],
    acquisition: "Crafting plan",
    provenance: SAMPLE,
  },
  {
    id: "sample/magic-ring",
    rarity: "magic",
    baseType: "Fiery Bronze Band of Reach",
    itemClass: "Ring",
    properties: [],
    requirements: [{ label: "Level", value: "12", met: true }],
    implicits: [{ id: "m0", text: "+8% to Fire Resistance", kind: "implicit" }],
    explicits: [
      { id: "m1", text: "+14% to Fire Resistance", kind: "suffix" },
      { id: "m2", text: "9% increased Ember Duration", kind: "suffix" },
    ],
    acquisition: "Vendor",
    provenance: SAMPLE,
  },
  {
    id: "sample/normal-staff",
    rarity: "normal",
    baseType: "Coal Staff",
    itemClass: "Staff",
    properties: [{ label: "Spell Power", value: "+16%" }],
    requirements: [{ label: "Level", value: "3", met: true }],
    implicits: [{ id: "n0", text: "Gain an ember stack on kill", kind: "implicit" }],
    explicits: [],
    acquisition: "Starting gear",
    provenance: SAMPLE,
  },
];
