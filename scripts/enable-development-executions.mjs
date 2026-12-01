import { execFileSync } from "node:child_process";

// Update only retention flags on the installed development workflows. Reimporting
// the templates would discard the user's Google connections and sheet selection.
const container = "leave-approval-workspace-n8n-1";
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
  const ids=['DevUnifiedTriggerV2','DevGmailEmailV2','DurableRecoveryV2'];
  const rows=ids.map(id=>db.prepare('select id,name,settings from workflow_entity where id=?').get(id));
  if(rows.some(row=>!row))throw new Error('Expected all three installed development workflows');
  const backup='/home/node/.n8n/development-execution-settings-'+Date.now()+'.json';
  fs.writeFileSync(backup,JSON.stringify(rows,null,2),{flag:'wx',mode:0o600});
  const flags={saveDataSuccessExecution:'all',saveDataErrorExecution:'all',saveManualExecutions:true};
  for(const row of rows){
    const settings={...JSON.parse(row.settings || '{}'),...flags};
    db.prepare("update workflow_entity set settings=?,updatedAt=STRFTIME('%Y-%m-%d %H:%M:%f','NOW') where id=?").run(JSON.stringify(settings),row.id);
  }
  db.exec('COMMIT');
  console.log(JSON.stringify({workflowIds:ids,settings:flags,backup}));
} catch(error){db.exec('ROLLBACK');throw error;}
finally{db.close();}
`;
console.log(
  execFileSync("docker", ["exec", "-i", container, "node"], {
    input: code,
    encoding: "utf8",
  }).trim(),
);
execFileSync("docker", ["restart", container], { stdio: "inherit" });
console.log(
  "Execution saving enabled. Refresh the development n8n editor to load the updated settings.",
);
