import { z } from "zod";
import {
  GuideListView,
  GuideView,
  PassiveTreeData,
  TreeBackdrop,
  TreeIconAtlas,
} from "@astrolabe/contracts/guide";
import type { TreeBackdropArt, TreeConnectorPicture, TreeIconSheet } from "@astrolabe/ui";
import { ApiError, whileServerStarts } from "./client";

/*
 * Saved guides from the local server: the list (GET /api/guides, `GuideListView`) and one guide
 * with the names and results behind it (GET /api/guides/:id/view, `GuideView`). Both answers are
 * checked against the contracts.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

export function get<T>(
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  return whileServerStarts(() => getOnce(url, schema, signal), signal);
}

async function getOnce<T>(
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  const response = await fetch(url, signal ? { signal } : {});
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
      parsed.success && parsed.data.error.code !== undefined
        ? { code: parsed.data.error.code }
        : undefined,
    );
  }
  const answer = schema.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}

export const loadGuideList = (signal?: AbortSignal): Promise<GuideListView> =>
  get("/api/guides", GuideListView, signal);

export const loadGuideView = (guideId: string, signal?: AbortSignal): Promise<GuideView> =>
  get(`/api/guides/${encodeURIComponent(guideId)}/view`, GuideView, signal);

/** An earlier revision of a guide (`GuideCommentsView.revisions` counts them), for the comparison. */
export const loadGuideRevision = (
  guideId: string,
  revision: number,
  signal?: AbortSignal,
): Promise<GuideView> =>
  get(
    `/api/guides/${encodeURIComponent(guideId)}/view?revision=${String(revision)}`,
    GuideView,
    signal,
  );

export const loadPassiveTree = (signal?: AbortSignal): Promise<PassiveTreeData> =>
  get("/api/tree", PassiveTreeData, signal);

/**
 * The node pictures of the passive tree: the atlas index and its image, joined for the renderer.
 * The image goes through `fetch` like every other call, so the app protocol adds the access token.
 */
export async function loadTreeIconSheet(signal?: AbortSignal): Promise<TreeIconSheet> {
  const init = signal ? { signal } : {};
  const [atlas, response] = await Promise.all([
    get("/api/tree/icons.json", TreeIconAtlas, signal),
    fetch("/api/tree/icons.png", init),
  ]);
  if (!response.ok) {
    throw new ApiError(
      `The server answered HTTP ${response.status} for the icon image.`,
      response.status,
    );
  }
  const image = await createImageBitmap(await response.blob());
  // The caller owns the bitmap; one that is not handed over is closed here.
  if (signal?.aborted) {
    image.close();
    throw new DOMException("Aborted", "AbortError");
  }
  if (image.width !== atlas.width || image.height !== atlas.height) {
    image.close();
    throw new ApiError(
      `The icon image is ${image.width}x${image.height} but its index says ${atlas.width}x${atlas.height}.`,
      502,
    );
  }
  return {
    image,
    cell: atlas.cell,
    columns: atlas.columns,
    icons: atlas.icons,
    frameSets: atlas.frameSets,
    frames: atlas.frames,
  };
}

/** Path of Building's backdrop for the main tree and for the guide's ascendancy. */
export interface LoadedTreeBackdrop {
  readonly main: TreeBackdropArt;
  readonly ascendancy: TreeBackdropArt;
  /** Every picture loaded for it; the caller closes them when the tree goes away. */
  readonly bitmaps: readonly ImageBitmap[];
}

const CONNECTOR_STATES = ["normal", "intermediate", "active"] as const;

/**
 * The tree backdrop: its index, picture, connector pictures and the portrait of `ascendancyId`.
 * Every picture must load; a failure is an error (the tree then shows its own lines), never a
 * backdrop with holes. An ascendancy the server lists no portrait for is drawn without one.
 */
export async function loadTreeBackdrop(
  ascendancyId: string,
  signal?: AbortSignal,
): Promise<LoadedTreeBackdrop> {
  const init = signal ? { signal } : {};
  const bitmaps: ImageBitmap[] = [];
  const picture = async (url: string, what: string): Promise<ImageBitmap> => {
    const response = await fetch(url, init);
    if (!response.ok) {
      throw new ApiError(
        `The server answered HTTP ${response.status} for the ${what}.`,
        response.status,
      );
    }
    const image = await createImageBitmap(await response.blob());
    bitmaps.push(image);
    return image;
  };
  try {
    const index = await get("/api/tree/backdrop.json", TreeBackdrop, signal);
    const place = Object.hasOwn(index.ascendancies, ascendancyId)
      ? index.ascendancies[ascendancyId as keyof typeof index.ascendancies]
      : undefined;
    const looks = Object.entries(index.connectors);
    // every request settles before a failure is reported, so no picture arrives after the cleanup
    const settled = await Promise.allSettled([
      picture("/api/tree/backdrop.png", "tree backdrop"),
      place === undefined
        ? Promise.resolve(undefined)
        : picture(
            `/api/tree/backdrop/ascendancy/${encodeURIComponent(ascendancyId)}.png`,
            "ascendancy portrait",
          ),
      ...looks.flatMap(([look]) =>
        CONNECTOR_STATES.map((state) =>
          picture(
            `/api/tree/backdrop/connector/${encodeURIComponent(look)}/${state}.png`,
            "tree connections",
          ),
        ),
      ),
    ]);
    const failed = settled.find((result) => result.status === "rejected");
    if (failed !== undefined) throw failed.reason;
    const [image, portrait, ...connectorImages] = settled.map((result) =>
      result.status === "fulfilled" ? result.value : undefined,
    );
    if (image === undefined) throw new Error("The tree backdrop picture is missing.");
    if (image.width !== index.width || image.height !== index.height) {
      throw new ApiError(
        `The backdrop image is ${image.width}x${image.height} but its index says ${index.width}x${index.height}.`,
        502,
      );
    }
    const { tile: t } = index;
    const tile = await createImageBitmap(image, t.x, t.y, t.width, t.height);
    bitmaps.push(tile);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

    const connectors: Record<
      string,
      Record<(typeof CONNECTOR_STATES)[number], TreeConnectorPicture>
    > = {};
    looks.forEach(([look, sizes], at) => {
      const of = (state: (typeof CONNECTOR_STATES)[number], offset: number) => {
        const bitmap = connectorImages[at * CONNECTOR_STATES.length + offset];
        if (bitmap === undefined) throw new Error(`No ${state} picture for ${look}`);
        return { image: bitmap, ...sizes[state] };
      };
      connectors[look] = {
        normal: of("normal", 0),
        intermediate: of("intermediate", 1),
        active: of("active", 2),
      };
    });
    const shared = {
      image,
      tile,
      effects: index.effects,
      nodeEffects: index.nodeEffects,
      connectors,
      defaultConnector: index.defaultConnector,
      ascendancyConnector: index.ascendancyConnector,
      nodeConnectors: index.nodeConnectors,
    };
    const { centre } = index;
    return {
      main: {
        ...shared,
        centre,
        ...(portrait === undefined
          ? {}
          : { portrait: { image: portrait, x: centre.x, y: centre.y, size: centre.portraitSize } }),
      },
      ascendancy: {
        ...shared,
        ...(portrait === undefined || place === undefined
          ? {}
          : { portrait: { image: portrait, ...place } }),
      },
      bitmaps,
    };
  } catch (error) {
    // nothing is handed over: close what was loaded
    for (const bitmap of bitmaps) bitmap.close();
    throw error;
  }
}
