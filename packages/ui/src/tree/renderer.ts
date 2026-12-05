import type { BackdropRect } from "@astrolabe/contracts/guide";
// WebGL renderer of the passive tree (PixiJS). Imperative on purpose: React
// owns the controls and overlays, this class owns the canvas, the camera and
// hit testing. Colours come from the --ef-tree-* design tokens. With the icon sheet the nodes
// carry the original icons and frames from Path of Building's tree data, sized and dimmed the way
// Path of Building draws them; without it they are Astrolabe's own shapes. With the backdrop the
// connections, the tree's centre, the effect pictures under nodes and the background are Path of
// Building's too; without it the connections are drawn lines on an engraved instrument.
// The desktop app forbids 'unsafe-eval' in its CSP; this module replaces the
// shader code generation that needs it, so the policy stays strict.
import "pixi.js/unsafe-eval";
import {
  Application,
  Container,
  Graphics,
  ImageSource,
  Mesh,
  MeshGeometry,
  Rectangle,
  Sprite,
  Texture,
  TilingSprite,
} from "pixi.js";
import type { PassiveTreeView, TreeEdgeView, TreeNodeShape, TreeNodeView } from "./tree-model";
import { implicitStarts, splitEdges } from "./tree-edges";
import { heatGlow } from "./tree-power";
import { artLook, artSizeOf, litNodes, type ArtSize } from "./tree-art";
import {
  addConnection,
  connectorLook,
  effectAlpha,
  EFFECT_SIZE,
  litRingRotation,
  StripBuilder,
  TILE_SCREEN_PX,
  type ConnectorState,
} from "./tree-backdrop";

export interface TreeHighlight {
  readonly allocated: ReadonlySet<string>;
  /** Allocated in the current stage. */
  readonly added: ReadonlySet<string>;
  /** Refunded in the current stage. */
  readonly refunded: ReadonlySet<string>;
  /** Search hits. */
  readonly matches: ReadonlySet<string>;
  /** Taken in a later stage: also in `allocated` (drawn lit), with a thin ring in the "new" colour (absent: none). */
  readonly planned?: ReadonlySet<string>;
  /**
   * Path of Building's heat map (see tree-power.ts): colour and strength (0..1) per passive that
   * could be allocated. Present = the heat map is on; passives without an entry are dimmed.
   */
  readonly heat?: ReadonlyMap<string, { readonly color: number; readonly strength: number }>;
  /** Passives a click would allocate (the path to the hovered one) or refund. */
  readonly preview?: ReadonlySet<string>;
}

/** Icon brightness of a passive without gain while the heat map is on (PoB draws them dark). */
const HEAT_IDLE_TINT = 0x3a3a3a;
/** The glow is built from this many stacked discs, wide and faint to small and dense (soft edge). */
const HEAT_GLOW_STEPS = 9;
/** Opacity of one disc, as a share of the glow's opacity; the discs add up where they overlap. */
const HEAT_GLOW_STEP_ALPHA = 0.2;
/** Ring around a heated passive, in the heat colour: radius factor (its opacity follows heatGlow). */
const HEAT_RING_RADIUS = 1.55;

export interface TreeCamera {
  /** Screen pixels per tree unit. */
  readonly scale: number;
  /** Screen position of tree point (0, 0). */
  readonly x: number;
  readonly y: number;
}

/** Cells of one node frame per allocation state. */
export interface TreeFrameCells {
  readonly unallocated: number;
  readonly canAllocate: number;
  readonly allocated: number;
}

/**
 * Node pictures: one image with square cells in rows (the server's icon atlas). The window loads
 * it; the renderer only cuts cells. Nodes without an entry are drawn without a picture.
 */
export interface TreeIconSheet {
  readonly image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /** Edge length of one cell in pixels. */
  readonly cell: number;
  /** Cells per row. */
  readonly columns: number;
  /** Node id to cell index (row-major, from 0). */
  readonly icons: Readonly<Record<string, number>>;
  /** Distinct node frames; absent or empty = icons without frames. */
  readonly frameSets?: readonly TreeFrameCells[];
  /** Node id to its index in `frameSets`. */
  readonly frames?: Readonly<Record<string, number>>;
}

/** A rectangle of the backdrop picture in pixels (as the contract's `BackdropRect`). */
export type TreeBackdropRect = Readonly<BackdropRect>;

/** One connector picture with its repeat length and drawn thickness in tree units. */
export interface TreeConnectorPicture {
  readonly image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  readonly length: number;
  readonly width: number;
}

/**
 * Path of Building's art behind and between the nodes (the server's backdrop): the window loads
 * the pictures, the renderer places them. Sizes in tree units are half extents.
 */
export interface TreeBackdropArt {
  /** The backdrop picture with the rings and effects (see the rectangles). */
  readonly image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /** The background pattern, repeated in screen space; a picture of its own. */
  readonly tile: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /** The tree's centre with its rings; given for the main tree only. */
  readonly centre?: {
    readonly x: number;
    readonly y: number;
    readonly ring: TreeBackdropRect;
    readonly ringSize: number;
    readonly litRing: TreeBackdropRect;
    readonly litRingSize: number;
  };
  /** The ascendancy portrait: in the tree's centre, or in the ascendancy's own place. */
  readonly portrait?: {
    readonly image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
    readonly x: number;
    readonly y: number;
    readonly size: number;
  };
  /**
   * The portrait of the ascendancy in its own part of the tree, where its nodes are drawn; given
   * when the ascendancy is part of the drawn tree.
   */
  readonly ascendancyPortrait?: {
    readonly image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
    readonly x: number;
    readonly y: number;
    readonly size: number;
  };
  readonly effects: readonly TreeBackdropRect[];
  /** Node id to its index in `effects`. */
  readonly nodeEffects: Readonly<Record<string, number>>;
  readonly connectors: Readonly<
    Record<string, Readonly<Record<ConnectorState, TreeConnectorPicture>>>
  >;
  readonly defaultConnector: string;
  readonly ascendancyConnector: string;
  readonly nodeConnectors: Readonly<Record<string, string>>;
}

export interface TreeRendererOptions {
  readonly view: PassiveTreeView;
  /** Connections, centre, effects and background as Path of Building draws them. */
  readonly backdrop?: TreeBackdropArt;
  /** Icons and frames of the nodes; without them the plain shapes show. */
  readonly iconSheet?: TreeIconSheet;
  /** Draw the engraved bezel ring around the whole tree. */
  readonly bezel?: boolean;
  readonly onHover?: (hit: { id: string; x: number; y: number } | null) => void;
  readonly onSelect?: (id: string | null) => void;
  readonly onCamera?: (camera: TreeCamera) => void;
  /** The WebGL context was lost after start; the canvas no longer shows the tree. */
  readonly onError?: (error: Error) => void;
}

/** Radius in tree units and minimum radius in screen pixels per shape. */
const NODE_SIZE: Readonly<Record<TreeNodeShape, { r: number; minPx: number }>> = {
  small: { r: 19, minPx: 0.9 },
  attribute: { r: 21, minPx: 1 },
  notable: { r: 34, minPx: 1.9 },
  keystone: { r: 52, minPx: 3.4 },
  jewelSocket: { r: 34, minPx: 2 },
  classStart: { r: 118, minPx: 6 },
  ascendancyStart: { r: 40, minPx: 3 },
  decoration: { r: 64, minPx: 0 },
};

/** Icon size of a class start relative to its rosette. */
const CLASS_START_ICON = 1.2;
/** Size of overlay rings (new, refunded) around a framed node relative to an unframed one. */
const FRAMED_RING_SCALE = 0.72;

/** Smallest frame radius in screen pixels, so framed nodes stay visible when zoomed out. */
const ART_MIN_PX: Readonly<Partial<Record<TreeNodeShape, number>>> = {
  small: 1.4,
  attribute: 1.4,
  notable: 4.5,
  keystone: 6,
  jewelSocket: 4,
  ascendancyStart: 4,
  classStart: 6,
};

interface FrameTextures {
  readonly unallocated: Texture;
  readonly canAllocate: Texture;
  readonly allocated: Texture;
}

/** The sprites of one node; `size` is absent for class starts (sized from their rosette). */
interface NodeArt {
  readonly size: ArtSize | undefined;
  readonly icon: Sprite | undefined;
  readonly frame: { readonly sprite: Sprite; readonly textures: FrameTextures } | undefined;
}

const EDGE_WIDTH = { allocated: 11, allocatedMinPx: 2.2, glow: 3.4 };
/** Thinnest connector in screen pixels per state, so connections stay visible zoomed out. */
const CONNECTOR_MIN_PX: Readonly<Record<ConnectorState, number>> = {
  normal: 1.2,
  intermediate: 2.4,
  active: 2.4,
};
const ZOOM = { min: 0.012, max: 1.6, step: 1.25, wheel: 0.0016 };
const HIT_PX = 9;
const GRID = 400;

interface Palette {
  engraving: string;
  bezel: string;
  edge: string;
  node: string;
  notable: string;
  keystone: string;
  allocated: string;
  added: string;
  respec: string;
  search: string;
  hover: string;
}

function readPalette(host: HTMLElement): Palette {
  const css = getComputedStyle(host);
  const v = (name: string) => {
    const value = css.getPropertyValue(`--ef-tree-${name}`).trim();
    if (!value) throw new Error(`Design token --ef-tree-${name} is not defined`);
    return value;
  };
  return {
    engraving: v("engraving"),
    bezel: v("bezel"),
    edge: v("edge"),
    node: v("node"),
    notable: v("node-notable"),
    keystone: v("node-keystone"),
    allocated: v("allocated"),
    added: v("new"),
    respec: v("respec"),
    search: v("search"),
    hover: v("hover"),
  };
}

function polygon(cx: number, cy: number, r: number, points: number, inner: number, rot = 0) {
  const out: number[] = [];
  for (let i = 0; i < points * 2; i++) {
    const rr = i % 2 === 0 ? r : r * inner;
    const a = rot + (Math.PI * i) / points;
    out.push(cx + Math.sin(a) * rr, cy - Math.cos(a) * rr);
  }
  return out;
}

export class TreeRenderer {
  private readonly app: Application;
  private readonly world = new Container();
  private tile: TilingSprite | undefined;
  private readonly backdropLayer = new Container();
  private readonly effectLayer = new Container();
  private readonly connectorLayer = new Container();
  private litRing: Sprite | undefined;
  private readonly effects = new Map<string, Sprite>();
  private readonly connectorTextures = new Map<string, Texture>();
  private readonly backdropTextures: Texture[] = [];
  private readonly backdropSources: ImageSource[] = [];
  private readonly engraving = new Graphics();
  private readonly baseEdges = new Graphics();
  private readonly activeEdges = new Graphics();
  private readonly heatLayer = new Graphics();
  private readonly nodes = new Graphics();
  private readonly iconLayer = new Container();
  private readonly frameLayer = new Container();
  private readonly art = new Map<string, NodeArt>();
  private iconSource: ImageSource | undefined;
  private readonly iconTextures: Texture[] = [];
  private readonly overlay = new Graphics();
  private readonly focusLayer = new Graphics();
  private focus: string | undefined;
  private hoverId: string | undefined;
  private readonly grid = new Map<string, TreeNodeView[]>();
  private readonly palette: Palette;
  private highlight: TreeHighlight = {
    allocated: new Set(),
    added: new Set(),
    refunded: new Set(),
    matches: new Set(),
  };
  private camera: TreeCamera = { scale: 0.03, x: 0, y: 0 };
  private redrawQueued = false;
  private renderQueued = false;
  private drawnScale = 0;
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private destroyed = false;
  private readonly resizeObserver: ResizeObserver;

  private constructor(
    private readonly host: HTMLElement,
    private readonly options: TreeRendererOptions,
    app: Application,
  ) {
    this.app = app;
    this.palette = readPalette(host);
    this.world.addChild(
      this.backdropLayer,
      this.effectLayer,
      this.engraving,
      this.connectorLayer,
      this.baseEdges,
      this.activeEdges,
      this.heatLayer,
      this.nodes,
      this.iconLayer,
      this.frameLayer,
      this.overlay,
      this.focusLayer,
    );
    app.stage.addChild(this.world);
    this.buildBackdrop();
    this.buildIcons();
    for (const n of options.view.nodes.values()) {
      if (n.shape === "decoration") continue;
      const key = `${Math.floor(n.x / GRID)}:${Math.floor(n.y / GRID)}`;
      this.grid.set(key, [...(this.grid.get(key) ?? []), n]);
    }
    this.drawStatic();
    this.bindInput();
    // Pixi's resizeTo follows window resizes only; entering full screen (a CSS class) changes the host
    // size without one, which left the canvas at its old size while labels were placed for the new one.
    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed) return;
      const { clientWidth, clientHeight } = this.host;
      if (clientWidth > 0 && clientHeight > 0) {
        this.app.renderer.resize(clientWidth, clientHeight);
        this.tile?.setSize(clientWidth, clientHeight);
      }
      this.queueRedraw();
    });
    this.resizeObserver.observe(host);
  }

  static async create(host: HTMLElement, options: TreeRendererOptions): Promise<TreeRenderer> {
    const app = new Application();
    try {
      await app.init({
        resizeTo: host,
        antialias: true,
        backgroundAlpha: 0,
        preference: "webgl",
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        autoDensity: true,
        // frames are drawn on demand (see invalidate): the tree is large and a
        // continuous ticker keeps software WebGL busy even while nothing moves
        autoStart: false,
        sharedTicker: false,
      });
      app.canvas.setAttribute("aria-hidden", "true");
      host.appendChild(app.canvas);
      return new TreeRenderer(host, options, app);
    } catch (cause) {
      // never leave a half-built canvas or WebGL context behind
      let cleanup = "";
      try {
        app.destroy({ removeView: true }, { children: true });
      } catch (destroyError) {
        cleanup = ` (cleanup failed too: ${destroyError instanceof Error ? destroyError.message : String(destroyError)})`;
      }
      throw new Error(`Tree renderer could not start${cleanup}`, { cause });
    }
  }

  /**
   * Background tile, centre, portrait and effect sprites, and one repeating texture per connector
   * picture. The pictures stay open: the window owns them.
   */
  private buildBackdrop(): void {
    const art = this.options.backdrop;
    if (art === undefined) return;
    const source = (resource: TreeBackdropArt["image"], repeat = false): ImageSource => {
      const made = new ImageSource({
        resource,
        autoGenerateMipmaps: true,
        scaleMode: "linear",
        ...(repeat ? { addressMode: "repeat" as const } : {}),
      });
      this.backdropSources.push(made);
      return made;
    };
    const texture = (from: ImageSource, rect?: TreeBackdropRect): Texture => {
      const made = new Texture({
        source: from,
        ...(rect === undefined
          ? {}
          : { frame: new Rectangle(rect.x, rect.y, rect.width, rect.height) }),
      });
      this.backdropTextures.push(made);
      return made;
    };
    const placed = (from: Texture, x: number, y: number, size: number): Sprite => {
      const made = new Sprite(from);
      made.anchor.set(0.5);
      made.position.set(x, y);
      made.setSize(2 * size);
      return made;
    };

    const tileTexture = texture(source(art.tile, true));
    this.tile = new TilingSprite({
      texture: tileTexture,
      width: Math.max(1, this.host.clientWidth),
      height: Math.max(1, this.host.clientHeight),
      tileScale: {
        x: TILE_SCREEN_PX / tileTexture.width,
        y: TILE_SCREEN_PX / tileTexture.height,
      },
    });
    this.app.stage.addChildAt(this.tile, 0);

    const sheet = source(art.image);
    if (art.portrait !== undefined) {
      const { image, x, y, size } = art.portrait;
      this.backdropLayer.addChild(placed(texture(source(image)), x, y, size));
    }
    if (art.ascendancyPortrait !== undefined) {
      const { image, x, y, size } = art.ascendancyPortrait;
      this.backdropLayer.addChild(placed(texture(source(image)), x, y, size));
    }
    if (art.centre !== undefined) {
      const c = art.centre;
      this.litRing = placed(texture(sheet, c.litRing), c.x, c.y, c.litRingSize);
      this.litRing.visible = false; // until a class start is lit (drawActive)
      this.backdropLayer.addChild(
        this.litRing,
        placed(texture(sheet, c.ring), c.x, c.y, c.ringSize),
      );
    }
    const effectTextures = art.effects.map((rect) => texture(sheet, rect));
    for (const n of this.options.view.nodes.values()) {
      const index = Object.hasOwn(art.nodeEffects, n.id) ? art.nodeEffects[n.id] : undefined;
      const effect = index === undefined ? undefined : effectTextures[index];
      if (effect === undefined) continue;
      const sprite = placed(effect, n.x, n.y, EFFECT_SIZE);
      this.effectLayer.addChild(sprite);
      this.effects.set(n.id, sprite);
    }
    for (const [look, pictures] of Object.entries(art.connectors)) {
      for (const state of ["normal", "intermediate", "active"] as const) {
        this.connectorTextures.set(
          `${look}/${state}`,
          texture(source(pictures[state].image, true)),
        );
      }
    }
  }

  /**
   * Sprites per node that has art: its icon and its frame. Cells are cut from one shared texture,
   * so all of them draw in few batches.
   */
  private buildIcons(): void {
    const sheet = this.options.iconSheet;
    if (sheet === undefined) return;
    const source = new ImageSource({
      resource: sheet.image,
      autoGenerateMipmaps: true,
      scaleMode: "linear",
    });
    this.iconSource = source;
    const cells = new Map<number, Texture>();
    const cellTexture = (cell: number): Texture => {
      let texture = cells.get(cell);
      if (texture === undefined) {
        texture = new Texture({
          source,
          frame: new Rectangle(
            (cell % sheet.columns) * sheet.cell,
            Math.floor(cell / sheet.columns) * sheet.cell,
            sheet.cell,
            sheet.cell,
          ),
        });
        cells.set(cell, texture);
        this.iconTextures.push(texture);
      }
      return texture;
    };
    const sprite = (texture: Texture, layer: Container): Sprite => {
      const made = new Sprite(texture);
      made.anchor.set(0.5);
      layer.addChild(made);
      return made;
    };
    for (const n of this.options.view.nodes.values()) {
      if (n.shape === "decoration") continue;
      const size = artSizeOf(n);
      if (size === undefined && n.shape !== "classStart") continue;
      const iconCell = sheet.icons[n.id];
      const showsIcon = size === undefined || size.icon > 0;
      const icon =
        iconCell !== undefined && showsIcon
          ? sprite(cellTexture(iconCell), this.iconLayer)
          : undefined;
      const setIndex = size === undefined ? undefined : sheet.frames?.[n.id];
      const set = setIndex === undefined ? undefined : sheet.frameSets?.[setIndex];
      const frame =
        set === undefined
          ? undefined
          : (() => {
              const textures: FrameTextures = {
                unallocated: cellTexture(set.unallocated),
                canAllocate: cellTexture(set.canAllocate),
                allocated: cellTexture(set.allocated),
              };
              return { sprite: sprite(textures.unallocated, this.frameLayer), textures };
            })();
      if (icon === undefined && frame === undefined) continue;
      this.art.set(n.id, { size, icon, frame });
    }
  }

  private hasIcon(n: TreeNodeView): boolean {
    return this.art.has(n.id);
  }

  /** The node shows its original frame; drawn rings would cover it. */
  private framed(n: TreeNodeView): boolean {
    return this.art.get(n.id)?.frame !== undefined;
  }

  /** Overlay rings sit closer to a framed node: its frame already reaches out to its neighbours. */
  private ringScale(n: TreeNodeView): number {
    return this.framed(n) ? FRAMED_RING_SCALE : 1;
  }

  /** Position and size follow the zoom (the frame has a pixel minimum); drawn with the static layer. */
  private layoutIcons(): void {
    for (const [id, art] of this.art) {
      const n = this.options.view.nodes.get(id);
      if (n === undefined) continue;
      const radius = this.radius(n);
      if (art.size === undefined) {
        // class start: the icon sits inside the rosette
        art.icon?.position.set(n.x, n.y);
        art.icon?.setSize(radius * CLASS_START_ICON);
        continue;
      }
      // the frame radius after the pixel minimum; the icon keeps its share of it
      const k = radius / art.size.frame;
      if (art.icon !== undefined) {
        art.icon.position.set(n.x, n.y);
        art.icon.setSize(2 * art.size.icon * k);
      }
      if (art.frame !== undefined) {
        art.frame.sprite.position.set(n.x, n.y);
        art.frame.sprite.setSize(2 * radius);
      }
    }
    this.tintIcons();
  }

  /** Allocated nodes show bright icons and the allocated frame, the others dimmed icons. */
  private tintIcons(): void {
    const lit = litNodes(this.options.view, this.highlight);
    for (const [id, art] of this.art) {
      const look = artLook(lit.has(id));
      const heat = this.highlight.heat;
      if (heat !== undefined && !lit.has(id)) {
        if (art.icon !== undefined) art.icon.tint = heat.get(id)?.color ?? HEAT_IDLE_TINT;
        if (art.frame !== undefined) art.frame.sprite.texture = art.frame.textures[look.frame];
        continue;
      }
      if (art.icon !== undefined) art.icon.tint = look.tint;
      if (art.frame !== undefined) art.frame.sprite.texture = art.frame.textures[look.frame];
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizeObserver.disconnect();
    this.clearConnectors();
    this.app.destroy({ removeView: true }, { children: true });
    // The sprites are gone; free the cell textures and the GPU copy of the sheet. The sheet's image
    // stays open: the window owns it and other canvases may still draw from it.
    for (const texture of this.iconTextures) texture.destroy(false);
    this.iconSource?.unload();
    for (const texture of this.backdropTextures) texture.destroy(false);
    for (const source of this.backdropSources) source.unload();
  }

  getCamera(): TreeCamera {
    return this.camera;
  }

  setHighlight(highlight: TreeHighlight): void {
    this.highlight = highlight;
    this.drawActive();
  }

  /** Ring around the hovered or picked node; drawn on its own layer. */
  setFocus(id: string | undefined): void {
    if (id === this.focus) return;
    this.focus = id;
    this.drawFocus();
  }

  /** Fits the given nodes (or the whole tree) into the view. */
  fit(ids?: Iterable<string>, padding = 0.08, minSpan = 800): void {
    let { minX, minY, maxX, maxY } = this.options.view.bounds;
    if (ids) {
      const pts = [...ids]
        .map((id) => this.options.view.nodes.get(id))
        .filter((n): n is TreeNodeView => n !== undefined);
      if (pts.length > 0) {
        minX = Math.min(...pts.map((n) => n.x));
        maxX = Math.max(...pts.map((n) => n.x));
        minY = Math.min(...pts.map((n) => n.y));
        maxY = Math.max(...pts.map((n) => n.y));
      }
    }
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === 0 || h === 0) return;
    const spanX = Math.max(maxX - minX, minSpan);
    const spanY = Math.max(maxY - minY, minSpan);
    const scale = this.clampScale(
      Math.min((w * (1 - 2 * padding)) / spanX, (h * (1 - 2 * padding)) / spanY),
    );
    this.setCamera({
      scale,
      x: w / 2 - ((minX + maxX) / 2) * scale,
      y: h / 2 - ((minY + maxY) / 2) * scale,
    });
  }

  /** Zooms by a factor around a screen point (default: view centre). */
  zoomBy(factor: number, at?: { x: number; y: number }): void {
    const p = at ?? { x: this.host.clientWidth / 2, y: this.host.clientHeight / 2 };
    const scale = this.clampScale(this.camera.scale * factor);
    const k = scale / this.camera.scale;
    this.setCamera({
      scale,
      x: p.x - (p.x - this.camera.x) * k,
      y: p.y - (p.y - this.camera.y) * k,
    });
  }

  panBy(dx: number, dy: number): void {
    this.setCamera({ ...this.camera, x: this.camera.x + dx, y: this.camera.y + dy });
  }

  /** Screen position of a node, for overlays. */
  project(id: string): { x: number; y: number } | undefined {
    const n = this.options.view.nodes.get(id);
    if (!n) return undefined;
    return {
      x: n.x * this.camera.scale + this.camera.x,
      y: n.y * this.camera.scale + this.camera.y,
    };
  }

  // ---------------------------------------------------------------- camera

  private clampScale(s: number): number {
    return Math.min(ZOOM.max, Math.max(ZOOM.min, s));
  }

  private setCamera(camera: TreeCamera): void {
    this.camera = camera;
    this.world.scale.set(camera.scale);
    this.world.position.set(camera.x, camera.y);
    this.queueRedraw();
    this.options.onCamera?.(camera);
  }

  /** Draws one frame on the next animation frame; many changes share it. */
  private invalidate(): void {
    if (this.renderQueued || this.destroyed) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (!this.destroyed) this.app.render();
    });
  }

  /** Widths and minimum sizes depend on the zoom; redraw once per frame at most. */
  private queueRedraw(): void {
    this.invalidate();
    if (this.redrawQueued || this.destroyed) return;
    this.redrawQueued = true;
    requestAnimationFrame(() => {
      this.redrawQueued = false;
      if (this.destroyed) return;
      if (Math.abs(this.drawnScale - this.camera.scale) / this.camera.scale > 0.04) {
        this.drawStatic();
        this.drawActive();
        this.drawFocus();
      }
    });
  }

  // ---------------------------------------------------------------- input

  private toTree(clientX: number, clientY: number) {
    const rect = this.host.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      sx,
      sy,
      x: (sx - this.camera.x) / this.camera.scale,
      y: (sy - this.camera.y) / this.camera.scale,
    };
  }

  private hitTest(x: number, y: number): TreeNodeView | undefined {
    const reach = HIT_PX / this.camera.scale;
    let best: TreeNodeView | undefined;
    let bestDist = Infinity;
    const gx = Math.floor(x / GRID);
    const gy = Math.floor(y / GRID);
    const cells = Math.ceil(reach / GRID) + 1;
    for (let i = gx - cells; i <= gx + cells; i++) {
      for (let j = gy - cells; j <= gy + cells; j++) {
        for (const n of this.grid.get(`${i}:${j}`) ?? []) {
          const d = Math.hypot(n.x - x, n.y - y);
          const r = Math.max(this.baseRadius(n), reach);
          if (d <= r && d < bestDist) {
            best = n;
            bestDist = d;
          }
        }
      }
    }
    return best;
  }

  private bindInput(): void {
    const el = this.app.canvas;
    el.style.touchAction = "none";
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const p = this.toTree(e.clientX, e.clientY);
        this.zoomBy(Math.exp(-e.deltaY * ZOOM.wheel), { x: p.sx, y: p.sy });
      },
      { passive: false },
    );
    el.addEventListener("pointerdown", (e) => {
      el.setPointerCapture(e.pointerId);
      this.drag = { x: e.clientX, y: e.clientY, moved: false };
    });
    el.addEventListener("pointermove", (e) => {
      if (this.drag) {
        const dx = e.clientX - this.drag.x;
        const dy = e.clientY - this.drag.y;
        if (this.drag.moved || Math.hypot(dx, dy) > 3) {
          this.drag = { x: e.clientX, y: e.clientY, moved: true };
          this.panBy(dx, dy);
          if (this.hoverId !== undefined) {
            this.hoverId = undefined;
            this.options.onHover?.(null);
          }
          return;
        }
      }
      const p = this.toTree(e.clientX, e.clientY);
      const hit = this.hitTest(p.x, p.y);
      el.style.cursor = hit ? "pointer" : this.drag ? "grabbing" : "grab";
      // report changes only: moving within one node must not re-render React
      if (hit?.id === this.hoverId) return;
      this.hoverId = hit?.id;
      const pos = hit ? this.project(hit.id) : undefined;
      this.options.onHover?.(hit && pos ? { id: hit.id, ...pos } : null);
    });
    el.addEventListener("pointerup", (e) => {
      const wasClick = this.drag && !this.drag.moved;
      this.drag = null;
      if (!wasClick) return;
      const p = this.toTree(e.clientX, e.clientY);
      this.options.onSelect?.(this.hitTest(p.x, p.y)?.id ?? null);
    });
    el.addEventListener("pointerleave", () => {
      if (this.drag) return;
      this.hoverId = undefined;
      this.options.onHover?.(null);
    });
    el.addEventListener("pointercancel", () => {
      this.drag = null;
      this.hoverId = undefined;
      this.options.onHover?.(null);
    });
    el.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.options.onError?.(new Error("The graphics context was lost (WebGL)"));
    });
  }

  // ---------------------------------------------------------------- drawing

  private px(n: number): number {
    return n / this.camera.scale;
  }

  /** Radius in tree units before the pixel minimum: the frame's where the node has art. */
  private baseRadius(n: TreeNodeView): number {
    return this.art.get(n.id)?.size?.frame ?? NODE_SIZE[n.shape].r;
  }

  private radius(n: TreeNodeView): number {
    const size = NODE_SIZE[n.shape];
    // Nodes with a picture stay big enough to be recognised when the tree is zoomed out.
    const minPx = this.hasIcon(n) ? Math.max(size.minPx, ART_MIN_PX[n.shape] ?? 0) : size.minPx;
    return Math.max(this.baseRadius(n), this.px(minPx));
  }

  private path(g: Graphics, e: TreeEdgeView): void {
    const a = this.options.view.nodes.get(e.a);
    const b = this.options.view.nodes.get(e.b);
    if (!a || !b) return;
    g.moveTo(a.x, a.y);
    if (e.arc) g.arc(e.arc.cx, e.arc.cy, e.arc.r, e.arc.start, e.arc.end, e.arc.anticlockwise);
    else g.lineTo(b.x, b.y);
  }

  private drawStatic(): void {
    this.invalidate();
    const { view } = this.options;
    const c = this.palette;
    this.drawnScale = this.camera.scale;

    const eng = this.engraving.clear();
    // With Path of Building's backdrop the engraving gives way to its art, as there.
    const engraved = this.options.backdrop === undefined;
    // engraved orbit rings of each group: the instrument's graduations
    for (const g of engraved ? view.groups : []) {
      for (const r of g.radii) if (r > 0) eng.circle(g.cx, g.cy, r);
    }
    eng.stroke({ width: 1, color: c.engraving, pixelLine: true });
    for (const n of view.nodes.values()) {
      if (n.shape !== "decoration" || !engraved) continue;
      // decoration nodes become an engraved rosette at their position
      const r = NODE_SIZE.decoration.r;
      eng.circle(n.x, n.y, r);
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI * i) / 3;
        eng.moveTo(n.x + Math.sin(a) * r * 0.35, n.y - Math.cos(a) * r * 0.35);
        eng.lineTo(n.x + Math.sin(a) * r, n.y - Math.cos(a) * r);
      }
    }
    eng.stroke({ width: 1, color: c.engraving, pixelLine: true, alpha: 1 });
    if (this.options.bezel !== false) this.drawBezel(eng);

    const edges = this.baseEdges.clear();
    if (engraved) {
      for (const e of view.edges) if (!e.classStart) this.path(edges, e);
      edges.stroke({ width: Math.max(4, this.px(1)), color: c.edge, alpha: 0.95 });
    }

    this.drawNodes();
  }

  private drawBezel(g: Graphics): void {
    const { minX, minY, maxX, maxY } = this.options.view.bounds;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const R = (Math.max(maxX - minX, maxY - minY) / 2) * 1.04;
    const c = this.palette;
    g.circle(cx, cy, R).circle(cx, cy, R * 1.035);
    g.stroke({ width: 1, color: c.bezel, pixelLine: true });
    for (let i = 0; i < 360; i += 2) {
      const a = (i * Math.PI) / 180;
      const len = i % 30 === 0 ? 0.035 : i % 10 === 0 ? 0.022 : 0.012;
      g.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
      g.lineTo(cx + Math.sin(a) * R * (1 + len), cy - Math.cos(a) * R * (1 + len));
    }
    g.stroke({ width: 1, color: c.bezel, pixelLine: true });
    // crosshair through the centre, broken around the middle
    const gap = R * 0.08;
    g.moveTo(cx - R, cy)
      .lineTo(cx - gap, cy)
      .moveTo(cx + gap, cy)
      .lineTo(cx + R, cy);
    g.moveTo(cx, cy - R)
      .lineTo(cx, cy - gap)
      .moveTo(cx, cy + gap)
      .lineTo(cx, cy + R);
    g.stroke({ width: 1, color: c.engraving, pixelLine: true });
  }

  /** Unallocated look of every node; allocation is drawn on top in drawActive. */
  private drawNodes(): void {
    const g = this.nodes.clear();
    const c = this.palette;
    const byShape = (shape: TreeNodeShape) =>
      [...this.options.view.nodes.values()].filter((n) => n.shape === shape);

    // Nodes with art show their icon and frame; the shapes below draw only the others.
    const plain = (shape: TreeNodeShape) => byShape(shape).filter((n) => !this.hasIcon(n));
    const unframed = (shape: TreeNodeShape) => byShape(shape).filter((n) => !this.framed(n));
    for (const n of plain("small")) g.circle(n.x, n.y, this.radius(n));
    g.fill({ color: c.node });
    for (const n of plain("attribute")) {
      const r = this.radius(n);
      g.poly([n.x, n.y - r, n.x + r, n.y, n.x, n.y + r, n.x - r, n.y]);
    }
    g.fill({ color: c.node });

    const ring = Math.max(5, this.px(1));
    // An icon without a frame keeps the drawn ring as its frame.
    for (const n of plain("notable")) g.circle(n.x, n.y, this.radius(n));
    g.fill({ color: c.notable, alpha: 0.25 });
    for (const n of unframed("notable")) g.circle(n.x, n.y, this.radius(n));
    g.stroke({ width: ring * 1.4, color: c.notable });
    for (const n of plain("notable")) g.circle(n.x, n.y, this.radius(n) * 0.42);
    g.fill({ color: c.notable });

    for (const n of unframed("jewelSocket")) {
      const r = this.radius(n);
      g.circle(n.x, n.y, r);
      g.moveTo(n.x - r * 1.3, n.y).lineTo(n.x + r * 1.3, n.y);
      g.moveTo(n.x, n.y - r * 1.3).lineTo(n.x, n.y + r * 1.3);
    }
    g.stroke({ width: ring * 1.2, color: c.notable });

    for (const n of plain("keystone")) {
      const r = this.radius(n);
      g.poly(polygon(n.x, n.y, r * 0.92, 8, 0.45));
    }
    g.fill({ color: c.keystone, alpha: 0.85 });
    for (const n of unframed("keystone")) g.circle(n.x, n.y, this.radius(n) * 1.15);
    g.stroke({ width: ring * 1.2, color: c.keystone });

    for (const n of unframed("ascendancyStart")) {
      const r = this.radius(n);
      g.circle(n.x, n.y, r);
      g.poly(polygon(n.x, n.y, r * 0.6, 2, 0.5));
    }
    g.stroke({ width: ring * 1.2, color: c.notable });

    for (const n of byShape("classStart")) {
      const r = this.radius(n);
      g.circle(n.x, n.y, r).circle(n.x, n.y, r * 0.78);
      for (let i = 0; i < 24; i++) {
        const a = (Math.PI * i) / 12;
        const len = i % 6 === 0 ? 0.62 : 0.7;
        g.moveTo(n.x + Math.sin(a) * r * len, n.y - Math.cos(a) * r * len);
        g.lineTo(n.x + Math.sin(a) * r * 0.78, n.y - Math.cos(a) * r * 0.78);
      }
    }
    g.stroke({ width: ring * 1.2, color: c.keystone, alpha: 0.9 });
    this.layoutIcons();
  }

  /** Allocation, new points, respecs, search hits and focus. */
  private drawActive(): void {
    this.invalidate();
    const { view } = this.options;
    const h = this.highlight;
    const c = this.palette;
    const e = this.activeEdges.clear();
    const o = this.overlay.clear();

    const width = Math.max(EDGE_WIDTH.allocated, this.px(EDGE_WIDTH.allocatedMinPx));
    const { kept, fresh, refunded } = splitEdges(view, h);
    if (this.options.backdrop !== undefined) {
      this.drawConnectors(kept, fresh, refunded);
      this.drawBackdropState();
    } else {
      for (const edge of fresh) this.path(e, edge);
      e.stroke({ width: width * EDGE_WIDTH.glow, color: c.added, alpha: 0.16 });
      for (const edge of kept) this.path(e, edge);
      e.stroke({ width, color: c.allocated, alpha: 0.9 });
      for (const edge of fresh) this.path(e, edge);
      e.stroke({ width, color: c.added });
      for (const edge of refunded) this.path(e, edge);
      e.stroke({ width: width * 0.7, color: c.respec, alpha: 0.75 });
    }

    const nodes = (ids: Iterable<string>) =>
      [...ids].map((id) => view.nodes.get(id)).filter((n): n is TreeNodeView => !!n);
    const allocated = nodes([...h.allocated, ...implicitStarts(view, h)]);
    const added = nodes(h.added);
    const ring = Math.max(6, this.px(1.2));

    // glow under new points
    for (const n of added) o.circle(n.x, n.y, this.radius(n) * 2.2 * this.ringScale(n));
    o.fill({ color: c.added, alpha: 0.14 });
    for (const n of allocated) {
      if (h.added.has(n.id) || this.hasIcon(n)) continue;
      this.shapePath(o, n, 1);
    }
    o.fill({ color: c.allocated });
    for (const n of added) if (!this.hasIcon(n)) this.shapePath(o, n, 1);
    o.fill({ color: c.added });
    for (const n of allocated) {
      // the allocated frame shows it (an ascendancy start keeps one frame, as in Path of Building)
      if (this.framed(n)) continue;
      if (n.shape === "notable" || n.shape === "keystone" || n.shape === "jewelSocket")
        o.circle(n.x, n.y, this.radius(n) * 1.45);
    }
    o.stroke({ width: ring, color: c.allocated, alpha: 0.8 });
    // New points with a picture get a ring in the "new" colour instead of the filled shape.
    for (const n of added) {
      if (!this.hasIcon(n) || this.framed(n)) continue;
      // two rings: new points differ by shape as well as by colour
      const r = this.radius(n);
      o.circle(n.x, n.y, r * 1.45).circle(n.x, n.y, r * 1.75);
    }
    o.stroke({ width: ring * 1.2, color: c.added });
    // A framed new point keeps its frame in view: one thin ring just outside it.
    for (const n of added) if (this.framed(n)) o.circle(n.x, n.y, this.radius(n) * 1.1);
    o.stroke({ width: ring * 0.8, color: c.added });
    this.tintIcons();

    // refunded: amber ring struck through
    for (const n of nodes(h.refunded)) {
      const r = this.radius(n) * 1.5 * this.ringScale(n);
      o.circle(n.x, n.y, r);
      o.moveTo(n.x - r * 0.7, n.y + r * 0.7).lineTo(n.x + r * 0.7, n.y - r * 0.7);
    }
    o.stroke({ width: ring * 1.2, color: c.respec });

    // planned (taken in a later stage): lit like the allocated ones, plus a thin dim ring
    for (const n of nodes(h.planned ?? new Set<string>())) {
      o.circle(n.x, n.y, this.radius(n) * 1.5 * this.ringScale(n));
    }
    o.stroke({ width: ring, color: c.added, alpha: 0.45 });

    for (const n of nodes(h.matches)) o.circle(n.x, n.y, this.radius(n) + this.px(6));
    o.stroke({ width: Math.max(8, this.px(1.5)), color: c.search });

    this.drawHeat(litNodes(view, h));
    for (const n of nodes(h.preview ?? [])) o.circle(n.x, n.y, this.radius(n) * 1.3 + this.px(3));
    o.stroke({ width: Math.max(6, this.px(1.2)), color: c.hover, alpha: 0.85 });
  }

  /**
   * The heat map under the nodes: a glow in the heat colour, stronger for stronger passives, and the
   * plain shape filled with it where a passive has no picture (pictures are tinted in tintIcons).
   */
  private drawHeat(lit: ReadonlySet<string>): void {
    const g = this.heatLayer.clear();
    const heat = this.highlight.heat;
    if (heat === undefined) return;
    const { view } = this.options;
    for (const [id, { color, strength }] of heat) {
      const n = view.nodes.get(id);
      if (n === undefined || lit.has(id)) continue;
      const glow = heatGlow(strength);
      // a soft glow: stacked discs from the full radius down to a small, dense core
      for (let i = 0; i < HEAT_GLOW_STEPS; i++) {
        const share = 1 - (0.85 * i) / HEAT_GLOW_STEPS;
        g.circle(n.x, n.y, this.radius(n) * glow.radius * share * this.ringScale(n));
        g.fill({ color, alpha: glow.alpha * HEAT_GLOW_STEP_ALPHA });
      }
      // a bright ring on top of the glow: the best passives stand out from far away
      g.circle(n.x, n.y, this.radius(n) * HEAT_RING_RADIUS * this.ringScale(n));
      g.stroke({ width: Math.max(8, this.px(2.2)), color, alpha: glow.ringAlpha });
      if (!this.hasIcon(n)) {
        this.shapePath(g, n, 1);
        g.fill({ color });
      }
    }
  }

  /**
   * Connections as Path of Building draws them: the picture of their look in the state of the
   * connection (both ends allocated: active; new in this stage: intermediate, PoB's look for a path
   * being allocated; else normal). Refunded connections take the intermediate picture tinted in
   * the respec colour, as PoB tints connections it compares. One mesh per look and state.
   */
  private drawConnectors(
    kept: readonly TreeEdgeView[],
    fresh: readonly TreeEdgeView[],
    refunded: readonly TreeEdgeView[],
  ): void {
    const art = this.options.backdrop;
    if (art === undefined) return;
    const { view } = this.options;
    this.clearConnectors();
    const lit = new Set([...kept, ...fresh, ...refunded]);
    const groups: { edges: readonly TreeEdgeView[]; state: ConnectorState; tint?: string }[] = [
      { edges: view.edges.filter((e) => !e.classStart && !lit.has(e)), state: "normal" },
      { edges: refunded, state: "intermediate", tint: this.palette.respec },
      { edges: kept, state: "active" },
      { edges: fresh, state: "intermediate" },
    ];
    for (const { edges, state, tint } of groups) {
      const builders = new Map<string, StripBuilder>();
      for (const edge of edges) {
        const a = view.nodes.get(edge.a);
        const b = view.nodes.get(edge.b);
        if (a === undefined || b === undefined) continue;
        let look = connectorLook(a, b, art);
        if (!Object.hasOwn(art.connectors, look)) look = art.defaultConnector;
        const picture = art.connectors[look]?.[state];
        if (picture === undefined) continue;
        let builder = builders.get(look);
        if (builder === undefined) {
          const half = Math.max(picture.width, this.px(CONNECTOR_MIN_PX[state])) / 2;
          builder = new StripBuilder(half, picture.length);
          builders.set(look, builder);
        }
        addConnection(builder, edge, view.nodes);
      }
      for (const [look, builder] of builders) {
        const texture = this.connectorTextures.get(`${look}/${state}`);
        if (texture === undefined || builder.empty) continue;
        const geometry = new MeshGeometry(builder.build());
        // a repeating texture cannot share a batch with others
        geometry.batchMode = "no-batch";
        const mesh = new Mesh({ geometry, texture });
        if (tint !== undefined) mesh.tint = tint;
        this.connectorLayer.addChild(mesh);
      }
    }
  }

  /**
   * Removes the connector meshes with their geometry: a mesh does not free its geometry when it is
   * destroyed, and every redraw builds new ones.
   */
  private clearConnectors(): void {
    for (const child of this.connectorLayer.removeChildren()) {
      if (child instanceof Mesh) child.geometry.destroy();
      child.destroy({ children: true });
    }
  }

  /** Effect pictures light up with their node; the lit ring points to the lit class start. */
  private drawBackdropState(): void {
    const { view } = this.options;
    const lit = litNodes(view, this.highlight);
    for (const [id, sprite] of this.effects) {
      const n = view.nodes.get(id);
      if (n !== undefined) sprite.alpha = effectAlpha(n, lit.has(id));
    }
    const centre = this.options.backdrop?.centre;
    if (this.litRing === undefined || centre === undefined) return;
    const start = [...view.nodes.values()].find((n) => n.shape === "classStart" && lit.has(n.id));
    this.litRing.visible = start !== undefined;
    if (start !== undefined) this.litRing.rotation = litRingRotation(centre, start);
  }

  private drawFocus(): void {
    this.invalidate();
    const g = this.focusLayer.clear();
    const focus = this.focus ? this.options.view.nodes.get(this.focus) : undefined;
    if (!focus) return;
    g.circle(focus.x, focus.y, this.radius(focus) + this.px(5));
    g.stroke({ width: Math.max(6, this.px(1.5)), color: this.palette.hover });
  }

  private shapePath(g: Graphics, n: TreeNodeView, k: number): void {
    const r = this.radius(n) * k;
    switch (n.shape) {
      case "attribute":
        g.poly([n.x, n.y - r, n.x + r, n.y, n.x, n.y + r, n.x - r, n.y]);
        return;
      case "keystone":
        g.poly(polygon(n.x, n.y, r * 0.92, 8, 0.45));
        return;
      case "notable":
      case "jewelSocket":
        g.circle(n.x, n.y, r * 0.78);
        return;
      case "classStart":
      case "decoration":
        return;
      default:
        g.circle(n.x, n.y, r);
    }
  }
}
