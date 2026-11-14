import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("../../context/DataContext", () => ({ useSystemHealthData: () => ({ status: null, isLoading: true }) }));
vi.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: null, signOut: vi.fn(), isConfigured: false }) }));

import Navbar from "../../components/layout/Navbar";
import { config } from "../../config";

const flags = config as { backtestsEnabled: boolean };

afterEach(() => {
  flags.backtestsEnabled = true;
});

describe("Navbar", () => {
  it("links to the Backtest page when the server runs backtests", () => {
    render(<Navbar />);
    expect(screen.getByRole("link", { name: "Backtest" })).toBeInTheDocument();
  });

  it("drops the Backtest link on a server that runs none, keeping the rest", () => {
    flags.backtestsEnabled = false;
    render(<Navbar />);
    expect(screen.queryByRole("link", { name: "Backtest" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Approvals" })).toBeInTheDocument();
  });
});
