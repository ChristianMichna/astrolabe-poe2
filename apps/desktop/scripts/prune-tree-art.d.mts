/** Removes the tree art from every tree data folder but the newest; returns the removed paths. */
export function pruneTreeArt(treeDataDir: string): Promise<string[]>;
export default function afterPack(context: { appOutDir: string }): Promise<void>;
