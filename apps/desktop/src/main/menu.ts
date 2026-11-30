import type { MenuItemConstructorOptions } from "electron";

export interface MenuActions {
  copyDiagnostics(): void;
  openLogFolder(): void;
}

/*
 * The window's menu (shown with Alt). The roles keep copy and paste, zoom and full screen working;
 * the Help menu holds what a friend needs when something goes wrong. Finding text in a guide is
 * the page's own Ctrl+F, not a menu entry.
 */
export function buildMenuTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  return [
    { label: "File", submenu: [{ role: "quit" }] },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "Copy diagnostics", click: () => actions.copyDiagnostics() },
        { label: "Open log folder", click: () => actions.openLogFolder() },
      ],
    },
  ];
}
