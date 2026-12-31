import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { UpdateNotice, Updates } from "./Updates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.mocked(invoke).mockReset());
it("makes no startup request and requires separate download and install actions", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ version: "0.2.0", notes: "Recovery fixes" })
    .mockResolvedValue(undefined);
  render(<Updates />);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Check for updates"));
  await screen.findByText("Okytes 0.2.0");
  expect(screen.getByText("Recovery fixes")).toBeTruthy();
  expect(screen.queryByText("Install verified update")).toBeNull();
  fireEvent.click(screen.getByText("Download and verify update"));
  await screen.findByText("Install verified update");
  expect(invoke).toHaveBeenCalledWith("download_update", { confirmed: true });
  expect(invoke).not.toHaveBeenCalledWith("install_update", expect.anything());
  fireEvent.click(screen.getByText("Install verified update"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("install_update", { confirmed: true }),
  );
});
it("offers a release found by the automatic check and installs only on request", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ version: "0.3.0", notes: "" })
      .mockResolvedValue(undefined);
    render(<UpdateNotice />);
    expect(invoke).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText("Okytes 0.3.0 is available.")).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Update now"));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual([
      "check_update",
      "download_update",
      "install_update",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
