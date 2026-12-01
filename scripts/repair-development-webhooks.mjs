import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const container = "leave-approval-workspace-n8n-1";

// n8n 2.31.5's offline unpublish command can leave webhook_entity rows behind.
// Only remove this known development endpoint from an unpublished former owner.
// Never edit workflow nodes, credentials, versions, or published registrations.
export function repairDevelopmentWebhook(workflowId = "DevCapturedEmailV2") {
  if (!["DevCapturedEmailV2", "DevGmailEmailV2"].includes(workflowId))
    throw new Error("Only the two development email workers are supported");
  const [instance] = JSON.parse(
    execFileSync("docker", ["inspect", container], { encoding: "utf8" }),
  );
  if (
    !instance.NetworkSettings.Ports["5678/tcp"]?.some(
      (port) => port.HostPort === "5679",
    )
  )
    throw new Error("Expected the development n8n binding on port 5679");
  execFileSync("docker", [
    "exec",
    "leave-approval-workspace-app-1",
    "node",
    "-e",
    "if(new URL(process.env.SUPABASE_DATABASE_URL).hostname!=='postgres')process.exit(1)",
  ]);
  const code = `
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const db=new DatabaseSync('/home/node/.n8n/database.sqlite');
db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
try {
  const workflowId=process.argv[1];
  const workflow=db.prepare('select active,activeVersionId from workflow_entity where id=?').get(workflowId);
  if(workflow && (workflow.active || workflow.activeVersionId)) throw new Error('Refusing to remove a published workflow webhook');
  const rows=db.prepare('select * from webhook_entity where workflowId=? and webhookPath=? and method=?').all(workflowId,'leave-approval-notifications','POST');
  let backup=null;
  if(rows.length) {
    backup='/home/node/.n8n/development-webhook-repair-'+Date.now()+'.json';
    fs.writeFileSync(backup,JSON.stringify({workflowId,rows},null,2),{flag:'wx',mode:0o600});
  }
  const result=db.prepare('delete from webhook_entity where workflowId=? and webhookPath=? and method=?').run(workflowId,'leave-approval-notifications','POST');
  db.exec('COMMIT');
  console.log(JSON.stringify({workflowId,removed:result.changes,backup}));
} catch(error) { db.exec('ROLLBACK'); throw error; }
finally { db.close(); }
`;
  const result = JSON.parse(
    execFileSync(
      "docker",
      ["exec", container, "node", "-e", code, workflowId],
      {
        encoding: "utf8",
      },
    ),
  );
  console.log(JSON.stringify(result));
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  repairDevelopmentWebhook();
