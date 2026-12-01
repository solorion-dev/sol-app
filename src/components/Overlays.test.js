import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Overlays.jsx holds Sol's floating surfaces: Autocomplete (the
// composer suggestion panel), Drawer (the conversations sidebar),
// ContextMenu (the message long-press menu, with reactions, submenus
// and a self-positioning layout effect), AttachSheet (the attachment
// action sheet) and Dialog (the generic modal shell). Their contracts
// are worth pinning without a phone: gating, exact labels and aria
// attributes, which callback fires with which argument, and the
// ContextMenu geometry math. Mock `react` with per-slot state (the
// suite style of Screens.test.js / ApprovalCard.test.js), stub ./Icon
// and ../data/prototypeData's reduceMotion, then drive the components
// by calling them, running the captured effects, and invoking the
// handler props found in the returned element tree — no DOM or
// testing-library needed.
//
// Pinned oddities (pinned as-is, not "fixed"):
// - Autocomplete's copy line has a redundant ternary: the <b> is
//   item.name on both branches.
// - Several class strings keep a trailing space from concatenation:
//   ContextMenu's root menu is "context-menu " before it is
//   positioned, menu items are "menu-item " with no extra class, and
//   a submenu is "context-submenu " when it does not flip left.
// - ContextMenu's "More" item reports aria-expanded as !!submenu, so
//   it reads expanded while the nested "save" submenu is open too.
// - Drawer always renders both date-group headings ("Today",
//   "Previous 7 days") even when a group is empty, and a thread whose
//   group is neither string is silently dropped from the list.
// - Drawer search matches against title + " " + preview, so a query
//   can match across the title/preview boundary.
// - ContextMenu's layout effect deps are [menu.messageId, submenu,
//   details] — moving the anchor (menu.x / menu.y) alone does not
//   re-run positioning.
// - The layout effect's originY for a menu opening above its anchor
//   is the full (capped) height, not height - something.
//
// Unreachable branches: none found. Every conditional in the file is
// reachable through props or hook state.
const mocks = vi.hoisted(() => {
  const holder = {
    states: [],
    setters: [],
    refs: [],
    cursor: 0,
    refCursor: 0,
    effect: null,
    effectDeps: undefined,
    layoutEffect: null,
    layoutEffectDeps: undefined,
  };
  holder.useState = vi.fn((initial) => {
    const index = holder.cursor++;
    if (!(index in holder.states)) holder.states[index] = initial;
    if (!holder.setters[index]) {
      holder.setters[index] = vi.fn((update) => {
        holder.states[index] =
          typeof update === "function" ? update(holder.states[index]) : update;
      });
    }
    return [holder.states[index], holder.setters[index]];
  });
  holder.useRef = vi.fn((initial) => {
    const index = holder.refCursor++;
    if (!(index in holder.refs)) holder.refs[index] = { current: initial };
    return holder.refs[index];
  });
  holder.useEffect = vi.fn((fn, deps) => {
    holder.effect = fn;
    holder.effectDeps = deps;
  });
  holder.useLayoutEffect = vi.fn((fn, deps) => {
    holder.layoutEffect = fn;
    holder.layoutEffectDeps = deps;
  });
  return holder;
});

const dataMocks = vi.hoisted(() => ({
  reduceMotion: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useState: mocks.useState,
    useRef: mocks.useRef,
    useEffect: mocks.useEffect,
    useLayoutEffect: mocks.useLayoutEffect,
  };
});

vi.mock("./Icon", () => ({
  Icon: () => null,
  ButtonUtility: () => null,
}));

vi.mock("../data/prototypeData", () => dataMocks);

import * as Overlays from "./Overlays.jsx";
import { Autocomplete, Drawer, ContextMenu, AttachSheet, Dialog } from "./Overlays.jsx";
import { Icon, ButtonUtility } from "./Icon.jsx";

// ContextMenu state slots, in declaration order.
const SUBMENU = 0;
const DETAILS = 1;
const POSITION = 2;

function resetHolder() {
  mocks.states = [];
  mocks.setters = [];
  mocks.refs = [];
  mocks.cursor = 0;
  mocks.refCursor = 0;
  mocks.effect = null;
  mocks.effectDeps = undefined;
  mocks.layoutEffect = null;
  mocks.layoutEffectDeps = undefined;
  mocks.useState.mockClear();
  mocks.useRef.mockClear();
  mocks.useEffect.mockClear();
  mocks.useLayoutEffect.mockClear();
}

function rewind() {
  mocks.cursor = 0;
  mocks.refCursor = 0;
}

let windowMock;

beforeEach(() => {
  resetHolder();
  dataMocks.reduceMotion.mockReset();
  dataMocks.reduceMotion.mockReturnValue(false);
  windowMock = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("window", windowMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// --- Autocomplete helpers ------------------------------------------

function mentionItem(overrides = {}) {
  return { name: "Kiki Bouchard", kind: "Partner", icon: "at", description: "unused", ...overrides };
}

function commandItem(overrides = {}) {
  return { name: "summarize", kind: "unused", icon: "spark", description: "Summarize this chat", ...overrides };
}

function renderAutocomplete(overrides = {}) {
  const props = {
    picker: { type: "slash" },
    items: [commandItem()],
    activeIndex: 0,
    select: vi.fn(),
    ...overrides,
  };
  return { props, tree: Autocomplete(props) };
}

function rowsOf(tree) {
  // Panel children are [heading, items.map(...)] — the rows are the
  // single nested array child.
  return tree.props.children[1];
}

// --- Drawer helpers --------------------------------------------------

function thread(id, overrides = {}) {
  return {
    id,
    title: `Title ${id}`,
    preview: `Preview ${id}`,
    time: `Time ${id}`,
    group: "Today",
    ...overrides,
  };
}

function renderDrawer(overrides = {}) {
  const props = {
    threads: [thread("t1")],
    search: "",
    setSearch: vi.fn(),
    close: vi.fn(),
    choose: vi.fn(),
    newChat: vi.fn(),
    settings: vi.fn(),
    exportChat: vi.fn(),
    activeId: "t1",
    draft: "",
    ...overrides,
  };
  return { props, tree: Drawer(props) };
}

function asideOf(tree) {
  return tree.props.children[1];
}

function asideChildren(tree) {
  return asideOf(tree).props.children;
}

function searchLabelOf(tree) {
  return asideChildren(tree)[2];
}

function groupDivsOf(tree) {
  return asideChildren(tree)[3].props.children;
}

function groupRows(tree, groupIndex) {
  // Group children are [h3, rows.map(...)] — the rows are the single
  // nested array child.
  return groupDivsOf(tree)[groupIndex].props.children[1];
}

// --- ContextMenu helpers ---------------------------------------------

function makeMenu(overrides = {}) {
  return {
    messageId: "m1",
    role: "assistant",
    starred: false,
    pinned: false,
    isImage: false,
    at: 1_700_000_000_000,
    x: 100,
    y: 100,
    ...overrides,
  };
}

function renderMenu(overrides = {}) {
  const props = { menu: makeMenu(overrides.menu), act: vi.fn(), dismiss: vi.fn(), ...overrides.props };
  rewind();
  return { props, tree: ContextMenu(props) };
}

function renderMenuWith(stateOverrides = {}, menuOverrides = {}) {
  if (stateOverrides.submenu !== undefined) mocks.states[SUBMENU] = stateOverrides.submenu;
  if (stateOverrides.details !== undefined) mocks.states[DETAILS] = stateOverrides.details;
  if (stateOverrides.position !== undefined) mocks.states[POSITION] = stateOverrides.position;
  return renderMenu({ menu: menuOverrides });
}

function menuDivOf(tree) {
  return tree.props.children;
}

function sectionsOf(tree) {
  return menuDivOf(tree).props.children.props.children;
}

function emojiRowOf(tree) {
  return sectionsOf(tree)[0];
}

function firstSectionOf(tree) {
  return sectionsOf(tree)[1].props.children;
}

function secondSectionOf(tree) {
  return sectionsOf(tree)[3].props.children;
}

function moreWrapOf(tree) {
  // The More section's only child is the wrap element itself.
  return sectionsOf(tree)[5].props.children;
}

function moreItemOf(tree) {
  return moreWrapOf(tree).props.children[0];
}

function submenuOf(tree) {
  return moreWrapOf(tree).props.children[1];
}

function deleteItemOf(tree) {
  return sectionsOf(tree)[7].props.children;
}

// Invoke the captured layout effect with a fake menu node / shell.
function runLayout({ node, menuOverrides = {} } = {}) {
  renderMenu({ menu: menuOverrides });
  // Mutate the ref object the component created — the layout effect
  // closes over that exact object and reads .current when it runs.
  mocks.refs[0].current = node;
  return mocks.layoutEffect();
}

function fakeShell(rect) {
  return { getBoundingClientRect: vi.fn(() => rect) };
}

function fakeNode({ shell, scrollHeight = 300 }) {
  return { closest: vi.fn(() => shell), scrollHeight };
}

// --- AttachSheet helpers ---------------------------------------------

function renderAttach(overrides = {}) {
  const props = {
    close: vi.fn(),
    camera: vi.fn(),
    photos: vi.fn(),
    videos: vi.fn(),
    files: vi.fn(),
    codex: vi.fn(),
    ...overrides,
  };
  rewind();
  return { props, tree: AttachSheet(props) };
}

function attachRows(tree) {
  return tree.props.children.props.children;
}

// === Module exports ===================================================

describe("Overlays module exports", () => {
  it("exports exactly the five overlays and nothing else", () => {
    expect(Object.keys(Overlays).sort()).toEqual([
      "AttachSheet",
      "Autocomplete",
      "ContextMenu",
      "Dialog",
      "Drawer",
    ]);
  });

  it("exports each overlay as a function", () => {
    for (const name of ["Autocomplete", "Drawer", "ContextMenu", "AttachSheet", "Dialog"]) {
      expect(typeof Overlays[name]).toBe("function");
    }
  });
});

// === Autocomplete =====================================================

describe("Autocomplete gating", () => {
  it("renders null when picker is null, even with items", () => {
    expect(renderAutocomplete({ picker: null }).tree).toBeNull();
  });

  it("renders null when picker is undefined", () => {
    expect(renderAutocomplete({ picker: undefined }).tree).toBeNull();
  });

  it("renders null when items is empty, even with a picker", () => {
    expect(renderAutocomplete({ items: [] }).tree).toBeNull();
  });

  it("renders the panel for one item", () => {
    expect(renderAutocomplete().tree).not.toBeNull();
  });
});

describe("Autocomplete panel and headings per picker type", () => {
  const cases = [
    ["mention", "Mention suggestions", "Mention someone"],
    ["demo", "Prototype demos", "Prototype demos"],
    ["slash", "Slash commands", "Commands"],
    ["anything-else", "Slash commands", "Commands"],
    [undefined, "Slash commands", "Commands"],
  ];
  for (const [type, ariaLabel, heading] of cases) {
    it(`picker type ${String(type)} labels the panel '${ariaLabel}' with heading '${heading}'`, () => {
      const items = type === "mention" ? [mentionItem()] : [commandItem()];
      const { tree } = renderAutocomplete({ picker: { type }, items });
      expect(tree.type).toBe("div");
      expect(tree.props.className).toBe("autocomplete-panel");
      expect(tree.props.id).toBe("composer-suggestions");
      expect(tree.props["data-autocomplete"]).toBe("true");
      expect(tree.props.role).toBe("listbox");
      expect(tree.props["aria-label"]).toBe(ariaLabel);
      const headingEl = tree.props.children[0];
      expect(headingEl.type).toBe("div");
      expect(headingEl.props.className).toBe("autocomplete-heading");
      expect(headingEl.props.children).toBe(heading);
    });
  }
});

describe("Autocomplete rows", () => {
  it("renders one button row per item, in order, keyed by item name", () => {
    const items = [commandItem({ name: "alpha" }), commandItem({ name: "beta" }), commandItem({ name: "gamma" })];
    const { tree } = renderAutocomplete({ items });
    const rows = rowsOf(tree);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.key)).toEqual(["alpha", "beta", "gamma"]);
    expect(rows.map((r) => r.props.id)).toEqual(["suggestion-0", "suggestion-1", "suggestion-2"]);
    for (const row of rows) {
      expect(row.type).toBe("button");
      expect(row.props.type).toBe("button");
      expect(row.props.className).toBe("autocomplete-row");
      expect(row.props.role).toBe("option");
    }
  });

  it("marks only the activeIndex row aria-selected", () => {
    const items = [commandItem({ name: "a" }), commandItem({ name: "b" }), commandItem({ name: "c" })];
    const { tree } = renderAutocomplete({ items, activeIndex: 1 });
    expect(rowsOf(tree).map((r) => r.props["aria-selected"])).toEqual([false, true, false]);
  });

  it("marks no row selected when activeIndex is out of range", () => {
    const items = [commandItem({ name: "a" }), commandItem({ name: "b" })];
    const { tree } = renderAutocomplete({ items, activeIndex: 7 });
    expect(rowsOf(tree).map((r) => r.props["aria-selected"])).toEqual([false, false]);
  });

  it("clicking a row selects that exact item object", () => {
    const items = [commandItem({ name: "a" }), commandItem({ name: "b" })];
    const { props, tree } = renderAutocomplete({ items });
    rowsOf(tree)[1].props.onClick();
    expect(props.select).toHaveBeenCalledTimes(1);
    expect(props.select).toHaveBeenCalledWith(items[1]);
    expect(props.select.mock.calls[0][0]).toBe(items[1]);
  });

  it("pointer-down on a row prevents default (keeps composer focus)", () => {
    const { tree } = renderAutocomplete();
    const event = { preventDefault: vi.fn() };
    rowsOf(tree)[0].props.onPointerDown(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("each row ends with an aria-hidden ↵ kbd hint", () => {
    const { tree } = renderAutocomplete();
    const kbd = rowsOf(tree)[0].props.children[2];
    expect(kbd.type).toBe("kbd");
    expect(kbd.props["aria-hidden"]).toBe("true");
    expect(kbd.props.children).toBe("↵");
    expect(rowsOf(tree)[0].props.children).toHaveLength(3);
  });
});

describe("Autocomplete mention rows", () => {
  it("shows initials in an avatar span: first letters of the first two name parts", () => {
    const { tree } = renderAutocomplete({
      picker: { type: "mention" },
      items: [mentionItem({ name: "Kiki Bouchard" })],
    });
    const avatar = rowsOf(tree)[0].props.children[0];
    expect(avatar.type).toBe("span");
    expect(avatar.props.className).toBe("autocomplete-avatar");
    expect(avatar.props.children).toBe("KB");
  });

  it("a single-part name yields a single initial", () => {
    const { tree } = renderAutocomplete({
      picker: { type: "mention" },
      items: [mentionItem({ name: "Madonna" })],
    });
    expect(rowsOf(tree)[0].props.children[0].props.children).toBe("M");
  });

  it("a three-part name is sliced to two initials, case preserved", () => {
    const { tree } = renderAutocomplete({
      picker: { type: "mention" },
      items: [mentionItem({ name: "john ronald reuel" })],
    });
    expect(rowsOf(tree)[0].props.children[0].props.children).toBe("jr");
  });

  it("the copy shows the name in <b> and the kind in <small>", () => {
    const { tree } = renderAutocomplete({
      picker: { type: "mention" },
      items: [mentionItem({ name: "Deven Bouchard", kind: "Family" })],
    });
    const copy = rowsOf(tree)[0].props.children[1];
    expect(copy.props.className).toBe("autocomplete-copy");
    expect(copy.props.children[0].type).toBe("b");
    expect(copy.props.children[0].props.children).toBe("Deven Bouchard");
    expect(copy.props.children[1].type).toBe("small");
    expect(copy.props.children[1].props.children).toBe("Family");
  });
});

describe("Autocomplete command/demo rows", () => {
  it("shows the item icon at size 18 in a command-icon span", () => {
    const { tree } = renderAutocomplete({ items: [commandItem({ icon: "zap" })] });
    const span = rowsOf(tree)[0].props.children[0];
    expect(span.type).toBe("span");
    expect(span.props.className).toBe("command-icon");
    expect(span.props.children.type).toBe(Icon);
    expect(span.props.children.props).toEqual({ name: "zap", size: 18 });
  });

  it("demo rows use the icon path too, with the description in <small>", () => {
    const { tree } = renderAutocomplete({
      picker: { type: "demo" },
      items: [commandItem({ name: "camp", description: "Open the camp demo" })],
    });
    const row = rowsOf(tree)[0];
    expect(row.props.children[0].props.className).toBe("command-icon");
    const copy = row.props.children[1];
    expect(copy.props.children[0].props.children).toBe("camp");
    expect(copy.props.children[1].props.children).toBe("Open the camp demo");
  });

  it("slash rows show the name in <b> and the description in <small>", () => {
    const { tree } = renderAutocomplete({
      items: [commandItem({ name: "rename", description: "Rename this chat" })],
    });
    const copy = rowsOf(tree)[0].props.children[1];
    expect(copy.props.children[0].props.children).toBe("rename");
    expect(copy.props.children[1].props.children).toBe("Rename this chat");
  });
});

// === Drawer ===========================================================

describe("Drawer shell", () => {
  it("renders the open drawer layer as a modal dialog labelled Conversations", () => {
    const { tree } = renderDrawer();
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("drawer-layer open");
    expect(tree.props["data-overlay"]).toBe("drawer");
    expect(tree.props.role).toBe("dialog");
    expect(tree.props["aria-modal"]).toBe("true");
    expect(tree.props["aria-label"]).toBe("Conversations");
    expect(tree.props.children).toHaveLength(2);
  });

  it("the scrim button closes, with aria-label 'Close conversations'", () => {
    const { props, tree } = renderDrawer();
    const scrim = tree.props.children[0];
    expect(scrim.type).toBe("button");
    expect(scrim.props.className).toBe("drawer-scrim");
    expect(scrim.props["aria-label"]).toBe("Close conversations");
    expect(scrim.props.onClick).toBe(props.close);
  });

  it("the aside is a .drawer holding top bar, new chat, search, list and profile in order", () => {
    const { tree } = renderDrawer();
    expect(asideOf(tree).type).toBe("aside");
    expect(asideOf(tree).props.className).toBe("drawer");
    const children = asideChildren(tree);
    expect(children).toHaveLength(5);
    expect(children[0].props.className).toBe("drawer-top");
    expect(children[1].props.className).toBe("new-chat-button");
    expect(children[2].props.className).toBe("search");
    expect(children[3].props.className).toBe("thread-list");
    expect(children[4].props.className).toBe("profile");
  });

  it("the top bar shows 'Conversations' and a ButtonUtility close wired to close", () => {
    const { props, tree } = renderDrawer();
    const [strong, closeBtn] = asideChildren(tree)[0].props.children;
    expect(strong.type).toBe("strong");
    expect(strong.props.children).toBe("Conversations");
    expect(closeBtn.type).toBe(ButtonUtility);
    expect(closeBtn.props).toEqual({
      className: "drawer-close",
      label: "Close conversations",
      icon: "x",
      size: 19,
      onClick: props.close,
    });
  });

  it("the new-chat button is wired straight to newChat and reads ' New chat' after the icon", () => {
    const { props, tree } = renderDrawer();
    const button = asideChildren(tree)[1];
    expect(button.type).toBe("button");
    expect(button.props.onClick).toBe(props.newChat);
    expect(button.props.children[0].type).toBe(Icon);
    expect(button.props.children[0].props).toEqual({ name: "newchat" });
    // Leading space is part of the string child.
    expect(button.props.children[1]).toBe(" New chat");
  });

  it("the profile footer is Scotty / Free plan / SG with a settings ButtonUtility", () => {
    const { props, tree } = renderDrawer();
    const profile = asideChildren(tree)[4];
    const [avatar, name, settingsBtn] = profile.props.children;
    expect(avatar.props.className).toBe("profile-avatar");
    expect(avatar.props.children).toBe("SG");
    expect(name.props.children[0].type).toBe("b");
    expect(name.props.children[0].props.children).toBe("Scotty");
    expect(name.props.children[1].type).toBe("small");
    expect(name.props.children[1].props.children).toBe("Free plan");
    expect(settingsBtn.type).toBe(ButtonUtility);
    expect(settingsBtn.props).toEqual({
      label: "Open settings",
      icon: "settings",
      tooltipSide: "top",
      onClick: props.settings,
    });
  });
});

describe("Drawer search", () => {
  it("the search label holds a search icon at 18 and the controlled input", () => {
    const { tree } = renderDrawer({ search: "hello" });
    const label = searchLabelOf(tree);
    expect(label.type).toBe("label");
    const icon = label.props.children[0];
    expect(icon.type).toBe(Icon);
    expect(icon.props).toEqual({ name: "search", size: 18 });
    const input = label.props.children[1];
    expect(input.type).toBe("input");
    expect(input.props.value).toBe("hello");
    expect(input.props.placeholder).toBe("Search chats");
    expect(input.props["aria-label"]).toBe("Search conversations");
  });

  it("typing in the input calls setSearch with the new value", () => {
    const { props, tree } = renderDrawer();
    searchLabelOf(tree).props.children[1].props.onChange({ target: { value: "abc" } });
    expect(props.setSearch).toHaveBeenCalledTimes(1);
    expect(props.setSearch).toHaveBeenCalledWith("abc");
  });

  it("with an empty search the clear slot is the empty string and no clear button renders", () => {
    const { tree } = renderDrawer({ search: "" });
    const children = searchLabelOf(tree).props.children;
    expect(children).toHaveLength(3);
    expect(children[2]).toBe("");
  });

  it("with a non-empty search a clear button appears and clears to ''", () => {
    const { props, tree } = renderDrawer({ search: "abc" });
    const clear = searchLabelOf(tree).props.children[2];
    expect(clear.type).toBe("button");
    expect(clear.props.type).toBe("button");
    expect(clear.props.className).toBe("search-clear");
    expect(clear.props["aria-label"]).toBe("Clear conversation search");
    expect(clear.props.children.type).toBe(Icon);
    expect(clear.props.children.props).toEqual({ name: "x", size: 15 });
    clear.props.onClick();
    expect(props.setSearch).toHaveBeenCalledTimes(1);
    expect(props.setSearch).toHaveBeenCalledWith("");
  });

  it("filtering is case-insensitive over title and preview", () => {
    const threads = [
      thread("a", { title: "Groceries", preview: "milk and eggs" }),
      thread("b", { title: "Travel", preview: "flights" }),
    ];
    const { tree } = renderDrawer({ threads, search: "MILK" });
    expect(groupRows(tree, 0).map((r) => r.key)).toEqual(["a"]);
    const { tree: tree2 } = renderDrawer({ threads, search: "travel" });
    expect(groupRows(tree2, 0).map((r) => r.key)).toEqual(["b"]);
  });

  it("a query can match across the title/preview boundary (title + ' ' + preview)", () => {
    const threads = [thread("a", { title: "Foo", preview: "Bar baz" })];
    const { tree } = renderDrawer({ threads, search: "o b" });
    expect(groupRows(tree, 0)).toHaveLength(1);
  });

  it("a query matching nothing empties both groups but keeps both headings", () => {
    const { tree } = renderDrawer({ search: "zzz-no-match" });
    expect(groupRows(tree, 0)).toEqual([]);
    expect(groupRows(tree, 1)).toEqual([]);
    expect(groupDivsOf(tree)[0].props.children[0].props.children).toBe("Today");
    expect(groupDivsOf(tree)[1].props.children[0].props.children).toBe("Previous 7 days");
  });
});

describe("Drawer thread list", () => {
  it("renders both groups in order, keyed by group name, with h3 headings", () => {
    const { tree } = renderDrawer();
    const groups = groupDivsOf(tree);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.key)).toEqual(["Today", "Previous 7 days"]);
    expect(groups[0].props.children[0].type).toBe("h3");
    expect(groups[0].props.children[0].props.children).toBe("Today");
    expect(groups[1].props.children[0].props.children).toBe("Previous 7 days");
  });

  it("threads land in their own group only, preserving thread order", () => {
    const threads = [
      thread("old1", { group: "Previous 7 days" }),
      thread("new1"),
      thread("old2", { group: "Previous 7 days" }),
      thread("new2"),
    ];
    const { tree } = renderDrawer({ threads });
    expect(groupRows(tree, 0).map((r) => r.key)).toEqual(["new1", "new2"]);
    expect(groupRows(tree, 1).map((r) => r.key)).toEqual(["old1", "old2"]);
  });

  it("a thread whose group is neither heading is dropped entirely", () => {
    const threads = [thread("x", { group: "Last month" }), thread("y")];
    const { tree } = renderDrawer({ threads });
    expect(groupRows(tree, 0).map((r) => r.key)).toEqual(["y"]);
    expect(groupRows(tree, 1)).toEqual([]);
  });

  it("each row is a .thread-item keyed by id with a per-group --row index", () => {
    const threads = [thread("a"), thread("b"), thread("c", { group: "Previous 7 days" })];
    const { tree } = renderDrawer({ threads });
    const rows = groupRows(tree, 0);
    expect(rows[0].type).toBe("div");
    expect(rows[0].props.className).toBe("thread-item");
    expect(rows[0].props.style).toEqual({ "--row": 0 });
    expect(rows[1].props.style).toEqual({ "--row": 1 });
    // The index restarts per group.
    expect(groupRows(tree, 1)[0].props.style).toEqual({ "--row": 0 });
  });

  it("a row shows title, preview and time; clicking the open button chooses the id", () => {
    const threads = [thread("a"), thread("b")];
    const { props, tree } = renderDrawer({ threads });
    const open = groupRows(tree, 0)[1].props.children[0];
    expect(open.type).toBe("button");
    expect(open.props.className).toBe("thread-open");
    const [span, time] = open.props.children;
    expect(span.props.children[0].type).toBe("b");
    expect(span.props.children[0].props.children).toBe("Title b");
    expect(span.props.children[1].type).toBe("small");
    expect(span.props.children[1].props.children).toBe("Preview b");
    expect(time.type).toBe("time");
    expect(time.props.children).toBe("Time b");
    open.props.onClick();
    expect(props.choose).toHaveBeenCalledTimes(1);
    expect(props.choose).toHaveBeenCalledWith("b");
  });

  it("the export button passes the whole thread object and is labelled per title", () => {
    const t = thread("a", { title: "Trip plans" });
    const { props, tree } = renderDrawer({ threads: [t] });
    const exportBtn = groupRows(tree, 0)[0].props.children[1];
    expect(exportBtn.type).toBe("button");
    expect(exportBtn.props.className).toBe("thread-export");
    expect(exportBtn.props["aria-label"]).toBe("Export Trip plans as Markdown");
    expect(exportBtn.props.title).toBe("Export as Markdown");
    expect(exportBtn.props.children.type).toBe(Icon);
    expect(exportBtn.props.children.props).toEqual({ name: "download", size: 17 });
    exportBtn.props.onClick();
    expect(props.exportChat).toHaveBeenCalledTimes(1);
    expect(props.exportChat.mock.calls[0][0]).toBe(t);
  });

  it("no row cap: all matching threads render", () => {
    const threads = Array.from({ length: 9 }, (_, i) => thread(`t${i}`));
    const { tree } = renderDrawer({ threads });
    expect(groupRows(tree, 0)).toHaveLength(9);
  });
});

describe("Drawer draft badge", () => {
  function badgeSlot(tree, rowIndex = 0) {
    const open = groupRows(tree, 0)[rowIndex].props.children[0];
    return open.props.children[0].props.children[2];
  }

  it("shows a Draft badge on the active thread when the draft has text", () => {
    const { tree } = renderDrawer({ activeId: "t1", draft: "half typed" });
    const badge = badgeSlot(tree);
    expect(badge.type).toBe("i");
    expect(badge.props.className).toBe("draft-badge");
    expect(badge.props.children).toBe("Draft");
  });

  it("shows no badge on a non-active thread even with a draft", () => {
    const threads = [thread("a"), thread("b")];
    const { tree } = renderDrawer({ threads, activeId: "a", draft: "text" });
    expect(badgeSlot(tree, 1)).toBe(false);
  });

  it("shows no badge on the active thread when the draft is empty", () => {
    const { tree } = renderDrawer({ activeId: "t1", draft: "" });
    expect(badgeSlot(tree)).toBeFalsy();
  });

  it("shows no badge on the active thread when the draft is only whitespace", () => {
    const { tree } = renderDrawer({ activeId: "t1", draft: "   \n " });
    expect(badgeSlot(tree)).toBeFalsy();
  });

  it("a padded draft still counts (trim only gates emptiness)", () => {
    const { tree } = renderDrawer({ activeId: "t1", draft: "  x  " });
    expect(badgeSlot(tree).props.children).toBe("Draft");
  });
});

// === ContextMenu ======================================================

describe("ContextMenu shell and state registration", () => {
  it("initialises submenu null, details false, position null, and one ref", () => {
    renderMenu();
    expect(mocks.useState).toHaveBeenCalledWith(null);
    expect(mocks.useState).toHaveBeenCalledWith(false);
    expect(mocks.useRef).toHaveBeenCalledWith(null);
    expect(mocks.states[SUBMENU]).toBeNull();
    expect(mocks.states[DETAILS]).toBe(false);
    expect(mocks.states[POSITION]).toBeNull();
  });

  it("registers the layout effect with [messageId, submenu, details] deps", () => {
    renderMenu({ menu: { messageId: "msg-42" } });
    expect(mocks.layoutEffectDeps).toEqual(["msg-42", null, false]);
  });

  it("layout deps track submenu and details state, not the anchor", () => {
    renderMenuWith({ submenu: "more", details: true }, { messageId: "m9", x: 5, y: 6 });
    expect(mocks.layoutEffectDeps).toEqual(["m9", "more", true]);
  });

  it("renders the context layer with data-overlay menu", () => {
    const { tree } = renderMenu();
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("context-layer");
    expect(tree.props["data-overlay"]).toBe("menu");
  });

  it("pointer-down on the layer itself dismisses; on a child it does not", () => {
    const { props, tree } = renderMenu();
    const layer = { id: "layer" };
    tree.props.onPointerDown({ target: layer, currentTarget: layer });
    expect(props.dismiss).toHaveBeenCalledTimes(1);
    tree.props.onPointerDown({ target: { id: "inner" }, currentTarget: layer });
    expect(props.dismiss).toHaveBeenCalledTimes(1);
  });

  it("before positioning the menu keeps the trailing-space class and no style, with the ref attached", () => {
    const { tree } = renderMenu();
    const menu = menuDivOf(tree);
    expect(menu.type).toBe("div");
    // "context-menu " — trailing space pinned as-is.
    expect(menu.props.className).toBe("context-menu ");
    expect(menu.props.role).toBe("menu");
    expect(menu.props["aria-label"]).toBe("Message actions");
    expect(menu.props.style).toBeUndefined();
    expect(menu.props.ref).toBe(mocks.refs[0]);
    expect(menu.props.children.props.className).toBe("context-scroll");
  });

  it("once positioned the menu gains 'positioned' and px custom properties", () => {
    const position = { left: 10, top: 20, originX: 30, originY: 40, submenuLeft: false };
    const { tree } = renderMenuWith({ position });
    const menu = menuDivOf(tree);
    expect(menu.props.className).toBe("context-menu positioned");
    expect(menu.props.style).toEqual({
      "--menu-left": "10px",
      "--menu-top": "20px",
      "--menu-origin-x": "30px",
      "--menu-origin-y": "40px",
    });
  });

  it("the scroll column is emoji row, two sections, the More section and Delete, split by separators", () => {
    const { tree } = renderMenu();
    const sections = sectionsOf(tree);
    expect(sections).toHaveLength(8);
    expect(sections[0].props.className).toBe("emoji-row");
    expect(sections[1].props.className).toBe("menu-section");
    expect(sections[3].props.className).toBe("menu-section");
    expect(sections[5].props.className).toBe("menu-section");
    expect(sections[7].props.className).toBe("menu-section");
    for (const i of [2, 4, 6]) {
      expect(sections[i].type).toBe("div");
      expect(sections[i].props.className).toBe("menu-separator");
      expect(sections[i].props.role).toBe("separator");
    }
  });
});

describe("ContextMenu emoji reactions", () => {
  it("renders the six reactions in order, keyed and labelled per emoji", () => {
    const { tree } = renderMenu();
    const buttons = emojiRowOf(tree).props.children;
    expect(buttons.map((b) => b.key)).toEqual(["❤️", "👍", "😂", "😮", "😢", "🙏"]);
    for (const [i, emoji] of ["❤️", "👍", "😂", "😮", "😢", "🙏"].entries()) {
      expect(buttons[i].type).toBe("button");
      expect(buttons[i].props.type).toBe("button");
      expect(buttons[i].props.role).toBe("menuitem");
      expect(buttons[i].props["aria-label"]).toBe("React " + emoji);
      expect(buttons[i].props.children).toBe(emoji);
    }
  });

  it("with reduced motion a reaction fires act immediately, with no animation hooks", () => {
    dataMocks.reduceMotion.mockReturnValue(true);
    const raf = vi.fn();
    const timer = vi.fn();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("setTimeout", timer);
    const { props, tree } = renderMenu();
    const button = { classList: { remove: vi.fn(), add: vi.fn() } };
    emojiRowOf(tree).props.children[1].props.onClick({ currentTarget: button });
    expect(props.act).toHaveBeenCalledTimes(1);
    expect(props.act).toHaveBeenCalledWith("reaction", "👍");
    expect(button.classList.remove).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  });

  it("without reduced motion it restarts the tap animation and acts after 150ms", () => {
    const rafCallbacks = [];
    vi.stubGlobal("requestAnimationFrame", vi.fn((cb) => rafCallbacks.push(cb)));
    const timerCalls = [];
    vi.stubGlobal("setTimeout", vi.fn((cb, ms) => timerCalls.push({ cb, ms })));
    const { props, tree } = renderMenu();
    const button = { classList: { remove: vi.fn(), add: vi.fn() } };
    emojiRowOf(tree).props.children[0].props.onClick({ currentTarget: button });
    expect(button.classList.remove).toHaveBeenCalledWith("reaction-tap");
    expect(props.act).not.toHaveBeenCalled();
    expect(rafCallbacks).toHaveLength(1);
    rafCallbacks[0]();
    expect(button.classList.add).toHaveBeenCalledWith("reaction-tap");
    expect(timerCalls).toHaveLength(1);
    expect(timerCalls[0].ms).toBe(150);
    timerCalls[0].cb();
    expect(props.act).toHaveBeenCalledTimes(1);
    expect(props.act).toHaveBeenCalledWith("reaction", "❤️");
  });

  it("each emoji button passes its own emoji to the reaction", () => {
    dataMocks.reduceMotion.mockReturnValue(true);
    const { props, tree } = renderMenu();
    const button = { classList: { remove: vi.fn(), add: vi.fn() } };
    emojiRowOf(tree).props.children[5].props.onClick({ currentTarget: button });
    expect(props.act).toHaveBeenCalledWith("reaction", "🙏");
  });
});

describe("ContextMenu primary items", () => {
  function expectItem(el, { icon, label, className = "menu-item " }) {
    expect(el.type).toBe("button");
    expect(el.props.type).toBe("button");
    expect(el.props.className).toBe(className);
    expect(el.props.role).toBe("menuitem");
    expect(el.key).toBe(label);
    expect(el.props.children[0].type).toBe(Icon);
    expect(el.props.children[0].props).toEqual({ name: icon, size: 18 });
    expect(el.props.children[1].type).toBe("span");
    expect(el.props.children[1].props.children).toBe(label);
  }

  it("Reply and Copy lead the first section; Copy carries the ⌘C addon", () => {
    const { props, tree } = renderMenu();
    const [reply, copy] = firstSectionOf(tree);
    expectItem(reply, { icon: "reply", label: "Reply" });
    expect(reply.props.children[2]).toBeNull();
    expect(reply.props["aria-expanded"]).toBeUndefined();
    reply.props.onClick();
    expect(props.act).toHaveBeenCalledWith("reply");

    expectItem(copy, { icon: "copy", label: "Copy" });
    const addon = copy.props.children[2];
    expect(addon.type).toBe("span");
    expect(addon.props.className).toBe("menu-addon");
    expect(addon.props.children).toBe("⌘C");
    copy.props.onClick();
    expect(props.act).toHaveBeenCalledWith("copy");
    expect(props.act).toHaveBeenCalledTimes(2);
  });

  it("for an assistant message Star and Pin follow, unstarred/unpinned by default", () => {
    const { props, tree } = renderMenu({ menu: { role: "assistant", starred: false, pinned: false } });
    const items = firstSectionOf(tree);
    expect(items).toHaveLength(4);
    expectItem(items[2], { icon: "star", label: "Star" });
    expectItem(items[3], { icon: "pin", label: "Pin" });
    items[2].props.onClick();
    items[3].props.onClick();
    expect(props.act).toHaveBeenCalledWith("star");
    expect(props.act).toHaveBeenCalledWith("pin");
  });

  it("starred/pinned assistant messages read Unstar / Unpin", () => {
    const { tree } = renderMenu({ menu: { starred: true, pinned: true } });
    const items = firstSectionOf(tree);
    expect(items[2].props.children[1].props.children).toBe("Unstar");
    expect(items[3].props.children[1].props.children).toBe("Unpin");
  });

  it("for a user message the Star and Pin slots are literally false", () => {
    const { tree } = renderMenu({ menu: { role: "user" } });
    const items = firstSectionOf(tree);
    expect(items).toHaveLength(4);
    expect(items[2]).toBe(false);
    expect(items[3]).toBe(false);
  });

  it("Forward and Export as Markdown fill the second section with exact act verbs", () => {
    const { props, tree } = renderMenu();
    const [forward, exp] = secondSectionOf(tree);
    expectItem(forward, { icon: "forward", label: "Forward" });
    expectItem(exp, { icon: "download", label: "Export as Markdown" });
    forward.props.onClick();
    exp.props.onClick();
    expect(props.act).toHaveBeenCalledWith("forward");
    expect(props.act).toHaveBeenCalledWith("export-markdown");
  });

  it("Delete sits alone in the last section with the danger class", () => {
    const { props, tree } = renderMenu();
    const del = deleteItemOf(tree);
    expectItem(del, { icon: "trash", label: "Delete", className: "menu-item danger" });
    del.props.onClick();
    expect(props.act).toHaveBeenCalledTimes(1);
    expect(props.act).toHaveBeenCalledWith("delete");
  });
});

describe("ContextMenu More submenu", () => {
  it("the More wrap opens the submenu on mouse-enter", () => {
    const { tree } = renderMenu();
    const wrap = moreWrapOf(tree);
    expect(wrap.type).toBe("div");
    expect(wrap.props.className).toBe("context-item-wrap");
    wrap.props.onMouseEnter();
    expect(mocks.setters[SUBMENU]).toHaveBeenCalledWith("more");
    expect(mocks.states[SUBMENU]).toBe("more");
  });

  it("the More item has a chevron, aria-expanded false while closed, and no submenu rendered", () => {
    const { tree } = renderMenu();
    const more = moreItemOf(tree);
    expect(more.props.children[1].props.children).toBe("More");
    expect(more.props.children[0].props).toEqual({ name: "more", size: 18 });
    const chevron = more.props.children[2];
    expect(chevron.type).toBe("span");
    expect(chevron.props.className).toBe("menu-chevron");
    expect(chevron.props["aria-hidden"]).toBe("true");
    expect(chevron.props.children).toBe("›");
    expect(more.props["aria-expanded"]).toBe(false);
    expect(submenuOf(tree)).toBe(false);
  });

  it("clicking More toggles the submenu open, then closed", () => {
    const { tree } = renderMenu();
    moreItemOf(tree).props.onClick();
    expect(mocks.states[SUBMENU]).toBe("more");
    const { tree: openTree } = renderMenuWith({ submenu: "more" });
    moreItemOf(openTree).props.onClick();
    expect(mocks.states[SUBMENU]).toBeNull();
  });

  it("with submenu 'more' the submenu renders: Back, Copy text, Select messages, Message details", () => {
    const { props, tree } = renderMenuWith({ submenu: "more" });
    const sub = submenuOf(tree);
    expect(sub.type).toBe("div");
    // No position yet: "context-submenu " with the trailing space.
    expect(sub.props.className).toBe("context-submenu ");
    expect(sub.props.role).toBe("menu");
    expect(sub.props["aria-label"]).toBe("More message actions");
    const labels = sub.props.children
      .filter((el) => el && el.type === "button")
      .map((el) => el.props.children[1].props.children);
    expect(labels).toEqual(["Back", "Copy text", "Select messages", "Message details"]);
    const [, copyText, select] = sub.props.children;
    copyText.props.onClick();
    select.props.onClick();
    expect(props.act).toHaveBeenCalledWith("copy-text");
    expect(props.act).toHaveBeenCalledWith("select");
  });

  it("Back clears details and closes the submenu", () => {
    const { tree } = renderMenuWith({ submenu: "more", details: true });
    const back = submenuOf(tree).props.children[0];
    expect(back.props.className).toBe("menu-item submenu-back");
    expect(back.props.children[0].props).toEqual({ name: "reply", size: 18 });
    expect(back.props.children[1].props.children).toBe("Back");
    back.props.onClick();
    expect(mocks.setters[DETAILS]).toHaveBeenCalledWith(false);
    expect(mocks.setters[SUBMENU]).toHaveBeenCalledWith(null);
    expect(mocks.states[DETAILS]).toBe(false);
    expect(mocks.states[SUBMENU]).toBeNull();
  });

  it("Message details toggles details with a functional update and reports aria-expanded", () => {
    const { tree } = renderMenuWith({ submenu: "more", details: false });
    const detailsItem = submenuOf(tree).props.children[3];
    expect(detailsItem.props.children[0].props).toEqual({ name: "details", size: 18 });
    expect(detailsItem.props["aria-expanded"]).toBe(false);
    detailsItem.props.onClick();
    expect(mocks.states[DETAILS]).toBe(true);
    const update = mocks.setters[DETAILS].mock.calls.at(-1)[0];
    expect(typeof update).toBe("function");
  });

  it("with details open a status block shows the locale time and the message id", () => {
    const at = 1_700_000_000_000;
    const { tree } = renderMenuWith({ submenu: "more", details: true }, { at, messageId: "msg-7" });
    const sub = submenuOf(tree);
    const detailsItem = sub.props.children[3];
    expect(detailsItem.props["aria-expanded"]).toBe(true);
    const block = sub.props.children[4];
    expect(block.type).toBe("div");
    expect(block.props.className).toBe("message-details");
    expect(block.props.role).toBe("status");
    const [timeRow, idRow] = block.props.children;
    expect(timeRow.props.children[0].type).toBe("b");
    expect(timeRow.props.children[0].props.children).toBe("Time: ");
    expect(timeRow.props.children[1]).toBe(new Date(at).toLocaleString());
    expect(idRow.props.children[0].props.children).toBe("ID: ");
    expect(idRow.props.children[1]).toBe("msg-7");
  });

  it("with details closed the details slot is false", () => {
    const { tree } = renderMenuWith({ submenu: "more", details: false });
    expect(submenuOf(tree).props.children[4]).toBe(false);
  });

  it("a non-image message has no Save-as slot in the submenu", () => {
    const { tree } = renderMenuWith({ submenu: "more" }, { isImage: false });
    expect(submenuOf(tree).props.children[5]).toBe(false);
  });

  it("More reads aria-expanded true while the nested save submenu is open ( !!submenu )", () => {
    const { tree } = renderMenuWith({ submenu: "save" }, { isImage: true });
    expect(moreItemOf(tree).props["aria-expanded"]).toBe(true);
    // And the More submenu itself still renders for 'save'.
    expect(submenuOf(tree)).not.toBe(false);
  });

  it("the submenu flips left only when position.submenuLeft is set", () => {
    const position = { left: 1, top: 2, originX: 3, originY: 4, submenuLeft: true };
    const { tree } = renderMenuWith({ submenu: "more", position });
    expect(submenuOf(tree).props.className).toBe("context-submenu flip-left");
    const position2 = { ...position, submenuLeft: false };
    const { tree: tree2 } = renderMenuWith({ submenu: "more", position: position2 });
    expect(submenuOf(tree2).props.className).toBe("context-submenu ");
  });
});

describe("ContextMenu Save-as submenu (images)", () => {
  function saveWrapOf(tree) {
    return submenuOf(tree).props.children[5];
  }

  it("an image message gets a Save-as wrap that opens 'save' on mouse-enter", () => {
    const { tree } = renderMenuWith({ submenu: "more" }, { isImage: true });
    const wrap = saveWrapOf(tree);
    expect(wrap.type).toBe("div");
    expect(wrap.props.className).toBe("context-item-wrap");
    wrap.props.onMouseEnter();
    expect(mocks.states[SUBMENU]).toBe("save");
    const item = wrap.props.children[0];
    expect(item.props.children[1].props.children).toBe("Save as");
    expect(item.props.children[0].props).toEqual({ name: "image", size: 18 });
    expect(item.props["aria-expanded"]).toBe(false);
    // Nested submenu not rendered until submenu === 'save'.
    expect(wrap.props.children[1]).toBe(false);
  });

  it("clicking Save as from 'more' opens 'save'; clicking it again returns to 'more'", () => {
    const { tree } = renderMenuWith({ submenu: "more" }, { isImage: true });
    saveWrapOf(tree).props.children[0].props.onClick();
    expect(mocks.states[SUBMENU]).toBe("save");
    const { tree: saveTree } = renderMenuWith({ submenu: "save" }, { isImage: true });
    saveWrapOf(saveTree).props.children[0].props.onClick();
    expect(mocks.states[SUBMENU]).toBe("more");
  });

  it("the save submenu offers PNG, JPG and Markdown with exact act arguments, after a Back to 'more'", () => {
    const { props, tree } = renderMenuWith({ submenu: "save" }, { isImage: true });
    const wrap = saveWrapOf(tree);
    expect(wrap.props.children[0].props["aria-expanded"]).toBe(true);
    const sub = wrap.props.children[1];
    expect(sub.type).toBe("div");
    expect(sub.props.className).toBe("context-submenu ");
    expect(sub.props.role).toBe("menu");
    expect(sub.props["aria-label"]).toBe("Save image as");
    const [back, png, jpg, md] = sub.props.children;
    expect(back.props.children[1].props.children).toBe("Back");
    back.props.onClick();
    expect(mocks.setters[DETAILS]).toHaveBeenCalledWith(false);
    expect(mocks.setters[SUBMENU]).toHaveBeenCalledWith("more");
    expect(png.props.children[1].props.children).toBe("PNG");
    expect(png.props.children[0].props).toEqual({ name: "image", size: 18 });
    expect(jpg.props.children[1].props.children).toBe("JPG");
    expect(md.props.children[1].props.children).toBe("Markdown");
    expect(md.props.children[0].props).toEqual({ name: "download", size: 18 });
    png.props.onClick();
    jpg.props.onClick();
    md.props.onClick();
    expect(props.act).toHaveBeenCalledWith("save-image", "png");
    expect(props.act).toHaveBeenCalledWith("save-image", "jpg");
    expect(props.act).toHaveBeenCalledWith("save-image", "markdown");
    expect(props.act).toHaveBeenCalledTimes(3);
  });

  it("the save submenu also flips left with position.submenuLeft", () => {
    const position = { left: 1, top: 2, originX: 3, originY: 4, submenuLeft: true };
    const { tree } = renderMenuWith({ submenu: "save", position }, { isImage: true });
    expect(saveWrapOf(tree).props.children[1].props.className).toBe("context-submenu flip-left");
  });
});

describe("ContextMenu layout effect positioning", () => {
  it("does nothing when the menu node is missing", () => {
    const result = runLayout({ node: null });
    expect(result).toBeUndefined();
    expect(mocks.setters[POSITION]).not.toHaveBeenCalled();
  });

  it("does nothing when the node is outside an .app-shell", () => {
    const node = { closest: vi.fn(() => null), scrollHeight: 100 };
    const result = runLayout({ node });
    expect(result).toBeUndefined();
    expect(node.closest).toHaveBeenCalledWith(".app-shell");
    expect(mocks.setters[POSITION]).not.toHaveBeenCalled();
  });

  it("places an assistant menu below its anchor, left-aligned, origin clamped to 18", () => {
    const shell = fakeShell({ left: 0, top: 0, width: 1000, height: 800 });
    runLayout({ node: fakeNode({ shell, scrollHeight: 300 }) });
    expect(mocks.states[POSITION]).toEqual({
      left: 100,
      top: 108,
      originX: 18,
      originY: 0,
      submenuLeft: false,
    });
  });

  it("places a user menu above its anchor, right-aligned, when below lacks space", () => {
    const shell = fakeShell({ left: 10, top: 20, width: 500, height: 400 });
    const node = fakeNode({ shell, scrollHeight: 200 });
    runLayout({
      node,
      menuOverrides: {
        role: "user",
        x: 400,
        y: 350,
        anchor: { left: 380, top: 340, right: 420, bottom: 360 },
      },
    });
    expect(mocks.states[POSITION]).toEqual({
      left: 170,
      top: 112,
      originX: 220,
      originY: 200,
      submenuLeft: true,
    });
  });

  it("clamps left to the shell's right edge minus width and margins", () => {
    const shell = fakeShell({ left: 0, top: 0, width: 500, height: 400 });
    runLayout({
      node: fakeNode({ shell, scrollHeight: 100 }),
      menuOverrides: { x: 900, y: 10, anchor: { left: 900, top: 10, right: 900, bottom: 20 } },
    });
    expect(mocks.states[POSITION].left).toBe(248);
    expect(mocks.states[POSITION].originX).toBe(222);
    expect(mocks.states[POSITION].submenuLeft).toBe(true);
  });

  it("clamps left to 12 when the anchor is off the shell's left edge", () => {
    const shell = fakeShell({ left: 0, top: 0, width: 500, height: 400 });
    runLayout({
      node: fakeNode({ shell, scrollHeight: 100 }),
      menuOverrides: { x: -50, y: 10, anchor: { left: -50, top: 10, right: -50, bottom: 20 } },
    });
    expect(mocks.states[POSITION].left).toBe(12);
    expect(mocks.states[POSITION].originX).toBe(18);
  });

  it("caps the height at shell height minus 24 and clamps top into the shell", () => {
    const shell = fakeShell({ left: 0, top: 0, width: 800, height: 400 });
    runLayout({
      node: fakeNode({ shell, scrollHeight: 1000 }),
      menuOverrides: { x: 50, y: 380, anchor: { left: 50, top: 380, right: 50, bottom: 390 } },
    });
    const position = mocks.states[POSITION];
    expect(position.top).toBe(12);
    // originY is the capped height when opening above.
    expect(position.originY).toBe(376);
  });

  it("without an anchor it falls back to menu.x / menu.y as a point", () => {
    const shell = fakeShell({ left: 0, top: 0, width: 1000, height: 800 });
    runLayout({
      node: fakeNode({ shell, scrollHeight: 100 }),
      menuOverrides: { x: 200, y: 200, anchor: undefined },
    });
    expect(mocks.states[POSITION].left).toBe(200);
    expect(mocks.states[POSITION].top).toBe(208);
  });

  it("opens below when below-space exactly fits the height", () => {
    // below = 108; height 300; shell height 420 -> belowSpace = 300.
    const shell = fakeShell({ left: 0, top: 0, width: 1000, height: 420 });
    runLayout({ node: fakeNode({ shell, scrollHeight: 300 }) });
    expect(mocks.states[POSITION].top).toBe(108);
    expect(mocks.states[POSITION].originY).toBe(0);
  });
});

// === AttachSheet ======================================================

describe("AttachSheet rows", () => {
  const cases = [
    [0, "camera", "Camera", "camera"],
    [1, "photo", "Photos", "photos"],
    [2, "video", "Videos", "videos"],
    [3, "file", "Files", "files"],
    [4, "codex", "Upload from Codex", "codex"],
  ];

  it("renders the attachment layer and dialog with exact aria wiring", () => {
    const { tree } = renderAttach();
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("modal-layer attachment-layer");
    expect(tree.props["data-overlay"]).toBe("attach");
    const sheet = tree.props.children;
    expect(sheet.type).toBe("div");
    expect(sheet.props.className).toBe("action-sheet attachment-menu");
    expect(sheet.props.role).toBe("dialog");
    expect(sheet.props["aria-modal"]).toBe("true");
    expect(sheet.props["aria-label"]).toBe("Add attachment");
    expect(attachRows(tree)).toHaveLength(5);
  });

  for (const [index, icon, label, prop] of cases) {
    it(`row ${index} '${label}' uses icon '${icon}' at 19 and is wired straight to ${prop}`, () => {
      const { props, tree } = renderAttach();
      const row = attachRows(tree)[index];
      expect(row.type).toBe("button");
      expect(row.props.type).toBe("button");
      expect(row.key).toBe(label);
      expect(row.props.onClick).toBe(props[prop]);
      const [iconSpan, text] = row.props.children;
      expect(iconSpan.type).toBe("span");
      expect(iconSpan.props.className).toBe("attachment-icon");
      expect(iconSpan.props["aria-hidden"]).toBe("true");
      expect(iconSpan.props.children.type).toBe(Icon);
      expect(iconSpan.props.children.props).toEqual({ name: icon, size: 19 });
      expect(text.type).toBe("span");
      expect(text.props.children).toBe(label);
    });
  }

  it("clicking a row invokes its callback exactly once", () => {
    const { props, tree } = renderAttach();
    attachRows(tree)[3].props.onClick();
    expect(props.files).toHaveBeenCalledTimes(1);
    expect(props.camera).not.toHaveBeenCalled();
  });

  it("pointer-down on the layer itself closes; on the sheet it does not", () => {
    const { props, tree } = renderAttach();
    const layer = { id: "layer" };
    tree.props.onPointerDown({ target: layer, currentTarget: layer });
    expect(props.close).toHaveBeenCalledTimes(1);
    tree.props.onPointerDown({ target: { id: "sheet" }, currentTarget: layer });
    expect(props.close).toHaveBeenCalledTimes(1);
  });
});

describe("AttachSheet scroll dismissal effect", () => {
  it("registers the effect with [close] deps", () => {
    const { props } = renderAttach();
    expect(mocks.effectDeps).toEqual([props.close]);
  });

  it("adds a capturing window scroll listener and cleanup removes the same one", () => {
    renderAttach();
    const cleanup = mocks.effect();
    expect(windowMock.addEventListener).toHaveBeenCalledTimes(1);
    const [type, fn, capture] = windowMock.addEventListener.mock.calls[0];
    expect(type).toBe("scroll");
    expect(typeof fn).toBe("function");
    expect(capture).toBe(true);
    expect(typeof cleanup).toBe("function");
    cleanup();
    expect(windowMock.removeEventListener).toHaveBeenCalledTimes(1);
    expect(windowMock.removeEventListener).toHaveBeenCalledWith("scroll", fn, true);
  });

  it("a scroll outside the attachment menu closes; inside it does not", () => {
    const { props } = renderAttach();
    mocks.effect();
    const dismiss = windowMock.addEventListener.mock.calls[0][1];
    dismiss({ target: { closest: vi.fn(() => null) } });
    expect(props.close).toHaveBeenCalledTimes(1);
    const inside = { closest: vi.fn((sel) => (sel === ".attachment-menu" ? { id: "menu" } : null)) };
    dismiss({ target: inside });
    expect(props.close).toHaveBeenCalledTimes(1);
    expect(inside.closest).toHaveBeenCalledWith(".attachment-menu");
  });
});

// === Dialog ===========================================================

describe("Dialog", () => {
  function renderDialog(overrides = {}) {
    const props = {
      title: "Rename chat",
      close: vi.fn(),
      children: "BODY",
      type: "rename",
      ...overrides,
    };
    return { props, tree: Dialog(props) };
  }

  it("renders the modal layer with data-overlay passed through from type", () => {
    const { tree } = renderDialog({ type: "settings" });
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("modal-layer");
    expect(tree.props["data-overlay"]).toBe("settings");
    const { tree: untyped } = renderDialog({ type: undefined });
    expect(untyped.props["data-overlay"]).toBeUndefined();
  });

  it("the dialog box is a modal dialog labelled by dialog-title", () => {
    const { tree } = renderDialog();
    const box = tree.props.children;
    expect(box.type).toBe("div");
    expect(box.props.className).toBe("dialog");
    expect(box.props.role).toBe("dialog");
    expect(box.props["aria-modal"]).toBe("true");
    expect(box.props["aria-labelledby"]).toBe("dialog-title");
  });

  it("the head shows the title in an h2#dialog-title and a close ButtonUtility", () => {
    const { props, tree } = renderDialog({ title: "Delete chat?" });
    const head = tree.props.children.props.children[0];
    expect(head.props.className).toBe("dialog-head");
    const [h2, closeBtn] = head.props.children;
    expect(h2.type).toBe("h2");
    expect(h2.props.id).toBe("dialog-title");
    expect(h2.props.children).toBe("Delete chat?");
    expect(closeBtn.type).toBe(ButtonUtility);
    expect(closeBtn.props).toEqual({ label: "Close dialog", icon: "x", onClick: props.close });
  });

  it("renders the children verbatim as the dialog body, after the head", () => {
    const body = { marker: "custom-body" };
    const { tree } = renderDialog({ children: body });
    const children = tree.props.children.props.children;
    expect(children).toHaveLength(2);
    expect(children[1]).toBe(body);
  });

  it("passes an element child through by reference", () => {
    // Build an element child via a sibling overlay render.
    const childTree = Autocomplete({
      picker: { type: "slash" },
      items: [commandItem()],
      activeIndex: 0,
      select: vi.fn(),
    });
    const { tree } = renderDialog({ children: childTree });
    expect(tree.props.children.props.children[1]).toBe(childTree);
  });

  it("pointer-down on the layer itself closes; on the dialog it does not", () => {
    const { props, tree } = renderDialog();
    const layer = { id: "layer" };
    tree.props.onPointerDown({ target: layer, currentTarget: layer });
    expect(props.close).toHaveBeenCalledTimes(1);
    tree.props.onPointerDown({ target: { id: "box" }, currentTarget: layer });
    expect(props.close).toHaveBeenCalledTimes(1);
  });
});
