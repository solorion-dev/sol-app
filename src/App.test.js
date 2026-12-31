import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// App.jsx is Sol's root component. This file pins ONE behaviour: the
// handoff toast effect. App polls the fleet through useFleet (the
// Agents tab's gateway hook); when the desk reports a handoff, a
// useEffect in SolApp looks the requesting agent up in the SAME
// gateway reply's agents list and toasts "<name> needs you at the
// desk".
//
// Every other consumer of that reply guards the list — HandoffBanner,
// AgentsScreen and AgentSheet in Agents.jsx all read
// `Array.isArray(data.agents) ? data.agents : []`, and deskLine
// guards its agents argument the same way. This effect was the one
// remaining unguarded reader: it read `fleetState.data.agents.find`
// guarded only by the handoff's presence. A gateway reply carrying a
// handoff but a missing or non-array `agents` field (a partial or
// misbehaving gateway/proxy answer — the exact shape fleet.js's
// not-gateway guard and the Dec 17/21/26 Sol fixes defend against)
// threw a TypeError inside the effect, so the toast never fired and
// the error surfaced on every poll where the handoff persisted.
//
// Mock `react` with per-slot state (the suite style of
// Agents.test.js), stub every module App.jsx imports — useFleet is
// driven by hand per case — then call SolApp, pull out the FIRST
// captured effect (the handoff toast effect, registered before any
// other effect in the component) and run it as React would.
const mocks = vi.hoisted(() => {
  const holder = {
    states: [],
    setters: [],
    refs: [],
    cursor: 0,
    refCursor: 0,
    effects: [],
  };
  holder.useState = vi.fn((initial) => {
    const index = holder.cursor++;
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
    holder.effects.push({ fn, deps });
  });
  holder.useLayoutEffect = vi.fn((fn, deps) => {
    holder.effects.push({ fn, deps });
  });
  holder.reset = () => {
    holder.states = [];
    holder.setters = [];
    holder.refs = [];
    holder.cursor = 0;
    holder.refCursor = 0;
    holder.effects = [];
  };
  return holder;
});

const fleetStateMock = vi.hoisted(() => ({
  current: { enabled: true, data: null, me: null, error: null, refresh: () => {} },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    default: actual,
    useState: mocks.useState,
    useRef: mocks.useRef,
    useEffect: mocks.useEffect,
    useLayoutEffect: mocks.useLayoutEffect,
  };
});

vi.mock("./components/Overlays", () => ({
  Autocomplete: () => null,
  AttachSheet: () => null,
  ContextMenu: () => null,
  Dialog: () => null,
  Drawer: () => null,
}));
vi.mock("./components/Icon", () => ({
  ButtonUtility: () => null,
  ComposerActionButton: () => null,
  Icon: () => null,
}));
vi.mock("./components/Message", () => ({ Message: () => null }));
vi.mock("./components/ApprovalCard", () => ({
  ApprovalStack: () => null,
  useApprovals: () => ({ approvals: [], canDecide: false, decide: async () => {}, reload: () => {} }),
}));
vi.mock("./components/Screens", () => ({
  GoalsScreen: () => null,
  IdeasScreen: () => null,
  LibraryScreen: () => null,
  SettingsScreen: () => null,
}));
vi.mock("./data/prototypeData", () => ({
  ASSISTANT: { name: "Qubit" },
  cannedReplies: [],
  dayKey: () => "today",
  dayLabel: () => "Today",
  demoCommands: [],
  downloadImageSource: async () => null,
  initialThreads: [
    { id: "focus", title: "Focus", preview: "", time: "", type: "chat", participants: [], messages: [] },
  ],
  mentionRoster: [],
  nowIso: () => "2026-12-31T00:00:00.000Z",
  reduceMotion: () => false,
  slashCommands: [],
  storage: {
    get: (_key, fallback) => fallback,
    set: () => {},
    remove: () => {},
  },
  tokenizeComposer: (text) => (text ? [{ type: "text", value: text }] : []),
  tokenizeMentions: (text) => (text ? [{ type: "text", value: text }] : []),
}));
vi.mock("./hooks/useViewportHeight", () => ({ useViewportHeight: () => {} }));
vi.mock("./config/backend", () => ({
  getBackendConfig: () => ({ baseUrl: "", model: "", apiKey: "" }),
  saveBackendConfig: () => {},
  isDemoMode: () => true,
  isBackendVerified: () => false,
  saveBackendVerified: () => {},
  RECOMMENDED_BACKEND: { baseUrl: "", model: "" },
  gatewayBase: () => "",
  isGatewayUrl: () => false,
  recommendedBackend: () => ({ baseUrl: "", model: "" }),
  autoConnect: async () => null,
  QUBIT_MODEL: "qubit",
}));
vi.mock("./components/ModelPicker", () => ({
  ModelSheet: () => null,
  laneLabel: () => "",
  useLocalModels: () => ({ phase: "idle", models: [] }),
}));
vi.mock("./api/chat", () => ({
  sendChatCompletion: async () => "",
  fetchModels: async () => [],
  testConnection: async () => ({ ok: true, models: [], modelFound: false, latencyMs: 0 }),
}));
vi.mock("./api/comfyui", () => ({
  generateComfyImage: async () => ({}),
  testComfyConnection: async () => ({ ok: true, version: "" }),
}));
vi.mock("./config/comfyui", () => ({
  getComfyConfig: () => ({ baseUrl: "", model: "" }),
  saveComfyConfig: () => {},
  isComfyUnconfigured: () => true,
  isComfyVerified: () => false,
  saveComfyVerified: () => {},
  RECOMMENDED_COMFYUI: { baseUrl: "", model: "" },
}));
vi.mock("./components/Agents", () => ({
  AgentSheet: () => null,
  AgentsScreen: () => null,
  HandoffBanner: () => null,
  useFleet: () => fleetStateMock.current,
}));
vi.mock("./components/ErrorBoundary", () => ({ ErrorBoundary: () => null }));
vi.mock("sol-edge", () => ({ SolEdge: {} }));

import SolApp from "./App.jsx";

function renderAndRunHandoffEffect(data) {
  mocks.reset();
  fleetStateMock.current = { enabled: true, data, me: null, error: null, refresh: () => {} };
  SolApp();
  const effect = mocks.effects[0];
  expect(effect, "handoff toast effect should be registered first").toBeTruthy();
  return effect.fn();
}

function toastCalls() {
  return mocks.setters
    .flatMap((setter) => (setter ? setter.mock.calls.map((call) => call[0]) : []))
    .filter((value) => typeof value === "string" && value.includes("needs you at the desk"));
}

const HANDOFF = { id: "h1", bot: "qubit", status: "waiting", reason: "Needs a decision" };

beforeEach(() => {
  mocks.reset();
});

afterEach(() => {
  vi.clearAllTimers?.();
});

describe("SolApp handoff toast effect — agents list guard", () => {
  it("toasts the agent's name for a well-formed reply", () => {
    renderAndRunHandoffEffect({
      desk: { handoff: HANDOFF },
      agents: [{ id: "a1", workspace: "qubit", name: "Qubit" }],
    });
    expect(toastCalls()).toEqual(["Qubit needs you at the desk"]);
  });

  it("falls back to the raw workspace id when agents is missing", () => {
    expect(() =>
      renderAndRunHandoffEffect({ desk: { handoff: HANDOFF } }),
    ).not.toThrow();
    expect(toastCalls()).toEqual(["qubit needs you at the desk"]);
  });

  it("falls back to the raw workspace id when agents is a non-array string", () => {
    expect(() =>
      renderAndRunHandoffEffect({ desk: { handoff: HANDOFF }, agents: "qubit" }),
    ).not.toThrow();
    expect(toastCalls()).toEqual(["qubit needs you at the desk"]);
  });

  it("falls back to the raw workspace id when agents is a non-array object", () => {
    expect(() =>
      renderAndRunHandoffEffect({
        desk: { handoff: HANDOFF },
        agents: { qubit: { workspace: "qubit", name: "Qubit" } },
      }),
    ).not.toThrow();
    expect(toastCalls()).toEqual(["qubit needs you at the desk"]);
  });

  it("stays silent when there is no handoff, even with no agents list", () => {
    expect(() => renderAndRunHandoffEffect({ desk: {} })).not.toThrow();
    expect(() => renderAndRunHandoffEffect(null)).not.toThrow();
    expect(toastCalls()).toEqual([]);
  });
});
