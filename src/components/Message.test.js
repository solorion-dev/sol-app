import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Fragment } from "react";

// Message.jsx is Sol's chat row: the Message component itself plus
// the unexported RichMessage (a small markdown renderer:
// inlineMarkdown / markdownBlocks / highlightCode / CodeBlock),
// LinkPreview (the URL card) and AudioBubble (voice-message playback
// with an <audio> path and a WebAudio demo-tone path). Those
// behaviours are worth pinning without a phone. Mock `react` with
// per-slot state (the suite style of Agents.test.js /
// Overlays.test.js), stub ./Icon and ../data/prototypeData, then
// drive the components by calling them, running the captured
// effects, and invoking the handler props found in the returned
// element tree — no DOM or testing-library needed. The unexported
// pieces are reached the way the app reaches them: as element types
// in a parent's tree, invoked with the props the parent gave them.
//
// ../data/prototypeData's timeLabel is stubbed as `T:<iso>` and
// tokenizeMentions as a single text token, so assertions pin exactly
// which values flow into them rather than re-testing
// prototypeData.js's formatting (prototypeData.test.js territory).
//
// Pinned oddities (pinned as-is, not "fixed"):
// - The module exports only Message; RichMessage, LinkPreview,
//   CodeBlock and AudioBubble stay unexported.
// - Several class strings keep a trailing space from concatenation:
//   a plain row is "message-row user entering ", a plain text bubble
//   is "bubble " (assistant) / "bubble sent-pop " (user), and the
//   audio play button is "audio-play " while paused.
// - When message.linkPreview is present, the LinkPreview element's
//   url prop is literally false (the `!message.linkPreview && ...`
//   short-circuit), not undefined or the extracted URL.
// - errorState "success" suppresses the error banner but leaves the
//   slot value false (not undefined); a missing errorState leaves
//   the slot undefined.
// - The audio branch's bubble has no onPointerLeave handler, unlike
//   the text bubble (which ends the press only for mouse pointers).
// - Seeking an AudioBubble with an audioUrl creates the underlying
//   Audio element via ensure() even if playback never started.
// - stopTone() swallows ctx.close() rejection with .catch, but the
//   AudioBubble unmount cleanup calls ctx.close() with no .catch.
// - inlineMarkdown's `_..._` emphasis matches inside words, so
//   "a_b_c" renders "a" + <em>b</em> + "c".
// - highlightCode's keyword list omits class/extends/typeof, so
//   those words stay plain text segments in JS code.
// - A single reaction renders as the raw string; two or more render
//   as <b> elements (first two only) plus a "+N" overflow count.
// - AudioBubble seeking while the demo tone plays writes the new
//   base into toneRef.started, but the interval closure captured its
//   own `started` local — the next tick snaps progress back to the
//   un-seeked position. The re-base is a no-op for a running tone.
// - The long-message fold thresholds are strict: > 430 chars or
//   > 7 lines; exactly 430 chars / exactly 7 lines stays unfolded.
//
// Unreachable branches: the markdown-link arm's plain-text fallback
// requires safeExternalUrl to reject an https?:// URL the link
// pattern already accepted; it is exercised with a URL the URL
// constructor rejects ("http://%"). No other branch was found
// unreachable.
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
  return holder;
});

const dataMocks = vi.hoisted(() => ({
  timeLabel: vi.fn((iso) => `T:${iso}`),
  tokenizeMentions: vi.fn((text) => [{ type: "text", value: text }]),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useState: mocks.useState,
    useRef: mocks.useRef,
    useEffect: mocks.useEffect,
  };
});

vi.mock("./Icon", () => ({
  Icon: () => null,
  ButtonUtility: () => null,
}));

vi.mock("../data/prototypeData", () => dataMocks);

import * as MessageModule from "./Message.jsx";
import { Message } from "./Message.jsx";
import { Icon, ButtonUtility } from "./Icon.jsx";

const realSetTimeout = globalThis.setTimeout;

function flushPromises() {
  return new Promise((resolve) => realSetTimeout(resolve, 0));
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
}

function rewind() {
  mocks.cursor = 0;
  mocks.refCursor = 0;
  mocks.effectCursor = 0;
}

// Message state slots, in declaration order.
const M_EXPANDED = 0;
// CodeBlock state slots.
const C_COPIED = 0;
// AudioBubble state slots, in declaration order.
const A_AUDIO = 0;
const A_PLAYING = 1;
const A_PROGRESS = 2;

// Timer stubs: setTimeout/setInterval record instead of running.
let timeoutCalls;
let intervalCalls;
let setTimeoutMock;
let setIntervalMock;
let clearIntervalMock;

function stubTimers() {
  timeoutCalls = [];
  intervalCalls = [];
  setTimeoutMock = vi.fn((cb, ms) => {
    timeoutCalls.push({ cb, ms });
    return timeoutCalls.length;
  });
  setIntervalMock = vi.fn((cb, ms) => {
    intervalCalls.push({ cb, ms });
    return intervalCalls.length;
  });
  clearIntervalMock = vi.fn();
  vi.stubGlobal("setTimeout", setTimeoutMock);
  vi.stubGlobal("setInterval", setIntervalMock);
  vi.stubGlobal("clearInterval", clearIntervalMock);
}

// Fake <audio> element constructor.
let audioInstances;
class FakeAudio {
  constructor(url) {
    this.url = url;
    this.paused = true;
    this.currentTime = 0;
    this.duration = 0;
    this.play = vi.fn(async () => {});
    this.pause = vi.fn();
    audioInstances.push(this);
  }
}

// Fake WebAudio graph for the demo tone.
let toneParts;
function makeToneParts() {
  const osc = {
    type: null,
    frequency: { value: 0 },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  const gain = { gain: { value: 0 }, connect: vi.fn() };
  const ctx = {
    createOscillator: vi.fn(() => osc),
    createGain: vi.fn(() => gain),
    destination: { name: "destination" },
    close: vi.fn(() => Promise.resolve()),
  };
  return { ctx, osc, gain };
}
class FakeAudioContext {
  constructor() {
    return toneParts.ctx;
  }
}

beforeEach(() => {
  resetHolder();
  dataMocks.timeLabel.mockClear();
  dataMocks.tokenizeMentions.mockClear();
  dataMocks.tokenizeMentions.mockImplementation((text) => [{ type: "text", value: text }]);
  audioInstances = [];
  toneParts = makeToneParts();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// --- Message helpers ---------------------------------------------------

function makeMessage(overrides = {}) {
  return {
    id: "m1",
    role: "assistant",
    text: "Hello there",
    at: "2026-10-01T12:00:00.000Z",
    ...overrides,
  };
}

function renderMessage(overrides = {}, propOverrides = {}) {
  const props = {
    message: makeMessage(overrides),
    index: 0,
    groupedTop: false,
    groupedBottom: false,
    begin: vi.fn(),
    move: vi.fn(),
    end: vi.fn(),
    context: vi.fn(),
    openImage: vi.fn(),
    renderTokens: undefined,
    pinned: false,
    starred: false,
    chooseChip: vi.fn(),
    retryDemo: vi.fn(),
    showSender: false,
    collapseLong: false,
    ...propOverrides,
  };
  rewind();
  return { props, tree: Message(props) };
}

function wrapOf(tree) {
  return tree.props.children[1];
}

function wrapChildren(tree) {
  return wrapOf(tree).props.children;
}

function mainSlot(tree) {
  return wrapChildren(tree)[1];
}

function bubbleChildren(tree) {
  return mainSlot(tree).props.children;
}

function richElementOf(tree) {
  // span.message-copy is the text bubble's second child.
  return bubbleChildren(tree)[1].props.children;
}

function renderRich(text, renderTokens) {
  const el = richElementOf(renderMessage({ text }, { renderTokens }).tree);
  rewind();
  return el.type(el.props);
}

function blocksOf(text, renderTokens) {
  return renderRich(text, renderTokens).props.children;
}

function firstParagraph(text, renderTokens) {
  return blocksOf(text, renderTokens)[0];
}

function linkPreviewElementOf(tree) {
  return bubbleChildren(tree)[2];
}

function renderLinkPreview(tree) {
  const el = linkPreviewElementOf(tree);
  rewind();
  return el.type(el.props);
}

function pressEvent(extra = {}) {
  return { stopPropagation: vi.fn(), preventDefault: vi.fn(), ...extra };
}

// === Module exports =====================================================

describe("Message module exports", () => {
  it("exports exactly Message and nothing else", () => {
    expect(Object.keys(MessageModule)).toEqual(["Message"]);
  });

  it("exports Message as a function", () => {
    expect(typeof Message).toBe("function");
  });
});

// === Message shell ======================================================

describe("Message row shell", () => {
  it("renders a div.message-row carrying the id and a per-index delay", () => {
    const { tree } = renderMessage({ role: "user" }, { index: 3 });
    expect(tree.type).toBe("div");
    expect(tree.props["data-message-id"]).toBe("m1");
    expect(tree.props.style).toEqual({ "--delay": "72ms" });
  });

  it("caps the entrance delay at index 8 (192ms)", () => {
    expect(renderMessage({}, { index: 8 }).tree.props.style).toEqual({ "--delay": "192ms" });
    expect(renderMessage({}, { index: 20 }).tree.props.style).toEqual({ "--delay": "192ms" });
  });

  it("the plain row class keeps its trailing space (pinned)", () => {
    expect(renderMessage({ role: "user" }).tree.props.className).toBe("message-row user entering ");
    expect(renderMessage({ role: "assistant" }).tree.props.className).toBe(
      "message-row assistant entering ",
    );
  });

  it("grouped and deleting flags extend the row class in order", () => {
    const { tree } = renderMessage(
      { deleting: true },
      { groupedTop: true, groupedBottom: true },
    );
    expect(tree.props.className).toBe("message-row assistant entering grouped-top grouped-bottom deleting");
  });

  it("a system message renders only the status row: no wrap, no meta", () => {
    const { tree } = renderMessage({ role: "system", text: "Chat created" }, { index: 1 });
    expect(tree.props.className).toBe("message-row system entering ");
    expect(tree.props.style).toEqual({ "--delay": "24ms" });
    const row = tree.props.children;
    expect(row.type).toBe("div");
    expect(row.props.className).toBe("system-row");
    expect(row.props.role).toBe("status");
    expect(row.props.children).toBe("Chat created");
  });
});

describe("Message sender line", () => {
  it("shows the sender for an ungrouped assistant message when showSender is set", () => {
    const { tree } = renderMessage({ sender: "Ion" }, { showSender: true });
    const sender = tree.props.children[0];
    expect(sender.type).toBe("span");
    expect(sender.props.className).toBe("message-sender");
    expect(sender.props.children).toBe("Ion");
  });

  it("defaults the sender name to Qubit", () => {
    const { tree } = renderMessage({}, { showSender: true });
    expect(tree.props.children[0].props.children).toBe("Qubit");
  });

  it("the sender slot is false when grouped on top, for user messages, or without showSender", () => {
    expect(renderMessage({}, { showSender: true, groupedTop: true }).tree.props.children[0]).toBe(false);
    expect(renderMessage({ role: "user" }, { showSender: true }).tree.props.children[0]).toBe(false);
    expect(renderMessage({}).tree.props.children[0]).toBe(false);
  });
});

describe("Message meta line", () => {
  it("renders the time through timeLabel(message.at) with the raw ISO as dateTime", () => {
    const { tree } = renderMessage();
    const meta = tree.props.children[2];
    expect(meta.props.className).toBe("message-meta");
    const time = meta.props.children[0];
    expect(time.type).toBe("time");
    expect(time.props.dateTime).toBe("2026-10-01T12:00:00.000Z");
    expect(time.props.children).toBe("T:2026-10-01T12:00:00.000Z");
    expect(dataMocks.timeLabel).toHaveBeenCalledWith("2026-10-01T12:00:00.000Z");
  });

  it("is suppressed entirely when grouped at the bottom (slot is false)", () => {
    expect(renderMessage({}, { groupedBottom: true }).tree.props.children[2]).toBe(false);
  });

  it("a delivered user message shows ✓✓ labelled Delivered", () => {
    const { tree } = renderMessage({ role: "user", status: "delivered" });
    const delivery = tree.props.children[2].props.children[1];
    expect(delivery.props.className).toBe("delivery");
    expect(delivery.props["aria-label"]).toBe("Delivered");
    expect(delivery.props.children).toBe("✓✓");
  });

  it("any other user status shows ✓ labelled Sent", () => {
    for (const status of ["sent", undefined, "sending"]) {
      const { tree } = renderMessage({ role: "user", status });
      const delivery = tree.props.children[2].props.children[1];
      expect(delivery.props["aria-label"]).toBe("Sent");
      expect(delivery.props.children).toBe("✓");
    }
  });

  it("assistant messages have no delivery slot (false)", () => {
    const { tree } = renderMessage({ role: "assistant", status: "delivered" });
    expect(tree.props.children[2].props.children[1]).toBe(false);
  });
});

// === Message bubble variants ============================================

describe("Message reply quote and press wiring (text bubble)", () => {
  it("renders the reply quote above the bubble when message.reply is set", () => {
    const { tree } = renderMessage({ reply: "earlier text" });
    const quote = wrapChildren(tree)[0];
    expect(quote.props.className).toBe("reply-quote");
    expect(quote.props.children).toBe("earlier text");
    expect(wrapChildren(renderMessage().tree)[0]).toBeUndefined();
  });

  it("wires begin/move/end/context to the bubble with (event, message)", () => {
    const message = makeMessage();
    const { props, tree } = renderMessage({}, { message });
    const bubble = mainSlot(tree);
    expect(bubble.props.className).toBe("bubble ");
    expect(bubble.props.tabIndex).toBe(0);
    expect(bubble.props.role).toBe("button");
    expect(bubble.props["aria-label"]).toBe("Press and hold for message actions");
    const e = { pointerType: "touch" };
    bubble.props.onPointerDown(e);
    bubble.props.onPointerMove(e);
    bubble.props.onPointerUp(e);
    bubble.props.onPointerCancel(e);
    bubble.props.onContextMenu(e);
    expect(props.begin).toHaveBeenCalledWith(e, message);
    expect(props.move).toHaveBeenCalledWith(e, message);
    expect(props.end).toHaveBeenCalledTimes(2);
    expect(props.end).toHaveBeenCalledWith(e, message);
    expect(props.context).toHaveBeenCalledWith(e, message);
  });

  it("pointer-leave ends the press only for a mouse pointer", () => {
    const { props, tree } = renderMessage();
    const bubble = mainSlot(tree);
    bubble.props.onPointerLeave({ pointerType: "touch" });
    expect(props.end).not.toHaveBeenCalled();
    const mouse = { pointerType: "mouse" };
    bubble.props.onPointerLeave(mouse);
    expect(props.end).toHaveBeenCalledTimes(1);
    expect(props.end.mock.calls[0][0]).toBe(mouse);
  });

  it("user bubbles get sent-pop, thinking bubbles get thinking-demo and the spark", () => {
    expect(mainSlot(renderMessage({ role: "user" }).tree).props.className).toBe("bubble sent-pop ");
    const { tree } = renderMessage({ thinking: true });
    expect(mainSlot(tree).props.className).toBe("bubble thinking-demo ");
    const spark = bubbleChildren(tree)[0];
    expect(spark.props.className).toBe("thinking-spark");
    expect(spark.props["aria-hidden"]).toBe("true");
    expect(spark.props.children).toBe("✦");
    expect(bubbleChildren(renderMessage().tree)[0]).toBeUndefined();
  });

  it("the copy span wraps the RichMessage element with text and renderTokens", () => {
    const renderTokens = vi.fn((tokens) => tokens);
    const { tree } = renderMessage({ text: "body" }, { renderTokens });
    const copy = bubbleChildren(tree)[1];
    expect(copy.props.className).toBe("message-copy");
    const rich = copy.props.children;
    expect(typeof rich.type).toBe("function");
    expect(rich.props).toEqual({ text: "body", renderTokens });
  });

  it("with no text the copy span's child is the empty string and the preview slot is null", () => {
    const { tree } = renderMessage({ text: "" });
    expect(bubbleChildren(tree)[1].props.children).toBe("");
    expect(linkPreviewElementOf(tree)).toBeNull();
  });
});

describe("Message image bubble", () => {
  it("renders a button.image-bubble with the img and press wiring; click opens the image", () => {
    const message = makeMessage({ image: "pic.png", name: "Sunset", caption: "at the lake" });
    const { props, tree } = renderMessage({}, { message });
    const button = mainSlot(tree);
    expect(button.type).toBe("button");
    expect(button.props.className).toBe("image-bubble");
    expect(button.props["aria-label"]).toBe("Open shared image");
    const [img, caption] = button.props.children;
    expect(img.type).toBe("img");
    expect(img.props.src).toBe("pic.png");
    expect(img.props.alt).toBe("Sunset");
    expect(caption.props.children).toBe("at the lake");
    const e = { currentTarget: { id: "btn" } };
    button.props.onClick(e);
    expect(props.openImage).toHaveBeenCalledWith("pic.png", e.currentTarget, message);
    button.props.onPointerDown(e);
    button.props.onPointerUp(e);
    button.props.onContextMenu(e);
    expect(props.begin).toHaveBeenCalledWith(e, message);
    expect(props.end).toHaveBeenCalledWith(e, message);
    expect(props.context).toHaveBeenCalledWith(e, message);
  });

  it("alt text falls back name → caption → 'Shared image'; the caption slot keeps falsy values", () => {
    const byCaption = mainSlot(renderMessage({ image: "a.png", caption: "Cap" }).tree);
    expect(byCaption.props.children[0].props.alt).toBe("Cap");
    const bare = mainSlot(renderMessage({ image: "a.png" }).tree);
    expect(bare.props.children[0].props.alt).toBe("Shared image");
    expect(bare.props.children[1]).toBeUndefined();
  });

  it("an image wins over audio fields when both are present", () => {
    const { tree } = renderMessage({ image: "a.png", audioUrl: "a.mp3", demoTone: true });
    expect(mainSlot(tree).props.className).toBe("image-bubble");
  });
});

describe("Message audio bubble branch", () => {
  it("audioBlob, audioUrl or demoTone each select the audio branch", () => {
    for (const extra of [{ audioBlob: {} }, { audioUrl: "a.mp3" }, { demoTone: true }]) {
      const message = makeMessage(extra);
      const { tree } = renderMessage({}, { message });
      const slot = mainSlot(tree);
      // Exactly "bubble" — no sent-pop / thinking classes in this branch.
      expect(slot.props.className).toBe("bubble");
      const audioEl = slot.props.children;
      expect(typeof audioEl.type).toBe("function");
      expect(audioEl.props.message).toBe(message);
    }
  });

  it("the audio bubble wires the press handlers but has no onPointerLeave (pinned)", () => {
    const { tree } = renderMessage({ audioUrl: "a.mp3" });
    const slot = mainSlot(tree);
    expect(slot.props.onPointerLeave).toBeUndefined();
    expect(slot.props.tabIndex).toBe(0);
    expect(slot.props.role).toBe("button");
    expect(slot.props["aria-label"]).toBe("Press and hold for message actions");
  });
});

// === Long-message folding ===============================================

describe("Message long-message folding", () => {
  const longText = "x".repeat(431);

  it("folds a >430-char message when collapseLong is on: is-collapsed plus a Read more toggle", () => {
    const { tree } = renderMessage({ text: longText }, { collapseLong: true });
    expect(mainSlot(tree).props.className).toBe("bubble is-collapsed");
    const toggle = bubbleChildren(tree)[3];
    expect(toggle.type).toBe("button");
    expect(toggle.props.type).toBe("button");
    expect(toggle.props.className).toBe("read-toggle");
    expect(toggle.props["aria-expanded"]).toBe(false);
    expect(toggle.props.children).toBe("Read more");
  });

  it("exactly 430 chars and exactly 7 lines stay unfolded (strict >, pinned)", () => {
    expect(
      mainSlot(renderMessage({ text: "x".repeat(430) }, { collapseLong: true }).tree).props.className,
    ).toBe("bubble ");
    const seven = Array(7).fill("line").join("\n");
    expect(
      bubbleChildren(renderMessage({ text: seven }, { collapseLong: true }).tree)[3],
    ).toBe(false);
    const eight = Array(8).fill("line").join("\n");
    expect(
      bubbleChildren(renderMessage({ text: eight }, { collapseLong: true }).tree)[3].props.children,
    ).toBe("Read more");
  });

  it("without collapseLong nothing folds and no toggle renders", () => {
    const { tree } = renderMessage({ text: longText });
    expect(mainSlot(tree).props.className).toBe("bubble ");
    expect(bubbleChildren(tree)[3]).toBe(false);
  });

  it("clicking the toggle expands: bubble loses is-collapsed, label flips to Show less", () => {
    const { tree } = renderMessage({ text: longText }, { collapseLong: true });
    const toggle = bubbleChildren(tree)[3];
    const e = pressEvent();
    toggle.props.onClick(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mocks.states[M_EXPANDED]).toBe(true);
    const { tree: after } = renderMessage({ text: longText }, { collapseLong: true });
    expect(mainSlot(after).props.className).toBe("bubble ");
    const toggleAfter = bubbleChildren(after)[3];
    expect(toggleAfter.props["aria-expanded"]).toBe(true);
    expect(toggleAfter.props.children).toBe("Show less");
    toggleAfter.props.onClick(pressEvent());
    expect(mocks.states[M_EXPANDED]).toBe(false);
  });

  it("the toggle stops propagation on pointer-down and context menu too", () => {
    const { tree } = renderMessage({ text: longText }, { collapseLong: true });
    const toggle = bubbleChildren(tree)[3];
    const down = pressEvent();
    toggle.props.onPointerDown(down);
    expect(down.stopPropagation).toHaveBeenCalledTimes(1);
    const menu = pressEvent();
    toggle.props.onContextMenu(menu);
    expect(menu.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("a message that streamed in here is never folded, even after streaming ends", () => {
    renderMessage({ text: longText, streaming: true }, { collapseLong: true });
    // Same mount: the ref now remembers the stream; a finished render
    // of the same message must stay open.
    const { tree } = renderMessage({ text: longText, streaming: false }, { collapseLong: true });
    expect(mainSlot(tree).props.className).toBe("bubble ");
    expect(bubbleChildren(tree)[3]).toBe(false);
  });

  it("a message created already-streaming seeds the ref as streamed", () => {
    const { tree } = renderMessage({ text: longText, streaming: true }, { collapseLong: true });
    expect(bubbleChildren(tree)[3]).toBe(false);
  });
});

// === Error banner, chips, reactions, badges =============================

describe("Message error banner", () => {
  it("renders for a failed send: alert role, alert icon, copy and a Retry button", () => {
    const message = makeMessage({ errorState: "failed" });
    const { props, tree } = renderMessage({}, { message });
    const banner = wrapChildren(tree)[2];
    expect(banner.props.className).toBe("error-banner");
    expect(banner.props.role).toBe("alert");
    const [icon, text, retry] = banner.props.children;
    expect(icon.type).toBe(Icon);
    expect(icon.props).toEqual({ name: "alert", size: 15 });
    expect(text.props.className).toBe("error-banner-text");
    expect(text.props.children).toBe("Couldn't send that.");
    expect(retry.props.className).toBe("error-banner-retry");
    expect(retry.props.disabled).toBe(false);
    expect(retry.props.children).toBe("Retry");
    const e = pressEvent();
    retry.props.onClick(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(props.retryDemo).toHaveBeenCalledWith(message);
    const down = pressEvent();
    retry.props.onPointerDown(down);
    expect(down.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("the retrying state reads 'Retrying…', gains is-retrying and disables Retry", () => {
    const { tree } = renderMessage({ errorState: "retrying" });
    const banner = wrapChildren(tree)[2];
    expect(banner.props.className).toBe("error-banner is-retrying");
    expect(banner.props.children[1].props.children).toBe("Retrying…");
    expect(banner.props.children[2].props.disabled).toBe(true);
  });

  it("errorState 'success' leaves the slot false; a missing errorState leaves it undefined (pinned)", () => {
    expect(wrapChildren(renderMessage({ errorState: "success" }).tree)[2]).toBe(false);
    expect(wrapChildren(renderMessage().tree)[2]).toBeUndefined();
  });
});

describe("Message quick-reply chips", () => {
  it("renders one button per chip, keyed by label, choosing (message, label) on click", () => {
    const message = makeMessage({ chips: ["Yes", "No"] });
    const { props, tree } = renderMessage({}, { message });
    const chips = wrapChildren(tree)[3];
    expect(chips.props.className).toBe("quick-replies");
    expect(chips.props["aria-label"]).toBe("Quick replies");
    expect(chips.props.children.map((c) => c.key)).toEqual(["Yes", "No"]);
    expect(chips.props.children.map((c) => c.props.children)).toEqual(["Yes", "No"]);
    expect(chips.props.children[0].props.disabled).toBeUndefined();
    chips.props.children[1].props.onClick();
    expect(props.chooseChip).toHaveBeenCalledWith(message, "No");
  });

  it("chipsUsed disables every chip; no chips leaves the slot undefined", () => {
    const { tree } = renderMessage({ chips: ["Yes"], chipsUsed: true });
    expect(wrapChildren(tree)[3].props.children[0].props.disabled).toBe(true);
    expect(wrapChildren(renderMessage().tree)[3]).toBeUndefined();
  });
});

describe("Message reactions", () => {
  it("a single reaction in the array renders as the raw string inside the stack", () => {
    const { tree } = renderMessage({ reactions: ["❤️"] });
    const stack = wrapChildren(tree)[4];
    expect(stack.props.className).toBe("reaction-stack");
    expect(stack.props.children.props.children).toBe("❤️");
  });

  it("two reactions render as a mapped array of two <b> elements keyed '<item><i>'", () => {
    const { tree } = renderMessage({ reactions: ["❤️", "👍"] });
    const frag = wrapChildren(tree)[4].props.children.props.children;
    expect(frag.type).toBe(Fragment);
    // Fragment children are [mappedArray, overflowSlot].
    const [bs, overflow] = frag.props.children;
    expect(bs).toHaveLength(2);
    expect(bs[0].type).toBe("b");
    expect(bs[0].key).toBe("❤️0");
    expect(bs[0].props.children).toBe("❤️");
    expect(bs[1].key).toBe("👍1");
    expect(overflow).toBe(false);
  });

  it("four reactions show the first two plus a '+2' overflow", () => {
    const { tree } = renderMessage({ reactions: ["❤️", "👍", "😂", "😮"] });
    const frag = wrapChildren(tree)[4].props.children.props.children;
    expect(frag.props.children[0]).toHaveLength(2);
    const overflow = frag.props.children[1];
    expect(overflow.type).toBe("small");
    expect(overflow.props.children).toBe("+2");
  });

  it("an empty reactions array leaves the slot false; a missing one leaves it undefined", () => {
    expect(wrapChildren(renderMessage({ reactions: [] }).tree)[4]).toBe(false);
    expect(wrapChildren(renderMessage().tree)[4]).toBeUndefined();
  });

  it("the singular reaction renders a span.reaction keyed by the emoji, is-removing when flagged", () => {
    const { tree } = renderMessage({ reaction: "👍" });
    const el = wrapChildren(tree)[5];
    expect(el.type).toBe("span");
    expect(el.key).toBe("👍");
    expect(el.props.className).toBe("reaction ");
    expect(el.props.children).toBe("👍");
    const removing = wrapChildren(renderMessage({ reaction: "👍", reactionRemoving: true }).tree)[5];
    expect(removing.props.className).toBe("reaction is-removing");
    expect(wrapChildren(renderMessage().tree)[5]).toBeUndefined();
  });
});

describe("Message star and pin badges", () => {
  it("starred renders a star badge with the star icon at 12", () => {
    const { tree } = renderMessage({}, { starred: true });
    const badge = wrapChildren(tree)[6];
    expect(badge.props.className).toBe("star-badge");
    expect(badge.props["aria-label"]).toBe("Starred");
    expect(badge.props.children.type).toBe(Icon);
    expect(badge.props.children.props).toEqual({ name: "star", size: 12 });
    expect(wrapChildren(renderMessage().tree)[6]).toBe(false);
  });

  it("pinned renders a pin badge with the pin icon at 12", () => {
    const { tree } = renderMessage({}, { pinned: true });
    const badge = wrapChildren(tree)[7];
    expect(badge.props.className).toBe("pin-badge");
    expect(badge.props["aria-label"]).toBe("Pinned");
    expect(badge.props.children.props).toEqual({ name: "pin", size: 12 });
    expect(wrapChildren(renderMessage().tree)[7]).toBe(false);
  });
});

// === RichMessage / markdownBlocks =======================================

describe("RichMessage shell", () => {
  it("renders a div.markdown-body whose children are the blocks", () => {
    const rich = renderRich("hello");
    expect(rich.type).toBe("div");
    expect(rich.props.className).toBe("markdown-body");
    expect(Array.isArray(rich.props.children)).toBe(true);
  });

  it("text of only blank lines yields no blocks", () => {
    expect(blocksOf("\n\n\n")).toEqual([]);
    expect(blocksOf("   \n \n")).toEqual([]);
  });
});

describe("markdownBlocks paragraphs", () => {
  it("a single line is one <p> holding the raw string", () => {
    const p = firstParagraph("hello world");
    expect(p.type).toBe("p");
    expect(p.props.children).toEqual(["hello world"]);
  });

  it("consecutive lines join into one paragraph separated by <br> elements", () => {
    const p = firstParagraph("one\ntwo\nthree");
    expect(p.props.children).toHaveLength(5);
    expect(p.props.children[0]).toBe("one");
    expect(p.props.children[1].type).toBe("br");
    expect(p.props.children[2]).toBe("two");
    expect(p.props.children[3].type).toBe("br");
    expect(p.props.children[4]).toBe("three");
  });

  it("blank lines split paragraphs and leading/trailing blanks are skipped", () => {
    const blocks = blocksOf("\n\none\n\n\ntwo\n\n");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].props.children).toEqual(["one"]);
    expect(blocks[1].props.children).toEqual(["two"]);
  });

  it("a list or quote line ends the running paragraph", () => {
    const blocks = blocksOf("intro\n- item");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("p");
    expect(blocks[1].type).toBe("ul");
  });
});

describe("markdownBlocks lists and quotes", () => {
  it("-, + and * bullets group into one <ul> of inline-rendered items", () => {
    const blocks = blocksOf("- one\n+ two **bold**\n* three");
    expect(blocks).toHaveLength(1);
    const ul = blocks[0];
    expect(ul.type).toBe("ul");
    expect(ul.props.children).toHaveLength(3);
    expect(ul.props.children[0].props.children).toEqual(["one"]);
    const bold = ul.props.children[1].props.children[1];
    expect(bold.type).toBe("strong");
    expect(bold.props.children).toEqual(["bold"]);
  });

  it("numbered lines group into an <ol>; a bullet line breaks the ordered run", () => {
    const blocks = blocksOf("1. one\n2. two\n- three");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("ol");
    expect(blocks[0].props.children).toHaveLength(2);
    expect(blocks[1].type).toBe("ul");
    expect(blocks[1].props.children).toHaveLength(1);
  });

  it("multi-digit numbers count as ordered items", () => {
    const blocks = blocksOf("10. ten\n11. eleven");
    expect(blocks[0].type).toBe("ol");
    expect(blocks[0].props.children.map((li) => li.props.children)).toEqual([["ten"], ["eleven"]]);
  });

  it("consecutive quote lines join with a space into one blockquote", () => {
    const blocks = blocksOf("> first line\n>second line");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("blockquote");
    expect(blocks[0].props.children).toEqual(["first line second line"]);
  });

  it("a non-quote line ends the quote run", () => {
    const blocks = blocksOf("> quoted\nplain");
    expect(blocks.map((b) => b.type)).toEqual(["blockquote", "p"]);
  });
});

describe("markdownBlocks code fences", () => {
  it("a fenced block becomes a CodeBlock element with trimmed language and one trailing newline stripped", () => {
    const blocks = blocksOf("```js\nconst a = 1;\n```");
    expect(blocks).toHaveLength(1);
    expect(typeof blocks[0].type).toBe("function");
    expect(blocks[0].key).toBe("code0");
    expect(blocks[0].props).toEqual({ language: "js", code: "const a = 1;" });
  });

  it("text around fences renders as paragraphs in order; a second fence is code1", () => {
    const blocks = blocksOf("before\n\n```\nx\n```\n\nmiddle\n\n```py\ny\n```\n\nafter");
    expect(blocks.map((b) => (typeof b.type === "function" ? "code" : b.type))).toEqual([
      "p",
      "code",
      "p",
      "code",
      "p",
    ]);
    expect(blocks[1].props).toEqual({ language: "", code: "x" });
    expect(blocks[3].props).toEqual({ language: "py", code: "y" });
    expect(blocks[3].key).toBe("code1");
  });

  it("only one trailing newline is stripped from the code body", () => {
    const blocks = blocksOf("```\nline\n\n```");
    expect(blocks[0].props.code).toBe("line\n");
  });

  it("an unclosed fence is not a code block: it renders as paragraph text (pinned)", () => {
    const blocks = blocksOf("```js\nconst a = 1;");
    expect(blocks.every((b) => b.type === "p")).toBe(true);
  });
});

// === inlineMarkdown =======================================================

describe("inlineMarkdown emphasis and code", () => {
  it("** and __ become <strong>, * and _ become <em>, ~~ becomes <s>, backticks become <code>", () => {
    const p = firstParagraph("a **bold** b __strong__ c *it* d _em_ e ~~gone~~ f `code` g");
    const kinds = p.props.children.map((c) => (typeof c === "string" ? c : c.type));
    expect(kinds).toEqual([
      "a ",
      "strong",
      " b ",
      "strong",
      " c ",
      "em",
      " d ",
      "em",
      " e ",
      "s",
      " f ",
      "code",
      " g",
    ]);
    const strong = p.props.children[1];
    expect(strong.props.children).toEqual(["bold"]);
    expect(p.props.children[11].props.children).toBe("code");
  });

  it("emphasis content is parsed recursively", () => {
    const p = firstParagraph("**bold `code` end**");
    const strong = p.props.children[0];
    expect(strong.type).toBe("strong");
    expect(strong.props.children.map((c) => (typeof c === "string" ? c : c.type))).toEqual([
      "bold ",
      "code",
      " end",
    ]);
  });

  it("underscore emphasis matches inside a word (pinned oddity)", () => {
    const p = firstParagraph("a_b_c");
    expect(p.props.children.map((c) => (typeof c === "string" ? c : c.type))).toEqual([
      "a",
      "em",
      "c",
    ]);
    expect(p.props.children[1].props.children).toEqual(["b"]);
  });

  it("unmatched markers stay plain text", () => {
    expect(firstParagraph("a * b").props.children).toEqual(["a * b"]);
    expect(firstParagraph("a ** b").props.children).toEqual(["a ** b"]);
  });
});

describe("inlineMarkdown links", () => {
  it("a markdown link becomes an <a> with the normalised href and stop-propagation handlers", () => {
    const p = firstParagraph("see [Docs](https://example.com/docs) now");
    const a = p.props.children[1];
    expect(a.type).toBe("a");
    expect(a.props.href).toBe("https://example.com/docs");
    expect(a.props.target).toBe("_blank");
    expect(a.props.rel).toBe("noopener noreferrer");
    expect(a.props.children).toBe("Docs");
    const e = pressEvent();
    a.props.onClick(e);
    a.props.onPointerDown(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(2);
    expect(p.props.children[0]).toBe("see ");
    expect(p.props.children[2]).toBe(" now");
  });

  it("a bare URL becomes an <a> whose text is the URL, href normalised with a trailing slash", () => {
    const p = firstParagraph("go to https://example.com today");
    const a = p.props.children[1];
    expect(a.type).toBe("a");
    expect(a.props.href).toBe("https://example.com/");
    expect(a.props.children).toBe("https://example.com");
  });

  it("trailing punctuation is split off a bare URL into a plain tail", () => {
    const p = firstParagraph("wow https://example.com/path.");
    expect(p.props.children[1].props.children).toBe("https://example.com/path");
    expect(p.props.children[1].props.href).toBe("https://example.com/path");
    expect(p.props.children[2]).toBe(".");
  });

  it("a markdown link whose URL the URL constructor rejects falls back to the raw token text", () => {
    const p = firstParagraph("[x](http://%)");
    expect(p.props.children).toEqual(["[x](http://%)"]);
  });
});

describe("inlineMarkdown mention token rendering", () => {
  it("without renderTokens, plain segments stay raw strings and tokenizeMentions is never called", () => {
    firstParagraph("hi @Qubit");
    expect(dataMocks.tokenizeMentions).not.toHaveBeenCalled();
  });

  it("with renderTokens, each plain segment is wrapped in a Fragment of renderTokens(tokenizeMentions(segment))", () => {
    const renderTokens = vi.fn((tokens) => tokens.map((t) => `<${t.value}>`));
    const p = firstParagraph("hi **bold** bye", renderTokens);
    expect(dataMocks.tokenizeMentions).toHaveBeenCalledWith("hi ");
    expect(dataMocks.tokenizeMentions).toHaveBeenCalledWith(" bye");
    const frag = p.props.children[0];
    expect(frag.type).toBe(Fragment);
    expect(frag.props.children).toEqual(["<hi >"]);
    expect(renderTokens).toHaveBeenCalledWith([{ type: "text", value: "hi " }]);
    // The strong's inner text goes through the same token path.
    const strong = p.props.children[1];
    expect(strong.props.children[0].type).toBe(Fragment);
    expect(strong.props.children[0].props.children).toEqual(["<bold>"]);
  });
});

// === CodeBlock and highlightCode =========================================

function renderCodeBlock(code, language) {
  const el = blocksOf("```" + (language || "") + "\n" + code + "\n```")[0];
  rewind();
  return { el, tree: el.type(el.props) };
}

function codeHead(tree) {
  return tree.props.children[0];
}

function codeBody(tree) {
  return tree.props.children[1].props.children;
}

describe("CodeBlock shell and copy", () => {
  it("renders the language label (or 'code'), a Copy code ButtonUtility and the pre/code body", () => {
    const { tree } = renderCodeBlock("x = 1", "py");
    expect(tree.props.className).toBe("code-block");
    const [label, button] = codeHead(tree).props.children;
    expect(codeHead(tree).props.className).toBe("code-head");
    expect(label.props.children).toBe("py");
    expect(button.type).toBe(ButtonUtility);
    expect(button.props.label).toBe("Copy code");
    expect(button.props.icon).toBe("copy");
    expect(button.props.tooltipSide).toBe("top");
    expect(tree.props.children[1].type).toBe("pre");
    expect(codeBody(tree).type).toBe("code");
    // Non-JS language: the code passes through unhighlighted.
    expect(codeBody(tree).props.children).toBe("x = 1");
    const { tree: noLang } = renderCodeBlock("x = 1", "");
    expect(codeHead(noLang).props.children[0].props.children).toBe("code");
  });

  it("copy writes the code to the clipboard, flips to Copied, and resets after 1400ms", async () => {
    stubTimers();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { tree } = renderCodeBlock("const a = 1;", "js");
    const button = codeHead(tree).props.children[1];
    const e = pressEvent();
    button.props.onClick(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("const a = 1;");
    await flushPromises();
    expect(mocks.states[C_COPIED]).toBe(true);
    expect(timeoutCalls).toHaveLength(1);
    expect(timeoutCalls[0].ms).toBe(1400);
    const { tree: copiedTree } = renderCodeBlock("const a = 1;", "js");
    expect(codeHead(copiedTree).props.children[1].props.label).toBe("Copied");
    timeoutCalls[0].cb();
    expect(mocks.states[C_COPIED]).toBe(false);
  });

  it("a rejected clipboard write is swallowed and Copied never sets", async () => {
    stubTimers();
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { tree } = renderCodeBlock("x", "js");
    codeHead(tree).props.children[1].props.onClick(pressEvent());
    await flushPromises();
    expect(mocks.states[C_COPIED]).toBe(false);
    expect(timeoutCalls).toHaveLength(0);
  });

  it("without a clipboard API the copy handler does nothing after stopping propagation", () => {
    vi.stubGlobal("navigator", {});
    const { tree } = renderCodeBlock("x", "js");
    const e = pressEvent();
    expect(() => codeHead(tree).props.children[1].props.onClick(e)).not.toThrow();
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mocks.states[C_COPIED]).toBe(false);
  });
});

describe("highlightCode (via CodeBlock)", () => {
  function segments(code, language) {
    return codeBody(renderCodeBlock(code, language).tree).props.children;
  }

  it("wraps keywords, strings, comments and numbers in syntax spans for js", () => {
    const out = segments('const x = "hi"; // note\nlet n = 42;', "js");
    const spans = out.filter((s) => typeof s !== "string");
    expect(spans.map((s) => s.props.className)).toEqual([
      "syntax-keyword",
      "syntax-string",
      "syntax-comment",
      "syntax-keyword",
      "syntax-number",
    ]);
    expect(spans.map((s) => s.props.children)).toEqual(["const", '"hi"', "// note", "let", "42"]);
    expect(spans.map((s) => s.key)).toEqual(["syntax-0", "syntax-1", "syntax-2", "syntax-3", "syntax-4"]);
    // Plain text between tokens stays as raw string segments.
    expect(out.filter((s) => typeof s === "string")).toContain(" x = ");
  });

  it("treats block comments, template literals and single-quoted strings as comment/string", () => {
    const out = segments("/* c */ `tpl` 'sq' true", "ts");
    const spans = out.filter((s) => typeof s !== "string");
    expect(spans.map((s) => s.props.className)).toEqual([
      "syntax-comment",
      "syntax-string",
      "syntax-string",
      "syntax-keyword",
    ]);
  });

  it("accepts the whole js/ts language family, case-insensitively", () => {
    for (const language of ["js", "jsx", "javascript", "ts", "tsx", "typescript", "JS", "TypeScript"]) {
      const out = segments("return 1", language);
      expect(out.some((s) => typeof s !== "string" && s.props.className === "syntax-keyword")).toBe(true);
    }
  });

  it("other languages (and none) return the code untouched", () => {
    for (const language of ["py", "python", "", "json", "js2"]) {
      expect(segments("return 1", language)).toBe("return 1");
    }
  });

  it("words outside the keyword list stay plain (pinned oddity)", () => {
    const out = segments("class Foo extends Bar {}", "js");
    expect(out).toEqual(["class Foo extends Bar {}"]);
  });

  it("decimal numbers are a single number token", () => {
    const out = segments("x = 3.14", "js");
    const spans = out.filter((s) => typeof s !== "string");
    expect(spans).toHaveLength(1);
    expect(spans[0].props.children).toBe("3.14");
  });
});

// === LinkPreview ==========================================================

describe("LinkPreview from a bare URL in the text", () => {
  it("is not rendered when the text has no URL and no preview is attached (slot is null)", () => {
    expect(linkPreviewElementOf(renderMessage({ text: "no links" }).tree)).toBeNull();
  });

  it("extracts the first URL from the text and passes it as the url prop", () => {
    const { tree } = renderMessage({ text: "see https://example.com/a and https://other.com/b" });
    const el = linkPreviewElementOf(tree);
    expect(el.props).toEqual({ preview: undefined, url: "https://example.com/a" });
  });

  it("strips trailing punctuation from the extracted URL", () => {
    const { tree } = renderMessage({ text: "wow, https://example.com/a!" });
    expect(linkPreviewElementOf(tree).props.url).toBe("https://example.com/a");
  });

  it("a compact preview shows the domain mark, domain and full URL, and stops propagation", () => {
    const { tree } = renderMessage({ text: "https://www.example.com/path" });
    const card = renderLinkPreview(tree);
    expect(card.type).toBe("a");
    expect(card.props.className).toBe("link-preview compact");
    expect(card.props.href).toBe("https://www.example.com/path");
    expect(card.props.target).toBe("_blank");
    expect(card.props.rel).toBe("noopener noreferrer");
    expect(card.props["aria-label"]).toBe("Open example.com in a new tab");
    const copy = card.props.children[0];
    const [mark, domain] = copy.props.children[0].props.children;
    expect(mark.props.className).toBe("link-mark");
    expect(mark.props["aria-hidden"]).toBe("true");
    expect(mark.props.children).toBe("e");
    expect(domain.props.children).toBe("example.com");
    // No title/description slots (undefined short-circuits), then the URL line.
    expect(copy.props.children[1]).toBeUndefined();
    expect(copy.props.children[2]).toBeUndefined();
    const urlLine = copy.props.children[3];
    expect(urlLine.props.className).toBe("link-preview-url");
    expect(urlLine.props.children).toBe("https://www.example.com/path");
    // Compact cards have no visual slot.
    expect(card.props.children[1]).toBe(false);
    const e = pressEvent();
    card.props.onClick(e);
    card.props.onPointerDown(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(2);
  });
});

describe("LinkPreview from an attached preview", () => {
  it("with a linkPreview the url prop passed down is literally false (pinned)", () => {
    const preview = { url: "https://news.site/story", title: "Big story" };
    const { tree } = renderMessage({ text: "read this", linkPreview: preview });
    const el = linkPreviewElementOf(tree);
    expect(el.props.preview).toBe(preview);
    expect(el.props.url).toBe(false);
  });

  it("a rich preview shows title and description, no URL line, and the visual window", () => {
    const preview = {
      url: "https://news.site/story",
      title: "Big story",
      description: "What happened",
      domain: "news.site",
    };
    const { tree } = renderMessage({ text: "x", linkPreview: preview });
    const card = renderLinkPreview(tree);
    expect(card.props.className).toBe("link-preview rich");
    const copy = card.props.children[0];
    expect(copy.props.children[1].props.children).toBe("Big story");
    expect(copy.props.children[2].props.children).toBe("What happened");
    expect(copy.props.children[3]).toBe(false);
    const visual = card.props.children[1];
    expect(visual.props.className).toBe("link-preview-visual");
    expect(visual.props["aria-hidden"]).toBe("true");
    expect(visual.props.children.props.className).toBe("preview-window");
  });

  it("a title alone still counts as rich; a provided domain wins over the hostname", () => {
    const preview = { url: "https://www.bbc.co.uk/news", title: "Headline", domain: "BBC" };
    const { tree } = renderMessage({ text: "x", linkPreview: preview });
    const card = renderLinkPreview(tree);
    expect(card.props.className).toBe("link-preview rich");
    expect(card.props["aria-label"]).toBe("Open BBC in a new tab");
    const copy = card.props.children[0];
    expect(copy.props.children[0].props.children[1].props.children).toBe("BBC");
    expect(copy.props.children[2]).toBeUndefined();
  });

  it("a preview with an unusable URL renders null", () => {
    for (const url of ["javascript:alert(1)", "ftp://files.example.com/x", "not a url", ""]) {
      const { tree } = renderMessage({ text: "x", linkPreview: { url } });
      expect(renderLinkPreview(tree)).toBeNull();
    }
  });

  it("the preview's own url wins over the extracted text URL for the href", () => {
    const preview = { url: "https://attached.example.com/page" };
    const { tree } = renderMessage({
      text: "https://text.example.com/other",
      linkPreview: preview,
    });
    expect(renderLinkPreview(tree).props.href).toBe("https://attached.example.com/page");
  });
});

// === AudioBubble ==========================================================

function audioElementOf(tree) {
  return mainSlot(tree).props.children;
}

function renderAudio(messageOverrides = {}, stateOverrides = {}) {
  const { tree } = renderMessage({ text: "", ...messageOverrides });
  const el = audioElementOf(tree);
  if (stateOverrides.audio !== undefined) mocks.states[A_AUDIO] = stateOverrides.audio;
  if (stateOverrides.playing !== undefined) mocks.states[A_PLAYING] = stateOverrides.playing;
  if (stateOverrides.progress !== undefined) mocks.states[A_PROGRESS] = stateOverrides.progress;
  rewind();
  // Re-apply after rewind: rewind only resets cursors, states persist,
  // but the overrides above were set before the component's own slots
  // were allocated by renderMessage — set them again against the
  // AudioBubble slot indices.
  if (stateOverrides.audio !== undefined) mocks.states[A_AUDIO] = stateOverrides.audio;
  if (stateOverrides.playing !== undefined) mocks.states[A_PLAYING] = stateOverrides.playing;
  if (stateOverrides.progress !== undefined) mocks.states[A_PROGRESS] = stateOverrides.progress;
  return { el, tree: el.type(el.props) };
}

// Re-invoke an AudioBubble element with the holder's state/ref
// slots intact, producing fresh handler closures that read the
// current state (what a React re-render would give the app).
function rerenderAudio(el) {
  rewind();
  return el.type(el.props);
}

function playButtonOf(tree) {
  return tree.props.children[0];
}

function waveformOf(tree) {
  return tree.props.children[1].props.children[0];
}

function timesOf(tree) {
  return tree.props.children[1].props.children[1];
}

describe("AudioBubble shell", () => {
  it("registers one effect with [audio] deps and three state slots", () => {
    // AudioBubble's first state slot overlaps Message's expanded slot
    // in the shared holder, so seed the audio slot back to its real
    // initial (null) before invoking.
    renderAudio({ audioUrl: "a.mp3" }, { audio: null });
    expect(mocks.effects).toHaveLength(1);
    expect(mocks.effects[0].deps).toEqual([null]);
    expect(mocks.useState).toHaveBeenCalledWith(null);
    expect(mocks.useState).toHaveBeenCalledWith(false);
    expect(mocks.useState).toHaveBeenCalledWith(0);
  });

  it("renders the play button, waveform slider and time labels", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3", duration: 65 });
    expect(tree.props.className).toBe("audio-bubble");
    const button = playButtonOf(tree);
    expect(button.props.type).toBe("button");
    // Trailing space while paused (pinned).
    expect(button.props.className).toBe("audio-play ");
    expect(button.props["aria-label"]).toBe("Play voice message");
    expect(button.props.children.type).toBe(Icon);
    expect(button.props.children.props).toEqual({ name: "play", size: 18 });
    const wave = waveformOf(tree);
    expect(wave.props.className).toBe("audio-waveform ");
    expect(wave.props.role).toBe("slider");
    expect(wave.props.tabIndex).toBe(0);
    expect(wave.props["aria-label"]).toBe("Voice message progress");
    expect(wave.props["aria-valuemin"]).toBe(0);
    expect(wave.props["aria-valuemax"]).toBe(65);
    expect(wave.props["aria-valuenow"]).toBe(0);
    const [current, total] = timesOf(tree).props.children;
    expect(current.props.children).toBe("0:00");
    expect(total.props.children).toBe("1:05");
  });

  it("renders exactly 32 bars with the deterministic heights 7 + ((i*13) % 20)", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3", duration: 10 });
    const bars = waveformOf(tree).props.children;
    expect(bars).toHaveLength(32);
    expect(bars.map((b) => b.props.style.height)).toEqual(
      Array.from({ length: 32 }, (_, i) => 7 + ((i * 13) % 20) + "px"),
    );
    expect(bars.map((b) => b.key)).toEqual(Array.from({ length: 32 }, (_, i) => String(i)));
  });

  it("bars up to the playhead are 'played' once progress > 0; the head bar is 'playhead'", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3", duration: 10 }, { progress: 0.5 });
    const bars = waveformOf(tree).props.children;
    // head = floor(0.5 * 32) = 16.
    expect(bars[0].props.className).toBe("played ");
    expect(bars[16].props.className).toBe("played playhead");
    expect(bars[17].props.className).toBe("");
    expect(timesOf(tree).props.children[0].props.children).toBe("0:05");
    expect(waveformOf(tree).props["aria-valuenow"]).toBe(5);
  });

  it("at progress 0 no bar is played but bar 0 is still the playhead", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3", duration: 10 });
    const bars = waveformOf(tree).props.children;
    expect(bars[0].props.className).toBe("playhead");
    expect(bars[1].props.className).toBe("");
  });

  it("while playing the button and waveform gain is-playing and the icon flips to pause", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3", duration: 10 }, { playing: true });
    expect(playButtonOf(tree).props.className).toBe("audio-play is-playing");
    expect(playButtonOf(tree).props["aria-label"]).toBe("Pause voice message");
    expect(playButtonOf(tree).props.children.props).toEqual({ name: "pause", size: 18 });
    expect(waveformOf(tree).props.className).toBe("audio-waveform is-playing");
  });

  it("duration defaults to 0: valuemax 0 and both times 0:00", () => {
    const { tree } = renderAudio({ audioBlob: {} });
    expect(waveformOf(tree).props["aria-valuemax"]).toBe(0);
    expect(timesOf(tree).props.children.map((s) => s.props.children)).toEqual(["0:00", "0:00"]);
  });

  it("formatDurationStatic floors and pads: 59.9 → 0:59, 600 → 10:00, 3600 → 60:00", () => {
    expect(timesOf(renderAudio({ audioUrl: "a", duration: 59.9 }).tree).props.children[1].props.children).toBe("0:59");
    expect(timesOf(renderAudio({ audioUrl: "a", duration: 600 }).tree).props.children[1].props.children).toBe("10:00");
    expect(timesOf(renderAudio({ audioUrl: "a", duration: 3600 }).tree).props.children[1].props.children).toBe("60:00");
  });

  it("the play button stops pointer-down propagation", () => {
    const { tree } = renderAudio({ audioUrl: "a.mp3" });
    const e = pressEvent();
    playButtonOf(tree).props.onPointerDown(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
  });
});

describe("AudioBubble <audio> playback", () => {
  beforeEach(() => {
    vi.stubGlobal("Audio", FakeAudio);
  });

  it("toggle creates the Audio element lazily, wires its handlers, plays and sets playing on resolve", async () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3" });
    const e = pressEvent();
    playButtonOf(tree).props.onClick(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(audioInstances).toHaveLength(1);
    const el = audioInstances[0];
    expect(el.url).toBe("voice.mp3");
    expect(mocks.states[A_AUDIO]).toBe(el);
    expect(typeof el.ontimeupdate).toBe("function");
    expect(typeof el.onloadedmetadata).toBe("function");
    expect(typeof el.onended).toBe("function");
    expect(el.play).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(mocks.states[A_PLAYING]).toBe(true);
  });

  it("a rejected play() is swallowed and playing stays false", async () => {
    class RejectingAudio extends FakeAudio {
      constructor(url) {
        super(url);
        this.play = vi.fn(async () => {
          throw new Error("autoplay");
        });
      }
    }
    vi.stubGlobal("Audio", RejectingAudio);
    const { tree } = renderAudio({ audioUrl: "voice.mp3" });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(audioInstances).toHaveLength(1);
    await flushPromises();
    expect(mocks.states[A_PLAYING]).toBe(false);
  });

  it("toggle with an existing element pauses it when it is not paused", async () => {
    const el = new FakeAudio("voice.mp3");
    el.paused = false;
    const { tree } = renderAudio({ audioUrl: "voice.mp3" }, { audio: el, playing: true });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PLAYING]).toBe(false);
    expect(audioInstances).toHaveLength(1);
  });

  it("toggle reuses the cached element instead of constructing a new one", async () => {
    const el = new FakeAudio("voice.mp3");
    const { tree } = renderAudio({ audioUrl: "voice.mp3" }, { audio: el });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(audioInstances).toHaveLength(1);
    expect(el.play).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(mocks.states[A_PLAYING]).toBe(true);
  });

  it("with no audioUrl and no demoTone the toggle does nothing", () => {
    const { tree } = renderAudio({ audioBlob: {} });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(audioInstances).toHaveLength(0);
    expect(mocks.states[A_PLAYING]).toBe(false);
  });

  it("ontimeupdate maps currentTime/duration to progress; a zero duration maps to 0", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3" });
    playButtonOf(tree).props.onClick(pressEvent());
    const el = audioInstances[0];
    el.duration = 40;
    el.currentTime = 10;
    el.ontimeupdate();
    expect(mocks.states[A_PROGRESS]).toBe(0.25);
    el.duration = 0;
    el.currentTime = 10;
    el.ontimeupdate();
    expect(mocks.states[A_PROGRESS]).toBe(0);
  });

  it("onended stops playback and rewinds progress; onloadedmetadata is a no-op", async () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3" }, { playing: true, progress: 0.7 });
    playButtonOf(tree).props.onClick(pressEvent());
    const el = audioInstances[0];
    expect(el.onloadedmetadata()).toBeUndefined();
    el.onended();
    expect(mocks.states[A_PLAYING]).toBe(false);
    expect(mocks.states[A_PROGRESS]).toBe(0);
    await flushPromises();
  });
});

describe("AudioBubble seeking", () => {
  beforeEach(() => {
    vi.stubGlobal("Audio", FakeAudio);
  });

  function seekEvent(clientX) {
    return {
      ...pressEvent(),
      clientX,
      currentTarget: { getBoundingClientRect: () => ({ left: 100, width: 200 }) },
    };
  }

  it("pointer-down on the waveform seeks to the click fraction and stops propagation", () => {
    const el = new FakeAudio("voice.mp3");
    el.duration = 80;
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 }, { audio: el });
    const e = seekEvent(200);
    waveformOf(tree).props.onPointerDown(e);
    expect(e.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
    expect(el.currentTime).toBe(40);
  });

  it("the seek fraction clamps to [0, 1]", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 });
    waveformOf(tree).props.onPointerDown(seekEvent(500));
    expect(mocks.states[A_PROGRESS]).toBe(1);
    waveformOf(tree).props.onPointerDown(seekEvent(-50));
    expect(mocks.states[A_PROGRESS]).toBe(0);
  });

  it("seeking creates the Audio element even before any play (pinned oddity)", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 });
    waveformOf(tree).props.onPointerDown(seekEvent(150));
    expect(audioInstances).toHaveLength(1);
    expect(mocks.states[A_PROGRESS]).toBe(0.25);
    // The fresh element has no duration yet, so currentTime is untouched.
    expect(audioInstances[0].currentTime).toBe(0);
  });

  it("pointer-move seeks only while a button is held (buttons === 1)", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 });
    const wave = waveformOf(tree);
    wave.props.onPointerMove({ ...seekEvent(200), buttons: 0 });
    expect(mocks.states[A_PROGRESS]).toBe(0);
    wave.props.onPointerMove({ ...seekEvent(200), buttons: 1 });
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
  });

  it("keyboard: arrows step ±0.05, Home/End jump, all clamped and default-prevented", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 }, { progress: 0.5 });
    const wave = waveformOf(tree);
    const right = pressEvent({ key: "ArrowRight" });
    wave.props.onKeyDown(right);
    expect(right.preventDefault).toHaveBeenCalledTimes(1);
    expect(right.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PROGRESS]).toBeCloseTo(0.55);
    mocks.states[A_PROGRESS] = 0.5;
    wave.props.onKeyDown(pressEvent({ key: "ArrowLeft" }));
    expect(mocks.states[A_PROGRESS]).toBeCloseTo(0.45);
    wave.props.onKeyDown(pressEvent({ key: "Home" }));
    expect(mocks.states[A_PROGRESS]).toBe(0);
    wave.props.onKeyDown(pressEvent({ key: "End" }));
    expect(mocks.states[A_PROGRESS]).toBe(1);
  });

  it("keyboard steps clamp at both ends (handlers read the render-time progress)", () => {
    const near = renderAudio({ audioUrl: "voice.mp3", duration: 40 }, { progress: 0.99 });
    waveformOf(near.tree).props.onKeyDown(pressEvent({ key: "ArrowRight" }));
    expect(mocks.states[A_PROGRESS]).toBe(1);
    const low = renderAudio({ audioUrl: "voice.mp3", duration: 40 }, { progress: 0.02 });
    waveformOf(low.tree).props.onKeyDown(pressEvent({ key: "ArrowLeft" }));
    expect(mocks.states[A_PROGRESS]).toBe(0);
  });

  it("keyboard: unrelated keys are ignored entirely (no preventDefault, no seek)", () => {
    const { tree } = renderAudio({ audioUrl: "voice.mp3", duration: 40 }, { progress: 0.5 });
    const e = pressEvent({ key: "a" });
    waveformOf(tree).props.onKeyDown(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(e.stopPropagation).not.toHaveBeenCalled();
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
  });
});

describe("AudioBubble demo tone", () => {
  beforeEach(() => {
    stubTimers();
    vi.stubGlobal("window", { AudioContext: FakeAudioContext });
    vi.stubGlobal("performance", { now: vi.fn(() => 1000) });
  });

  it("toggle starts a 220Hz sine at gain 0.025 through a 60ms interval and sets playing", () => {
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    const { ctx, osc, gain } = toneParts;
    expect(osc.type).toBe("sine");
    expect(osc.frequency.value).toBe(220);
    expect(gain.gain.value).toBe(0.025);
    expect(osc.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
    expect(osc.start).toHaveBeenCalledTimes(1);
    expect(intervalCalls).toHaveLength(1);
    expect(intervalCalls[0].ms).toBe(60);
    expect(mocks.states[A_PLAYING]).toBe(true);
  });

  it("falls back to webkitAudioContext when AudioContext is missing", () => {
    vi.stubGlobal("window", { webkitAudioContext: FakeAudioContext });
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(toneParts.osc.start).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PLAYING]).toBe(true);
  });

  it("each interval tick advances progress and wobbles the frequency", () => {
    const now = vi.fn(() => 1000);
    vi.stubGlobal("performance", { now });
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    now.mockReturnValue(3000);
    intervalCalls[0].cb();
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
    expect(toneParts.osc.frequency.value).toBeCloseTo(220 + Math.sin(0.5 * 24) * 28);
    expect(mocks.states[A_PLAYING]).toBe(true);
  });

  it("starting mid-way offsets the tone clock by the current progress", () => {
    const now = vi.fn(() => 5000);
    vi.stubGlobal("performance", { now });
    const { tree } = renderAudio({ demoTone: true, duration: 4 }, { progress: 0.25 });
    playButtonOf(tree).props.onClick(pressEvent());
    // started = 5000 - 0.25*4*1000 = 4000; one second later p = 0.5.
    now.mockReturnValue(6000);
    intervalCalls[0].cb();
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
  });

  it("reaching the end stops the tone and resets progress to 0", () => {
    const now = vi.fn(() => 1000);
    vi.stubGlobal("performance", { now });
    const { tree } = renderAudio({ demoTone: true, duration: 2 });
    playButtonOf(tree).props.onClick(pressEvent());
    now.mockReturnValue(3000);
    intervalCalls[0].cb();
    expect(clearIntervalMock).toHaveBeenCalledTimes(1);
    expect(toneParts.osc.stop).toHaveBeenCalledTimes(1);
    expect(toneParts.ctx.close).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PLAYING]).toBe(false);
    expect(mocks.states[A_PROGRESS]).toBe(0);
  });

  it("toggling while the tone plays stops it without resetting progress", () => {
    const { el, tree } = renderAudio({ demoTone: true, duration: 4 }, { progress: 0.3 });
    playButtonOf(tree).props.onClick(pressEvent());
    expect(mocks.states[A_PLAYING]).toBe(true);
    // A re-render gives the toggle a closure that sees playing=true.
    const after = rerenderAudio(el);
    playButtonOf(after).props.onClick(pressEvent());
    expect(clearIntervalMock).toHaveBeenCalledTimes(1);
    expect(toneParts.osc.stop).toHaveBeenCalledTimes(1);
    expect(mocks.states[A_PLAYING]).toBe(false);
    expect(mocks.states[A_PROGRESS]).toBe(0.3);
  });

  it("a throwing osc.stop() during stop is tolerated", () => {
    const { el, tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    toneParts.osc.stop = vi.fn(() => {
      throw new Error("already stopped");
    });
    const after = rerenderAudio(el);
    expect(() => playButtonOf(after).props.onClick(pressEvent())).not.toThrow();
    expect(mocks.states[A_PLAYING]).toBe(false);
  });

  it("seeking while the tone runs does NOT re-base the running interval (pinned oddity)", () => {
    const now = vi.fn(() => 1000);
    vi.stubGlobal("performance", { now });
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    const e = {
      ...pressEvent(),
      clientX: 200,
      currentTarget: { getBoundingClientRect: () => ({ left: 100, width: 200 }) },
    };
    waveformOf(tree).props.onPointerDown(e);
    // The seek itself lands: progress displays 0.5 and
    // toneRef.started is rewritten…
    expect(mocks.states[A_PROGRESS]).toBe(0.5);
    // …but the interval closure captured its own `started` (1000),
    // so the next tick snaps progress back to the un-seeked clock:
    // (2000 - 1000) / 4000 = 0.25, not 0.75.
    now.mockReturnValue(2000);
    intervalCalls[0].cb();
    expect(mocks.states[A_PROGRESS]).toBe(0.25);
  });
});

describe("AudioBubble unmount cleanup", () => {
  beforeEach(() => {
    stubTimers();
  });

  it("cleanup pauses the audio element when one exists", () => {
    const el = new FakeAudio("voice.mp3");
    renderAudio({ audioUrl: "voice.mp3" }, { audio: el });
    const cleanup = mocks.effects[0].fn();
    cleanup();
    expect(el.pause).toHaveBeenCalledTimes(1);
  });

  it("cleanup tears down a live tone: clears the interval, stops the osc, closes the ctx", () => {
    vi.stubGlobal("window", { AudioContext: FakeAudioContext });
    vi.stubGlobal("performance", { now: vi.fn(() => 0) });
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    const cleanup = mocks.effects[0].fn();
    cleanup();
    expect(clearIntervalMock).toHaveBeenCalledWith(intervalCalls[0] && 1);
    expect(toneParts.osc.stop).toHaveBeenCalledTimes(1);
    expect(toneParts.ctx.close).toHaveBeenCalledTimes(1);
  });

  it("cleanup with neither audio nor tone is a no-op that does not throw", () => {
    renderAudio({ audioUrl: "voice.mp3" });
    const cleanup = mocks.effects[0].fn();
    expect(() => cleanup()).not.toThrow();
    expect(clearIntervalMock).not.toHaveBeenCalled();
  });

  it("cleanup tolerates an osc.stop() that throws", () => {
    vi.stubGlobal("window", { AudioContext: FakeAudioContext });
    vi.stubGlobal("performance", { now: vi.fn(() => 0) });
    const { tree } = renderAudio({ demoTone: true, duration: 4 });
    playButtonOf(tree).props.onClick(pressEvent());
    toneParts.osc.stop = vi.fn(() => {
      throw new Error("stopped");
    });
    const cleanup = mocks.effects[0].fn();
    expect(() => cleanup()).not.toThrow();
  });

  it("the effect deps track the audio state slot", () => {
    const el = new FakeAudio("voice.mp3");
    renderAudio({ audioUrl: "voice.mp3" }, { audio: el });
    expect(mocks.effects[0].deps).toEqual([el]);
  });
});
