import "server-only";

import { z } from "zod";

import { isAllowedAppBaseUrl } from "@/lib/config/app-base-url";
import { isAllowedNotificationWebhookUrl } from "@/lib/config/notification-webhook-url";

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

const serverEnvironmentSchema = z.object({
  APP_TIME_ZONE: z
    .string()
    .default("Asia/Riyadh")
    .refine(isValidTimeZone, { message: "Must be a valid IANA timezone" }),
  N8N_INGESTION_SECRET: z.string().min(32),
});

const postgresEnvironmentSchema = z
  .object({
    SUPABASE_DATABASE_URL: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => {
          try {
            const url = new URL(value);
            return (
              url.protocol === "postgres:" || url.protocol === "postgresql:"
            );
          } catch {
            return false;
          }
        },
        { message: "Must be a valid postgres:// or postgresql:// URL" },
      ),
    SUPABASE_CA_CERT_BASE64: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => {
          try {
            const certificate = Buffer.from(value, "base64").toString("utf8");
            return (
              certificate.includes("-----BEGIN CERTIFICATE-----") &&
              certificate.includes("-----END CERTIFICATE-----")
            );
          } catch {
            return false;
          }
        },
        { message: "Must be a base64-encoded PEM certificate" },
      )
      .optional(),
  })
  .superRefine((environment, context) => {
    if (process.env.NODE_ENV !== "production") return;

    const url = new URL(environment.SUPABASE_DATABASE_URL);
    const isLocalDockerDatabase =
      process.env.LOCAL_DOCKER_DEPLOYMENT === "true" &&
      url.hostname.toLowerCase() === "postgres" &&
      url.port === "5432" &&
      url.pathname === "/leave_calendar";
    if (isLocalDockerDatabase) return;

    let decodedPassword = "";
    try {
      decodedPassword = decodeURIComponent(url.password);
    } catch {
      // The issue below deliberately stays generic and does not echo credentials.
    }
    const productionPooler =
      url.hostname.toLowerCase().endsWith(".pooler.supabase.com") &&
      (url.port === "6543" ||
        (process.env.LOCAL_DOCKER_DEPLOYMENT === "true" &&
          url.port === "5432")) &&
      url.pathname === "/postgres" &&
      Boolean(url.username) &&
      Boolean(decodedPassword) &&
      !/your-password|replace|placeholder/i.test(decodedPassword);
    if (!productionPooler) {
      context.addIssue({
        code: "custom",
        message:
          "Production requires the populated Supabase transaction-pooler URL on port 6543",
        path: ["SUPABASE_DATABASE_URL"],
      });
    }

    if (!environment.SUPABASE_CA_CERT_BASE64) {
      context.addIssue({
        code: "custom",
        message:
          "SUPABASE_CA_CERT_BASE64 is required for verified production database TLS",
        path: ["SUPABASE_CA_CERT_BASE64"],
      });
    }
  });

const notificationEnvironmentSchema = z.object({
  APP_BASE_URL: z
    .string()
    .trim()
    .url()
    .refine(
      (value) =>
        isAllowedAppBaseUrl(
          value,
          process.env.LOCAL_DOCKER_DEPLOYMENT === "true"
            ? "development"
            : process.env.NODE_ENV,
        ),
      {
        message:
          "Use an HTTPS origin, or a loopback/private-LAN HTTP origin during local development",
      },
    ),
  N8N_NOTIFICATION_SECRET: z.string().min(32),
  N8N_NOTIFICATION_WEBHOOK_URL: z
    .string()
    .trim()
    .url()
    .refine(
      (value) =>
        isAllowedNotificationWebhookUrl(
          value,
          process.env.NODE_ENV,
          process.env.LOCAL_DOCKER_DEPLOYMENT === "true",
        ),
      {
        message:
          "Use a public HTTPS production webhook, or a loopback HTTP webhook during local development",
      },
    ),
});

export type ServerEnvironment = z.infer<typeof serverEnvironmentSchema>;
export type PostgresEnvironment = z.infer<typeof postgresEnvironmentSchema>;
export type NotificationEnvironment = z.infer<
  typeof notificationEnvironmentSchema
>;

let cachedEnvironment: ServerEnvironment | undefined;
let cachedPostgresEnvironment: PostgresEnvironment | undefined;
let cachedNotificationEnvironment: NotificationEnvironment | undefined;

export function getServerEnvironment(): ServerEnvironment {
  cachedEnvironment ??= serverEnvironmentSchema.parse(process.env);
  return cachedEnvironment;
}

/** Parse the server-only Supabase connection when a repository is used. */
export function getPostgresEnvironment(): PostgresEnvironment {
  cachedPostgresEnvironment ??= postgresEnvironmentSchema.parse({
    ...process.env,
    SUPABASE_CA_CERT_BASE64:
      process.env.SUPABASE_CA_CERT_BASE64?.trim() || undefined,
  });
  return cachedPostgresEnvironment;
}

/** Load email-delivery configuration only inside the n8n outbox endpoints. */
export function getNotificationEnvironment(): NotificationEnvironment {
  cachedNotificationEnvironment ??= notificationEnvironmentSchema.parse(
    process.env,
  );
  return cachedNotificationEnvironment;
}
