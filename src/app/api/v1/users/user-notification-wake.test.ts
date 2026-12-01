import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  createLocalUser: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  listUsers: vi.fn(),
  requireApiSession: vi.fn(),
  updateLocalUser: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
  wakeNotificationDelivery: vi.fn().mockResolvedValue({ kind: "delivered" }),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("@/lib/database/auth-repository", () => ({
  createLocalUser: mocks.createLocalUser,
  listUsers: mocks.listUsers,
  updateLocalUser: mocks.updateLocalUser,
  UserManagementError: class UserManagementError extends Error {},
}));
vi.mock("@/lib/integrations/notification-webhook", () => ({
  wakeNotificationDelivery: mocks.wakeNotificationDelivery,
}));

import { PATCH as updateUser } from "@/app/api/v1/users/[id]/route";
import { POST as createUser } from "@/app/api/v1/users/route";

const directorSession = {
  expiresAt: "2026-07-27T00:00:00.000Z",
  user: {
    displayName: "Sample Director",
    email: "director@example.test",
    id: "director-1",
    isActive: true,
    mustChangePassword: false,
    role: "director" as const,
  },
};

describe("user account notification webhook wake-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(directorSession);
  });

  it("wakes n8n after an assignee-affecting account update", async () => {
    mocks.updateLocalUser.mockResolvedValueOnce({
      ...directorSession.user,
      id: "manager-1",
      isActive: false,
      role: "manager",
    });

    const response = await updateUser(
      new Request("https://leave.example/api/v1/users/manager-1", {
        body: JSON.stringify({ isActive: false }),
        headers: {
          "Content-Type": "application/json",
          Origin: "https://leave.example",
        },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "manager-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("wakes n8n when a new HR manager can receive waiting reviews", async () => {
    mocks.createLocalUser.mockResolvedValueOnce({
      ...directorSession.user,
      displayName: "Sample HR",
      email: "hr@example.test",
      id: "hr-1",
      role: "hr_manager",
    });

    const response = await createUser(
      new Request("https://leave.example/api/v1/users", {
        body: JSON.stringify({
          displayName: "Sample HR",
          email: "hr@example.test",
          password: "temporary-passphrase",
          role: "hr_manager",
        }),
        headers: {
          "Content-Type": "application/json",
          Origin: "https://leave.example",
        },
        method: "POST",
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("does not wake n8n for a display-name-only update", async () => {
    mocks.updateLocalUser.mockResolvedValueOnce({
      ...directorSession.user,
      displayName: "Renamed Manager",
      id: "manager-1",
      role: "manager",
    });

    const response = await updateUser(
      new Request("https://leave.example/api/v1/users/manager-1", {
        body: JSON.stringify({ displayName: "Renamed Manager" }),
        headers: {
          "Content-Type": "application/json",
          Origin: "https://leave.example",
        },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "manager-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });
});
