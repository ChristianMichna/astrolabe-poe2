import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PobBuilds, PobBuildsError, listBuilds, readBuild } from "../src/main/pob-builds.js";

// Fantasy builds: only the file handling is checked, not real Path of Building data.
const SETTINGS = {
  folders: ["PoB/Builds"],
  maxFiles: 5,
  maxDepth: 1,
  maxEntries: 50,
  maxFileBytes: 2000,
  maxCodeChars: 100000,
};
const XML = '<?xml version="1.0"?>\n<PathOfBuilding2><Build level="1"/></PathOfBuilding2>';

let docs: string;
let folder: string;
beforeEach(async () => {
  docs = await mkdtemp(join(tmpdir(), "pob-builds-"));
  folder = join(docs, "PoB", "Builds");
  await mkdir(folder, { recursive: true });
});
afterEach(async () => {
  await rm(docs, { recursive: true, force: true });
});

const file = async (name: string, body = XML, mtimeSec?: number) => {
  const path = join(folder, name);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, body, "utf8");
  if (mtimeSec !== undefined) await utimes(path, mtimeSec, mtimeSec);
};
const failure = (p: Promise<unknown>): Promise<Error> =>
  p.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e as Error,
  );

describe("listBuilds", () => {
  it("lists .xml builds newest first, also one folder down, and ignores other files", async () => {
    await file("Old.xml", XML, 1_000_000);
    await file("Sub/New.xml", XML, 2_000_000);
    await file("notes.txt", "x");
    const { builds, truncated } = await listBuilds(folder, SETTINGS);
    expect(builds.map((b) => b.id)).toEqual(["Sub/New.xml", "Old.xml"]);
    expect(builds[0]?.name).toBe("New");
    expect(truncated).toBe(false);
  });

  it("says when there are more builds than it lists", async () => {
    for (let i = 0; i < 7; i++) await file(`b${String(i)}.xml`);
    const { builds, truncated } = await listBuilds(folder, SETTINGS);
    expect(builds).toHaveLength(5);
    expect(truncated).toBe(true);
  });
});

describe("readBuild", () => {
  it("returns the build as a Path of Building code that unpacks to the same XML", async () => {
    await file("Mine.xml");
    const built = await readBuild(folder, "Mine.xml", SETTINGS);
    expect(built.name).toBe("Mine");
    const raw = Buffer.from(built.code.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    expect(inflateSync(raw).toString("utf8")).toBe(XML);
  });

  it("refuses ids that leave the folder or are no .xml", async () => {
    await file("Mine.xml");
    await writeFile(join(docs, "secret.xml"), XML);
    for (const id of [
      "../../secret.xml",
      "/etc/passwd.xml",
      "C:/x.xml",
      "a\\b.xml",
      "Mine.txt",
      "",
      "a//b.xml",
      "Mine/foo.txt:evil.xml",
      "CON.xml",
      "dir/nul.xml",
      "dir. /x.xml",
      "a/b?.xml",
    ]) {
      expect((await failure(readBuild(folder, id, SETTINGS))) instanceof PobBuildsError).toBe(true);
    }
  });

  it("stops listing after the entry budget and reports it", async () => {
    for (let i = 0; i < 8; i++) await writeFile(join(folder, `other${i}.txt`), "x");
    await file("Mine.xml");
    const listed = await listBuilds(folder, { ...SETTINGS, maxEntries: 3 });
    expect(listed.truncated).toBe(true);
  });

  it("works when the folder is a file-system root style path with a trailing separator", async () => {
    await file("Mine.xml");
    const built = await readBuild(folder + "/", "Mine.xml", SETTINGS);
    expect(built.name).toBe("Mine");
  });

  it("refuses a build whose code is larger than the server accepts", async () => {
    await file("Mine.xml");
    expect(
      (await failure(readBuild(folder, "Mine.xml", { ...SETTINGS, maxCodeChars: 5 }))).message,
    ).toMatch(/too large/);
  });

  it("refuses a link that leads out of the folder", async () => {
    await writeFile(join(docs, "outside.xml"), XML);
    try {
      await symlink(join(docs, "outside.xml"), join(folder, "link.xml"));
    } catch {
      return; // links need rights on some systems
    }
    expect((await failure(readBuild(folder, "link.xml", SETTINGS))).message).toMatch(/not a build/);
  });

  it("refuses a file that is too large or not a Path of Building build", async () => {
    await file("Big.xml", XML + " ".repeat(3000));
    await file("Other.xml", "<html></html>");
    expect((await failure(readBuild(folder, "Big.xml", SETTINGS))).message).toMatch(/too large/);
    expect((await failure(readBuild(folder, "Other.xml", SETTINGS))).message).toMatch(
      /not a Path of Building/,
    );
  });
});

describe("PobBuilds", () => {
  const make = (chosen?: string) => {
    let stored = chosen;
    return new PobBuilds({
      settings: SETTINGS,
      documentsDir: () => docs,
      readChosen: () => Promise.resolve(stored),
      writeChosen: (f) => {
        stored = f;
        return Promise.resolve();
      },
      pickFolder: () => Promise.resolve(join(docs, "Elsewhere")),
    });
  };

  it("finds the usual folder and reports when there is none", async () => {
    await file("Mine.xml");
    expect((await make().list()).builds).toHaveLength(1);
    await rm(folder, { recursive: true });
    expect(await make().list()).toEqual({ found: false, builds: [], truncated: false });
  });

  it("uses a chosen folder and remembers it", async () => {
    await mkdir(join(docs, "Elsewhere"), { recursive: true });
    await writeFile(join(docs, "Elsewhere", "Else.xml"), XML);
    const pob = make();
    expect((await pob.chooseFolder()).builds.map((b) => b.id)).toEqual(["Else.xml"]);
    expect((await pob.list()).builds.map((b) => b.id)).toEqual(["Else.xml"]);
    expect((await pob.read("Else.xml")).name).toBe("Else");
  });
});
