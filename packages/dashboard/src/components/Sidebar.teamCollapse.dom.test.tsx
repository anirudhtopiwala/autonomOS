// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../test/setup-dom";
import { type SessionInfo, useStore } from "../store";
import { Sidebar } from "./Sidebar";

/**
 * Lead teams in the hierarchy view: a visible ▸/▾ toggle folds a lead's whole
 * team (the row itself still opens the terminal), a folded lead says how many
 * agents it hides, the fold is remembered, and dragging a lead visibly takes
 * its team along (the commit already moves the subtree: it reorders the lead
 * within its parent, and the team renders under it).
 */

const TREE = [
  {
    name: "Lead",
    children: [
      { name: "WorkerA", children: [] },
      { name: "WorkerB", children: [{ name: "Helper", children: [] }] },
    ],
  },
  { name: "Solo", children: [] },
];

function session(id: string, name: string): SessionInfo {
  return {
    id,
    name,
    status: "running",
    workingDirectory: "/tmp",
    provider: "claude-code",
    createdAt: 0,
    updatedAt: 0,
  };
}

const SESSIONS = [
  session("s-lead", "Lead"),
  session("s-a", "WorkerA"),
  session("s-b", "WorkerB"),
  session("s-h", "Helper"),
  session("s-solo", "Solo"),
];

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const u = typeof url === "string" ? url : "";
      // The agents poll replaces store.sessions, so it must serve the same
      // fleet the tree names (an empty list would turn every row "stopped").
      const body = u.includes("/api/agents/tree")
        ? TREE
        : u.includes("/api/agents")
          ? SESSIONS
          : u.includes("/api/projects")
            ? []
            : {};
      return Promise.resolve(
        new Response(JSON.stringify(body), { status: 200 }),
      );
    }),
  );
  useStore.setState({
    sessions: SESSIONS,
    exitedSessions: [],
    agentStatuses: {},
    sidebarViewMode: "hierarchy",
    sidebarViewModeExplicit: false,
    hierarchyOrder: {},
    theme: "void",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function rowOf(name: string): HTMLElement {
  const row = screen.getByText(name).closest("[data-session-id]");
  if (!row) throw new Error(`no row for ${name}`);
  return row as HTMLElement;
}

describe("Sidebar — lead teams", () => {
  it("shows a toggle only on leads, and folding hides the whole team", async () => {
    render(<Sidebar />);
    await screen.findByText("Helper");

    // Lead and WorkerB have reports; WorkerA, Helper and Solo don't.
    expect(screen.getAllByTestId("team-toggle")).toHaveLength(2);
    expect(within(rowOf("Solo")).queryByTestId("team-toggle")).toBeNull();

    const toggle = within(rowOf("Lead")).getByTestId("team-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);

    expect(screen.queryByText("WorkerA")).toBeNull();
    expect(screen.queryByText("WorkerB")).toBeNull();
    expect(screen.queryByText("Helper")).toBeNull(); // the whole subtree
    expect(screen.getByText("Solo")).toBeTruthy();
    const folded = within(rowOf("Lead")).getByTestId("team-toggle");
    expect(folded.getAttribute("aria-expanded")).toBe("false");
    // The whole subtree counts, not just direct reports.
    expect(within(rowOf("Lead")).getByTestId("team-count").textContent).toBe(
      "+3",
    );

    fireEvent.click(folded);
    expect(screen.getByText("Helper")).toBeTruthy();
    expect(within(rowOf("Lead")).queryByTestId("team-count")).toBeNull();
  });

  it("the toggle doesn't open the lead; the rest of the row still does", async () => {
    render(<Sidebar />);
    await screen.findByText("Helper");
    useStore.setState({ activePane: null });

    fireEvent.click(within(rowOf("Lead")).getByTestId("team-toggle"));
    expect(useStore.getState().activePane).toBeNull();

    fireEvent.click(screen.getByText("Lead"));
    expect(useStore.getState().activePane).toEqual({
      type: "session",
      id: "s-lead",
    });
  });

  it("remembers folded teams across a remount", async () => {
    const first = render(<Sidebar />);
    await screen.findByText("Helper");
    fireEvent.click(within(rowOf("Lead")).getByTestId("team-toggle"));
    first.unmount();

    render(<Sidebar />);
    await screen.findByText("Lead");
    expect(screen.queryByText("WorkerA")).toBeNull();
    expect(within(rowOf("Lead")).getByTestId("team-count").textContent).toBe(
      "+3",
    );
  });

  it("survives unreadable stored state", async () => {
    localStorage.setItem("autonomos.sidebar.collapsedTeams", "{not json");
    render(<Sidebar />);
    expect(await screen.findByText("Helper")).toBeTruthy();
  });

  it("dragging a lead away dims its team with it and carries the count", async () => {
    render(<Sidebar />);
    await screen.findByText("Helper");
    const lead = rowOf("Lead");
    const setDragImage = vi.fn();
    const dataTransfer = {
      setData: vi.fn(),
      getData: vi.fn(),
      setDragImage,
      effectAllowed: "",
      types: [],
    };

    fireEvent.dragStart(lead, { dataTransfer });
    // The cursor image names the team, so it reads as a team move at once.
    expect(setDragImage).toHaveBeenCalledTimes(1);
    const img = setDragImage.mock.calls[0][0] as HTMLElement;
    expect(img.textContent).toContain("Lead");
    expect(img.textContent).toContain("+3");

    // Hover below Solo: the lead (and so its team) is leaving its slot.
    const solo = rowOf("Solo");
    vi.spyOn(solo, "getBoundingClientRect").mockReturnValue({
      top: 100,
      bottom: 120,
      height: 20,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    await act(async () => {
      fireEvent.dragOver(solo, { dataTransfer, clientY: 119 });
    });

    const team = document.querySelector('[data-team-of="Lead"]') as HTMLElement;
    expect(team.style.opacity).toBe("0.4");
    const ghost = screen.getByTestId("drag-ghost-row");
    expect(within(ghost).getByTestId("team-count").textContent).toBe("+3");
  });

  it("dragging a single agent sets no team image", async () => {
    render(<Sidebar />);
    await screen.findByText("Helper");
    const setDragImage = vi.fn();
    fireEvent.dragStart(rowOf("Solo"), {
      dataTransfer: {
        setData: vi.fn(),
        setDragImage,
        effectAllowed: "",
        types: [],
      },
    });
    expect(setDragImage).not.toHaveBeenCalled();
  });
});
