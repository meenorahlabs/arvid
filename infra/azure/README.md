# Set up Azure for Arvid

This folder holds two Terraform parts and a runbook. Together they make the company's Azure ready for Arvid, for the people in one Microsoft Entra group: live transcription, summaries and image descriptions run on the company's own Azure AI in Sweden Central, all inside the EU, team meetings are kept in the company's own Azure storage where the whole team can read them, and the person signs in with their Microsoft work account. Nothing passes through anyone else's servers.

There are two kinds of company. A company with its own AI runs everything above (`ai = true`, the default). A company whose people use Arvid accounts keeps the AI with Arvid and sets up only the team storage: it sets `ai = false` in both parts, and the AI resource, its role, its permission and its logs are not made.

There are two runs, usually by two different people, because they need different rights:

- **`admin/`** is run once by the company's admin. It needs rights over the whole company: the Entra directory and the subscription. It makes the empty resource group, the Entra group and the sign-in app, and it switches on the Azure services.
- **`resources/`** is run by whoever has Owner on that one resource group, for example a contractor who is a guest in the tenant. It makes the meeting storage, the AI (only with `ai = true`, the default), the usage log, the budget and the roles inside the resource group. It has no Entra provider, so it never reads the directory.

Example: the admin runs `admin/` and adds five people to the group `Arvid users`. Then a guest with Owner on the resource group `acme-arvid` runs `resources/`. Those five can use the AI and share meetings in the team storage, and read each other's; everyone else in the company cannot. Open Arvid signs the person in once the settings are in place (step 5).

## What the two parts do

**`admin/`**

- Registers the resource providers `Microsoft.CognitiveServices`, `Microsoft.OperationalInsights`, `Microsoft.Insights`, `Microsoft.Consumption` and `Microsoft.Storage` in the subscription. Registering a provider changes the subscription and never costs anything; the script never unregisters one. Even the first `terraform plan` of `admin/` switches them on. A resource-group Owner cannot do this, which is why it is here.
- Creates a new, empty resource group, `<company>-arvid`, in Sweden Central.
- Creates the Entra group `Arvid users`, and the app registration `Arvid`: one tenant, a public desktop client, no secret. It asks for Microsoft Cognitive Services `user_impersonation` (use the AI as the person; only with `ai = true`, the default), Azure Storage `user_impersonation` (read and write team meetings in the storage as the person) and the Microsoft Graph sign-in permissions `openid`, `profile`, `email` and `offline_access` (who is signed in, and staying signed in). The script grants each one it asks for, for the whole tenant (admin consent), so nobody sees a consent page. A tenant that has no Azure Storage service principal yet gets one.
- Optionally gives one person (`resource_group_owner_object_id`) Owner on the resource group only, so that person can run `resources/`. Left empty, nobody is added.
- Optionally limits sign-in to the group (`enforce_app_assignment`).
- Checks that `org_domain` belongs to the tenant you are logged in to, and that the subscription belongs to the same tenant.

**`resources/`**

- With `ai = true` (the default), creates the AI resource in the resource group (Azure AI Foundry, kind `AIServices`) at `https://<company>-arvid-ai.services.ai.azure.com`. Access keys are switched off: the only way in is a Microsoft Entra sign-in plus an Azure role. No key exists, so none can leak.
- With `ai = true`, deploys one chat model, named after itself, for summaries and image descriptions, as Data Zone Standard: `gpt-5.6-terra`, or `gpt-5.4-mini` with `chat_model` (see "Quota for the chat model"). Live transcription is Voice Live with the model `mai-transcribe-2` on the same resource: it needs no deployment and no quota. See "Voice Live" under "Give Arvid its settings" and "Data location".
- With `ai = true`, gives the group the role Cognitive Services User on the AI resource only (not on the resource group, not on the subscription). The role covers all data calls to this resource, not only calls from Arvid: someone in the group could also call the models with other tools. Azure has no role for "only from Arvid", so keep the group to the people you trust with that.
- Creates the meeting storage: one StorageV2 account in Sweden Central and one private container, `meetings`. Shared keys are off and Entra is the default sign-in, so the only way in is a signed-in person with a role. Blobs are not public, traffic is HTTPS only, TLS 1.2. Deleted and overwritten blobs, and deleted containers, are kept for 30 days (soft delete).
- Creates a custom role, `Arvid team member (<company>)`, and gives it to the group on the `meetings` container only. It allows exactly four data actions: reading, writing, adding to and deleting a blob. It allows nothing on the storage account itself, so a member cannot create or change containers. The role is scoped to the resource group.
- Creates a Log Analytics workspace. With `ai = true` the AI resource's audit and request logs go there (default 90 days), and always the storage's read, write and delete logs (`StorageRead`, `StorageWrite`, `StorageDelete`). See "Usage and cost".
- Sets a monthly budget with email alerts. The budget is required: `budget_amount` and `budget_emails` have no default.
- Puts a `CanNotDelete` lock on the resource group (`lock_resource_group`, default true).
- Prints `team_json`, the content of the team file `team.json`: where the team's meetings are kept and which sign-in app reaches them. With `ai = true` it also prints `ai_json`, the content of `ai.json`, which says where the AI is and that team meetings are on.

## Before you start

Who needs what:

| Part | Who | Rights |
|---|---|---|
| `admin/` | The company's admin | **Azure:** Owner on the subscription (or Contributor plus User Access Administrator). **Entra:** Global Administrator is the safe choice: it covers everything. Less can work: Application Administrator (app registration, app, the tenant-wide consents) plus Groups Administrator (the group). Microsoft's own pages disagree on who may grant the tenant-wide consent, so if the apply stops at the consent step with a permission error, use a Global Administrator for that run. |
| `resources/` | Whoever the company chooses: the admin, or a person with Owner on the resource group only | **Azure:** Owner on the resource group `<company>-arvid`, and nothing else. No Entra role. The person signs in to the company's tenant (`az login --tenant <tenant id>`); a guest can do this. |

Also:

- **A domain of your tenant** as `org_domain` (admin run). The plan refuses a domain the login's tenant does not own, which catches a login to the wrong tenant. The resource-group run takes the same domain for `ai.json`.
- **Quota for the chat model.** Quota starts at 0 for a new subscription, and the resource-group apply fails on the deployment until you have quota for it. While you wait, run with `deploy_chat_model = false`: everything else is made, live transcription already works, and a later run with `true` adds the model. Check with `az cognitiveservices usage list --location swedencentral`: look for `OpenAI.DataZoneStandard.<model>`. Ask for quota with Microsoft's form, https://aka.ms/oai/stuquotarequest. Give the region (Sweden Central), the model, the deployment type (Data Zone Standard, zone EU) and the amount:

  | Model (`chat_model`) | Deployment type | Unit | Start with |
  |---|---|---|---|
  | `gpt-5.6-terra` (default) | Data Zone Standard | 1 unit = 1,000 tokens per minute | 100 |
  | `gpt-5.4-mini` | Data Zone Standard | 1 unit = 1,000 tokens per minute | 100 |

  100 units is 100,000 tokens per minute. A 2-hour meeting summary is about 35,000 tokens in one request, so a smaller amount can fail on long meetings. Microsoft can refuse `gpt-5.6-terra` when the zone has no capacity. A subscription can already have Data Zone quota for `gpt-5.4-mini` (check with the `usage list` line above): then set `chat_model = "gpt-5.4-mini"` and apply, with no request. It is a smaller model, so summaries and image descriptions can be weaker. Switching to `gpt-5.6-terra` later needs its quota first, and replaces the deployment: the resource group's lock blocks that (see "2. Run the two parts"), and chat calls fail from the old deployment's delete until people import the new `ai.json`, which names the new deployment. Voice Live needs no quota. A change can take up to 15 minutes to show. Opening the new Foundry portal (ai.azure.com) can create a resource group and a Foundry resource by itself. They are not part of this setup and can be deleted.
- **Tools:** [Terraform](https://developer.hashicorp.com/terraform/install) 1.5 or newer, and the [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli).

**Cost.** You pay per use. The resource group, group, app, storage and workspace cost little while nobody uses them; the workspace bills for the logs it takes in, and the storage bills for what it holds ([Blob storage pricing](https://azure.microsoft.com/pricing/details/storage/blobs/)). Calls to the chat model are billed to your subscription at Azure's rates: see [Azure OpenAI pricing](https://azure.microsoft.com/pricing/details/cognitive-services/openai-service/). Live transcription (Voice Live) bills under Speech: see [Speech pricing](https://azure.microsoft.com/pricing/details/cognitive-services/speech-services/). Nothing here bills by the hour.

## 1. The group

The admin run creates the group `Arvid users`, with the person running it as its owner. There is nothing to do in this step. The script does not manage members: add and remove people in the Entra admin center (entra.microsoft.com, then Groups) or with the Azure CLI (see "Adding and removing people").

## 2. Run the two parts

The order is: the admin part, then the quota (the form step above, only for `ai = true`), then the resource-group part. With `ai = false` there is no quota step. Run each part from its own folder, with its own state file and settings file kept **outside the repository**, in a private place: the tfvars files hold your tenant and subscription, and the state holds ids. `terraform init -backend-config="path=…"` tells Terraform where the state file goes.

### The admin part

Log in so Terraform can use your account:

```
az login
az account set --subscription <subscription-id>
```

Copy the example settings to the private folder and edit them:

```
cd infra/azure/admin
cp terraform.tfvars.example <private folder>/admin.tfvars
```

`admin.tfvars` needs three lines:

```
company         = "acme"
org_domain      = "example.com"
subscription_id = "00000000-0000-0000-0000-000000000000"
```

Optional lines:

```
group_display_name             = "Arvid users"   # the Entra group
app_display_name               = "Arvid"         # what people see on the sign-in page
resource_group_owner_object_id = "00000000-0000-0000-0000-000000000000"   # Owner on the resource group only, for whoever runs the resource-group part
ai                             = true            # false: the app asks for no AI permission
```

With `ai = false` the admin part asks only for Azure Storage and the Microsoft Graph sign-in, and makes no AI consent. It still registers `Microsoft.CognitiveServices`, which costs nothing and a later `ai = true` needs.

Then run:

```
terraform init -backend-config="path=<private folder>/admin.tfstate"
terraform plan -var-file="<private folder>/admin.tfvars"
terraform apply -var-file="<private folder>/admin.tfvars"
```

Read the plan before you apply. Type `yes` to apply. The apply adopts the Azure Storage service principal that your tenant most likely already has (it may reset its `tags` and `alternativeNames`); look at it in Enterprise applications before and after if you want to be sure. At the end Terraform prints `oauth_clients_json`, `app_client_id`, `group_id`, `resource_group_name`, `tenant_id` and `next_steps`.

### What to hand over

The admin sends the person who runs the resource-group part these values, printed by `terraform output -raw <name>` in the `admin/` folder (and the subscription id they already share):

- `resource_group_name`
- `group_id`, which the resource-group part takes as `group_object_id`
- `tenant_id`
- `app_client_id`, which the resource-group part takes as `app_client_id`

If one person runs both parts, these are the same values.

### The guest path

The resource-group part is built so that a person with Owner on the resource group only, and no Entra role, can run it. That is why `resources/` has no `azuread` provider: a guest in a tenant often may not read the directory, and the part would fail. The group comes in as an object id instead. For the same reason the provider registers no resource providers (the admin part did that) and does not read the storage account through the data plane (`data_plane_available = false`), and the container is made through Azure Resource Manager, so the person running it needs no access to the files in the storage.

The guest signs in to the company's tenant, not their own:

```
az login --tenant <tenant id>
az account set --subscription <subscription-id>
```

Some tenants restrict guests. If the plan fails with an authorization error on the resource group, ask the admin to check the guest's role on it.

### The names

You give no names. The parts build them from `company`:

| What | Name | Example |
|---|---|---|
| Resource group | `<company>-arvid` | `acme-arvid` |
| AI resource and web address | `<company>-arvid-ai` | `acme-arvid-ai.services.ai.azure.com` |
| Storage account | `<company without hyphens>arvidmeetings` | `acmearvidmeetings` |
| Usage log | `<resource group>-logs` | `acme-arvid-logs` |
| Meetings role | `Arvid team member (<company>)` | `Arvid team member (acme)` |
| Group | Arvid users | |
| App registration | Arvid | |

The AI web address and the storage account name are unique across all of Azure. If `acme-arvid-ai` is taken, set `ai_account_name`, for example `acme-arvid-eu-ai`. A storage account name is 3 to 24 lowercase letters and digits: if the derived name is taken, or is longer than 24 characters because `company` is long, set `storage_account_name`. Override the resource group with `resource_group_name` (admin run; the resource-group run must use the same name), the group with `group_display_name`.

### The resource-group part

Copy the example settings to the private folder and edit them:

```
cd infra/azure/resources
cp terraform.tfvars.example <private folder>/resources.tfvars
```

`resources.tfvars` needs these lines. The two budget lines have no default: the run refuses to start without them.

```
subscription_id     = "00000000-0000-0000-0000-000000000000"
resource_group_name = "acme-arvid"                               # from the admin part
group_object_id     = "00000000-0000-0000-0000-000000000000"     # the admin part's group_id
app_client_id       = "00000000-0000-0000-0000-000000000000"     # the admin part's app_client_id
company             = "acme"
org_domain          = "example.com"
budget_amount       = 200                                        # monthly, in whole units of your billing currency
budget_emails       = ["it@example.com"]
```

Four optional lines:

```
phrase_list       = ["Acme", "Arvid"]   # names and terms the transcription should get right
deploy_chat_model = false               # until the subscription has quota
ai                = true                # false: no AI, no chat model, no usage log of the AI, no ai.json; the storage is made
new_meetings      = "team"              # or "private": what a new meeting is until its owner chooses; "private" keeps new meetings off the team storage
```

Set `ai` to the same value in both parts.

Then run:

```
terraform init -backend-config="path=<private folder>/resources.tfstate"
terraform plan -var-file="<private folder>/resources.tfvars"
terraform apply -var-file="<private folder>/resources.tfvars"
```

Do not change `company`, `resource_group_name`, `ai_account_name` or `storage_account_name` after the first apply: a new AI resource name deletes the AI resource, its deployments and its log link, and makes new ones; a new storage account name deletes the storage account and its meetings. The resource group's lock stops the delete until you remove it (see "Switching off").

Read the plan before you apply. Type `yes` to apply.

The lock also blocks changes that delete something: setting `ai = false` after a first apply (it deletes the AI resource), turning the chat model off again, changing `ai_user_role`, removing an id from `log_reader_object_ids`, or a change to a model that replaces its deployment. For these, set `lock_resource_group = false`, apply, make the change, then set it back to `true` and apply. Going from `ai = false` to `ai = true` needs the admin part with `ai = true` first, for the AI permission and its consent, and then the resource-group part.

Keep the state files: `destroy` needs them. The admin state holds your tenant id, object ids and resource ids. The resource-group state holds ids and the usage log's shared keys; with local authentication switched off on the workspace, those keys cannot be used. There is no key for the AI resource. The storage account does have keys, and they are in the resource-group state file, but they cannot be used while shared-key access is off. That is one more reason the state stays outside the repository. Still keep them in a private place, for example an Azure storage account with restricted access.

At the end Terraform prints `team_json`, `ai_json`, `usage_query` and `next_steps`. For step 5, write them to files with `terraform output -raw`; the text printed by apply is escaped.

## 3. Steps that are clicks

None. The Entra app, its permissions and the tenant-wide consent are all made by the admin part.

One check is worth doing once: in the Entra admin center open Enterprise applications, then Arvid, then Permissions. "Microsoft Cognitive Services" (`user_impersonation`), "Azure Storage" (`user_impersonation`) and "Microsoft Graph" (`openid`, `profile`, `email`, `offline_access`) should be listed with admin consent granted. With `ai = false` the list has no "Microsoft Cognitive Services".

## 4. Who may sign in

By default (`enforce_app_assignment = false`) every account in your tenant can sign in to the Arvid app, but only members of `Arvid users` can use the AI and read and write the team storage: the others get `403` from Azure. This needs no extra licence.

With `enforce_app_assignment = true` only members of the group can sign in at all. This needs Microsoft Entra ID P1 or P2. Assignment does not reach people in groups nested inside `Arvid users`: add people to the group itself.

Conditional Access (for example "only from managed devices", or how often people sign in again) is yours to set in Entra on the Arvid app; the script does not touch it.


## 5. Give Arvid its settings

Three files can go to the people who use Arvid: `team.json` (the team storage, see "The team file"), `oauth-clients.json` from the admin part, and `ai.json` from the resource-group part. With `ai = false` only `team.json` is handed out: people on Arvid accounts keep their account setup. Write each from the part's own folder:

```
terraform -chdir=infra/azure/admin output -raw oauth_clients_json > oauth-clients.json
terraform -chdir=infra/azure/resources output -raw ai_json > ai.json
```

These two commands and the AI settings below apply with `ai = true`.

Keep `-raw`: without it Terraform prints the JSON as a quoted, escaped string, and Arvid cannot read it.

Each person opens Arvid, then Settings, then Account, and clicks **Import setup files…**. They pick both files in one go. Arvid shows where meetings will be processed, and asks before saving. They click **Continue** and then **Sign in with Microsoft**. Settings, Account always shows where meetings go.

Manual fallback: put the two files, named `ai.json` and `oauth-clients.json`, in Arvid's app-data folder. On a Mac that is `~/Library/Application Support/com.meenorah.arvid.open/`, and on Windows `%APPDATA%\com.meenorah.arvid.open\`. Example `oauth-clients.json`:

```
{ "microsoft": { "tenantId": "11111111-2222-3333-4444-555555555555", "clientId": "66666666-7777-8888-9999-000000000000" } }
```

There is no secret: the app is a public client and signs in with PKCE. Example `ai.json`:

```
{
  "vendor": "azure",
  "azure": {
    "endpoint": "https://acme-arvid-ai.services.ai.azure.com",
    "region": "swedencentral",
    "scope": "https://cognitiveservices.azure.com/.default",
    "deployments": {
      "chat": "gpt-5.6-terra"
    },
    "voiceLive": {
      "endpoint": "wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime",
      "phraseList": ["Acme", "Arvid"]
    }
  },
  "signIn": { "provider": "microsoft", "domain": "example.com" },
  "teamMeetings": true
}
```

- `scope` is what the app asks the sign-in for. The same token works for the chat calls and for Voice Live.
- `signIn` says how people sign in. `domain` is `org_domain`; Arvid shows it on the confirm screen.
- `deployments.chat` is the chat model's deployment, named after `chat_model`. It is left out when `deploy_chat_model` is false.
- `voiceLive` is live transcription. `endpoint` is the host the app opens a WebSocket to. `phraseList` comes from `phrase_list`: names and terms the transcription should get right. The language is not in the file: it comes from the meeting.
- `teamMeetings` switches the team meetings on: Arvid then shows the Team meetings part in Settings, where the person connects the team storage with `team.json`. The setup writes `true`. A company on its own cloud that does not want team meetings sets it to `false` in the file it sends; printing the file again writes `true`, so change it again before you send it. A `meetingStorage` block in an `ai.json` still loads and has no effect.

**Voice Live: what the app sets.** These values live in the app, not in `ai.json`:

| Setting | Value |
|---|---|
| Session model (`model` in the web address) | `gpt-5.6-terra` |
| Transcription model | `mai-transcribe-2` |
| api-version | `2026-04-10` |

Voice Live is built for voice assistants, so every session must name a model: the assistant's answering model. Arvid turns answers off, so that model never answers anything. The transcription itself is done by `mai-transcribe-2`. The session model is `gpt-5.6-terra` whatever `chat_model` says (it needs no deployment and no quota), and it is processed in the EU data zone in Sweden Central.

After a manual change, restart Arvid. You can print both files again at any time with the two `terraform output -raw` commands above, without the `> …` part.

**Cloud-synced folders.** Arvid keeps each meeting in a folder on the person's computer. On a managed Windows PC the Documents folder is often moved into OneDrive, and on a Mac the iCloud "Desktop & Documents" setting does the same. The meetings folder then also syncs to the company's OneDrive or to the person's iCloud, in addition to the team storage. Tell the people who install Arvid.

### The team file

`team.json` tells Arvid where the team's meetings are kept and which sign-in app reaches them. It holds no secret. It comes from the resource-group part and needs `app_client_id` (the admin part's `oauth_clients_json` shows it as the Microsoft `clientId`) and, if you want, `new_meetings`. In `infra/azure/resources`:

```
terraform output -raw team_json > team.json
```

Keep `-raw`, as above. `team.json` is in `.gitignore`. Send it to every person who uses Arvid. Each person opens Arvid, then Settings, then Team meetings, and clicks **Connect team storage…**. They pick `team.json`. Arvid shows the storage name, the directory the person signs in through and how new meetings will start, and asks before saving; they click **Continue** and then **Sign in to team storage**. Example `team.json` for the example values (`acme`, one app registration, one directory):

```
{
  "team": {
    "account": "acmearvidmeetings",
    "clientId": "00000000-0000-0000-0000-000000000000",
    "container": "meetings",
    "newMeetings": "team",
    "tenantId": "00000000-0000-0000-0000-000000000000",
    "vendor": "azure"
  }
}
```

Terraform prints the same keys on one line.

- `account` and `container` are the storage account and container that hold the team's meetings. Arvid builds `https://<account>.blob.core.windows.net/<container>/` itself.
- `clientId` is the sign-in app of the admin part, and `tenantId` is your Entra directory. The person signs in with their work account of that directory.
- `newMeetings` is `team` or `private` (`new_meetings`): what a new meeting is until its owner chooses. With `team`, a meeting started from the recording screen or the meeting-detected card goes to the team storage when it ends; with `private` it stays on the computer until the person shares it. A person can change it for one meeting at any time.

With `ai = false` this is the only file you hand out. Arvid then shows team meetings when the person uses an Arvid account, or when the `ai.json` of their own AI setup says `"teamMeetings": true`.

### The team link

The same six values as `team.json` also come as one line, a link that a person pastes into Arvid or clicks. It holds no secret. In `infra/azure/resources`:

```
terraform output -raw team_link
```

The line starts `arvid://connect-team?vendor=azure&` and goes on with `account`, `container`, `tenantId`, `clientId` and `newMeetings`, the same values as in `team.json`. Every part is needed, so send the line whole, on one line, and do not change it.

A person opens Arvid, then Settings, then Team meetings, pastes the line into **Paste link** and clicks **Use link**. Where a mail or a web page shows the line as a link, a click does the same. A Teams chat shows it as text: paste it. Arvid shows the same confirm screen as for `team.json` and saves nothing before **Continue**. A person who is already connected can send the link on to a colleague with **Copy link for a colleague**.

## 6. Test it

The chat-model check below is for `ai = true`. With `ai = false`, start at "Test the team storage". Check the setup without the app. Sign in as someone in the group, then ask the chat model for one short answer (replace `acme-arvid-ai` with your AI resource name, and `gpt-5.6-terra` with your `chat_model`). The token is used inline and never saved:

```
az login --allow-no-subscriptions
curl -s -X POST \
  -H "Authorization: Bearer $(az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv)" \
  -H "Content-Type: application/json" \
  "https://acme-arvid-ai.services.ai.azure.com/openai/v1/chat/completions" \
  -d '{"model":"gpt-5.6-terra","messages":[{"role":"user","content":"Say OK."}]}'
```

You should get a JSON answer that contains "OK". An answer with `401` and a token message means the sign-in is not for this tenant. `403` and "PermissionDenied" means the person is not in the group yet (a role or group change can take up to about an hour and a half). `404` and "DeploymentNotFound" means the deployment is not ready or is named differently: check the name in `ai_json`.

Test with a plain member of the group, not an administrator: an administrator can sign in even where a member would be stopped (for example "Need admin approval"). Keys are off, so a call with an old key must fail with `401`. Azure says switching keys off can take minutes, up to several hours, to reach every gateway.

Then check live transcription (Voice Live). It needs no deployment. The script `test-voice-live.py` in this folder sends a short recording and prints the transcript. It needs Python 3 and one package:

```
python3 -m venv .venv
.venv/bin/pip install websockets
```

Make a test clip on a Mac (24 kHz, mono, 16-bit WAV):

```
say -o clip.aiff "This is a test of live transcription for Acme."
afconvert -f WAVE -d LEI16@24000 -c 1 clip.aiff clip.wav
```

In this folder, write the settings to `ai.json` (the script reads the endpoint from there), or give the endpoint:

```
terraform -chdir=resources output -raw ai_json > ai.json
.venv/bin/python test-voice-live.py clip.wav
.venv/bin/python test-voice-live.py clip.wav wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime en
```

You should see `Session ready, transcription model: mai-transcribe-2`, then `Transcript:` with the text. The script takes its token from `az` and never prints it. A handshake error `403` means the person is not in the group yet.

Then test the app: import the setup files and sign in under Account in Settings. Start meeting is on once the settings name a Voice Live endpoint. Start a short meeting and talk: lines appear about half a second after each pause, as finished lines only (Azure sends no grey interim text). A setup without `deployments.chat` gives live text but no summary and no photo descriptions until the deployment is added.

### Test the team storage

Check the storage without the app, with two made-up people: one in the group and one not. Sign in as the person in the group (replace `acmearvidmeetings` with your account name), write a small file under that person's own sign-in name, list the container, read a file another member wrote (if there is one) and delete the test file:

```
az login --allow-no-subscriptions --tenant <tenant id>
echo "test" > test.txt
az storage blob upload --auth-mode login --account-name acmearvidmeetings --container-name meetings --name <your sign-in name>/test.txt --file test.txt
az storage blob list --auth-mode login --account-name acmearvidmeetings --container-name meetings --output table
az storage blob download --auth-mode login --account-name acmearvidmeetings --container-name meetings --name <a colleague's file> --file read-back.txt
az storage blob delete --auth-mode login --account-name acmearvidmeetings --container-name meetings --name <your sign-in name>/test.txt
```

The upload returns an `etag`; the list, the read of another member's file (if the container holds one) and the delete all work: that is what the team role allows. The same calls as a person who is not in the group must fail with `403`, and any call with `--auth-mode key` must fail too, because shared keys are off. The calls show in the workspace as `StorageRead`, `StorageWrite` and `StorageDelete` rows (see "Usage and cost").

Then check it from Arvid. As the person in the group, with `team.json` imported and signed in to the team storage, record a short meeting that starts as Team and stop it. Its folder goes up as `<sign-in name>/<meeting folder>/`: `meeting.json`, the transcript, the notes, the summaries, the photo descriptions (`visual.txt`) and the photos, and last a small marker file, `storage-sync.json`, that records what went up. No sound file goes up. Look in the container, in the portal or with `az storage blob list`, as a member of the group (see below). Then open the meeting's page and click **Make private**: Arvid deletes the folder from the storage, the marker first, and the storage log shows the deletes: `StorageBlobLogs | where OperationName == "DeleteBlob" | project TimeGenerated, RequesterUpn, Uri, StatusCode` (rows can take up to two hours).

To look at the files, in the portal or with the CLI, add yourself to the group, and take yourself out of it afterwards. It can take up to about an hour and a half before it works. Only members of the group can open the files: keys are off, and Owner cannot open them.

## Adding and removing people

Use the group. Add or remove the person in the Entra admin center, or:

```
az ad group member add --group "Arvid users" --member-id <the person's object id>
az ad group member remove --group "Arvid users" --member-id <the person's object id>
```

No script run is needed. The person's object id is in the Entra admin center under Users.

**Joining.** A new member reads the whole history of the team's meetings once Arvid has fetched it. Access can take up to about an hour and a half to reach a new member. Until then Arvid shows that the person is not let in yet and tries again.

**Leaving.** The person keeps access until their sign-in is renewed, up to about an hour and a half. The person's computer removes its copy of the team's meetings at a later fetch, once it sees the refusal again an hour or more after the first. A computer that never opens Arvid again keeps its copy, as with mail. The person's own meetings stay in the storage until you remove them (see "Remove a person's meetings").

## The team storage

### What a member can do

Every member of the group can, with Arvid, share a meeting, read the team's meetings and take back their own. With other tools than Arvid (the Azure CLI, a storage explorer, a script) any member can also:

- copy everything in the container, history included;
- overwrite or delete a colleague's files;
- write files under a colleague's name;
- list deleted names and dates for 30 days.

The storage keeps overwritten and deleted content for 30 days (soft delete), and versioning is off, so a deleted meeting is gone after that time. The storage log shows who did what.

"Recorded by" in Arvid is where a meeting was found in the storage. It is a label, not a proof: someone with other tools can write a folder under another name.

When a person takes a meeting back with **Make private**, Arvid deletes it from the team storage, and colleagues' Arvid drops it at its next fetch.

### Delete a meeting for good

For a request from the person, or under the law. Add yourself to the group (it can take up to about an hour and a half before it works), delete the folder `<sign-in name>/<meeting folder>/` in the container (the marker file `storage-sync.json` first), and take yourself out of the group. The meeting is gone from the storage after 30 days and from every computer at its next fetch. The recorder's own copy on their computer is theirs to delete.

### Remove a person's meetings

A person who left, or who disconnected, keeps their meetings in the storage. To remove them, delete their folder under their sign-in name, with the same steps as for one meeting: add yourself to the group (it can take up to about an hour and a half before it works), delete `<sign-in name>/` (each meeting's marker first), and take yourself out of the group.

## Usage and cost

Four ways to see what Arvid costs and who uses it. All of them come from Azure's own tools.

**Money per day and per service.** In the Azure portal open Cost Management, then Cost analysis, and filter by the resource group `<company>-arvid`. It needs no setup.

**Email alerts.** Set `budget_amount` and `budget_emails` in `resources.tfvars`, for example `budget_amount = 200` and `budget_emails = ["it@example.com"]`. The script makes one budget for the resource group, per calendar month, in whole units of the subscription's billing currency. Azure emails when the month's spend passes 50% and 90% of it, and when it reaches 100%, and when the forecast says it will reach 100%. A budget only sends emails; it never stops anything. The budget is required: the resource-group part does not start without `budget_amount` and `budget_emails`.

**Who used it.** The AI resource's Audit and RequestResponse logs go to the workspace `<resource group>-logs`, kept for `log_retention_days` (default 90). In the portal open the workspace, then Logs, and run the query that `terraform -chdir=infra/azure/resources output -raw usage_query` prints:

```
let base = AzureDiagnostics
| where ResourceProvider == "MICROSOFT.COGNITIVESERVICES"
| where Category == "RequestResponse";
let people = base
| where OperationName == "onHandshake"
| extend objectId = tostring(parse_json(properties_s).objectId)
| summarize sessions = count() by day = bin(TimeGenerated, 1d), objectId
| extend audio_minutes = double(null), estimated_cost = double(null);
let totals = base
| where OperationName == "VoiceLive_SessionDone"
| extend p = parse_json(properties_s)
| summarize sessions = count(), audio_minutes = round(sum(todouble(p.input_audio_ms)) / 60000, 1), estimated_cost = sum(todouble(p.voice_live_cost_amount)) by day = bin(TimeGenerated, 1d)
| extend objectId = "(all people, from VoiceLive_SessionDone)";
union people, totals
| order by day desc, objectId asc
```

Example: one row per person per day shows `sessions = 3` for an object id. The row `(all people, ...)` for that day shows the audio minutes and Azure's estimated cost of all sessions.

A Voice Live session writes two rows. The `onHandshake` row is the start: the person is the Entra object id in its `properties_s`. Map it to a name with `az ad user show --id <objectId> --query userPrincipalName`. The `VoiceLive_SessionDone` row is the end: it carries the model name, the audio length (`input_audio_ms`) and Azure's estimated cost (`voice_live_cost_amount`). It holds no person, so the query reports it per day.

The first rows can take up to two hours to appear. **The log holds no transcript and no audio.** To check, say a distinctive word in a test session and run `AzureDiagnostics | where Category == "RequestResponse" | where * has "<a word you said>" | count`: it returns 0. The chat model's calls are not checked the same way here: open one RequestResponse row of a chat call and look in `properties_s` for prompt or answer text. If a row holds content, remove `RequestResponse` from the diagnostic setting.

**Who stored what.** The storage's read, write and delete calls (`StorageRead`, `StorageWrite`, `StorageDelete`) go to the same workspace, in the table `StorageBlobLogs`. For example, `StorageBlobLogs | where OperationName == "PutBlob" | summarize uploads = count() by day = bin(TimeGenerated, 1d)` shows uploads per day. Rows can take up to two hours to appear.

By default only subscription owners can read the workspace. To let others read it, give their object ids in `log_reader_object_ids`; they get Log Analytics Reader on the workspace only.

Azure's own metrics (Monitor, then Metrics, on the AI resource) show chat tokens per deployment, without a person. Voice Live use shows in Cost analysis. The diagnostic setting's `AllMetrics` also copies them into the workspace, which bills for the ingestion.

**Cost of Voice Live.** Voice Live transcription with this setup is billed per audio token. Read the cost from `estimated_cost` in the query above, or from Cost analysis. Example: Azure's estimate for one hour of meeting audio is about $0.52.

**Cost of the logs.** Log Analytics bills per gigabyte taken in, and keeping data past 31 days costs a little more. Check the workspace's size in the first week.

## Data location

- All AI processing stays inside the EU data zone. The chat model (`gpt-5.6-terra` or `gpt-5.4-mini`) is a Data Zone Standard deployment in Sweden Central. Live transcription (Voice Live with `mai-transcribe-2`) is processed in the data zone for a Sweden Central resource, and the session model `gpt-5.6-terra` is Data zone there too. The data zone follows the Azure EU Data Boundary (that boundary can include EFTA countries such as Norway and Switzerland). The data at rest stays in the EU.
- The script makes no Global deployment. Voice Live's text-to-speech voices are not used.
- `mai-transcribe-2` is a preview and Microsoft can change it. The session and transcription models are set in the app; when Azure retires one, an app update changes it.
- When a model version retires, Azure moves an existing deployment to the next version, and the script ignores that change. A new install cannot deploy a retired version: update the version in `resources/main.tf` (`chat_model_versions`) first (`az cognitiveservices model list --location swedencentral` shows the current ones).
- Voice Live uses the host `wss://<company>-arvid-ai.services.ai.azure.com/voice-live/realtime`, the same sign-in scope and the role Cognitive Services User. The `ai.azure.com` token audience is a different API and is not added to the app.
- **Abuse monitoring.** Azure checks every call with classifiers. Flagged calls can be reviewed by a person at Microsoft, and the text kept for that stays in the region of your resource (EU reviewers for an EU resource). Companies that qualify can ask Microsoft to switch the storage and the human review off ("modified abuse monitoring"). The script cannot set that.
- Your prompts and the answers are not used to train models and are not given to other customers or to OpenAI.
- There is no per-person limit on use, so one person can use up the capacity. The chat model's capacity is set per deployment (`chat_capacity`). Voice Live has limits for the whole resource: 100 new sessions a minute, 120,000 tokens a minute, and at most 60 minutes per session. A meeting longer than 60 minutes needs a new session: the app reconnects. Ask for more with https://aka.ms/foundry-tools-quota-increase.

## If it fails

**"QuotaExceeded" or "InsufficientQuota" on a deployment (resource-group part).** The subscription has no quota for that model and size in Sweden Central. Ask for quota first (see "Before you start"). Lowering `chat_capacity` helps only when the limit is above 0 but below what you asked for. Then run `terraform apply` again. The parts already created are kept.

**"Insufficient privileges to complete the operation" on the group, the app or the consent (admin part).** Your Entra role is too low. Use a Global Administrator for the run.

**"SubscriptionNotRegistered" or "MissingSubscriptionRegistration".** A resource provider is still registering, or the admin part has not run yet. Wait a minute and run `terraform apply` again. If it persists, check `az provider show --namespace microsoft.insights` and `az provider show --namespace Microsoft.Storage`. A resource-group Owner cannot register a provider: the admin runs the admin part again.

**"AuthorizationFailed" in the resource-group part.** The person running it does not have Owner on the resource group, or is signed in to the wrong tenant (`az login --tenant <tenant id>`).

**"No value for required variable" for `budget_amount` or `budget_emails`.** Both are required; see "The resource-group part".

**"Cannot delete resource while it has a lock".** The resource group's `CanNotDelete` lock is in the way. See "Switching off".

**"The custom domain name is already in use".** Another Azure customer has `<company>-arvid-ai`. Set `ai_account_name`.

**A storage account name error.** Storage account names are unique across all of Azure and are 3 to 24 lowercase letters and digits. Set `storage_account_name`.

**A person gets `403` from the AI or the storage.** They are not in the group, or the change has not reached them yet. A role or group change can take up to about an hour and a half.

## Switching off

Destroy in the reverse order: the resource-group part first, then the admin part.

```
terraform -chdir=infra/azure/resources destroy -var-file="<private folder>/resources.tfvars"
terraform -chdir=infra/azure/admin state rm azuread_service_principal.storage
terraform -chdir=infra/azure/admin destroy -var-file="<private folder>/admin.tfvars"
```

- The resource-group destroy removes the resource group's lock first, then the AI resource and its deployments, the storage account and the meetings in it, the usage log, the budget and the roles. Copy the meetings out of the storage first if you want to keep them. Only members of the group can open the files (keys are off, and Owner cannot open them), so first add yourself to the group (it can take up to about an hour and a half before it works), and take yourself out of it afterwards. The AI resource is purged on destroy, so its name is free again at once. The usage log workspace stays soft-deleted for 14 days: applying again with the same name brings it back with its old data. To remove it for good: set `lock_resource_group = false` and apply, run `az monitor log-analytics workspace delete --force true --yes --resource-group <company>-arvid --workspace-name <company>-arvid-logs`, then destroy.
- The admin destroy removes the resource group (it must be empty by then), the group, the app registration and the tenant-wide consent. Resource providers stay registered.
- To keep the AI but remove the lock, set `lock_resource_group = false` in the resource-group part and apply, or delete the lock in the portal (resource group, Locks).
- The `state rm` line keeps the Azure Storage service principal out of the destroy: it is Microsoft's, shared by the whole tenant, and destroying it would remove every app's consent to Azure Storage.
- To keep the group, run `terraform state rm azuread_group.arvid` in `admin/` before its destroy. The role assignments go either way.
