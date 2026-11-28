import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
  body: unknown;
}

const read = (file: string): unknown =>
  JSON.parse(readFileSync(join(REFERENCE_DIR, file), "utf8")) as unknown;

export const loadManifest = (): ReferenceManifest => read("manifest.json") as ReferenceManifest;

/** The guide view of a reference build, as `GET /api/guides/:id/view` answers it. */
export const loadView = (name: string): unknown => read(`${name}.view.json`);

interface ViewShape {
  guide: {
    summary: { ascendancyId: string; mainSkillId: string };
    metadata: { guideId: string; dataReleaseId: string; generatedAt: string };
  };
  names: Record<string, string>;
}

const error = (status: number, message: string): ReferenceAnswer => ({
  status,
  body: { error: { code: "reference_build", message } },
});

let cache: { tree: unknown; views: Map<string, ViewShape> } | undefined;
function data(): NonNullable<typeof cache> {
  if (cache === undefined) {
    const views = new Map<string, ViewShape>();
    for (const build of loadManifest().builds)
      views.set(build.guideId, loadView(build.name) as ViewShape);
    cache = { tree: read("tree.json"), views };
  }
  return cache;
}

/** Answers one API call of the guide pages, or `undefined` for a path that is not an API path. */
export function answerReferenceApi(method: string, rawUrl: string): ReferenceAnswer | undefined {
  const url = new URL(rawUrl, "http://reference.invalid");
  const path = url.pathname;
  if (!path.startsWith("/api/")) return undefined;
  const { tree, views } = data();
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
        })),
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
  // Icons and release images are not part of the reference builds; the window shows its own.
  return error(404, `The reference builds do not answer ${method} ${path}.`);
}
