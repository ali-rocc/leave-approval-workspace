import type { DatabaseSync } from "node:sqlite";

import {
  authenticateUser,
  changeOwnPassword,
  type AuthenticationResult,
  type ChangePasswordResult,
} from "@/lib/database/auth-repository";
import type { PostgresClient } from "@/lib/database/postgres";

export function signIn(
  database: DatabaseSync | PostgresClient,
  email: string,
  password: string,
  now = new Date(),
): Promise<AuthenticationResult> {
  return authenticateUser(database, email, password, now);
}

export function changeAuthenticatedPassword(
  database: DatabaseSync | PostgresClient,
  userId: string,
  currentPassword: string,
  newPassword: string,
  now = new Date(),
): Promise<ChangePasswordResult> {
  return changeOwnPassword(database, userId, currentPassword, newPassword, now);
}
