import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * The local server's answers for the guide pages, taken from the stored reference builds in
 * evals/reference-builds (see the README there). Used by the Vite dev server (`pnpm dev:reference`)
 * and by the Playwright tests, so the guide window can be developed and tested without a server,
 * Path of Building or a run. Numbers in the views are stored PoB results; nothing is calculated.
 */

export const REFERENCE_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "evals",
  "reference-builds",
);

export interface ReferenceBuildInfo {
  name: string;
  guideId: string;
  skillIdea: string;
  dataReleaseId: string;
  pobVersion: string;
}

export interface ReferenceManifest {
  format: "astrolabe-reference-builds";
  version: 1;
  dataReleaseId: string;
  builds: ReferenceBuildInfo[];
}

export interface ReferenceAnswer {
  status: number;
  /** JSON body; ignored when `bytes` is set. */
  body: unknown;
  /** A file answer (an item image of the data release), sent as is with `contentType`. */
  bytes?: Buffer;
  contentType?: string;
}

/**
 * Item images are not stored with the reference builds: they belong to a data release (extracted
 * in CI only, ADR-0007). Set `ASTROLABE_REFERENCE_RELEASE` to an unpacked data release that has
 * `assets/items` (r16 or later) and the reference mode serves its images and fills the gear cards'
 * `icon` from that release's base items and uniques, as the local server does. Without it, the
 * gear shows its slot icons.
 */
export const REFERENCE_RELEASE_ENV = "ASTROLABE_REFERENCE_RELEASE";

interface IconSource {
  dir: string;
  base: Map<string, string>;
  unique: Map<string, string>;
}

const iconMap = (dir: string, file: string): Map<string, string> => {
  const parsed = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
    entities: { id: string; icon?: string }[];
  };
  return new Map(
    parsed.entities.flatMap((e) => (e.icon === undefined ? [] : [[e.id, e.icon] as const])),
  );
};

/** The icon source for `dir`, or an error when it is set but is not an unpacked data release. */
export function loadIconSource(dir: string): IconSource {
  const root = resolve(dir);
  if (
    !existsSync(join(root, "baseItem.json")) ||
    !existsSync(join(root, "uniqueItem.json")) ||
    !existsSync(join(root, "assets", "items"))
  ) {
    throw new Error(
      `${REFERENCE_RELEASE_ENV}=${dir} is not an unpacked data release with assets/items.`,
    );
  }
  return {
    dir: root,
    base: iconMap(root, "baseItem.json"),
    unique: iconMap(root, "uniqueItem.json"),
  };
}

type SpecShape =
  { kind: "unique"; uniqueId: string } | { kind: "crafted"; baseItemId: string } | { kind: string };
type CardShape = { icon?: string } | null;
interface GearShape {
  guide: {
    gear: {
      tiers: { slots: { target: SpecShape; minimum?: SpecShape; alternatives: SpecShape[] }[] }[];
    };
  };
  gear: { target: CardShape; minimum?: CardShape; alternatives: CardShape[] }[];
}

/**
 * Fills a missing `icon` on the view's item cards from `icons`. The view's gear entries are the
 * guide's gear slots in order (tier by tier), so each card's item spec is at the same position.
 */
export function withIcons<T>(view: T, icons: IconSource): T {
  const shaped = view as unknown as GearShape;
  const specs = shaped.guide.gear.tiers.flatMap((t) => t.slots);
  if (specs.length !== shaped.gear.length) {
    // Dev tooling only: say why the gear keeps its slot icons instead of failing the whole view.
    console.warn(
      `Reference mode: ${String(shaped.gear.length)} gear entries but ${String(specs.length)} gear slots; item images left out.`,
    );
    return view;
  }
  const iconOf = (spec: SpecShape | undefined): string | undefined => {
    if (spec === undefined) return undefined;
    if ("uniqueId" in spec) return icons.unique.get(spec.uniqueId);
    if ("baseItemId" in spec) return icons.base.get(spec.baseItemId);
    return undefined;
  };
  const fill = (
    card: CardShape | undefined,
    spec: SpecShape | undefined,
  ): CardShape | undefined => {
    if (card === null || card === undefined || card.icon !== undefined) return card;
    const icon = iconOf(spec);
    return icon === undefined ? card : { ...card, icon };
  };
  const gear = shaped.gear.map((entry, i) => {
    const slot = specs[i];
    const minimum = fill(entry.minimum, slot?.minimum);
    return {
      ...entry,
      target: fill(entry.target, slot?.target) ?? null,
      ...(minimum === undefined ? {} : { minimum }),
      alternatives: entry.alternatives.map((c, j) => fill(c, slot?.alternatives[j]) ?? null),
    };
  });
  return { ...shaped, gear } as unknown as T;
}

const ITEM_IMAGE = /^\/api\/release-assets\/assets\/items\/([A-Za-z0-9_.-]+\.png)$/;

const read = (file: string): unknown =>
  JSON.parse(readFileSync(join(REFERENCE_DIR, file), "utf8")) as unknown;

export const loadManifest = (): ReferenceManifest => read("manifest.json") as ReferenceManifest;

/** The guide view of a reference build, as `GET /api/guides/:id/view` answers it. */
export const loadView = (name: string): unknown => read(`${name}.view.json`);

interface ViewShape {
  guide: {
    request: { mode: { hardcore: boolean; ssf: boolean } };
    summary: { ascendancyId: string; mainSkillId: string };
    metadata: { guideId: string; dataReleaseId: string; generatedAt: string };
  };
  names: Record<string, string>;
}

const error = (status: number, message: string): ReferenceAnswer => ({
  status,
  body: { error: { code: "reference_build", message } },
});

let cache: { tree: unknown; views: Map<string, ViewShape>; icons?: IconSource } | undefined;
function data(): NonNullable<typeof cache> {
  if (cache === undefined) {
    const releaseDir = process.env[REFERENCE_RELEASE_ENV];
    const icons =
      releaseDir === undefined || releaseDir === "" ? undefined : loadIconSource(releaseDir);
    const views = new Map<string, ViewShape>();
    for (const build of loadManifest().builds) {
      const view = loadView(build.name) as ViewShape;
      views.set(build.guideId, icons === undefined ? view : withIcons(view, icons));
    }
    cache = { tree: read("tree.json"), views, ...(icons === undefined ? {} : { icons }) };
  }
  return cache;
}

/** Answers one API call of the guide pages, or `undefined` for a path that is not an API path. */
export function answerReferenceApi(method: string, rawUrl: string): ReferenceAnswer | undefined {
  const url = new URL(rawUrl, "http://reference.invalid");
  const path = url.pathname;
  if (!path.startsWith("/api/")) return undefined;
  const { tree, views, icons } = data();
  const image = ITEM_IMAGE.exec(path);
  if (method === "GET" && image?.[1] !== undefined) {
    if (icons === undefined) {
      return error(404, `Item images need ${REFERENCE_RELEASE_ENV} (an unpacked data release).`);
    }
    const file = join(icons.dir, "assets", "items", image[1]);
    if (!existsSync(file)) return error(404, `No item image ${image[1]} in the data release.`);
    return { status: 200, body: null, bytes: readFileSync(file), contentType: "image/png" };
  }
  if (method === "GET" && path === "/api/guides") {
    return {
      status: 200,
      body: {
        guides: [...views.values()].map((v) => ({
          guideId: v.guide.metadata.guideId,
          dataReleaseId: v.guide.metadata.dataReleaseId,
          generatedAt: v.guide.metadata.generatedAt,
          ascendancyId: v.guide.summary.ascendancyId,
          ...(v.names[`ascendancy:${v.guide.summary.ascendancyId}`] === undefined
            ? {}
            : { ascendancyName: v.names[`ascendancy:${v.guide.summary.ascendancyId}`] }),
          mainSkillId: v.guide.summary.mainSkillId,
          ...(v.names[`gem:${v.guide.summary.mainSkillId}`] === undefined
            ? {}
            : { mainSkillName: v.names[`gem:${v.guide.summary.mainSkillId}`] }),
          current: true,
          origin: "imported",
          mode: v.guide.request.mode,
        })),
        archived: [],
      },
    };
  }
  if (method === "GET" && path === "/api/tree") return { status: 200, body: tree };
  if (method === "GET" && path === "/api/guides/patch-status") {
    return {
      status: 200,
      body: { enabled: false, releaseId: loadManifest().dataReleaseId, running: false, guides: [] },
    };
  }
  if (url.searchParams.has("revision")) {
    return error(404, "Reference builds have no earlier revisions.");
  }
  const guide = /^\/api\/guides\/([^/]+)(?:\/(view|comments))?$/.exec(path);
  if (method === "GET" && guide?.[1] !== undefined) {
    const id = decodeURIComponent(guide[1]);
    const view = views.get(id);
    if (view === undefined) return error(404, `No reference build with the guide id ${id}.`);
    if (guide[2] === "view") return { status: 200, body: view };
    if (guide[2] === "comments") {
      return {
        status: 200,
        body: {
          guideId: id,
          reason: "This is a stored reference build; comments need a run of this installation.",
          sections: [],
          comments: [],
          revisions: 0,
        },
      };
    }
  }
  // Other icons are not part of the reference builds; the window shows its own.
  return error(404, `The reference builds do not answer ${method} ${path}.`);
}
