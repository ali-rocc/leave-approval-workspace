import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { connect, targetConnection, root } from "./supabase-test-config.mjs";

async function main() {
  const target = targetConnection();
  const sql = connect(target);
  const output = path.join(root, ".local-development/supabase-test");
  const file = path.join(output, "test-login.json");
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved.projectRef !== target.ref)
        throw new Error("The saved test login belongs to another project.");
      const existing =
        await sql`select id from public.users where id=${saved.id} and email=${saved.email} and role='director' and is_active`;
      if (!existing.length)
        throw new Error(
          "The saved test account is missing or changed. Review it before creating another.",
        );
      console.log(
        "Existing test Director preserved. Login details: .local-development/supabase-test/login.txt",
      );
      return;
    }
    const id = randomUUID();
    const email = `test.director.${randomBytes(4).toString("hex")}@example.test`;
    const password = randomBytes(24).toString("base64url");
    const salt = randomBytes(16);
    const hash = scryptSync(password, salt, 64, {
      N: 16_384,
      maxmem: 64 * 1024 * 1024,
      p: 1,
      r: 8,
    });
    fs.mkdirSync(output, { recursive: true });
    const saved = { projectRef: target.ref, id, email, password };
    // Save credentials privately before the insert; errors never print them.
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    await sql`insert into public.users (id,email,display_name,role,password_hash,password_salt,must_change_password,is_active,password_changed_at)
      values (${id},${email},'Supabase Test Director','director',${hash.toString("base64url")},${salt.toString("base64url")},false,true,now())`;
    fs.writeFileSync(
      path.join(output, "login.txt"),
      `Supabase test copy only\nApp: http://127.0.0.1:3001\nEmail: ${email}\nPassword: ${password}\n`,
      { mode: 0o600 },
    );
    console.log(
      "Created a separate Director in the NEW test project. Login details: .local-development/supabase-test/login.txt. Copied accounts were preserved.",
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test user creation failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
