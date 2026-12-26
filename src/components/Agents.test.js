import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Agents.jsx is Sol's fleet surface: useFleet (the gateway polling
// hook), AgentsScreen (the agents tab: desk card + agent list),
// HandoffBanner (the "needs you at the desk" banner), AgentSheet
// (one agent: handoff callout, the live DeskViewer, desk actions and
// the DmThread message thread). Those behaviours are worth pinning
// without a gateway or a phone. Mock `react` with per-slot state
// (the suite style of ApprovalCard.test.js / Overlays.test.js), stub
// ../fleet, ./ApprovalCard and ./Icon, then drive the components by
// calling them, running the captured effects, and invoking the
// handler props found in the returned element tree — no DOM or
// testing-library needed. The unexported pieces (StateDot,
// AgentAvatar, DeskViewer, DmThread) are reached the way the app
// reaches them: as element types in a parent's tree, invoked with
// the props the parent gave them.
//
// Two style notes where this file has to differ from its siblings:
// - Agents.jsx registers TWO effects in useFleet, AgentSheet,
//   DeskViewer and DmThread, so the react mock captures effects in
//   an ordered array (indexed by call order) instead of keeping
//   only the last one like the sibling holders do.
// - ../fleet's `ago` is stubbed as `T-<seconds>` so activity-line
//   assertions pin exactly which seconds value flows into it,
//   rather than re-testing fleet.js's formatting (fleet.test.js
//   territory).
//
// Pinned oddities (pinned as-is, not "fixed"):
// - AgentsScreen's section className keeps a trailing space when
//   the screen is inactive: "screen content-screen agents-screen ".
// - AgentsScreen's loaded body is an array whose first slot is
//   literally `null` when there is no stale-refresh error (the
//   `error && ...` slot keeps the null), and an empty agent list
//   leaves the list card's children undefined (the mapped array
//   is spread as zero children).
// - A missing or non-array agents list is treated as empty
//   everywhere (AgentSheet, HandoffBanner and the desk line),
//   matching AgentsScreen's Array.isArray guard, so a partial
//   gateway payload renders nothing / the raw workspace id
//   instead of throwing.
// - AgentSheet's act() surfaces the gateway's own message only for
//   403/409 rejections; a 500's message is swallowed in favour of
//   the generic fallback text.
// - activityLine checks `last_action_age_s != null`, so an age of
//   0 still renders ("Ran a command · T-0"); a handoff reason beats
//   status text, which beats the last action, which beats the
//   relay sighting.
// - The unread badge caps strictly above 99: 99 renders "99",
//   100 renders "99+".
// - DmThread's message list is aria-live "off" until the first
//   successful load flips `loaded`, then "polite".
// - The file's createElement helper spreads a children array as
//   arguments, so a lone child unwraps: AgentsScreen's section
//   children IS the body (not [body]), and a one-row list's
//   children is the row element itself.
// - `cond && <el>` slots keep whichever falsy value short-circuits:
//   AgentSheet's handoff slot is null (not false) when there is no
//   handoff for the agent, its error slot is "" while err is empty,
//   and DmThread's answer-error slot is null while answer is null.
// - useFleet routes a failed fleet.me() into the same error slot
//   as a failed fleet.agents(), so a me() failure alone can put
//   AgentsScreen into its "Can't reach the fleet" state.
//
// Unreachable branches: DeskViewer's import("@novnc/novnc")
// rejection path is exercised by making the fake RFB constructor
// throw inside the .then — the same chained .catch sets the
// "offline" phase. No other branch was found unreachable.
const mocks = vi.hoisted(() => {
  const holder = {
    states: [],
    setters: [],
    refs: [],
    cursor: 0,
    refCursor: 0,
    effectCursor: 0,
    effects: [],
  };
  holder.useState = vi.fn((initial) => {
    const index = holder.cursor++;
    // React semantics: a function initial is a lazy initializer
    // (DeskViewer's still frame does this), so call it once.
    if (!(index in holder.states))
      holder.states[index] = typeof initial === "function" ? initial() : initial;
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
    const index = holder.effectCursor++;
    holder.effects[index] = { fn, deps };
  });
  holder.useCallback = vi.fn((fn) => fn);
  return holder;
});

const fleetMocks = vi.hoisted(() => ({
  fleet: {
    agents: vi.fn(),
    me: vi.fn(),
    dm: vi.fn(),
    sendDm: vi.fn(),
    takeover: vi.fn(),
    handback: vi.fn(),
    dismiss: vi.fn(),
    screenshotUrl: vi.fn(),
    streamUrl: vi.fn(),
  },
  fleetEnabled: vi.fn(),
  ago: vi.fn((s) => `T-${s}`),
}));

const approvalMocks = vi.hoisted(() => ({
  useApprovals: vi.fn(),
  ApprovalStack: vi.fn(() => null),
}));

const novnc = vi.hoisted(() => {
  const holder = { instances: [], failConstruction: false };
  holder.FakeRFB = class FakeRFB {
    constructor(target, url, opts) {
      if (holder.failConstruction) throw new Error("no vnc");
      this.target = target;
      this.url = url;
      this.opts = opts;
      this.handlers = {};
      this.disconnect = vi.fn();
      holder.instances.push(this);
    }
    addEventListener(name, fn) {
      this.handlers[name] = fn;
    }
  };
  return holder;
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useState: mocks.useState,
    useRef: mocks.useRef,
    useEffect: mocks.useEffect,
    useCallback: mocks.useCallback,
  };
});

vi.mock("../fleet", () => fleetMocks);

vi.mock("./ApprovalCard", () => approvalMocks);

vi.mock("./Icon", () => ({
  Icon: () => null,
}));

vi.mock("@novnc/novnc", () => ({ default: novnc.FakeRFB }));

import * as Agents from "./Agents.jsx";
import { useFleet, HandoffBanner, AgentsScreen, AgentSheet } from "./Agents.jsx";
import { ApprovalStack } from "./ApprovalCard.jsx";
import { Icon } from "./Icon.jsx";

const realSetTimeout = globalThis.setTimeout;

// useFleet state slots, in declaration order.
const F_DATA = 0;
const F_ME = 1;
const F_ERROR = 2;
// useFleet effects, in registration order.
const F_ME_EFFECT = 0;
const F_POLL_EFFECT = 1;

function flushPromises() {
  return new Promise((resolve) => realSetTimeout(resolve, 0));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetHolder() {
  mocks.states = [];
  mocks.setters = [];
  mocks.refs = [];
  mocks.cursor = 0;
  mocks.refCursor = 0;
  mocks.effectCursor = 0;
  mocks.effects = [];
  mocks.useState.mockClear();
  mocks.useRef.mockClear();
  mocks.useEffect.mockClear();
  mocks.useCallback.mockClear();
}

function rewind() {
  mocks.cursor = 0;
  mocks.refCursor = 0;
  mocks.effectCursor = 0;
}

// Timer stubs for the polling loops: setTimeout records its callback
// instead of running it, so tests can tick by hand.
let timeoutCalls;
let setTimeoutMock;
let clearTimeoutMock;

function stubTimers() {
  timeoutCalls = [];
  setTimeoutMock = vi.fn((cb, ms) => {
    timeoutCalls.push({ cb, ms });
    return timeoutCalls.length;
  });
  clearTimeoutMock = vi.fn();
  vi.stubGlobal("setTimeout", setTimeoutMock);
  vi.stubGlobal("clearTimeout", clearTimeoutMock);
}

let documentMock;
let windowMock;
let shotCounter;

function makeAgent(overrides = {}) {
  return {
    id: "qubit",
    name: "Qubit",
    role: "Bookkeeper",
    state: "working",
    workspace: "ws-qubit",
    unread: 0,
    ...overrides,
  };
}

function makeDesk(overrides = {}) {
  return { holder: null, holder_kind: null, handoff: null, ...overrides };
}

function makeData(overrides = {}) {
  return { agents: [makeAgent()], desk: makeDesk(), ...overrides };
}

function makeFleetState(overrides = {}) {
  return {
    enabled: true,
    data: makeData(),
    me: { handle: "scotty", can_take_over: true },
    error: null,
    refresh: vi.fn(async () => {}),
    ...overrides,
  };
}

beforeEach(() => {
  resetHolder();
  fleetMocks.fleetEnabled.mockReset();
  fleetMocks.fleetEnabled.mockReturnValue(true);
  fleetMocks.fleet.agents.mockReset();
  fleetMocks.fleet.agents.mockResolvedValue(makeData());
  fleetMocks.fleet.me.mockReset();
  fleetMocks.fleet.me.mockResolvedValue({ handle: "scotty", can_take_over: true });
  fleetMocks.fleet.dm.mockReset();
  fleetMocks.fleet.dm.mockResolvedValue({ messages: [], answer: null });
  fleetMocks.fleet.sendDm.mockReset();
  fleetMocks.fleet.sendDm.mockResolvedValue({});
  fleetMocks.fleet.takeover.mockReset();
  fleetMocks.fleet.takeover.mockResolvedValue({});
  fleetMocks.fleet.handback.mockReset();
  fleetMocks.fleet.handback.mockResolvedValue({});
  fleetMocks.fleet.dismiss.mockReset();
  fleetMocks.fleet.dismiss.mockResolvedValue({});
  fleetMocks.fleet.screenshotUrl.mockReset();
  shotCounter = 0;
  fleetMocks.fleet.screenshotUrl.mockImplementation(() => `shot-${++shotCounter}`);
  fleetMocks.fleet.streamUrl.mockReset();
  fleetMocks.fleet.streamUrl.mockImplementation((mode) => `ws://desk/${mode}`);
  fleetMocks.ago.mockClear();
  approvalMocks.useApprovals.mockReset();
  approvalMocks.useApprovals.mockReturnValue({ approvals: [], decide: vi.fn(), canDecide: false });
  novnc.instances = [];
  novnc.failConstruction = false;
  documentMock = {
    hidden: false,
    activeElement: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  windowMock = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal("document", documentMock);
  vi.stubGlobal("window", windowMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// === Module exports ===================================================

describe("Agents module exports", () => {
  it("exports exactly useFleet, HandoffBanner, AgentsScreen and AgentSheet", () => {
    expect(Object.keys(Agents).sort()).toEqual([
      "AgentSheet",
      "AgentsScreen",
      "HandoffBanner",
      "useFleet",
    ]);
  });

  it("exports each of them as a function", () => {
    for (const name of ["useFleet", "HandoffBanner", "AgentsScreen", "AgentSheet"]) {
      expect(typeof Agents[name]).toBe("function");
    }
  });
});

// === useFleet =========================================================

function callFleet(focused = true) {
  rewind();
  const returned = useFleet(focused);
  return { returned, effects: mocks.effects };
}

describe("useFleet initial state and disabled gating", () => {
  it("starts with null data, me and error, and reports enabled from fleetEnabled()", () => {
    const { returned } = callFleet();
    expect(returned.enabled).toBe(true);
    expect(returned.data).toBeNull();
    expect(returned.me).toBeNull();
    expect(returned.error).toBeNull();
    expect(typeof returned.refresh).toBe("function");
    expect(mocks.useState).toHaveBeenCalledWith(null);
  });

  it("registers the me effect with [enabled] deps and the poll effect with [enabled, focused, refresh]", () => {
    const { returned, effects } = callFleet(false);
    expect(effects[F_ME_EFFECT].deps).toEqual([true]);
    expect(effects[F_POLL_EFFECT].deps).toEqual([true, false, returned.refresh]);
  });

  it("when fleetEnabled() is false both effects are no-ops and refresh() never calls the gateway", async () => {
    fleetMocks.fleetEnabled.mockReturnValue(false);
    stubTimers();
    const { returned, effects } = callFleet();
    expect(returned.enabled).toBe(false);
    expect(effects[F_ME_EFFECT].fn()).toBeUndefined();
    expect(effects[F_POLL_EFFECT].fn()).toBeUndefined();
    await returned.refresh();
    await flushPromises();
    expect(fleetMocks.fleet.me).not.toHaveBeenCalled();
    expect(fleetMocks.fleet.agents).not.toHaveBeenCalled();
    expect(setTimeoutMock).not.toHaveBeenCalled();
    expect(documentMock.addEventListener).not.toHaveBeenCalled();
  });
});

describe("useFleet me effect", () => {
  it("stores the gateway's me() answer in the me slot", async () => {
    const me = { handle: "scotty", can_take_over: false };
    fleetMocks.fleet.me.mockResolvedValue(me);
    const { effects } = callFleet();
    expect(effects[F_ME_EFFECT].fn()).toBeUndefined();
    await flushPromises();
    expect(fleetMocks.fleet.me).toHaveBeenCalledTimes(1);
    expect(mocks.states[F_ME]).toBe(me);
    expect(mocks.states[F_ERROR]).toBeNull();
  });

  it("routes a me() rejection into the shared error slot", async () => {
    const err = new Error("who are you");
    fleetMocks.fleet.me.mockRejectedValue(err);
    const { effects } = callFleet();
    effects[F_ME_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[F_ME]).toBeNull();
    expect(mocks.states[F_ERROR]).toBe(err);
  });
});

describe("useFleet polling", () => {
  it("ticks immediately: loads agents, clears the error, reschedules at 3000ms while focused", async () => {
    stubTimers();
    const data = makeData();
    fleetMocks.fleet.agents.mockResolvedValue(data);
    mocks.states[F_ERROR] = new Error("stale");
    const { effects } = callFleet(true);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(fleetMocks.fleet.agents).toHaveBeenCalledTimes(1);
    expect(mocks.states[F_DATA]).toBe(data);
    expect(mocks.states[F_ERROR]).toBeNull();
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(3000);
  });

  it("reschedules at 15000ms when not focused", async () => {
    stubTimers();
    const { effects } = callFleet(false);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(15000);
  });

  it("skips the load while the document is hidden but still reschedules", async () => {
    stubTimers();
    documentMock.hidden = true;
    const { effects } = callFleet(true);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(fleetMocks.fleet.agents).not.toHaveBeenCalled();
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(3000);
  });

  it("a failed load lands in the error slot, keeps data null, and still reschedules", async () => {
    stubTimers();
    const err = new Error("off tailnet");
    fleetMocks.fleet.agents.mockRejectedValue(err);
    const { effects } = callFleet(true);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[F_ERROR]).toBe(err);
    expect(mocks.states[F_DATA]).toBeNull();
    expect(timeoutCalls).toHaveLength(1);
  });

  it("the rescheduled tick loads again and a success clears a previous error", async () => {
    stubTimers();
    const err = new Error("blip");
    const data = makeData();
    fleetMocks.fleet.agents.mockRejectedValueOnce(err).mockResolvedValue(data);
    const { effects } = callFleet(true);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[F_ERROR]).toBe(err);
    await timeoutCalls[0].cb();
    await flushPromises();
    expect(fleetMocks.fleet.agents).toHaveBeenCalledTimes(2);
    expect(mocks.states[F_DATA]).toBe(data);
    expect(mocks.states[F_ERROR]).toBeNull();
    expect(timeoutCalls).toHaveLength(2);
    expect(timeoutCalls[1].ms).toBe(3000);
  });

  it("refresh() on its own loads agents and clears the error", async () => {
    const data = makeData();
    fleetMocks.fleet.agents.mockResolvedValue(data);
    mocks.states[F_ERROR] = new Error("stale");
    const { returned } = callFleet();
    await returned.refresh();
    expect(mocks.states[F_DATA]).toBe(data);
    expect(mocks.states[F_ERROR]).toBeNull();
  });

  it("registers a visibilitychange wake that refreshes only while visible", async () => {
    stubTimers();
    const { effects } = callFleet(true);
    effects[F_POLL_EFFECT].fn();
    await flushPromises();
    expect(documentMock.addEventListener).toHaveBeenCalledTimes(1);
    expect(documentMock.addEventListener.mock.calls[0][0]).toBe("visibilitychange");
    const wake = documentMock.addEventListener.mock.calls[0][1];
    expect(fleetMocks.fleet.agents).toHaveBeenCalledTimes(1);
    documentMock.hidden = true;
    wake();
    await flushPromises();
    expect(fleetMocks.fleet.agents).toHaveBeenCalledTimes(1);
    documentMock.hidden = false;
    wake();
    await flushPromises();
    expect(fleetMocks.fleet.agents).toHaveBeenCalledTimes(2);
  });

  it("cleanup clears the pending timer and removes the visibility listener", async () => {
    stubTimers();
    const { effects } = callFleet(true);
    const cleanup = effects[F_POLL_EFFECT].fn();
    await flushPromises();
    const wake = documentMock.addEventListener.mock.calls[0][1];
    cleanup();
    expect(clearTimeoutMock).toHaveBeenCalledTimes(1);
    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
    expect(documentMock.removeEventListener).toHaveBeenCalledTimes(1);
    expect(documentMock.removeEventListener).toHaveBeenCalledWith("visibilitychange", wake);
  });
});

// === HandoffBanner ====================================================

function renderBanner(overrides = {}) {
  const props = {
    data: makeData({
      desk: makeDesk({
        handoff: { bot: "ws-qubit", reason: "Needs a signature", status: "waiting" },
      }),
    }),
    open: vi.fn(),
    ...overrides,
  };
  return { props, tree: HandoffBanner(props) };
}

describe("HandoffBanner gating", () => {
  it("renders null when data is null or has no desk handoff", () => {
    expect(renderBanner({ data: null }).tree).toBeNull();
    expect(renderBanner({ data: makeData() }).tree).toBeNull();
    expect(renderBanner({ data: { agents: [] } }).tree).toBeNull();
  });

  it("renders null when the handoff status is scott_has_desk", () => {
    const { tree } = renderBanner({
      data: makeData({
        desk: makeDesk({ handoff: { bot: "ws-qubit", reason: "R", status: "scott_has_desk" } }),
      }),
    });
    expect(tree).toBeNull();
  });

  it("renders null when no agent works at the handoff's workspace", () => {
    const { tree } = renderBanner({
      data: makeData({
        agents: [makeAgent({ workspace: "ws-other" })],
        desk: makeDesk({ handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } }),
      }),
    });
    expect(tree).toBeNull();
  });

  it("renders null when a handoff arrives without an agents list", () => {
    const desk = makeDesk({ handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } });
    expect(renderBanner({ data: { desk } }).tree).toBeNull();
    expect(renderBanner({ data: makeData({ agents: "qubit", desk }) }).tree).toBeNull();
  });
});

describe("HandoffBanner rendering and wiring", () => {
  it("renders a button banner: small avatar, '<name> needs you at the desk', the reason, and an Open label", () => {
    const { tree } = renderBanner();
    expect(tree.type).toBe("button");
    expect(tree.props.className).toBe("handoff-banner");
    const [avatarEl, span, em] = tree.props.children;
    const avatar = avatarEl.type(avatarEl.props);
    expect(avatar.props.className).toBe("agent-avatar avatar-sm avatar-qubit");
    expect(avatar.props.children).toBe("Q");
    expect(span.props.children[0].type).toBe("b");
    expect(span.props.children[0].props.children).toBe("Qubit needs you at the desk");
    expect(span.props.children[1].type).toBe("small");
    expect(span.props.children[1].props.children).toBe("Needs a signature");
    expect(em.type).toBe("em");
    expect(em.props.children).toBe("Open");
  });

  it("clicking the banner opens the agent by id", () => {
    const { props, tree } = renderBanner();
    tree.props.onClick();
    expect(props.open).toHaveBeenCalledTimes(1);
    expect(props.open).toHaveBeenCalledWith("qubit");
  });
});

// === AgentsScreen =====================================================

function renderScreen(overrides = {}) {
  const props = {
    active: true,
    fleetState: makeFleetState(),
    open: vi.fn(),
    ...overrides,
  };
  return { props, tree: AgentsScreen(props) };
}

function bodyOf(tree) {
  // The section's children are [body], and the createElement helper
  // spreads a children array as arguments — a single child lands as
  // props.children itself, not wrapped in an array.
  return tree.props.children;
}

function deskCardOf(tree) {
  return bodyOf(tree)[1];
}

function deskLineOf(tree) {
  return deskCardOf(tree).props.children[1].props.children[1].props.children;
}

function listCardOf(tree) {
  return bodyOf(tree)[2];
}

function rowsOf(tree) {
  // A one-agent list unwraps to the row element itself (same
  // single-child spread as the section body); normalise to an array.
  return [].concat(listCardOf(tree).props.children || []);
}

function rowTextOf(row) {
  return row.props.children[1];
}

function activityOf(row) {
  return rowTextOf(row).props.children[1].props.children;
}

function stateDotOf(row) {
  const el = rowTextOf(row).props.children[0].props.children[1];
  return el.type(el.props);
}

describe("AgentsScreen shell and gating states", () => {
  it("renders a section labelled Agents, 'active' only when active", () => {
    const { tree } = renderScreen({ active: true });
    expect(tree.type).toBe("section");
    expect(tree.props.className).toBe("screen content-screen agents-screen active");
    expect(tree.props["aria-label"]).toBe("Agents");
    // Trailing space pinned as-is.
    const { tree: inactive } = renderScreen({ active: false });
    expect(inactive.props.className).toBe("screen content-screen agents-screen ");
  });

  it("when the fleet is disabled it shows the not-connected empty state", () => {
    const { tree } = renderScreen({ fleetState: makeFleetState({ enabled: false, data: null }) });
    const body = bodyOf(tree);
    expect(body.type).toBe("div");
    expect(body.props.className).toBe("empty-state compact");
    expect(body.props.children[0].type).toBe("h2");
    expect(body.props.children[0].props.children).toBe("Fleet not connected");
    expect(body.props.children[1].props.children).toBe(
      "This build of Sol isn't pointed at the fleet. Open Sol from team.dsect.net or the Android app.",
    );
  });

  it("with an error and no data a 401 explains the tailnet sign-in", () => {
    const err = new Error("nope");
    err.status = 401;
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: null, error: err }) });
    const body = bodyOf(tree);
    expect(body.props.children[0].props.children).toBe("Can't reach the fleet");
    expect(body.props.children[1].props.children).toBe(
      "Sol couldn't tell who you are. Connect to the tailnet and try again.",
    );
  });

  it("with an error and no data a non-401 shows '<message>. Sol keeps retrying.'", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({ data: null, error: new Error("Gateway exploded") }),
    });
    expect(bodyOf(tree).props.children[1].props.children).toBe(
      "Gateway exploded. Sol keeps retrying.",
    );
  });

  it("with no data and no error it shows the connecting line", () => {
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: null }) });
    const body = bodyOf(tree);
    expect(body.type).toBe("p");
    expect(body.props.className).toBe("agents-loading");
    expect(body.props.children).toBe("Connecting to the fleet…");
  });
});

describe("AgentsScreen desk card", () => {
  it("shows the desk icon at size 20 and the 'Shared desk' heading", () => {
    const { tree } = renderScreen();
    const card = deskCardOf(tree);
    expect(card.type).toBe("div");
    expect(card.props.className).toBe("desk-card");
    expect(card.key).toBe("desk");
    const iconSpan = card.props.children[0];
    expect(iconSpan.props.className).toBe("desk-card-icon");
    expect(iconSpan.props["aria-hidden"]).toBe("true");
    expect(iconSpan.props.children.type).toBe(Icon);
    expect(iconSpan.props.children.props).toEqual({ name: "desk", size: 20 });
    expect(card.props.children[1].props.children[0].props.children).toBe("Shared desk");
  });

  it("says the desk isn't answering when desk is null", () => {
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ desk: null }) }) });
    expect(deskLineOf(tree)).toBe("The desk isn't answering. Sol keeps retrying.");
  });

  it("says 'You have the desk.' when the holder kind is human", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({
        data: makeData({ desk: makeDesk({ holder: "ws-qubit", holder_kind: "human" }) }),
      }),
    });
    expect(deskLineOf(tree)).toBe("You have the desk.");
  });

  it("names the agent holding the desk, matched by workspace", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({
        data: makeData({ desk: makeDesk({ holder: "ws-qubit", holder_kind: "agent" }) }),
      }),
    });
    expect(deskLineOf(tree)).toBe("Qubit is using the desk.");
  });

  it("falls back to the raw workspace id when no agent matches the holder", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({
        data: makeData({ desk: makeDesk({ holder: "ws-ghost", holder_kind: "agent" }) }),
      }),
    });
    expect(deskLineOf(tree)).toBe("ws-ghost is using the desk.");
  });

  it("falls back to the raw workspace id when the holder arrives without an agents list", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({
        data: makeData({
          agents: undefined,
          desk: makeDesk({ holder: "ws-qubit", holder_kind: "agent" }),
        }),
      }),
    });
    expect(deskLineOf(tree)).toBe("ws-qubit is using the desk.");
  });

  it("says the desk is free when nobody holds it", () => {
    const { tree } = renderScreen();
    expect(deskLineOf(tree)).toBe("The desk is free. Agents work headless until they need it.");
  });

  it("with data and an error the first body slot is the stale-refresh note", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({ error: new Error("blip") }),
    });
    const note = bodyOf(tree)[0];
    expect(note.type).toBe("p");
    expect(note.props.className).toBe("desk-note");
    expect(note.props.role).toBe("status");
    expect(note.key).toBe("stale");
    expect(note.props.children).toBe(
      "Couldn't refresh. Showing the last known state; Sol keeps retrying.",
    );
  });

  it("with data and no error the first body slot is literally null (error && ...)", () => {
    const { tree } = renderScreen();
    expect(bodyOf(tree)[0]).toBeNull();
    expect(bodyOf(tree)).toHaveLength(3);
  });
});

describe("AgentsScreen agent rows", () => {
  it("renders one button row per agent, keyed by id, in order", () => {
    const agents = [makeAgent({ id: "a1", name: "Alpha" }), makeAgent({ id: "b2", name: "Beta" })];
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
    const list = listCardOf(tree);
    expect(list.props.className).toBe("card-stack agent-list");
    expect(list.key).toBe("list");
    const rows = rowsOf(tree);
    expect(rows.map((r) => r.key)).toEqual(["a1", "b2"]);
    for (const row of rows) expect(row.type).toBe("button");
  });

  it("a non-array agents value renders an empty list (children undefined)", () => {
    const { tree } = renderScreen({
      fleetState: makeFleetState({ data: makeData({ agents: undefined }) }),
    });
    // The mapped [] is spread as zero children.
    expect(listCardOf(tree).props.children).toBeUndefined();
  });

  it("clicking a row opens that agent by id", () => {
    const agents = [makeAgent({ id: "a1" }), makeAgent({ id: "b2" })];
    const { props, tree } = renderScreen({
      fleetState: makeFleetState({ data: makeData({ agents }) }),
    });
    rowsOf(tree)[1].props.onClick();
    expect(props.open).toHaveBeenCalledTimes(1);
    expect(props.open).toHaveBeenCalledWith("b2");
  });

  it("blocked agents get the is-blocked class; others do not", () => {
    const agents = [makeAgent({ id: "a1", state: "blocked" }), makeAgent({ id: "b2", state: "idle" })];
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
    expect(rowsOf(tree)[0].props.className).toBe("agent-row is-blocked");
    expect(rowsOf(tree)[1].props.className).toBe("agent-row");
  });

  it("the row shows the avatar initial, the name, and the state dot", () => {
    const { tree } = renderScreen();
    const row = rowsOf(tree)[0];
    const avatarEl = row.props.children[0];
    const avatar = avatarEl.type(avatarEl.props);
    expect(avatar.type).toBe("span");
    expect(avatar.props.className).toBe("agent-avatar avatar-md avatar-qubit");
    expect(avatar.props["aria-hidden"]).toBe("true");
    expect(avatar.props.children).toBe("Q");
    const top = rowTextOf(row).props.children[0];
    expect(top.props.className).toBe("agent-row-top");
    expect(top.props.children[0].type).toBe("b");
    expect(top.props.children[0].props.children).toBe("Qubit");
    const dot = stateDotOf(row);
    expect(dot.props.className).toBe("agent-state state-working");
    expect(dot.props.children[0].type).toBe("i");
    expect(dot.props.children[0].props["aria-hidden"]).toBe("true");
    expect(dot.props.children[1]).toBe("Working");
  });

  it("the state dot labels working / blocked / idle and falls back to the raw state", () => {
    const cases = [
      ["working", "Working"],
      ["blocked", "Needs you"],
      ["idle", "Idle"],
      ["zzz", "zzz"],
    ];
    for (const [state, label] of cases) {
      const agents = [makeAgent({ state })];
      const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
      const dot = stateDotOf(rowsOf(tree)[0]);
      expect(dot.props.className).toBe(`agent-state state-${state}`);
      expect(dot.props.children[1]).toBe(label);
    }
  });

  it("the row aria-label combines name, state label, unread and activity", () => {
    const agents = [makeAgent({ state: "blocked", unread: 3, status: { text: "Waiting on a file" } })];
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
    expect(rowsOf(tree)[0].props["aria-label"]).toBe(
      "Qubit, Needs you, 3 unread. Waiting on a file",
    );
  });

  it("the row aria-label omits the unread clause when unread is 0", () => {
    const { tree } = renderScreen();
    expect(rowsOf(tree)[0].props["aria-label"]).toBe("Qubit, Working. No activity on the desk yet");
  });
});

describe("AgentsScreen unread badge", () => {
  function badgeOf(row) {
    return row.props.children[2];
  }

  it("shows the count in an agent-unread span with an aria-label", () => {
    const agents = [makeAgent({ unread: 5 })];
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
    const badge = badgeOf(rowsOf(tree)[0]);
    expect(badge.props.className).toBe("agent-unread");
    expect(badge.props["aria-label"]).toBe("5 unread");
    expect(badge.props.children).toBe(5);
  });

  it("caps the badge at 99+ strictly above 99", () => {
    const at99 = renderScreen({
      fleetState: makeFleetState({ data: makeData({ agents: [makeAgent({ unread: 99 })] }) }),
    });
    expect(badgeOf(rowsOf(at99.tree)[0]).props.children).toBe(99);
    const at100 = renderScreen({
      fleetState: makeFleetState({ data: makeData({ agents: [makeAgent({ unread: 100 })] }) }),
    });
    const badge = badgeOf(rowsOf(at100.tree)[0]);
    expect(badge.props.children).toBe("99+");
    expect(badge.props["aria-label"]).toBe("100 unread");
  });

  it("with no unread the slot is an aria-hidden placeholder span with no children", () => {
    const { tree } = renderScreen();
    const slot = badgeOf(rowsOf(tree)[0]);
    expect(slot.type).toBe("span");
    expect(slot.props["aria-hidden"]).toBe("true");
    expect(slot.props.children).toBeUndefined();
    expect(slot.props.className).toBeUndefined();
  });
});

describe("AgentsScreen activity lines (via the row's small text)", () => {
  function activityFor(agentOverrides) {
    const agents = [makeAgent(agentOverrides)];
    const { tree } = renderScreen({ fleetState: makeFleetState({ data: makeData({ agents }) }) });
    return activityOf(rowsOf(tree)[0]);
  }

  it("a handoff reason beats status text and last action", () => {
    expect(
      activityFor({
        handoff: { reason: "Needs your eyes" },
        status: { text: "Busy" },
        last_action: { action: "exec" },
      }),
    ).toBe("Needs your eyes");
  });

  it("status text beats last action and relay sighting", () => {
    expect(
      activityFor({
        status: { text: "Writing a report" },
        last_action: { action: "exec" },
        relay_seen_age_s: 30,
      }),
    ).toBe("Writing a report");
  });

  it("an empty status text falls through to the last action", () => {
    expect(activityFor({ status: { text: "" }, last_action: { action: "exec" } })).toBe(
      "Ran a command",
    );
  });

  const actionCases = [
    ["exec", "Ran a command"],
    ["launch", "Opened an app"],
    ["click", "Using the desk"],
    ["type", "Typing at the desk"],
    ["key", "Using the desk"],
    ["claim", "Took the desk"],
    ["release", "Left the desk"],
    ["handoff", "Asked for you"],
    ["dance", "dance"],
  ];
  for (const [action, label] of actionCases) {
    it(`last_action '${action}' reads '${label}'`, () => {
      expect(activityFor({ last_action: { action } })).toBe(label);
    });
  }

  it("a last action with an age appends '· <ago>' using the reported seconds", () => {
    expect(activityFor({ last_action: { action: "exec" }, last_action_age_s: 120 })).toBe(
      "Ran a command · T-120",
    );
    expect(fleetMocks.ago).toHaveBeenCalledWith(120);
  });

  it("a last action age of 0 still renders the age (!= null, pinned)", () => {
    expect(activityFor({ last_action: { action: "exec" }, last_action_age_s: 0 })).toBe(
      "Ran a command · T-0",
    );
  });

  it("a relay sighting reads 'On the relay <ago>'", () => {
    expect(activityFor({ relay_seen_age_s: 45 })).toBe("On the relay T-45");
  });

  it("no signals at all reads 'No activity on the desk yet'", () => {
    expect(activityFor({})).toBe("No activity on the desk yet");
  });
});

// === AgentSheet =======================================================

// AgentSheet state slots, in declaration order.
const S_BUSY = 0;
const S_NOTE = 1;
const S_ERR = 2;
// AgentSheet effects, in registration order.
const S_FOCUS_EFFECT = 0;
const S_KEY_EFFECT = 1;

function renderSheet(overrides = {}) {
  const props = {
    agentId: "qubit",
    fleetState: makeFleetState(),
    close: vi.fn(),
    ...overrides,
  };
  rewind();
  return { props, tree: AgentSheet(props) };
}

function headerOf(tree) {
  return tree.props.children[0];
}

function sheetBodyOf(tree) {
  return tree.props.children[1].props.children;
}

function deskActionsOf(tree) {
  return sheetBodyOf(tree)[3];
}

function sheetWith({ agentOverrides = {}, deskOverrides = {}, me } = {}) {
  const agent = makeAgent(agentOverrides);
  const fleetState = makeFleetState({
    data: makeData({ agents: [agent], desk: makeDesk(deskOverrides) }),
    ...(me !== undefined ? { me } : {}),
  });
  return { agent, ...renderSheet({ fleetState }) };
}

describe("AgentSheet gating", () => {
  it("renders null when the agent id is not in the fleet data", () => {
    expect(renderSheet({ agentId: "ghost" }).tree).toBeNull();
  });

  it("renders null when fleet data has not loaded yet", () => {
    expect(renderSheet({ fleetState: makeFleetState({ data: null }) }).tree).toBeNull();
  });

  it("renders null when data exists but agents is missing or not an array", () => {
    expect(renderSheet({ fleetState: makeFleetState({ data: {} }) }).tree).toBeNull();
    expect(
      renderSheet({ fleetState: makeFleetState({ data: makeData({ agents: "qubit" }) }) }).tree,
    ).toBeNull();
  });
});

describe("AgentSheet shell and header", () => {
  it("renders a modal dialog labelled with the agent's name", () => {
    const { tree } = renderSheet();
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("agent-sheet");
    expect(tree.props.role).toBe("dialog");
    expect(tree.props["aria-modal"]).toBe("true");
    expect(tree.props["aria-label"]).toBe("Qubit");
  });

  it("the header holds the back button, avatar, name/role title and state dot", () => {
    const { props, tree } = renderSheet();
    const header = headerOf(tree);
    expect(header.type).toBe("header");
    expect(header.props.className).toBe("agent-sheet-head");
    const [back, avatarEl, title, dotEl] = header.props.children;
    expect(back.type).toBe("button");
    expect(back.props.className).toBe("sheet-back");
    expect(back.props["aria-label"]).toBe("Close");
    expect(back.props.ref).toBe(mocks.refs[0]);
    expect(back.props.children.type).toBe(Icon);
    expect(back.props.children.props).toEqual({ name: "chevronLeft", size: 22 });
    back.props.onClick();
    expect(props.close).toHaveBeenCalledTimes(1);
    const avatar = avatarEl.type(avatarEl.props);
    expect(avatar.props.className).toBe("agent-avatar avatar-md avatar-qubit");
    expect(title.props.className).toBe("agent-sheet-title");
    expect(title.props.children[0].props.children).toBe("Qubit");
    expect(title.props.children[1].props.children).toBe("Bookkeeper");
    expect(dotEl.props).toEqual({ state: "working" });
  });

  it("registers the focus effect with [agentId] deps and the key effect with [close] deps", () => {
    const { props } = renderSheet({ agentId: "qubit" });
    expect(mocks.effects[S_FOCUS_EFFECT].deps).toEqual(["qubit"]);
    expect(mocks.effects[S_KEY_EFFECT].deps).toEqual([props.close]);
  });
});

describe("AgentSheet focus and Escape effects", () => {
  it("the focus effect focuses the close button and cleanup refocuses the opener", () => {
    renderSheet();
    const closeBtn = { focus: vi.fn() };
    mocks.refs[0].current = closeBtn;
    const opener = { focus: vi.fn() };
    documentMock.activeElement = opener;
    const cleanup = mocks.effects[S_FOCUS_EFFECT].fn();
    expect(closeBtn.focus).toHaveBeenCalledTimes(1);
    expect(opener.focus).not.toHaveBeenCalled();
    cleanup();
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });

  it("the focus cleanup tolerates nothing having been focused before", () => {
    renderSheet();
    mocks.refs[0].current = { focus: vi.fn() };
    documentMock.activeElement = null;
    const cleanup = mocks.effects[S_FOCUS_EFFECT].fn();
    expect(() => cleanup()).not.toThrow();
  });

  it("Escape closes the sheet, other keys do not, and cleanup removes the listener", () => {
    const { props } = renderSheet();
    const cleanup = mocks.effects[S_KEY_EFFECT].fn();
    expect(windowMock.addEventListener).toHaveBeenCalledTimes(1);
    expect(windowMock.addEventListener.mock.calls[0][0]).toBe("keydown");
    const onKey = windowMock.addEventListener.mock.calls[0][1];
    onKey({ key: "Enter" });
    expect(props.close).not.toHaveBeenCalled();
    onKey({ key: "Escape" });
    expect(props.close).toHaveBeenCalledTimes(1);
    cleanup();
    expect(windowMock.removeEventListener).toHaveBeenCalledWith("keydown", onKey);
  });
});

describe("AgentSheet handoff callout and activity", () => {
  it("a handoff for this agent renders an alert callout '<name> needs you:' with the reason", () => {
    const { tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "Sign the form", status: "waiting" } },
    });
    const callout = sheetBodyOf(tree)[0];
    expect(callout.type).toBe("div");
    expect(callout.props.className).toBe("handoff-callout");
    expect(callout.props.role).toBe("alert");
    expect(callout.props.children[0].props.children).toBe("Qubit needs you:");
    expect(callout.props.children[1].props.children).toBe("Sign the form");
    // The plain activity line is suppressed while the callout shows.
    expect(sheetBodyOf(tree)[1]).toBe(false);
  });

  it("while Scotty has the desk the callout reads 'You're helping with:'", () => {
    const { tree } = sheetWith({
      deskOverrides: {
        holder_kind: "human",
        holder: "ws-qubit",
        handoff: { bot: "ws-qubit", reason: "Sign the form", status: "waiting" },
      },
    });
    expect(sheetBodyOf(tree)[0].props.children[0].props.children).toBe("You're helping with:");
  });

  it("a handoff for a different workspace shows the activity line instead", () => {
    const { tree } = sheetWith({
      agentOverrides: { status: { text: "Writing a report" } },
      deskOverrides: { handoff: { bot: "ws-other", reason: "Not yours", status: "waiting" } },
    });
    // handoff resolves to null for another workspace, and the
    // `handoff && ...` slot keeps that null (pinned).
    expect(sheetBodyOf(tree)[0]).toBeNull();
    const activity = sheetBodyOf(tree)[1];
    expect(activity.props.className).toBe("agent-activity");
    expect(activity.props.children).toBe("Writing a report");
  });

  it("with no desk data at all the activity line still renders", () => {
    const fleetState = makeFleetState({ data: makeData({ desk: null }) });
    const { tree } = renderSheet({ fleetState });
    expect(sheetBodyOf(tree)[0]).toBeNull();
    expect(sheetBodyOf(tree)[1].props.children).toBe("No activity on the desk yet");
  });
});

describe("AgentSheet desk actions gating", () => {
  it("without takeover rights it shows the watch-only note (me present but can_take_over false)", () => {
    const { tree } = sheetWith({ me: { handle: "scotty", can_take_over: false } });
    const actions = deskActionsOf(tree);
    expect(actions.type).toBe("p");
    expect(actions.props.className).toBe("desk-note");
    expect(actions.props.children).toBe("You can watch. Only a hub admin can take over the desk.");
  });

  it("without takeover rights it shows the watch-only note when me is null", () => {
    const { tree } = sheetWith({ me: null });
    expect(deskActionsOf(tree).props.children).toBe(
      "You can watch. Only a hub admin can take over the desk.",
    );
  });

  it("an admin who does not hold the desk gets Take over and no dismiss without a handoff", () => {
    const { tree } = sheetWith();
    const actions = deskActionsOf(tree);
    expect(actions.props.className).toBe("desk-actions");
    const [takeover, dismissSlot] = actions.props.children;
    expect(takeover.type).toBe("button");
    expect(takeover.props.className).toBe("primary-button");
    expect(takeover.props.children).toBe("Take over");
    expect(takeover.props.disabled).toBe(false);
    // No handoff for this agent: the slot is null, not false.
    expect(dismissSlot).toBeNull();
  });

  it("an admin facing this agent's handoff also gets a Dismiss request button", () => {
    const { tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } },
    });
    const dismiss = deskActionsOf(tree).props.children[1];
    expect(dismiss.type).toBe("button");
    expect(dismiss.props.className).toBe("secondary-link");
    expect(dismiss.props.children).toBe("Dismiss request");
    expect(dismiss.props.disabled).toBe(false);
  });

  it("an admin holding the desk gets the note input and a Hand back button", () => {
    const { tree } = sheetWith({ deskOverrides: { holder_kind: "human", holder: "ws-qubit" } });
    const [input, button] = deskActionsOf(tree).props.children;
    expect(input.type).toBe("input");
    expect(input.props.value).toBe("");
    expect(input.props.placeholder).toBe("Note (optional)");
    expect(input.props["aria-label"]).toBe("Note to leave when you hand the desk back");
    expect(input.props.maxLength).toBe(500);
    expect(button.props.children).toBe("Hand back");
    expect(button.props.disabled).toBe(false);
  });

  it("holding the desk for this agent's handoff personalises the note placeholder and button", () => {
    const { tree } = sheetWith({
      deskOverrides: {
        holder_kind: "human",
        holder: "ws-qubit",
        handoff: { bot: "ws-qubit", reason: "R", status: "waiting" },
      },
    });
    const [input, button] = deskActionsOf(tree).props.children;
    expect(input.props.placeholder).toBe("Note for Qubit (optional)");
    expect(button.props.children).toBe("Hand back to Qubit");
  });

  it("typing in the note input updates the note state", () => {
    const { tree } = sheetWith({ deskOverrides: { holder_kind: "human", holder: "ws-qubit" } });
    deskActionsOf(tree).props.children[0].props.onChange({ target: { value: "back in 5" } });
    expect(mocks.states[S_NOTE]).toBe("back in 5");
  });

  it("while busy every desk action button is disabled", () => {
    mocks.states[S_BUSY] = true;
    const { tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } },
    });
    const [takeover, dismiss] = deskActionsOf(tree).props.children;
    expect(takeover.props.disabled).toBe(true);
    expect(dismiss.props.disabled).toBe(true);
  });
});

describe("AgentSheet desk action flows", () => {
  it("Take over calls fleet.takeover, then refreshes, with busy set in between", async () => {
    let busyDuring;
    fleetMocks.fleet.takeover.mockImplementation(async () => {
      busyDuring = mocks.states[S_BUSY];
    });
    const { props, tree } = sheetWith();
    await deskActionsOf(tree).props.children[0].props.onClick();
    expect(fleetMocks.fleet.takeover).toHaveBeenCalledTimes(1);
    expect(busyDuring).toBe(true);
    expect(props.fleetState.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.states[S_BUSY]).toBe(false);
    expect(mocks.states[S_ERR]).toBe("");
  });

  it("a generic takeover failure shows the fallback text and skips the refresh", async () => {
    fleetMocks.fleet.takeover.mockRejectedValue(new Error("socket gone"));
    const { props, tree } = sheetWith();
    await deskActionsOf(tree).props.children[0].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Couldn't take over the desk. Try again.");
    expect(mocks.states[S_BUSY]).toBe(false);
    expect(props.fleetState.refresh).not.toHaveBeenCalled();
  });

  it("a 403 rejection surfaces the gateway's own message", async () => {
    const err = new Error("Hub admins only");
    err.status = 403;
    fleetMocks.fleet.takeover.mockRejectedValue(err);
    const { tree } = sheetWith();
    await deskActionsOf(tree).props.children[0].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Hub admins only");
  });

  it("a 409 rejection surfaces the gateway's own message", async () => {
    const err = new Error("Someone else has the desk");
    err.status = 409;
    fleetMocks.fleet.dismiss.mockRejectedValue(err);
    const { tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } },
    });
    await deskActionsOf(tree).props.children[1].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Someone else has the desk");
  });

  it("a 500 rejection's message is swallowed for the generic fallback (pinned)", async () => {
    const err = new Error("precise server detail");
    err.status = 500;
    fleetMocks.fleet.takeover.mockRejectedValue(err);
    const { tree } = sheetWith();
    await deskActionsOf(tree).props.children[0].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Couldn't take over the desk. Try again.");
  });

  it("Dismiss calls fleet.dismiss then refreshes", async () => {
    const { props, tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } },
    });
    await deskActionsOf(tree).props.children[1].props.onClick();
    expect(fleetMocks.fleet.dismiss).toHaveBeenCalledTimes(1);
    expect(props.fleetState.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.states[S_ERR]).toBe("");
  });

  it("a dismiss failure shows its own fallback text", async () => {
    fleetMocks.fleet.dismiss.mockRejectedValue(new Error("nope"));
    const { tree } = sheetWith({
      deskOverrides: { handoff: { bot: "ws-qubit", reason: "R", status: "waiting" } },
    });
    await deskActionsOf(tree).props.children[1].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Couldn't dismiss the request. Try again.");
  });

  it("Hand back sends the typed note, clears it, and refreshes", async () => {
    mocks.states[S_NOTE] = "back soon";
    const { props, tree } = sheetWith({
      deskOverrides: { holder_kind: "human", holder: "ws-qubit" },
    });
    await deskActionsOf(tree).props.children[1].props.onClick();
    expect(fleetMocks.fleet.handback).toHaveBeenCalledTimes(1);
    expect(fleetMocks.fleet.handback).toHaveBeenCalledWith("back soon");
    expect(mocks.states[S_NOTE]).toBe("");
    expect(props.fleetState.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.states[S_BUSY]).toBe(false);
  });

  it("a handback failure keeps the note and shows the fallback text", async () => {
    mocks.states[S_NOTE] = "back soon";
    fleetMocks.fleet.handback.mockRejectedValue(new Error("nope"));
    const { props, tree } = sheetWith({
      deskOverrides: { holder_kind: "human", holder: "ws-qubit" },
    });
    await deskActionsOf(tree).props.children[1].props.onClick();
    expect(mocks.states[S_ERR]).toBe("Couldn't hand the desk back. Try again.");
    expect(mocks.states[S_NOTE]).toBe("back soon");
    expect(props.fleetState.refresh).not.toHaveBeenCalled();
  });

  it("a stored error renders as a role=alert paragraph in the body", async () => {
    fleetMocks.fleet.takeover.mockRejectedValue(new Error("nope"));
    const { tree } = sheetWith();
    await deskActionsOf(tree).props.children[0].props.onClick();
    rewind();
    const { tree: after } = renderSheet({
      fleetState: makeFleetState(),
    });
    const errEl = sheetBodyOf(after)[4];
    expect(errEl.type).toBe("p");
    expect(errEl.props.className).toBe("dm-error");
    expect(errEl.props.role).toBe("alert");
    expect(errEl.props.children).toBe("Couldn't take over the desk. Try again.");
    expect(tree).toBeDefined();
  });

  it("with no error the error slot is the empty string and the Messages heading follows", () => {
    const { tree } = renderSheet();
    // err starts as "" and `err && ...` keeps it (pinned).
    expect(sheetBodyOf(tree)[4]).toBe("");
    const heading = sheetBodyOf(tree)[5];
    expect(heading.type).toBe("h3");
    expect(heading.props.className).toBe("sheet-section");
    expect(heading.props.children).toBe("Messages");
  });

  it("the DmThread element is keyed by agent id and carries the agent object and me", () => {
    const agent = makeAgent();
    const me = { handle: "scotty", can_take_over: true };
    const fleetState = makeFleetState({ data: makeData({ agents: [agent] }), me });
    const { tree } = renderSheet({ fleetState });
    const dm = sheetBodyOf(tree)[6];
    expect(dm.key).toBe("qubit");
    expect(dm.props.agent).toBe(agent);
    expect(dm.props.me).toBe(me);
  });
});

// === DeskViewer (reached through AgentSheet) ==========================

// DeskViewer state slots, in declaration order.
const V_PHASE = 0;
const V_STILL = 1;
// DeskViewer effects, in registration order.
const V_STREAM_EFFECT = 0;
const V_STILL_EFFECT = 1;

function renderViewer(mode = "view", presetPhase) {
  const { tree } = renderSheet();
  const el = sheetBodyOf(tree)[2];
  expect(el.props.mode).toBeDefined();
  resetHolder();
  if (presetPhase !== undefined) mocks.states[V_PHASE] = presetPhase;
  const viewerTree = el.type({ mode });
  return { el, tree: viewerTree };
}

describe("AgentSheet DeskViewer mode selection", () => {
  it("mode is 'control' only when Scotty holds the desk AND can take over", () => {
    const control = sheetWith({ deskOverrides: { holder_kind: "human", holder: "ws-qubit" } });
    expect(sheetBodyOf(control.tree)[2].props.mode).toBe("control");
    const noRights = sheetWith({
      deskOverrides: { holder_kind: "human", holder: "ws-qubit" },
      me: { handle: "scotty", can_take_over: false },
    });
    expect(sheetBodyOf(noRights.tree)[2].props.mode).toBe("view");
    const notHolding = sheetWith();
    expect(sheetBodyOf(notHolding.tree)[2].props.mode).toBe("view");
  });
});

describe("DeskViewer rendering", () => {
  it("starts connecting with a still frame, the canvas host and a Connecting badge", () => {
    const { tree } = renderViewer("view");
    expect(tree.type).toBe("div");
    expect(tree.props.className).toBe("desk-viewer mode-view phase-connecting");
    const [canvas, img, badge] = tree.props.children;
    expect(canvas.props.className).toBe("desk-canvas");
    expect(canvas.props.ref).toBe(mocks.refs[0]);
    expect(img.type).toBe("img");
    expect(img.props.className).toBe("desk-still");
    expect(img.props.src).toBe("shot-1");
    expect(img.props.alt).toBe("Latest still of the desk");
    expect(fleetMocks.fleet.screenshotUrl).toHaveBeenCalledTimes(1);
    expect(badge.props.className).toBe("desk-badge");
    expect(badge.props.role).toBe("status");
    expect(badge.props.children).toBe("Connecting…");
    expect(mocks.effects[V_STREAM_EFFECT].deps).toEqual(["view"]);
    expect(mocks.effects[V_STILL_EFFECT].deps).toEqual(["connecting"]);
  });

  it("the live badge distinguishes control from view-only, and the still disappears", () => {
    const { tree } = renderViewer("control", "live");
    expect(tree.props.className).toBe("desk-viewer mode-control phase-live");
    expect(tree.props.children[1]).toBe(false);
    expect(tree.props.children[2].props.children).toBe("Live · you're in control");
    const { tree: viewTree } = renderViewer("view", "live");
    expect(viewTree.props.children[2].props.children).toBe("Live · view only");
  });

  it("the offline badge reads 'Still frame · live view unavailable' and the still stays", () => {
    const { tree } = renderViewer("view", "offline");
    expect(tree.props.className).toBe("desk-viewer mode-view phase-offline");
    expect(tree.props.children[1].props.className).toBe("desk-still");
    expect(tree.props.children[2].props.children).toBe("Still frame · live view unavailable");
  });
});

describe("DeskViewer stream effect", () => {
  it("loads noVNC on demand, connects to the mode's stream URL and wires the RFB flags for view mode", async () => {
    renderViewer("view");
    const host = { id: "host" };
    mocks.refs[0].current = host;
    mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(novnc.instances).toHaveLength(1), { timeout: 5000 });
    const rfb = novnc.instances[0];
    expect(rfb.target).toBe(host);
    expect(fleetMocks.fleet.streamUrl).toHaveBeenCalledWith("view");
    expect(rfb.url).toBe("ws://desk/view");
    expect(rfb.opts).toEqual({ shared: true });
    expect(rfb.viewOnly).toBe(true);
    expect(rfb.scaleViewport).toBe(true);
    expect(rfb.resizeSession).toBe(false);
    expect(rfb.focusOnClick).toBe(false);
    expect(mocks.states[V_PHASE]).toBe("connecting");
  });

  it("control mode is not view-only and focuses on click", async () => {
    renderViewer("control");
    mocks.refs[0].current = {};
    mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(novnc.instances).toHaveLength(1), { timeout: 5000 });
    const rfb = novnc.instances[0];
    expect(rfb.url).toBe("ws://desk/control");
    expect(rfb.viewOnly).toBe(false);
    expect(rfb.focusOnClick).toBe(true);
  });

  it("connect and disconnect events drive the phase", async () => {
    renderViewer("view");
    mocks.refs[0].current = {};
    mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(novnc.instances).toHaveLength(1), { timeout: 5000 });
    const rfb = novnc.instances[0];
    rfb.handlers.connect();
    expect(mocks.states[V_PHASE]).toBe("live");
    rfb.handlers.disconnect();
    expect(mocks.states[V_PHASE]).toBe("offline");
  });

  it("cleanup disconnects the RFB session", async () => {
    renderViewer("view");
    mocks.refs[0].current = {};
    const cleanup = mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(novnc.instances).toHaveLength(1), { timeout: 5000 });
    cleanup();
    expect(novnc.instances[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it("cleanup before the import lands creates no session, and a throwing disconnect is swallowed", async () => {
    renderViewer("view");
    mocks.refs[0].current = {};
    const cleanup = mocks.effects[V_STREAM_EFFECT].fn();
    cleanup();
    await flushPromises();
    expect(novnc.instances).toHaveLength(0);

    resetHolder();
    renderViewer("view");
    mocks.refs[0].current = {};
    const cleanup2 = mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(novnc.instances).toHaveLength(1), { timeout: 5000 });
    novnc.instances[0].disconnect = vi.fn(() => {
      throw new Error("already gone");
    });
    expect(() => cleanup2()).not.toThrow();
  });

  it("a failed stream load lands on the offline phase (the chained catch)", async () => {
    novnc.failConstruction = true;
    renderViewer("view");
    mocks.refs[0].current = {};
    mocks.effects[V_STREAM_EFFECT].fn();
    await vi.waitFor(() => expect(mocks.states[V_PHASE]).toBe("offline"), { timeout: 5000 });
  });
});

describe("DeskViewer still-frame effect", () => {
  it("refreshes the still every 5s while not live, and cleanup clears the interval", () => {
    const setIntervalMock = vi.fn(() => 777);
    const clearIntervalMock = vi.fn();
    vi.stubGlobal("setInterval", setIntervalMock);
    vi.stubGlobal("clearInterval", clearIntervalMock);
    renderViewer("view");
    const cleanup = mocks.effects[V_STILL_EFFECT].fn();
    expect(setIntervalMock).toHaveBeenCalledTimes(1);
    expect(setIntervalMock.mock.calls[0][1]).toBe(5000);
    setIntervalMock.mock.calls[0][0]();
    expect(mocks.states[V_STILL]).toBe("shot-2");
    expect(fleetMocks.fleet.screenshotUrl).toHaveBeenCalledTimes(2);
    cleanup();
    expect(clearIntervalMock).toHaveBeenCalledWith(777);
  });

  it("does not start the still timer once live", () => {
    const setIntervalMock = vi.fn(() => 777);
    vi.stubGlobal("setInterval", setIntervalMock);
    renderViewer("view", "live");
    expect(mocks.effects[V_STILL_EFFECT].fn()).toBeUndefined();
    expect(setIntervalMock).not.toHaveBeenCalled();
  });
});

// === DmThread (reached through AgentSheet) ============================

// DmThread state slots, in declaration order.
const D_MESSAGES = 0;
const D_DRAFT = 1;
const D_SENDING = 2;
const D_ERROR = 3;
const D_LOADED = 4;
const D_ANSWER = 5;
const D_INSTANT = 6;
// DmThread refs, in declaration order.
const D_LASTID = 0;
const D_LIST = 1;
const D_POLL = 2;
// DmThread effects, in registration order.
const D_POLL_EFFECT = 0;
const D_SCROLL_EFFECT = 1;

function renderDm(agentOverrides = {}, { me = { handle: "scotty" }, preset = {} } = {}) {
  const agent = makeAgent(agentOverrides);
  const fleetState = makeFleetState({ data: makeData({ agents: [agent] }), me });
  const { tree: sheetTree } = renderSheet({ agentId: agent.id, fleetState });
  const el = sheetBodyOf(sheetTree)[6];
  resetHolder();
  // Presets land after the reset, so they are the state the thread
  // mounts with (the useState mock keeps any slot already present).
  for (const [slot, value] of Object.entries(preset)) mocks.states[slot] = value;
  const tree = el.type(el.props);
  return { agent, me, el, tree };
}

// Re-invoke a DmThread element with the current state preserved
// (the sibling suites' rewind-only re-render).
function rerenderDm(el) {
  rewind();
  return el.type(el.props);
}

function dmListOf(tree) {
  return tree.props.children[0];
}

function dmFormOf(tree) {
  return tree.props.children[5];
}

function dmInputOf(tree) {
  return dmFormOf(tree).props.children[0];
}

function dmButtonOf(tree) {
  return dmFormOf(tree).props.children[1];
}

function makeMessage(overrides = {}) {
  return { id: 1, author: "qubit", author_display: "Qubit", content: "hello", ...overrides };
}

describe("DmThread empty state and composer", () => {
  it("registers the poll effect with [agent.id] deps and the scroll effect with [messages.length]", () => {
    renderDm();
    expect(mocks.effects[D_POLL_EFFECT].deps).toEqual(["qubit"]);
    expect(mocks.effects[D_SCROLL_EFFECT].deps).toEqual([0]);
  });

  it("an instant-replies agent's empty thread promises a quick answer", () => {
    const { tree } = renderDm({ instant_replies: true });
    const list = dmListOf(tree);
    expect(list.props.className).toBe("dm-list");
    expect(list.props.ref).toBe(mocks.refs[D_LIST]);
    // Not loaded yet: new messages are not announced (pinned).
    expect(list.props["aria-live"]).toBe("off");
    const empty = list.props.children;
    expect(empty.props.className).toBe("dm-empty");
    expect(empty.props.children).toBe(
      "No messages with Qubit yet. Qubit answers here, usually within a minute.",
    );
  });

  it("a non-instant agent's empty thread says replies land when they check in", () => {
    const { tree } = renderDm({ instant_replies: false });
    expect(dmListOf(tree).props.children.props.children).toBe(
      "No messages with Qubit yet. Qubit reads DMs when they next check in; replies land here.",
    );
  });

  it("the composer input is labelled, capped at 2000, and its placeholder follows instant_replies", () => {
    const { tree } = renderDm({ instant_replies: true });
    const input = dmInputOf(tree);
    expect(input.type).toBe("input");
    expect(input.props.value).toBe("");
    expect(input.props.placeholder).toBe("Message Qubit");
    expect(input.props["aria-label"]).toBe("Message Qubit");
    expect(input.props.maxLength).toBe(2000);
    const { tree: slowTree } = renderDm({ instant_replies: false });
    expect(dmInputOf(slowTree).props.placeholder).toBe(
      "Message Qubit (replies when they check in)",
    );
  });

  it("typing updates the draft state; Send is disabled for empty or whitespace drafts", () => {
    const { el, tree } = renderDm();
    expect(dmButtonOf(tree).props.children).toBe("Send");
    expect(dmButtonOf(tree).props.disabled).toBe(true);
    expect(dmButtonOf(tree).props.type).toBe("submit");
    expect(dmButtonOf(tree).props.className).toBe("primary-button");
    dmInputOf(tree).props.onChange({ target: { value: "   " } });
    expect(mocks.states[D_DRAFT]).toBe("   ");
    const wsTree = rerenderDm(el);
    expect(dmButtonOf(wsTree).props.disabled).toBe(true);
    dmInputOf(wsTree).props.onChange({ target: { value: "hi" } });
    const hiTree = rerenderDm(el);
    expect(dmInputOf(hiTree).props.value).toBe("hi");
    expect(dmButtonOf(hiTree).props.disabled).toBe(false);
  });

  it("asks useApprovals with true only for qubit, and renders the stack only for qubit with approvals", () => {
    const decide = vi.fn();
    approvalMocks.useApprovals.mockReturnValue({
      approvals: [{ id: "ap1" }],
      decide,
      canDecide: true,
    });
    const { tree } = renderDm({ id: "qubit" });
    expect(approvalMocks.useApprovals).toHaveBeenCalledWith(true);
    const stack = tree.props.children[2];
    expect(stack.type).toBe(ApprovalStack);
    expect(stack.props.approvals).toEqual([{ id: "ap1" }]);
    expect(stack.props.decide).toBe(decide);
    expect(stack.props.canDecide).toBe(true);

    const { tree: otherTree } = renderDm({ id: "ion", name: "Ion" });
    expect(approvalMocks.useApprovals).toHaveBeenCalledWith(false);
    expect(otherTree.props.children[2]).toBe(false);
  });

  it("for qubit with no approvals the approval slot is false", () => {
    const { tree } = renderDm({ id: "qubit" });
    expect(tree.props.children[2]).toBe(false);
  });
});

describe("DmThread message rendering", () => {
  it("renders messages in order, mine by handle match, with display-name fallback to author", () => {
    const mine = makeMessage({ id: 1, author: "scotty", author_display: "Scotty", content: "hey" });
    const theirs = makeMessage({ id: 2, author: "qubit", author_display: null, content: "yo" });
    const { tree } = renderDm({}, { preset: { [D_MESSAGES]: [mine, theirs], [D_LOADED]: true } });
    expect(dmListOf(tree).props["aria-live"]).toBe("polite");
    const rows = dmListOf(tree).props.children;
    expect(rows).toHaveLength(2);
    expect(rows[0].key).toBe("1");
    expect(rows[0].props.className).toBe("dm-msg mine");
    expect(rows[0].props.children[0].props.children).toBe("Scotty");
    expect(rows[0].props.children[1].props.children).toBe("hey");
    expect(rows[1].key).toBe("2");
    expect(rows[1].props.className).toBe("dm-msg theirs");
    // author_display null falls back to the raw author handle.
    expect(rows[1].props.children[0].props.children).toBe("qubit");
    expect(rows[1].props.children[1].props.children).toBe("yo");
  });

  it("with no me, every message is 'theirs'", () => {
    const { tree } = renderDm(
      {},
      { me: null, preset: { [D_MESSAGES]: [makeMessage({ author: "scotty" })] } },
    );
    const onlyRow = [].concat(dmListOf(tree).props.children)[0];
    expect(onlyRow.props.className).toBe("dm-msg theirs");
  });
});

describe("DmThread thinking and error slots", () => {
  it("a pending answer shows '<name> is thinking' with three dots and no seconds under 20", () => {
    const { tree } = renderDm({}, { preset: { [D_ANSWER]: { pending: true, seconds: 19 } } });
    const thinking = tree.props.children[1];
    expect(thinking.type).toBe("p");
    expect(thinking.props.className).toBe("dm-thinking");
    expect(thinking.props.role).toBe("status");
    // The children array always has three slots; under 20s the
    // seconds slot is literally false.
    expect(thinking.props.children).toHaveLength(3);
    expect(thinking.props.children[2]).toBe(false);
    const dots = thinking.props.children[0];
    expect(dots.props.className).toBe("dm-dots");
    expect(dots.props["aria-hidden"]).toBe("true");
    expect(dots.props.children.map((d) => d.key)).toEqual(["1", "2", "3"]);
    expect(thinking.props.children[1]).toBe("Qubit is thinking");
  });

  it("at 20 seconds the elapsed time appears, aria-hidden", () => {
    const { tree } = renderDm({}, { preset: { [D_ANSWER]: { pending: true, seconds: 20 } } });
    const thinking = tree.props.children[1];
    expect(thinking.props.children).toHaveLength(3);
    const secs = thinking.props.children[2];
    expect(secs.props["aria-hidden"]).toBe("true");
    expect(secs.props.children).toBe(" · 20s");
  });

  it("a settled answer error renders as a role=alert paragraph; a pending one does not", () => {
    const { tree } = renderDm(
      {},
      { preset: { [D_ANSWER]: { pending: false, error: "The agent exploded" } } },
    );
    expect(tree.props.children[1]).toBe(false);
    const err = tree.props.children[3];
    expect(err.type).toBe("p");
    expect(err.props.className).toBe("dm-error");
    expect(err.props.role).toBe("alert");
    expect(err.props.children).toBe("The agent exploded");
  });

  it("a thread error renders in its own alert slot after the answer slot", () => {
    const { tree } = renderDm(
      {},
      { preset: { [D_ERROR]: "Messages didn't load. Sol retries every few seconds." } },
    );
    // No answer yet: `answer && ...` short-circuits to null itself.
    expect(tree.props.children[3]).toBeNull();
    const err = tree.props.children[4];
    expect(err.props.className).toBe("dm-error");
    expect(err.props.role).toBe("alert");
    expect(err.props.children).toBe("Messages didn't load. Sol retries every few seconds.");
  });
});

describe("DmThread polling effect", () => {
  it("loads immediately with since=0, appends messages, marks loaded, reschedules at 3000ms", async () => {
    stubTimers();
    const m1 = makeMessage({ id: 4 });
    const m2 = makeMessage({ id: 9, content: "second" });
    fleetMocks.fleet.dm.mockResolvedValue({ messages: [m1, m2], answer: null });
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(fleetMocks.fleet.dm).toHaveBeenCalledTimes(1);
    expect(fleetMocks.fleet.dm).toHaveBeenCalledWith("qubit", 0);
    expect(mocks.states[D_MESSAGES]).toEqual([m1, m2]);
    expect(mocks.states[D_LOADED]).toBe(true);
    expect(mocks.states[D_ANSWER]).toBeNull();
    expect(mocks.states[D_ERROR]).toBe("");
    expect(mocks.refs[D_LASTID].current).toBe(9);
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(3000);
  });

  it("the next tick asks since the last seen id, dedupes repeats, and polls at 1500ms while an answer is pending", async () => {
    stubTimers();
    const m9 = makeMessage({ id: 9 });
    const m10 = makeMessage({ id: 10, content: "new" });
    fleetMocks.fleet.dm
      .mockResolvedValueOnce({ messages: [m9], answer: null })
      .mockResolvedValue({ messages: [m9, m10], answer: { pending: true, seconds: 2 } });
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    await timeoutCalls[0].cb();
    await flushPromises();
    expect(fleetMocks.fleet.dm).toHaveBeenCalledTimes(2);
    expect(fleetMocks.fleet.dm).toHaveBeenNthCalledWith(2, "qubit", 9);
    // The repeated id 9 is kept once.
    expect(mocks.states[D_MESSAGES]).toEqual([m9, m10]);
    expect(mocks.states[D_ANSWER]).toEqual({ pending: true, seconds: 2 });
    expect(timeoutCalls[1].ms).toBe(1500);
  });

  it("a boolean instant_replies in the reply updates the instant state; a missing one leaves it", async () => {
    stubTimers();
    fleetMocks.fleet.dm.mockResolvedValue({ messages: [], answer: null, instant_replies: true });
    renderDm({ instant_replies: false });
    expect(mocks.states[D_INSTANT]).toBe(false);
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[D_INSTANT]).toBe(true);
  });

  it("a failed load sets the retry error, stays unloaded, and still reschedules at 3000ms", async () => {
    stubTimers();
    fleetMocks.fleet.dm.mockRejectedValue(new Error("gateway down"));
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[D_ERROR]).toBe("Messages didn't load. Sol retries every few seconds.");
    expect(mocks.states[D_LOADED]).toBe(false);
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(3000);
  });

  it("a reply with a missing or non-array messages list loads as an empty thread, not a failed load", async () => {
    stubTimers();
    fleetMocks.fleet.dm
      .mockResolvedValueOnce({ answer: null })
      .mockResolvedValue({ messages: "not-a-list", answer: null });
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(mocks.states[D_MESSAGES]).toEqual([]);
    expect(mocks.states[D_ERROR]).toBe("");
    expect(mocks.states[D_LOADED]).toBe(true);
    expect(mocks.refs[D_LASTID].current).toBe(0);
    await timeoutCalls[0].cb();
    await flushPromises();
    expect(mocks.states[D_MESSAGES]).toEqual([]);
    expect(mocks.states[D_ERROR]).toBe("");
    expect(mocks.states[D_LOADED]).toBe(true);
    expect(mocks.refs[D_LASTID].current).toBe(0);
    expect(timeoutCalls[1].ms).toBe(3000);
  });

  it("running the effect resets messages, answer, loaded and the last-seen id first", async () => {
    stubTimers();
    renderDm(
      {},
      {
        preset: {
          [D_MESSAGES]: [makeMessage({ id: 3 })],
          [D_ANSWER]: { pending: true, seconds: 1 },
          [D_LOADED]: true,
        },
      },
    );
    mocks.refs[D_LASTID].current = 42;
    mocks.effects[D_POLL_EFFECT].fn();
    // The resets happen synchronously, before the first reply lands.
    expect(mocks.states[D_MESSAGES]).toEqual([]);
    expect(mocks.states[D_ANSWER]).toBeNull();
    expect(mocks.states[D_LOADED]).toBe(false);
    expect(mocks.refs[D_LASTID].current).toBe(0);
    await flushPromises();
  });

  it("cleanup clears the timer, drops a late reply, and turns poll.current into a no-op", async () => {
    stubTimers();
    const pending = deferred();
    fleetMocks.fleet.dm.mockReturnValue(pending.promise);
    renderDm();
    const cleanup = mocks.effects[D_POLL_EFFECT].fn();
    cleanup();
    pending.resolve({ messages: [makeMessage({ id: 1 })], answer: null });
    await flushPromises();
    expect(mocks.states[D_MESSAGES]).toEqual([]);
    expect(timeoutCalls).toHaveLength(0);
    mocks.refs[D_POLL].current();
    expect(timeoutCalls).toHaveLength(0);
    expect(fleetMocks.fleet.dm).toHaveBeenCalledTimes(1);
  });

  it("cleanup after a completed tick clears the scheduled timer by id", async () => {
    stubTimers();
    renderDm();
    const cleanup = mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    cleanup();
    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
  });

  it("poll.current reschedules a faster tick, clearing the pending one", async () => {
    stubTimers();
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(timeoutCalls).toHaveLength(1);
    mocks.refs[D_POLL].current();
    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
    expect(timeoutCalls).toHaveLength(2);
    expect(timeoutCalls[1].ms).toBe(1500);
  });

  it("poll.current does nothing while a poll is already in flight", async () => {
    stubTimers();
    const pending = deferred();
    fleetMocks.fleet.dm.mockReturnValue(pending.promise);
    renderDm();
    mocks.effects[D_POLL_EFFECT].fn();
    mocks.refs[D_POLL].current();
    expect(timeoutCalls).toHaveLength(0);
    expect(clearTimeoutMock).not.toHaveBeenCalled();
    pending.resolve({ messages: [], answer: null });
    await flushPromises();
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(3000);
  });
});

describe("DmThread scroll effect", () => {
  it("scrolls the list to its full height whenever the message count changes", () => {
    renderDm();
    const listEl = { scrollHeight: 777, scrollTo: vi.fn() };
    mocks.refs[D_LIST].current = listEl;
    mocks.effects[D_SCROLL_EFFECT].fn();
    expect(listEl.scrollTo).toHaveBeenCalledTimes(1);
    expect(listEl.scrollTo).toHaveBeenCalledWith({ top: 777 });
  });

  it("tolerates the list ref not being attached yet", () => {
    renderDm();
    mocks.refs[D_LIST].current = null;
    expect(() => mocks.effects[D_SCROLL_EFFECT].fn()).not.toThrow();
  });
});

describe("DmThread sending", () => {
  it("submitting an empty or whitespace draft prevents default and sends nothing", async () => {
    const { el, tree } = renderDm();
    const event = { preventDefault: vi.fn() };
    await dmFormOf(tree).props.onSubmit(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(fleetMocks.fleet.sendDm).not.toHaveBeenCalled();

    mocks.states[D_DRAFT] = "   ";
    const wsTree = rerenderDm(el);
    await dmFormOf(wsTree).props.onSubmit({ preventDefault: vi.fn() });
    expect(fleetMocks.fleet.sendDm).not.toHaveBeenCalled();
  });

  it("a second submit while sending is a no-op", async () => {
    const { tree } = renderDm({}, { preset: { [D_DRAFT]: "hello", [D_SENDING]: true } });
    await dmFormOf(tree).props.onSubmit({ preventDefault: vi.fn() });
    expect(fleetMocks.fleet.sendDm).not.toHaveBeenCalled();
  });

  it("a successful send trims, clears the draft, appends the echoed message and stores the answer", async () => {
    let sendingDuring;
    const echoed = makeMessage({ id: 7, author: "scotty", author_display: "Scotty", content: "hello" });
    fleetMocks.fleet.sendDm.mockImplementation(async () => {
      sendingDuring = mocks.states[D_SENDING];
      return { message: echoed, answer: { pending: false, error: null } };
    });
    const { tree } = renderDm({}, { preset: { [D_DRAFT]: "  hello  " } });
    await dmFormOf(tree).props.onSubmit({ preventDefault: vi.fn() });
    expect(fleetMocks.fleet.sendDm).toHaveBeenCalledTimes(1);
    expect(fleetMocks.fleet.sendDm).toHaveBeenCalledWith("qubit", "hello");
    expect(sendingDuring).toBe(true);
    expect(mocks.states[D_DRAFT]).toBe("");
    expect(mocks.states[D_MESSAGES]).toEqual([echoed]);
    expect(mocks.states[D_ANSWER]).toEqual({ pending: false, error: null });
    expect(mocks.states[D_SENDING]).toBe(false);
    expect(mocks.states[D_ERROR]).toBe("");
  });

  it("a send with no echoed message or answer just clears the draft", async () => {
    fleetMocks.fleet.sendDm.mockResolvedValue({});
    const { tree } = renderDm(
      {},
      { preset: { [D_DRAFT]: "hello", [D_ANSWER]: { pending: false, error: "old" } } },
    );
    await dmFormOf(tree).props.onSubmit({ preventDefault: vi.fn() });
    expect(mocks.states[D_DRAFT]).toBe("");
    expect(mocks.states[D_MESSAGES]).toEqual([]);
    expect(mocks.states[D_ANSWER]).toEqual({ pending: false, error: "old" });
  });

  it("a send whose answer is pending kicks the fast poll", async () => {
    stubTimers();
    fleetMocks.fleet.sendDm.mockResolvedValue({
      message: makeMessage({ id: 5, author: "scotty" }),
      answer: { pending: true, seconds: 0 },
    });
    const { el, tree } = renderDm();
    // Start the poll loop so poll.current is the real rescheduler.
    mocks.effects[D_POLL_EFFECT].fn();
    await flushPromises();
    expect(timeoutCalls.map((t) => t.ms)).toEqual([3000]);
    mocks.states[D_DRAFT] = "hello";
    const formTree = rerenderDm(el);
    await dmFormOf(formTree).props.onSubmit({ preventDefault: vi.fn() });
    // poll.current cleared the 3000ms timer and scheduled a 1500ms one.
    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
    expect(timeoutCalls.map((t) => t.ms)).toEqual([3000, 1500]);
    expect(tree).toBeDefined();
  });

  it("a failed send keeps the draft and shows the retry error", async () => {
    fleetMocks.fleet.sendDm.mockRejectedValue(new Error("offline"));
    const { tree } = renderDm({}, { preset: { [D_DRAFT]: "don't lose this" } });
    await dmFormOf(tree).props.onSubmit({ preventDefault: vi.fn() });
    expect(mocks.states[D_ERROR]).toBe("Couldn't send. Your message is still here; try again.");
    expect(mocks.states[D_DRAFT]).toBe("don't lose this");
    expect(mocks.states[D_SENDING]).toBe(false);
    expect(mocks.states[D_MESSAGES]).toEqual([]);
  });

  it("while sending the button reads 'Sending…' and is disabled", async () => {
    const pending = deferred();
    fleetMocks.fleet.sendDm.mockReturnValue(pending.promise);
    const { el, tree } = renderDm({}, { preset: { [D_DRAFT]: "hello" } });
    const submit = dmFormOf(tree).props.onSubmit({ preventDefault: vi.fn() });
    const busyTree = rerenderDm(el);
    expect(dmButtonOf(busyTree).props.children).toBe("Sending…");
    expect(dmButtonOf(busyTree).props.disabled).toBe(true);
    pending.resolve({});
    await submit;
    expect(mocks.states[D_SENDING]).toBe(false);
  });
});
