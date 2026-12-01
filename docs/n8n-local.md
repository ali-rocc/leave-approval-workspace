# Local n8n setup

The Compose service is for local development and workflow authoring. It is not a production n8n
deployment.

## Start and stop

From the repository root:

```powershell
Copy-Item n8n-local/.env.example n8n-local/.env
docker compose --project-directory n8n-local -f n8n-local/compose.yml up -d
docker compose --project-directory n8n-local -f n8n-local/compose.yml ps
```

Open <http://127.0.0.1:5678> and create the local owner account on first use. n8n stores its local
state in the named `n8n_data` Docker volume, so a normal stop/restart preserves workflows and
credentials.

Stop without deleting the volume:

```powershell
docker compose --project-directory n8n-local -f n8n-local/compose.yml down
```

Do not add `-v` unless intentionally deleting all local n8n state. Do not commit exported credential
values or the application HMAC secret.

The workflow does not read environment variables. Keep `N8N_INGESTION_SECRET` in the application's
ignored `.env`, then save the same value as the HMAC Secret in an encrypted n8n **Crypto**
credential. The local n8n `.env` only controls the optional image version.

The default image is pinned in `compose.yml`. To test another explicit version for one command:

```powershell
$env:N8N_VERSION = "2.31.5"
docker compose --project-directory n8n-local -f n8n-local/compose.yml up -d
Remove-Item Env:N8N_VERSION
```

## Connectivity on Docker Desktop

When n8n runs in Docker and the Next.js app runs on the Windows host, configure the HTTP Request
node to call `http://host.docker.internal:3000/api/v1/leave-requests`, not `localhost:3000`.

The reverse webhook call starts on the Windows host, so set the app's local
`N8N_NOTIFICATION_WEBHOOK_URL` to
`http://localhost:5678/webhook/leave-approval-notifications`. Activate the email workflow and
select the scoped Header Auth credential on **Notification Webhook** before testing. A Vercel
deployment cannot reach this local URL; production needs a publicly reachable HTTPS n8n instance.

The Phase 2 workflow, reference files, import instructions, normalization rules, and remaining
configuration are documented in [n8n-workflow.md](n8n-workflow.md).
